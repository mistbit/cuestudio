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
