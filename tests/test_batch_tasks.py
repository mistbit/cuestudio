"""Unit and API tests for CueStudio Batch Studio (models, store, serial runner, preflight, API)."""

from __future__ import annotations

import threading
import time
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import batch_publishers
import bilibili_publish
import explainer.planner as explainer_planner
from batch_models import (
    BatchItemTemplate,
    BatchPlanCreate,
    BilibiliBatchPolicy,
    PublishPolicy,
    RuntimePolicy,
)
from batch_publishers import (
    compute_staggered_schedule,
    merge_bilibili_request,
    run_batch_preflight,
)
from batch_runner import BatchExecutionContext, drain_batch
from batch_store import BatchStore
from local_editor import create_app


def _make_news_item(channel: str = "ai", *, publish: bool = True) -> BatchItemTemplate:
    return BatchItemTemplate(
        task_type="news_produce",
        label=f"{channel} 日报",
        channel=channel,
        day_mode="fixed",
        fixed_day="2026-12-17",
        targets=["bilibili"],
        publish_targets=["bilibili"] if publish else [],
    )


def test_defaults_are_public_bilibili_and_serial():
    pub = PublishPolicy()
    rt = RuntimePolicy()
    assert pub.bilibili.publish_mode == "public"
    assert rt.execution_mode == "serial"
    assert rt.failure_policy == "continue_on_error"

    merged = merge_bilibili_request(pub.bilibili)
    assert merged["publish_mode"] == "public"
    assert "dtime" not in merged

    merged_ov = merge_bilibili_request(pub.bilibili, {"publish_mode": "only_self", "tid": 95})
    assert merged_ov["publish_mode"] == "only_self"
    assert merged_ov["tid"] == 95


def test_staggered_schedule_window_validation():
    now = 1_800_000_000.0
    policy = BilibiliBatchPolicy(
        publish_mode="scheduled",
        stagger_start="+5h",
        stagger_interval_minutes=240,
    )
    slots = compute_staggered_schedule(policy, 3, now=now)
    assert len(slots) == 3
    assert slots[1]["dtime"] - slots[0]["dtime"] == 240 * 60
    assert slots[2]["dtime"] - slots[1]["dtime"] == 240 * 60

    # Too far in the future (> 15 days) must fail cleanly
    too_wide = BilibiliBatchPolicy(
        publish_mode="scheduled",
        stagger_start="+5h",
        stagger_interval_minutes=60 * 24 * 6,
    )
    with pytest.raises(bilibili_publish.BilibiliPublishError):
        compute_staggered_schedule(too_wide, 4, now=now)


def test_store_seeds_once_and_does_not_resurrect_deleted_plans(tmp_path: Path):
    batch_dir = tmp_path / ".batch"
    store1 = BatchStore(batch_dir, seed_defaults=True, auto_spawn_worker=False)
    plans = store1.list_plans()
    assert len(plans) >= 3
    # First plan is pinned and defaults to direct public Bilibili publish
    assert plans[0]["pinned"] is True
    assert plans[0]["publish_policy"]["bilibili"]["publish_mode"] == "public"

    for p in plans:
        store1.delete_plan(p["id"])
    assert store1.list_plans() == []

    # Re-opening store must NOT re-seed deleted plans
    store2 = BatchStore(batch_dir, seed_defaults=True, auto_spawn_worker=False)
    assert store2.list_plans() == []


def test_serial_execution_pause_at_step_boundary_and_resume(tmp_path: Path):
    batch_dir = tmp_path / ".batch"
    store = BatchStore(
        batch_dir,
        runtime_context={"default_root": str(tmp_path / "ai"), "env_file": str(tmp_path / ".env")},
        seed_defaults=False,
        auto_spawn_worker=False,
    )
    run = store.create_run(
        name="双频道串行 B 站直发",
        items=[_make_news_item("ai"), _make_news_item("hardtech")],
        publish_policy=PublishPolicy(bilibili=BilibiliBatchPolicy(publish_mode="public", cooldown_sec=0)),
        runtime_policy=RuntimePolicy(execution_mode="serial", failure_policy="continue_on_error"),
    )
    run_id = run["id"]

    executed: list[tuple[int, str]] = []

    def fake_executor(
        _ctx: BatchExecutionContext,
        _run: dict,
        item: dict,
        step_id: str,
        log_fn,
    ) -> dict:
        seq = item["seq"]
        executed.append((seq, step_id))
        log_fn(f"mock {seq}:{step_id}")
        # Trigger pause right during item #1's first step!
        if seq == 1 and step_id == "prepare_and_render":
            store.pause_run(run_id)
            return {
                "detail": "渲染完成",
                "outputs": {"edition_id": "2026-12-17_aaa111222333", "channel": "ai"},
            }
        if step_id == "publish_bilibili":
            bvid = f"BV1test00000{seq}"
            return {
                "detail": f"投稿成功 {bvid}",
                "outputs": {"published": {"bilibili": {"bvid": bvid, "url": f"https://b23.tv/{bvid}"}}},
            }
        return {"detail": "ok", "outputs": {"edition_id": f"2026-12-17_ch{seq}"}}

    # First pass stops cleanly right after item #1 step 1 finishes
    drain_batch(batch_dir, once=True, step_executor=fake_executor)
    mid = store.get_run(run_id)
    assert mid["state"] == "paused"
    assert executed == [(1, "prepare_and_render")]
    assert mid["items"][0]["state"] == "paused"
    assert mid["items"][0]["steps"][0]["state"] == "done"
    assert mid["items"][0]["steps"][1]["state"] == "pending"
    assert mid["items"][0]["outputs"]["edition_id"] == "2026-12-17_aaa111222333"
    assert mid["items"][1]["state"] == "queued"

    # Resume and drain again: step 1 of item #1 MUST NOT re-run!
    store.resume_run(run_id)
    drain_batch(batch_dir, once=True, step_executor=fake_executor)
    done = store.get_run(run_id)
    assert done["state"] == "done"
    assert done["summary"]["done"] == 2
    assert done["summary"]["published_bilibili"] == 2
    assert executed == [
        (1, "prepare_and_render"),
        (1, "titles_zh"),
        (1, "publish_bilibili"),
        (2, "prepare_and_render"),
        (2, "titles_zh"),
        (2, "publish_bilibili"),
    ]
    assert "mock 1:prepare_and_render" in store.read_logs(run_id)


def test_error_isolation_and_step_level_retry(tmp_path: Path):
    batch_dir = tmp_path / ".batch"
    store = BatchStore(
        batch_dir,
        runtime_context={"default_root": str(tmp_path / "ai"), "env_file": str(tmp_path / ".env")},
        seed_defaults=False,
        auto_spawn_worker=False,
    )
    run = store.create_run(
        name="容错与断点重试验证",
        items=[_make_news_item("ai"), _make_news_item("dev")],
        publish_policy=PublishPolicy(bilibili=BilibiliBatchPolicy(publish_mode="public", cooldown_sec=0)),
        runtime_policy=RuntimePolicy(failure_policy="continue_on_error"),
    )
    run_id = run["id"]

    calls: list[tuple[int, str]] = []
    fail_once = {"flag": True}

    def flaky_executor(_ctx, _run, item, step_id, _log_fn):
        seq = item["seq"]
        calls.append((seq, step_id))
        if seq == 1 and step_id == "publish_bilibili" and fail_once["flag"]:
            fail_once["flag"] = False
            raise RuntimeError("模拟 B 站网络抖动")
        if step_id == "publish_bilibili":
            return {"detail": "ok", "outputs": {"published": {"bilibili": {"bvid": f"BV1ok000000{seq}"}}}}
        return {"detail": "ok", "outputs": {"edition_id": f"2026-12-17_e{seq}"}}

    drain_batch(batch_dir, once=True, step_executor=flaky_executor)
    partial = store.get_run(run_id)
    assert partial["state"] == "partial_failed"
    assert partial["items"][0]["state"] == "failed"
    assert partial["items"][0]["steps"][0]["state"] == "done"
    assert partial["items"][0]["steps"][1]["state"] == "done"
    assert partial["items"][0]["steps"][2]["state"] == "failed"
    assert partial["items"][1]["state"] == "done"

    # Retry failed: must ONLY re-run item #1's failed publish_bilibili step!
    calls.clear()
    store.retry_failed(run_id)
    drain_batch(batch_dir, once=True, step_executor=flaky_executor)
    final = store.get_run(run_id)
    assert final["state"] == "done"
    assert calls == [(1, "publish_bilibili")]
    assert final["summary"]["published_bilibili"] == 2


def test_pause_on_error_and_stop_on_error_and_skip(tmp_path: Path):
    # 1. pause_on_error
    dir1 = tmp_path / "b1"
    s1 = BatchStore(
        dir1,
        runtime_context={"default_root": str(tmp_path / "ai"), "env_file": str(tmp_path / ".env")},
        seed_defaults=False,
        auto_spawn_worker=False,
    )
    r1 = s1.create_run(
        name="遇错暂停测试",
        items=[_make_news_item("ai", publish=False), _make_news_item("dev", publish=False)],
        publish_policy=PublishPolicy(),
        runtime_policy=RuntimePolicy(failure_policy="pause_on_error"),
    )

    def fail_first(_ctx, _run, item, _step_id, _log_fn):
        if item["seq"] == 1:
            raise RuntimeError("item 1 boom")
        return {"detail": "ok", "outputs": {}}

    drain_batch(dir1, once=True, step_executor=fail_first)
    paused_r1 = s1.get_run(r1["id"])
    assert paused_r1["state"] == "paused"
    assert paused_r1["items"][0]["state"] == "failed"
    assert paused_r1["items"][1]["state"] == "queued"

    # Skip failed item 1 & resume -> item 2 runs and finishes cleanly
    s1.skip_item(r1["id"], paused_r1["items"][0]["id"])
    s1.resume_run(r1["id"])
    drain_batch(dir1, once=True, step_executor=fail_first)
    done_r1 = s1.get_run(r1["id"])
    assert done_r1["state"] == "done"
    assert done_r1["items"][0]["state"] == "skipped"
    assert done_r1["items"][1]["state"] == "done"

    # 2. stop_on_error
    dir2 = tmp_path / "b2"
    s2 = BatchStore(
        dir2,
        runtime_context={"default_root": str(tmp_path / "ai"), "env_file": str(tmp_path / ".env")},
        seed_defaults=False,
        auto_spawn_worker=False,
    )
    r2 = s2.create_run(
        name="遇错即停测试",
        items=[_make_news_item("ai", publish=False), _make_news_item("dev", publish=False)],
        publish_policy=PublishPolicy(),
        runtime_policy=RuntimePolicy(failure_policy="stop_on_error"),
    )
    drain_batch(dir2, once=True, step_executor=fail_first)
    stopped_r2 = s2.get_run(r2["id"])
    assert stopped_r2["state"] == "failed"
    assert stopped_r2["items"][0]["state"] == "failed"
    assert stopped_r2["items"][1]["state"] == "skipped"


def test_cooldown_can_be_interrupted_quickly_by_pause(tmp_path: Path):
    batch_dir = tmp_path / ".batch"
    store = BatchStore(
        batch_dir,
        runtime_context={"default_root": str(tmp_path / "ai"), "env_file": str(tmp_path / ".env")},
        seed_defaults=False,
        auto_spawn_worker=False,
    )
    run = store.create_run(
        name="冷却中断测试",
        items=[
            BatchItemTemplate(task_type="explainer_publish", episode_id="ep1", publish_targets=["bilibili"]),
            BatchItemTemplate(task_type="explainer_publish", episode_id="ep2", publish_targets=["bilibili"]),
        ],
        publish_policy=PublishPolicy(bilibili=BilibiliBatchPolicy(publish_mode="public", cooldown_sec=8)),
        runtime_policy=RuntimePolicy(),
    )
    run_id = run["id"]

    def exec_with_pause(_ctx, _run, item, _step_id, _log_fn):
        if item["seq"] == 1:
            # Schedule pause 0.3s after item 1 completes (during 8s cooldown before item 2)
            threading.Timer(0.3, lambda: store.pause_run(run_id)).start()
        return {"detail": "ok", "outputs": {"published": {"bilibili": {"bvid": f"BV1c0000000{item['seq']}"}}}}

    t0 = time.monotonic()
    drain_batch(batch_dir, once=True, step_executor=exec_with_pause)
    elapsed = time.monotonic() - t0
    assert elapsed < 3.0  # Did not wait the full 8s cooldown!
    st = store.get_run(run_id)
    assert st["state"] == "paused"
    assert st["items"][0]["state"] == "done"
    assert st["items"][1]["state"] == "paused"


def test_preflight_blocks_missing_credentials_and_passes_when_ready(tmp_path: Path):
    ep_dir = tmp_path / "episodes"
    ep_out = tmp_path / "explainer_out"
    ep_dir.mkdir()
    ep_out.mkdir()
    items = [_make_news_item("ai", publish=True)]
    policy = PublishPolicy(bilibili=BilibiliBatchPolicy(publish_mode="public"))

    with (
        patch.object(explainer_planner, "llm_status", return_value={"ready": False}),
        patch.object(batch_publishers, "resolve_biliup_bin", return_value=None),
    ):
        pf_bad = run_batch_preflight(
            items,
            policy,
            channel_roots={"ai": tmp_path / "ai"},
            explainer_episodes_dir=ep_dir,
            explainer_output_dir=ep_out,
        )
        assert pf_bad["ok"] is False
        codes = {b["code"] for b in pf_bad["blockers"]}
        assert "llm_not_ready" in codes
        assert "bilibili_not_ready" in codes

    cookies = tmp_path / "cookies.json"
    cookies.write_text("{}", encoding="utf-8")
    fake_bin = tmp_path / "biliup"
    fake_bin.write_text("#!/bin/sh\n", encoding="utf-8")
    with (
        patch.object(explainer_planner, "llm_status", return_value={"ready": True, "provider": "openai", "model": "gpt-4.1-mini"}),
        patch.object(batch_publishers, "resolve_biliup_bin", return_value=fake_bin),
        patch.object(batch_publishers, "resolve_cookies_path", return_value=cookies),
    ):
        pf_ok = run_batch_preflight(
            items,
            policy,
            channel_roots={"ai": tmp_path / "ai"},
            explainer_episodes_dir=ep_dir,
            explainer_output_dir=ep_out,
        )
        assert pf_ok["ok"] is True
        assert pf_ok["public_publish_count"] == 1
        assert pf_ok["resolved_items"][0]["bilibili_mode"] == "public"


def test_batch_fastapi_endpoints_end_to_end(tmp_path: Path):
    app = create_app(
        tmp_path / "ai",
        env_file=tmp_path / ".env",
        explainer_episodes_dir=tmp_path / "episodes",
        explainer_output_dir=tmp_path / "explainer_out",
        batch_dir=tmp_path / ".batch",
        auto_spawn_batch_worker=False,
    )
    client = TestClient(app)
    headers = {"X-Editor": "studio"}

    # Meta endpoint
    meta_resp = client.get("/api/batch/meta")
    assert meta_resp.status_code == 200
    meta = meta_resp.json()
    assert meta["platforms"]["bilibili"]["primary"] is True
    assert len(meta["task_types"]) == 8

    # Mutating without X-Editor header must be rejected with 403
    plan_body = BatchPlanCreate(
        name="API 测试方案",
        description="端到端验证",
        pinned=True,
        items=[BatchItemTemplate(task_type="leaderboard_fetch", label="抓榜单")],
    ).model_dump()
    assert client.post("/api/batch/plans", json=plan_body).status_code == 403

    # Create, update, duplicate plan
    created_resp = client.post("/api/batch/plans", json=plan_body, headers=headers)
    assert created_resp.status_code == 201
    plan_id = created_resp.json()["plan"]["id"]

    upd_resp = client.put(
        f"/api/batch/plans/{plan_id}",
        json={"name": "API 测试方案（已更新）"},
        headers=headers,
    )
    assert upd_resp.status_code == 200
    assert upd_resp.json()["plan"]["name"] == "API 测试方案（已更新）"

    dup_resp = client.post(f"/api/batch/plans/{plan_id}/duplicate", headers=headers)
    assert dup_resp.status_code == 201
    dup_id = dup_resp.json()["plan"]["id"]
    assert dup_id != plan_id

    # Preflight & one-click run creation (leaderboard_fetch needs no LLM/Bilibili creds)
    pf_resp = client.post("/api/batch/preflight", json={"plan_id": plan_id}, headers=headers)
    assert pf_resp.status_code == 200
    assert pf_resp.json()["ok"] is True

    run_resp = client.post("/api/batch/runs", json={"plan_id": plan_id}, headers=headers)
    assert run_resp.status_code == 201
    run_id = run_resp.json()["run"]["id"]
    assert run_resp.json()["run"]["state"] == "queued"

    # Pause -> Resume -> Cancel lifecycle via API
    p_resp = client.post(f"/api/batch/runs/{run_id}/pause", headers=headers)
    assert p_resp.status_code == 200
    assert p_resp.json()["run"]["state"] == "paused"

    r_resp = client.post(f"/api/batch/runs/{run_id}/resume", headers=headers)
    assert r_resp.status_code == 200
    assert r_resp.json()["run"]["state"] == "queued"

    c_resp = client.post(f"/api/batch/runs/{run_id}/cancel", headers=headers)
    assert c_resp.status_code == 200
    assert c_resp.json()["run"]["state"] == "cancelled"

    # Logs & retry-failed
    logs_resp = client.get(f"/api/batch/runs/{run_id}/logs")
    assert logs_resp.status_code == 200

    retry_resp = client.post(f"/api/batch/runs/{run_id}/retry-failed", json={}, headers=headers)
    assert retry_resp.status_code == 200
    assert retry_resp.json()["run"]["state"] == "queued"

    # Delete duplicate plan
    del_resp = client.delete(f"/api/batch/plans/{dup_id}", headers=headers)
    assert del_resp.status_code == 200


def test_batch_resolve_news_folder_titles_and_publish_steps(tmp_path: Path):
    """Regression test: titles_zh and publish_bilibili resolve edition folders cleanly without ImportError."""
    from batch_runner import BatchExecutionContext, _resolve_news_folder, execute_step
    from editorial import save_json
    from local_editor import folder_for, resolve_edition_folder

    ch_root = tmp_path / "hardtech"
    eid = "2026-12-18_bc57da3f41c5"
    folder = ch_root / "2026-12-18" / "bc57da3f41c5"
    save_json(
        folder / "brief.json",
        {
            "date": "2026-12-18",
            "channel": "hardtech",
            "digest_url": "https://example.org/hardtech/",
            "stories": [
                {
                    "id": "news-001",
                    "topic": "国产光刻机关键进展",
                    "source": "科技日报",
                    "url": "https://example.org/story1",
                    "facts": ["完成关键模块验证"],
                }
            ],
        },
    )
    save_json(
        folder / "script.json",
        {
            "stories": [
                {
                    "id": "news-001",
                    "headline": "国产光刻机关键进展",
                    "deck": "摘要",
                    "highlights": ["关键验证"],
                    "narration": ["国产光刻机完成关键模块验证。"],
                }
            ]
        },
    )
    save_json(
        folder / ".editor" / "titles.json",
        {
            "titles": [{"style": "主推", "title": "硬核科技速递：国产光刻机关键模块验证"}],
            "selected": "硬核科技速递：国产光刻机关键模块验证",
            "description_long": "本期硬核科技精选。",
            "description_short": "本期硬核科技精选。",
            "tags": ["硬核科技"],
        },
    )

    assert resolve_edition_folder(ch_root, eid) == folder.resolve()
    assert folder_for(ch_root, eid) == folder.resolve()

    ctx = BatchExecutionContext(
        {
            "default_root": str(tmp_path / "ai"),
            "channel_roots": {"hardtech": str(ch_root)},
            "env_file": str(tmp_path / ".env"),
        }
    )
    item = {
        "id": "it_1",
        "seq": 1,
        "task_type": "news_produce",
        "label": "硬核科技 · 今日出片并发布 B 站",
        "resolved_day": "2026-12-18",
        "config": {"channel": "hardtech", "publish_targets": ["bilibili"]},
        "outputs": {"edition_id": eid, "channel": "hardtech"},
    }
    run = {
        "id": "run_test",
        "publish_policy": PublishPolicy().model_dump(),
        "items": [item],
    }

    r_root, r_eid, r_folder = _resolve_news_folder(ctx, "hardtech", item)
    assert r_root == ch_root.resolve()
    assert r_eid == eid
    assert r_folder == folder.resolve()

    logs: list[str] = []
    titles_res = execute_step(ctx, run, item, "titles_zh", logs.append)
    assert titles_res["outputs"]["edition_id"] == eid
    assert "光刻机" in titles_res["outputs"]["title_zh"]

    # publish_bilibili step invokes batch publisher with resolved folder
    fake_receipt = {"bvid": "BV1xx411c7mD", "url": "https://www.bilibili.com/video/BV1xx411c7mD"}
    with patch("batch_runner.publish_news_to_bilibili_batch", return_value=fake_receipt) as mock_pub:
        pub_res = execute_step(ctx, run, item, "publish_bilibili", logs.append)
    assert pub_res["outputs"]["published"]["bilibili"]["bvid"] == "BV1xx411c7mD"
    assert mock_pub.call_args[0][0] == folder.resolve()


def test_batch_live_progress_observer_streams_to_store_and_logs(tmp_path: Path):
    """Pipeline job_progress events stream into live step details and run logs."""
    import job_progress
    from batch_runner import BatchExecutionContext, run_single_item
    from pipeline_tasks import delivery_stage

    store = BatchStore(tmp_path / ".batch", seed_defaults=False, auto_spawn_worker=False)
    run = store.create_run(
        name="进度流测试",
        items=[_make_news_item("hardtech", publish=False)],
        publish_policy=PublishPolicy(),
        runtime_policy=RuntimePolicy(),
    )
    claimed_run = store.claim_next_run()
    assert claimed_run is not None
    item = store.claim_next_item(run["id"])
    assert item is not None

    seen_running_details: list[str] = []

    def fake_executor(_ctx, _run, _item, step_id, _log_fn):
        if step_id == "prepare_and_render":
            job_progress.report("collect", done=10, total=10)
            with delivery_stage("bilibili"):
                job_progress.report("voice", done=3, total=10)
                job_progress.report("render", done=1, total=5, note="Remotion 渲染演播室镜头 2/5")
                snap = store.get_run(run["id"])
                seen_running_details.append(snap["items"][0]["steps"][0]["detail"])
            return {"detail": "期号 2026-12-18_abcdef123456 · 1 平台成片", "outputs": {}}
        return {"detail": "ok", "outputs": {}}

    ctx = BatchExecutionContext({"default_root": str(tmp_path / "ai")})
    run_single_item(store, ctx, claimed_run, item, step_executor=fake_executor)

    assert any("Remotion 渲染演播室镜头 2/5" in d for d in seen_running_details)
    logs = store.read_logs(run["id"])
    assert "采集日报信源 10/10" in logs
    assert "[B站] 合成口播配音 3/10" in logs
    assert "[B站] Remotion 渲染演播室镜头 2/5" in logs


def test_batch_delete_run_and_clear_finished_api_and_store(tmp_path: Path):
    """Deleting batch runs removes SQLite records + log files, refreshes plan last_run, and guards live runs."""
    app = create_app(
        tmp_path / "ai",
        env_file=tmp_path / ".env",
        explainer_episodes_dir=tmp_path / "episodes",
        explainer_output_dir=tmp_path / "explainer_out",
        batch_dir=tmp_path / ".batch",
        auto_spawn_batch_worker=False,
    )
    client = TestClient(app)
    headers = {"X-Editor": "studio"}

    plan_body = BatchPlanCreate(
        name="删除测试方案",
        items=[BatchItemTemplate(task_type="leaderboard_fetch", label="抓榜单")],
    ).model_dump()
    plan_id = client.post("/api/batch/plans", json=plan_body, headers=headers).json()["plan"]["id"]

    # Create r1 (cancelled) and r2 (cancelled), verify deleting latest refreshes plan last_run_id -> r1
    r1 = client.post("/api/batch/runs", json={"plan_id": plan_id}, headers=headers).json()["run"]["id"]
    assert client.post(f"/api/batch/runs/{r1}/cancel", headers=headers).status_code == 200
    r2 = client.post("/api/batch/runs", json={"plan_id": plan_id}, headers=headers).json()["run"]["id"]
    assert client.post(f"/api/batch/runs/{r2}/cancel", headers=headers).status_code == 200

    # Create dummy per-run log files to verify cleanup on delete
    logs_dir = tmp_path / ".batch" / "runs"
    (logs_dir / f"{r1}.log").write_text("log r1\n", encoding="utf-8")
    (logs_dir / f"{r2}.log").write_text("log r2\n", encoding="utf-8")

    # Deleting without X-Editor header must be rejected
    assert client.delete(f"/api/batch/runs/{r2}").status_code == 403
    assert client.delete("/api/batch/runs").status_code == 403

    # Deleting missing run returns 404
    assert client.delete("/api/batch/runs/run_missing", headers=headers).status_code == 404

    # Deleting latest terminal run (r2) removes its log file and falls plan last_run_id back to r1
    del_r2 = client.delete(f"/api/batch/runs/{r2}", headers=headers)
    assert del_r2.status_code == 200
    body2 = del_r2.json()
    assert body2["deleted"] == r2
    assert [r["id"] for r in body2["runs"]] == [r1]
    assert not (logs_dir / f"{r2}.log").exists()
    assert client.get(f"/api/batch/runs/{r2}").status_code == 404
    plan_after_r2 = next(p for p in body2["plans"] if p["id"] == plan_id)
    assert plan_after_r2["last_run_id"] == r1

    # Now add a live (queued) run r3
    r3 = client.post("/api/batch/runs", json={"plan_id": plan_id}, headers=headers).json()["run"]["id"]
    (logs_dir / f"{r3}.log").write_text("log r3\n", encoding="utf-8")

    # Deleting a live (queued) run must be rejected with 409
    live_del = client.delete(f"/api/batch/runs/{r3}", headers=headers)
    assert live_del.status_code == 409
    assert (logs_dir / f"{r3}.log").is_file()

    # Clear finished runs removes r1 (cancelled) while preserving r3 (queued)
    clr = client.delete("/api/batch/runs", headers=headers)
    assert clr.status_code == 200
    clr_body = clr.json()
    assert clr_body["deleted_ids"] == [r1]
    assert clr_body["deleted_count"] == 1
    assert [r["id"] for r in clr_body["runs"]] == [r3]
    assert not (logs_dir / f"{r1}.log").exists()
    assert (logs_dir / f"{r3}.log").is_file()

    # Cancel r3 and delete it -> plan's last_run_id should clear to None
    assert client.post(f"/api/batch/runs/{r3}/cancel", headers=headers).status_code == 200
    del_r3 = client.delete(f"/api/batch/runs/{r3}", headers=headers)
    assert del_r3.status_code == 200
    assert del_r3.json()["runs"] == []
    updated_plan = next(p for p in del_r3.json()["plans"] if p["id"] == plan_id)
    assert updated_plan["last_run_id"] is None
    assert updated_plan["last_run_state"] is None
    assert updated_plan["last_run_at"] is None
    assert not (logs_dir / f"{r3}.log").exists()
