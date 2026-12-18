"""FastAPI router for CueStudio Batch Studio (plans, preflight, serial runs, pause/resume/retry)."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException

from batch_models import (
    TASK_TYPE_LABELS,
    BatchItemTemplate,
    BatchPlanCreate,
    BatchPlanUpdate,
    BatchPreflightRequest,
    BatchRetryRequest,
    BatchRunCreateRequest,
    PublishPolicy,
    RuntimePolicy,
    builtin_plan_templates,
)
from batch_publishers import PUBLISHER_ADAPTERS, run_batch_preflight
from batch_store import BatchStore
from bilibili_publish import BILIBILI_PARTITIONS, bilibili_status
from channels import all_channels
from explainer.schema import load_script
from explainer.series import load_series_catalog
from explainer.web_api import DEFAULT_EPISODES_DIR, DEFAULT_EXPLAINER_OUTPUT_DIR

TASK_TYPE_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "id": "news_produce",
        "label": TASK_TYPE_LABELS["news_produce"],
        "group": "news",
        "description": "自动采编、写稿、渲染成片并衔接发布到目标平台",
        "supports_publish": True,
    },
    {
        "id": "news_prepare",
        "label": TASK_TYPE_LABELS["news_prepare"],
        "group": "news",
        "description": "仅采编取证与写稿，留待人工审阅后再出片",
        "supports_publish": False,
    },
    {
        "id": "news_publish",
        "label": TASK_TYPE_LABELS["news_publish"],
        "group": "news",
        "description": "对已有期号或最新期号批量补发，无需重新渲染",
        "supports_publish": True,
    },
    {
        "id": "leaderboard_produce",
        "label": TASK_TYPE_LABELS["leaderboard_produce"],
        "group": "leaderboard",
        "description": "抓取 6 源 10 榜快照、生成数据动画并自动发布",
        "supports_publish": True,
    },
    {
        "id": "leaderboard_fetch",
        "label": TASK_TYPE_LABELS["leaderboard_fetch"],
        "group": "leaderboard",
        "description": "仅抓取并归档本周大模型榜单快照",
        "supports_publish": False,
    },
    {
        "id": "explainer_generate",
        "label": TASK_TYPE_LABELS["explainer_generate"],
        "group": "explainer",
        "description": "支持主题提示词或 GitHub 仓库链接，一站式编剧、渲染与投稿 B 站",
        "supports_publish": True,
    },
    {
        "id": "explainer_build",
        "label": TASK_TYPE_LABELS["explainer_build"],
        "group": "explainer",
        "description": "对已有科普剧集批量语音对齐、Remotion 增量渲染并可选投稿 B 站",
        "supports_publish": True,
    },
    {
        "id": "explainer_publish",
        "label": TASK_TYPE_LABELS["explainer_publish"],
        "group": "explainer",
        "description": "将已渲染完成的科普剧集直接批量投稿 B 站",
        "supports_publish": True,
    },
)


def build_batch_router(
    *,
    batch_dir: Path,
    default_root: Path,
    all_channel_roots_fn: Callable[[], dict[str, Path]],
    env_file_fn: Callable[[], Path],
    reload_env_fn: Callable[[], None],
    explainer_episodes_dir: Path | None = None,
    explainer_output_dir: Path | None = None,
    auto_spawn_worker: bool = True,
    seed_defaults: bool = True,
) -> tuple[APIRouter, BatchStore]:
    """Build the `/api/batch/*` router and return `(router, store)`."""
    ep_dir = (explainer_episodes_dir or DEFAULT_EPISODES_DIR).resolve()
    exp_out_dir = (explainer_output_dir or DEFAULT_EXPLAINER_OUTPUT_DIR).resolve()
    export_root = (batch_dir / "exports").resolve()

    def _build_runtime_context() -> dict[str, Any]:
        return {
            "default_root": str(default_root.resolve()),
            "channel_roots": {cid: str(p.resolve()) for cid, p in all_channel_roots_fn().items()},
            "env_file": str(env_file_fn().resolve()),
            "explainer_episodes_dir": str(ep_dir),
            "explainer_output_dir": str(exp_out_dir),
            "export_root": str(export_root),
        }

    store = BatchStore(
        batch_dir,
        runtime_context=_build_runtime_context(),
        seed_defaults=seed_defaults,
        auto_spawn_worker=auto_spawn_worker,
    )
    if auto_spawn_worker:
        store.recover_if_needed()

    router = APIRouter()

    def _channel_labels() -> dict[str, str]:
        return {cid: ch.label_zh for cid, ch in all_channels().items()}

    def _scan_explainer_episodes() -> list[dict[str, Any]]:
        if not ep_dir.is_dir():
            return []
        from explainer.bilibili import load_publish_history

        items: list[dict[str, Any]] = []
        for path in sorted(ep_dir.glob("*.json")):
            try:
                script = load_script(path)
                ep_out = exp_out_dir / script.episode_id
                has_video = (ep_out / f"{script.episode_id}.mp4").is_file()
                hist = load_publish_history(ep_out) if ep_out.is_dir() else []
                items.append(
                    {
                        "episode_id": script.episode_id,
                        "episode_number": script.episode_number,
                        "series_title": script.series_title,
                        "title": script.title,
                        "has_video": has_video,
                        "published_bilibili": bool(hist),
                        "latest_bvid": hist[0].get("bvid") if hist else None,
                    }
                )
            except Exception:
                continue
        return items

    def _resolve_plan_payload(
        body: BatchPreflightRequest | BatchRunCreateRequest,
    ) -> tuple[str | None, str, list[BatchItemTemplate], PublishPolicy, RuntimePolicy]:
        if body.plan_id:
            try:
                plan = store.get_plan(body.plan_id)
            except KeyError as exc:
                raise HTTPException(404, f"找不到批量方案 '{body.plan_id}'") from exc
            items_raw = (
                [i.model_dump() for i in body.items]
                if body.items is not None
                else (plan.get("items") or [])
            )
            items = [BatchItemTemplate.model_validate(i) for i in items_raw]
            pub_policy = (
                body.publish_policy
                if body.publish_policy is not None
                else PublishPolicy.model_validate(plan.get("publish_policy") or {})
            )
            rt_policy = (
                body.runtime_policy
                if body.runtime_policy is not None
                else RuntimePolicy.model_validate(plan.get("runtime_policy") or {})
            )
            name = (body.name or "").strip() or str(plan.get("name") or "批量方案")
            return plan["id"], name, items, pub_policy, rt_policy

        if not body.items:
            raise HTTPException(422, "请指定 plan_id 或至少提供 1 条任务项")
        return (
            None,
            (body.name or "").strip() or "临时批量任务",
            list(body.items),
            body.publish_policy or PublishPolicy(),
            body.runtime_policy or RuntimePolicy(),
        )

    @router.get("/api/batch/meta")
    def batch_meta() -> dict[str, Any]:
        reload_env_fn()
        from local_editor import editions as list_editions

        ch_roots = all_channel_roots_fn()
        channels_out: list[dict[str, Any]] = []
        for cid, ch in all_channels().items():
            ch_root = ch_roots.get(cid)
            eds = list_editions(ch_root) if ch_root and ch_root.is_dir() else []
            latest_eid = f"{eds[0].parent.name}_{eds[0].name}" if eds else None
            channels_out.append(
                {
                    "id": cid,
                    "label": ch.label_zh,
                    "accent": ch.ui_accent or "#007aff",
                    "source_label": ch.source_label_zh,
                    "editions_count": len(eds),
                    "latest_edition": latest_eid,
                }
            )

        bili_st = bilibili_status(default_root, channel="ai")
        yt_ok, yt_msg = PUBLISHER_ADAPTERS["youtube"].check_ready()
        series_list = [s.model_dump() for s in load_series_catalog(ep_dir, exp_out_dir)]

        return {
            "task_types": list(TASK_TYPE_CATALOG),
            "channels": channels_out,
            "explainer_series": series_list,
            "explainer_episodes": _scan_explainer_episodes(),
            "platforms": {
                "bilibili": {
                    "id": "bilibili",
                    "label": "B 站",
                    "primary": True,
                    "ready": bool(bili_st.get("ready")),
                    "biliup_installed": bool((bili_st.get("biliup") or {}).get("installed")),
                    "logged_in": bool((bili_st.get("cookies") or {}).get("exists")),
                    "message": bili_st.get("message") or "",
                    "partitions": list(BILIBILI_PARTITIONS),
                },
                "youtube": {
                    "id": "youtube",
                    "label": "YouTube",
                    "primary": False,
                    "ready": yt_ok,
                    "message": yt_msg,
                },
                "douyin": {
                    "id": "douyin",
                    "label": "抖音交付包",
                    "primary": False,
                    "ready": True,
                    "message": "生成 9:16 竖屏成片并归集文案包",
                },
            },
            "builtin_templates": builtin_plan_templates(),
            "active_counts": store.active_counts(),
        }

    @router.get("/api/batch/plans")
    def list_batch_plans() -> dict[str, Any]:
        return {
            "plans": store.list_plans(),
            "active_counts": store.active_counts(),
        }

    @router.post("/api/batch/plans", status_code=201)
    def create_batch_plan(body: BatchPlanCreate) -> dict[str, Any]:
        plan = store.create_plan(body)
        return {"plan": plan, "plans": store.list_plans()}

    @router.put("/api/batch/plans/{plan_id}")
    def update_batch_plan(plan_id: str, body: BatchPlanUpdate) -> dict[str, Any]:
        try:
            plan = store.update_plan(plan_id, body)
        except KeyError as exc:
            raise HTTPException(404, f"找不到批量方案 '{plan_id}'") from exc
        return {"plan": plan, "plans": store.list_plans()}

    @router.post("/api/batch/plans/{plan_id}/duplicate", status_code=201)
    def duplicate_batch_plan(plan_id: str) -> dict[str, Any]:
        try:
            plan = store.duplicate_plan(plan_id)
        except KeyError as exc:
            raise HTTPException(404, f"找不到批量方案 '{plan_id}'") from exc
        return {"plan": plan, "plans": store.list_plans()}

    @router.delete("/api/batch/plans/{plan_id}")
    def delete_batch_plan(plan_id: str) -> dict[str, Any]:
        try:
            store.delete_plan(plan_id)
        except KeyError as exc:
            raise HTTPException(404, f"找不到批量方案 '{plan_id}'") from exc
        return {"deleted": plan_id, "plans": store.list_plans()}

    @router.post("/api/batch/preflight")
    def batch_preflight(body: BatchPreflightRequest) -> dict[str, Any]:
        reload_env_fn()
        _, _, items, pub_policy, _ = _resolve_plan_payload(body)
        return run_batch_preflight(
            items,
            pub_policy,
            channel_roots=all_channel_roots_fn(),
            explainer_episodes_dir=ep_dir,
            explainer_output_dir=exp_out_dir,
            day_override=body.day_override,
        )

    @router.post("/api/batch/runs", status_code=201)
    def create_batch_run(body: BatchRunCreateRequest) -> dict[str, Any]:
        reload_env_fn()
        plan_id, name, items, pub_policy, rt_policy = _resolve_plan_payload(body)
        preflight = run_batch_preflight(
            items,
            pub_policy,
            channel_roots=all_channel_roots_fn(),
            explainer_episodes_dir=ep_dir,
            explainer_output_dir=exp_out_dir,
            day_override=body.day_override,
        )
        if not preflight["ok"]:
            first_msg = preflight["blockers"][0]["message"]
            raise HTTPException(
                422,
                detail={"message": first_msg, "preflight": preflight},
            )
        # Keep runtime_context fresh (e.g. newly added custom channels)
        store.write_runtime_context(_build_runtime_context())
        try:
            run = store.create_run(
                name=name,
                items=items,
                publish_policy=pub_policy,
                runtime_policy=rt_policy,
                plan_id=plan_id,
                preflight_report=preflight,
                day_override=body.day_override,
                channel_labels=_channel_labels(),
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        store.wake()
        return {"run": run, "preflight": preflight}

    @router.get("/api/batch/runs")
    def list_batch_runs(limit: int = 30) -> dict[str, Any]:
        return {
            "runs": store.list_runs(limit=limit),
            "active_counts": store.active_counts(),
        }

    @router.delete("/api/batch/runs")
    def delete_finished_batch_runs(limit: int = 30) -> dict[str, Any]:
        removed_ids = store.delete_finished_runs()
        return {
            "deleted_ids": removed_ids,
            "deleted_count": len(removed_ids),
            "runs": store.list_runs(limit=limit),
            "plans": store.list_plans(),
            "active_counts": store.active_counts(),
        }

    @router.get("/api/batch/runs/{run_id}")
    def get_batch_run(run_id: str) -> dict[str, Any]:
        try:
            return {"run": store.get_run(run_id)}
        except KeyError as exc:
            raise HTTPException(404, f"找不到批次运行记录 '{run_id}'") from exc

    @router.delete("/api/batch/runs/{run_id}")
    def delete_batch_run(run_id: str, limit: int = 30) -> dict[str, Any]:
        try:
            store.delete_run(run_id)
        except KeyError as exc:
            raise HTTPException(404, f"找不到批次运行记录 '{run_id}'") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return {
            "deleted": run_id,
            "runs": store.list_runs(limit=limit),
            "plans": store.list_plans(),
            "active_counts": store.active_counts(),
        }

    @router.get("/api/batch/runs/{run_id}/logs")
    def get_batch_run_logs(run_id: str, lines: int = 160) -> dict[str, Any]:
        try:
            store.get_run(run_id)
        except KeyError as exc:
            raise HTTPException(404, f"找不到批次运行记录 '{run_id}'") from exc
        return {"logs": store.read_logs(run_id, lines=lines)}

    @router.post("/api/batch/runs/{run_id}/pause")
    def pause_batch_run(run_id: str) -> dict[str, Any]:
        try:
            run = store.pause_run(run_id)
        except KeyError as exc:
            raise HTTPException(404, f"找不到批次运行记录 '{run_id}'") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"run": run}

    @router.post("/api/batch/runs/{run_id}/resume")
    def resume_batch_run(run_id: str) -> dict[str, Any]:
        reload_env_fn()
        store.write_runtime_context(_build_runtime_context())
        try:
            run = store.resume_run(run_id)
        except KeyError as exc:
            raise HTTPException(404, f"找不到批次运行记录 '{run_id}'") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"run": run}

    @router.post("/api/batch/runs/{run_id}/cancel")
    def cancel_batch_run(run_id: str) -> dict[str, Any]:
        try:
            run = store.cancel_run(run_id)
        except KeyError as exc:
            raise HTTPException(404, f"找不到批次运行记录 '{run_id}'") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"run": run}

    @router.post("/api/batch/runs/{run_id}/retry-failed")
    def retry_batch_run_failed(
        run_id: str, body: BatchRetryRequest | None = None
    ) -> dict[str, Any]:
        reload_env_fn()
        store.write_runtime_context(_build_runtime_context())
        try:
            run = store.retry_failed(
                run_id, item_ids=(body.item_ids if body else None)
            )
        except KeyError as exc:
            raise HTTPException(404, f"找不到批次运行记录 '{run_id}'") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"run": run}

    @router.post("/api/batch/runs/{run_id}/items/{item_id}/skip")
    def skip_batch_run_item(run_id: str, item_id: str) -> dict[str, Any]:
        try:
            run = store.skip_item(run_id, item_id)
        except KeyError as exc:
            raise HTTPException(404, "找不到指定的批次或子任务") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"run": run}

    return router, store
