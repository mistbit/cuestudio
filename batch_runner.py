"""Standalone serial batch worker process with step-level pause, resume, and retry."""

from __future__ import annotations

import fcntl
import json
import os
import signal
import sys
import tempfile
import threading
import time
import traceback
from collections.abc import Callable
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from batch_models import BilibiliBatchPolicy, PublishPolicy
from batch_publishers import (
    compute_staggered_schedule,
    export_douyin_bundle_item,
    publish_explainer_to_bilibili_batch,
    publish_news_to_bilibili_batch,
    publish_news_to_youtube_batch,
)
from batch_store import BatchStore
from pipeline_tasks import _sync_env_file, format_error_detail, sanitize_text


class BatchPausedInterrupt(Exception):
    """Internal control signal raised when pause is requested between steps or during cooldown."""


class BatchCancelledInterrupt(Exception):
    """Internal control signal raised when cancellation is detected."""


def _atomic_write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        tmp_file = Path(tmp) / path.name
        tmp_file.write_text(text, encoding="utf-8")
        tmp_file.replace(path)


def _find_episode_file(episodes_dir: Path, episode_id: str) -> Path | None:
    if not episodes_dir.is_dir():
        return None
    for path in sorted(episodes_dir.glob("*.json")):
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if str(raw.get("episode_id") or "") == episode_id:
                return path
        except Exception:
            continue
    return None


class BatchExecutionContext:
    """Resolved workspace paths and runtime helpers for executing batch steps."""

    def __init__(self, raw: dict[str, Any] | None = None) -> None:
        from channels import CHANNELS, DEFAULT_CHANNEL, channel_for_root
        from media_utils import ROOT, resolve_cache_dir

        data = raw or {}
        default_root = Path(data.get("default_root") or (ROOT / "output" / "ai")).resolve()
        self.default_root = default_root
        self.default_ch = channel_for_root(default_root)
        self.channel_roots: dict[str, Path] = {
            cid: Path(p).resolve() for cid, p in (data.get("channel_roots") or {}).items()
        }
        self.channel_roots.setdefault(self.default_ch.id, default_root)
        for cid, ch_obj in CHANNELS.items():
            if cid not in self.channel_roots:
                if default_root.name == self.default_ch.storage_subdir:
                    self.channel_roots[cid] = (default_root.parent / ch_obj.storage_subdir).resolve()
                else:
                    self.channel_roots[cid] = (default_root / ".channels" / cid).resolve()

        self.env_file = Path(data.get("env_file") or (ROOT / ".env")).resolve()
        self.explainer_episodes_dir = Path(
            data.get("explainer_episodes_dir") or (ROOT / "explainer" / "episodes")
        ).resolve()
        self.explainer_output_dir = Path(
            data.get("explainer_output_dir") or (ROOT / "output" / "explainer")
        ).resolve()
        self.export_root = Path(
            data.get("export_root") or (resolve_cache_dir(ROOT) / "batch" / "exports")
        ).resolve()
        self.default_channel = DEFAULT_CHANNEL

    def root_for_channel(self, channel_id: str) -> Path:
        if channel_id in self.channel_roots:
            p = self.channel_roots[channel_id]
        else:
            from channels import get_channel

            ch_obj = get_channel(channel_id)
            if self.default_root.name == self.default_ch.storage_subdir:
                p = (self.default_root.parent / ch_obj.storage_subdir).resolve()
            else:
                p = (self.default_root / ".channels" / ch_obj.id).resolve()
            self.channel_roots[channel_id] = p
        p.mkdir(parents=True, exist_ok=True)
        return p


def _resolve_news_folder(
    ctx: BatchExecutionContext,
    channel: str,
    item: dict[str, Any],
) -> tuple[Path, str, Path]:
    """Resolve (ch_root, eid, edition_folder) from outputs or item config."""
    from local_editor import editions as list_editions
    from local_editor import resolve_edition_folder

    ch_root = ctx.root_for_channel(channel)
    outputs = item.get("outputs") or {}
    eid = str(outputs.get("edition_id") or "").strip()
    if eid:
        try:
            return ch_root, eid, resolve_edition_folder(ch_root, eid)
        except FileNotFoundError as exc:
            raise ValueError(f"期号 '{eid}' 不存在或素材尚未就绪：{exc}") from exc

    cfg = item.get("config") or {}
    ref = str(cfg.get("edition_ref") or "latest").strip()
    if ref and ref != "latest":
        try:
            return ch_root, ref, resolve_edition_folder(ch_root, ref)
        except FileNotFoundError as exc:
            raise ValueError(f"期号 '{ref}' 不存在或素材尚未就绪：{exc}") from exc

    found = list_editions(ch_root)
    if not found:
        raise ValueError(f"频道 '{channel}' 暂无可用期号")
    latest_folder = found[0]
    latest_eid = f"{latest_folder.parent.name}_{latest_folder.name}"
    return ch_root, latest_eid, latest_folder


_STAGE_LABELS_ZH: dict[str, str] = {
    "collect": "采集日报信源",
    "evidence": "抓取原文证据截图",
    "write": "撰写口播稿",
    "voice": "合成口播配音",
    "render": "合成画面与字幕",
    "verify": "校验成片质量",
    "titles": "生成发布标题与简介",
    "check": "校验凭据与素材",
    "upload": "上传视频并提交",
    "finalize": "处理附加素材与记录",
}

_TARGET_LABELS_ZH: dict[str, str] = {
    "bilibili": "B站",
    "youtube": "YouTube",
    "douyin": "抖音",
}


def _format_job_progress_text(
    stage_name: str,
    state: str,
    values: dict[str, Any] | None,
) -> str | None:
    """Format a job_progress event into a concise, human-readable Chinese status line."""
    vals = values or {}
    phase = str(vals.get("phase") or "").strip()
    note = str(vals.get("note") or "").strip()
    try:
        done = int(vals.get("done") or 0)
    except (TypeError, ValueError):
        done = 0
    try:
        total = int(vals.get("total") or 0)
    except (TypeError, ValueError):
        total = 0

    # Skip bare stage-done notifications that carry no progress info
    if state == "done" and not note and total <= 0:
        return None

    prefix = ""
    effective_stage = stage_name
    if phase:
        target_label = _TARGET_LABELS_ZH.get(stage_name, stage_name)
        prefix = f"[{target_label}] "
        effective_stage = phase

    stage_label = _STAGE_LABELS_ZH.get(effective_stage, effective_stage)
    if note:
        # Avoid repeating `done/total` if the note already includes a counter or percentage
        if total > 0 and "/" not in note and "%" not in note:
            return f"{prefix}{note} {done}/{total}"
        if effective_stage in ("upload", "check", "finalize") and stage_label not in note:
            return f"{prefix}{stage_label} · {note}"
        return f"{prefix}{note}"
    if total > 0:
        return f"{prefix}{stage_label} {done}/{total}"
    if state == "running":
        return f"{prefix}{stage_label}"
    return None


@contextmanager
def _observe_batch_progress(
    store: BatchStore,
    run_id: str,
    item_id: str,
    step_id: str,
    seq: int,
    item_label: str,
    log_fn: Callable[[str], None],
):
    """Bridge pipeline job_progress events into BatchStore live step details and run logs."""
    import job_progress

    prev_observer = job_progress.observer
    state_box: dict[str, Any] = {
        "last_text": "",
        "last_stage_key": "",
        "last_note": "",
        "last_db_ts": 0.0,
        "last_log_ts": 0.0,
    }

    def _observer(stage_name: str, state: str, values: dict[str, Any]) -> None:
        text = _format_job_progress_text(stage_name, state, values)
        if not text or text == state_box["last_text"]:
            return
        now = time.monotonic()
        vals = values or {}
        phase = str(vals.get("phase") or "")
        note = str(vals.get("note") or "").strip()
        try:
            done = int(vals.get("done") or 0)
            total = int(vals.get("total") or 0)
        except (TypeError, ValueError):
            done, total = 0, 0

        stage_key = f"{stage_name}:{phase}"
        is_stage_change = stage_key != state_box["last_stage_key"]
        is_note_change = bool(note) and note != state_box["last_note"]
        is_complete_tick = total > 0 and done >= total

        should_update_db = (
            is_stage_change
            or is_note_change
            or is_complete_tick
            or (now - state_box["last_db_ts"]) >= 1.0
        )
        should_log = (
            is_stage_change
            or is_note_change
            or is_complete_tick
            or (now - state_box["last_log_ts"]) >= 3.0
        )

        if should_update_db or should_log:
            state_box["last_text"] = text
            state_box["last_stage_key"] = stage_key
            if note:
                state_box["last_note"] = note

        if should_update_db:
            state_box["last_db_ts"] = now
            try:
                store.update_step(
                    run_id,
                    item_id,
                    step_id,
                    "running",
                    detail=text,
                    status_note=f"#{seq} {item_label} · {text}",
                )
            except Exception:
                pass

        if should_log:
            state_box["last_log_ts"] = now
            try:
                log_fn(text)
            except Exception:
                pass

    job_progress.observer = _observer
    try:
        yield
    finally:
        job_progress.observer = prev_observer


def _find_existing_day_edition(ch_root: Path, day_str: str) -> tuple[str, Path] | None:
    day_dir = ch_root / day_str
    if not day_dir.is_dir():
        return None
    candidates: list[Path] = []
    for brief_path in day_dir.glob("*/brief.json"):
        folder = brief_path.parent
        if (folder / "script.json").is_file() or (folder / "script.en.json").is_file():
            candidates.append(folder)
    if not candidates:
        return None
    candidates.sort(key=lambda p: (p / "brief.json").stat().st_mtime_ns, reverse=True)
    best = candidates[0]
    return f"{best.parent.name}_{best.name}", best


def _compute_item_stagger_dtime(
    run: dict[str, Any],
    item: dict[str, Any],
    bili_policy: BilibiliBatchPolicy,
) -> int | None:
    cfg = item.get("config") or {}
    overrides = cfg.get("bilibili_overrides") or {}
    eff_mode = overrides.get("publish_mode") or bili_policy.publish_mode
    if eff_mode != "scheduled":
        return None
    if overrides.get("dtime"):
        return None  # merge_bilibili_request will parse explicit override
    outputs = item.get("outputs") or {}
    if outputs.get("scheduled_dtime"):
        return int(outputs["scheduled_dtime"])

    scheduled_ids: list[str] = []
    for sibling in run.get("items") or []:
        s_cfg = sibling.get("config") or {}
        if not s_cfg.get("enabled", True):
            continue
        if "bilibili" not in (s_cfg.get("publish_targets") or []):
            continue
        s_ov = s_cfg.get("bilibili_overrides") or {}
        s_mode = s_ov.get("publish_mode") or bili_policy.publish_mode
        if s_mode == "scheduled" and not s_ov.get("dtime"):
            scheduled_ids.append(sibling["id"])

    if item["id"] not in scheduled_ids:
        return None
    idx = scheduled_ids.index(item["id"])
    slots = compute_staggered_schedule(bili_policy, len(scheduled_ids))
    return int(slots[idx]["dtime"])


def execute_step(
    ctx: BatchExecutionContext,
    run: dict[str, Any],
    item: dict[str, Any],
    step_id: str,
    log_fn: Callable[[str], None],
) -> dict[str, Any]:
    """Execute one concrete step of a batch item and return outputs_patch."""
    cfg = item.get("config") or {}
    task_type = item["task_type"]
    publish_policy = PublishPolicy.model_validate(run.get("publish_policy") or {})
    day_str = item.get("resolved_day") or date.today().isoformat()
    channel = cfg.get("channel") or ("leaderboards" if task_type.startswith("leaderboard_") else "ai")

    if step_id == "fetch_leaderboards":
        from leaderboards import (
            compute_snapshot_diff,
            fetch_weekly_snapshot,
            load_latest_snapshot,
            save_weekly_snapshot,
        )

        store_dir = ctx.root_for_channel("leaderboards")
        log_fn("开始抓取 6 源 10 榜大模型周度快照...")
        snap = fetch_weekly_snapshot()
        if snap.summary.get("ok_count", 0) == 0 and snap.summary.get("failed_count", 0) > 0:
            raise RuntimeError("所有大模型榜单数据源均抓取失败，请检查网络或代理设置")
        prev = load_latest_snapshot(store_dir, before_week=snap.week)
        compute_snapshot_diff(snap, prev)
        save_weekly_snapshot(snap, store_dir)
        ok_n = snap.summary.get("ok_count", 0)
        fail_n = snap.summary.get("failed_count", 0)
        log_fn(f"榜单快照归档完成：{snap.week}（成功 {ok_n} 榜，失败 {fail_n} 榜）")
        return {
            "detail": f"{snap.week} · 成功 {ok_n} 榜",
            "outputs": {"week": snap.week, "ok_count": ok_n, "failed_count": fail_n},
        }

    if step_id == "prepare":
        from curated_news import run_channel_edition
        from hexnews import run_edition
        from sources_config import effective_channel_profile

        ch_root = ctx.root_for_channel(channel)
        lang = cfg.get("lang") or "zh"
        langs = ("zh", "en") if lang == "both" else (lang,)
        log_fn(f"开始备稿：{channel}（{day_str} · {lang}）...")
        eff_ch = effective_channel_profile(channel)
        if channel == "leaderboards":
            from leaderboard_edition import ensure_and_prepare_leaderboard_edition

            folder = ensure_and_prepare_leaderboard_edition(
                day=date.fromisoformat(day_str), output_dir=ch_root
            )
        elif eff_ch.source_kind == "hex2077":
            folder = run_edition(
                SimpleNamespace(
                    date=date.fromisoformat(day_str),
                    output_dir=ch_root,
                    html=None,
                    topics_only=False,
                ),
                languages=langs,
            )
        else:
            folder = run_channel_edition(
                channel,
                day=date.fromisoformat(day_str),
                output_dir=ch_root,
                languages=langs,
            )
        eid = f"{folder.parent.name}_{folder.name}"
        log_fn(f"备稿完成：期号 {eid}")
        return {
            "detail": f"期号 {eid}",
            "outputs": {"edition_id": eid, "channel": channel, "day": day_str},
        }

    if step_id == "prepare_and_render":
        from curated_news import run_channel_edition
        from editorial import Brief
        from hexnews import run_edition
        from local_editor import script_path_for, snapshot_copy
        from pipeline_tasks import render_deliveries
        from program_audio import load_program
        from sources_config import effective_channel_profile
        from video_targets import TARGETS, daily_targets

        ch_root = ctx.root_for_channel(channel)
        req_targets = list(cfg.get("targets") or ["bilibili"])
        # Ensure render targets include every requested publish target
        for pt in cfg.get("publish_targets") or []:
            if pt in TARGETS and pt not in req_targets:
                req_targets.append(pt)
        resolved_targets = daily_targets({"targets": req_targets})

        existing = (
            _find_existing_day_edition(ch_root, day_str)
            if cfg.get("reuse_existing_edition", True)
            else None
        )
        versions: dict[str, str] = {}
        if existing is not None:
            eid, folder = existing
            log_fn(f"复用当日已有期号 {eid}（保留审阅台已保存编辑）")
            brief = Brief.model_validate_json((folder / "brief.json").read_bytes())
            for lang in dict.fromkeys(TARGETS[k].lang for k in resolved_targets):
                if script_path_for(folder, lang).is_file():
                    versions[lang] = snapshot_copy(folder, brief, lang)
        else:
            log_fn(f"采编与准备素材：{channel}（{day_str}）...")
            eff_ch = effective_channel_profile(channel)
            if channel == "leaderboards":
                from leaderboard_edition import ensure_and_prepare_leaderboard_edition

                folder = ensure_and_prepare_leaderboard_edition(
                    day=date.fromisoformat(day_str), output_dir=ch_root
                )
            elif eff_ch.source_kind == "hex2077":
                folder = run_edition(
                    SimpleNamespace(
                        date=date.fromisoformat(day_str),
                        output_dir=ch_root,
                        html=None,
                        topics_only=False,
                    ),
                    languages=(),
                )
            else:
                folder = run_channel_edition(
                    channel,
                    day=date.fromisoformat(day_str),
                    output_dir=ch_root,
                    languages=(),
                )
            eid = f"{folder.parent.name}_{folder.name}"

        log_fn(f"开始配音与成片渲染（目标：{', '.join(resolved_targets)}）...")
        program = load_program(ch_root, channel=channel)
        render_res = render_deliveries(
            folder,
            resolved_targets,
            program,
            versions=versions or None,
            channel=channel,
            generate_titles=False,
        )
        log_fn(f"成片渲染完成：期号 {eid}")
        return {
            "detail": f"期号 {eid} · {len(render_res.get('deliveries') or {})} 平台成片",
            "outputs": {
                "edition_id": eid,
                "channel": channel,
                "day": day_str,
                "deliveries": render_res.get("deliveries") or {},
            },
        }

    if step_id in ("titles_zh", "titles_en"):
        from editorial import Brief
        from local_editor import (
            apply_plan,
            ensure_publish_titles,
            load_copy,
            load_plan,
            script_path_for,
        )

        target_lang = "en" if step_id == "titles_en" else "zh"
        ch_root, eid, folder = _resolve_news_folder(ctx, channel, item)
        if not script_path_for(folder, target_lang).is_file():
            raise ValueError(f"期号 {eid} 缺少 {target_lang} 口播稿，无法生成发布文案")
        brief = Brief.model_validate_json((folder / "brief.json").read_bytes())
        script, _ = load_copy(folder, lang=target_lang)
        plan = load_plan(folder, [s.id for s in brief.stories], lang=target_lang)
        active_brief, active_script = apply_plan(brief, script, plan, drop_excluded=True)
        log_fn(f"检查/生成{'英文' if target_lang == 'en' else '中文'}发布标题与简介（{eid}）...")
        pack = ensure_publish_titles(
            folder,
            active_brief,
            active_script,
            lang=target_lang,
            refresh=bool(cfg.get("refresh_titles")),
            best_effort=(target_lang == "zh"),
            report_progress=True,
        )
        chosen = ""
        if isinstance(pack, dict):
            chosen = str(
                pack.get("selected")
                or ((pack.get("titles") or [{}])[0].get("title") if pack.get("titles") else "")
                or ""
            ).strip()
        return {
            "detail": chosen[:40] if chosen else "发布文案就绪",
            "outputs": {"edition_id": eid, "channel": channel, f"title_{target_lang}": chosen},
        }

    if step_id == "publish_bilibili":
        bili_policy = publish_policy.bilibili
        dtime_override = _compute_item_stagger_dtime(run, item, bili_policy)
        overrides = cfg.get("bilibili_overrides") or {}

        if task_type.startswith("explainer_"):
            episode_id = str(
                (item.get("outputs") or {}).get("episode_id") or cfg.get("episode_id") or ""
            ).strip()
            if not episode_id:
                raise ValueError("缺少科普剧集 ID，无法投稿 B 站")
            script_path = _find_episode_file(ctx.explainer_episodes_dir, episode_id)
            if script_path is None:
                raise ValueError(f"找不到科普剧集脚本：{episode_id}")
            ep_out = ctx.explainer_output_dir / episode_id
            receipt = publish_explainer_to_bilibili_batch(
                script_path,
                ep_out,
                ctx.explainer_output_dir,
                policy=bili_policy,
                overrides=overrides,
                dtime_override=dtime_override,
                log_fn=log_fn,
            )
            bvid = receipt.get("bvid") or ""
            detail = f"{'已跳过重复' if receipt.get('skipped_duplicate') else '投稿成功'} {bvid}".strip()
            out_patch: dict[str, Any] = {"published": {"bilibili": receipt}}
            if dtime_override is not None:
                out_patch["scheduled_dtime"] = dtime_override
            return {"detail": detail, "outputs": out_patch}

        ch_root, eid, folder = _resolve_news_folder(ctx, channel, item)
        receipt = publish_news_to_bilibili_batch(
            folder,
            ch_root,
            channel=channel,
            policy=bili_policy,
            overrides=overrides,
            dtime_override=dtime_override,
            log_fn=log_fn,
        )
        bvid = receipt.get("bvid") or ""
        detail = f"{'已跳过重复' if receipt.get('skipped_duplicate') else '投稿成功'} {bvid}".strip()
        out_patch = {"edition_id": eid, "channel": channel, "published": {"bilibili": receipt}}
        if dtime_override is not None:
            out_patch["scheduled_dtime"] = dtime_override
        return {"detail": detail, "outputs": out_patch}

    if step_id == "publish_youtube":
        ch_root, eid, folder = _resolve_news_folder(ctx, channel, item)
        receipt = publish_news_to_youtube_batch(
            folder, ch_root, channel=channel, log_fn=log_fn
        )
        vid = receipt.get("video_id") or ""
        return {
            "detail": f"{'已跳过重复' if receipt.get('skipped_duplicate') else '上传成功'} {vid}".strip(),
            "outputs": {"edition_id": eid, "channel": channel, "published": {"youtube": receipt}},
        }

    if step_id == "export_douyin":
        _, eid, folder = _resolve_news_folder(ctx, channel, item)
        res = export_douyin_bundle_item(
            folder,
            run_id=run["id"],
            channel=channel,
            item_seq=int(item.get("seq") or 1),
            export_root=ctx.export_root,
            log_fn=log_fn,
        )
        return {
            "detail": Path(res["item_dir"]).name,
            "outputs": {"edition_id": eid, "channel": channel, "douyin_export": res},
        }

    if step_id == "plan_script":
        from explainer.alignment import check_script
        from explainer.github_ingest import (
            extract_github_repo_from_text,
            fetch_github_dossier,
            parse_github_repo_url,
        )
        from explainer.media_director import (
            auto_cast_episode_media,
            plan_fallback_media_intents,
        )
        from explainer.planner import (
            DEFAULT_GITHUB_SERIES_TITLE,
            generate_github_repo_script,
            generate_script_from_prompt,
            next_episode_slot,
        )
        from explainer.series import (
            find_series,
            load_series_catalog,
            resolve_editorial_preset,
        )

        ep_dir = ctx.explainer_episodes_dir
        out_dir = ctx.explainer_output_dir
        ep_dir.mkdir(parents=True, exist_ok=True)
        out_dir.mkdir(parents=True, exist_ok=True)

        prompt_text = str(cfg.get("prompt") or "").strip()
        repo_url = str(cfg.get("repo_url") or "").strip()
        extra_instruction = prompt_text
        gh_repo: tuple[str, str] | None = None
        if repo_url:
            gh_repo = parse_github_repo_url(repo_url)
            if gh_repo is None:
                raise ValueError(f"无法识别有效的 GitHub 仓库链接：{repo_url}")
        else:
            detected = extract_github_repo_from_text(prompt_text)
            if detected is not None:
                gh_repo = (detected[0], detected[1])
                extra_instruction = detected[2]

        target_series = None
        if cfg.get("series_id"):
            catalog = load_series_catalog(ep_dir, out_dir)
            target_series = find_series(catalog, series_id=cfg["series_id"])

        req_series = (
            target_series.title
            if target_series is not None
            else str(cfg.get("series_title") or "").strip()
        )
        duration_sec = int(cfg.get("target_duration_sec") or 180)
        eff_vstyle = cfg.get("visual_style") or (
            target_series.default_visual_style if target_series else "studio"
        )
        eff_char = str(
            cfg.get("studio_character")
            or (target_series.default_studio_character if target_series else "momo")
            or "momo"
        ).strip()
        eff_mascot = target_series.default_studio_mascot if target_series else True
        eff_trans = target_series.default_studio_transitions if target_series else True

        if gh_repo is not None:
            eff_series = req_series or DEFAULT_GITHUB_SERIES_TITLE
            eff_preset = cfg.get("editorial_preset") or resolve_editorial_preset(
                target_series, series_title=eff_series
            )
            ep_num, target_id = next_episode_slot(
                ep_dir,
                f"{gh_repo[0]} {gh_repo[1]}",
                series_title=eff_series,
                id_prefix="gh",
            )
            ep_out = out_dir / target_id
            log_fn(f"[GitHub] 采集仓库档案：{gh_repo[0]}/{gh_repo[1]} ({target_id})...")
            dossier = fetch_github_dossier(
                gh_repo[0],
                gh_repo[1],
                media_dir=ep_out / "media",
                episode_id=target_id,
                capture_screenshot=bool(cfg.get("capture_screenshot", True)),
                log_fn=log_fn,
            )
            log_fn(f"[AI] 编排《{eff_series}》分镜剧本 ({target_id}, {duration_sec}s)...")
            script, _ = generate_github_repo_script(
                dossier,
                extra_instruction=extra_instruction,
                episode_id=target_id,
                episode_number=ep_num,
                series_title=eff_series,
                editorial_preset=eff_preset,
                target_duration_sec=duration_sec,
                speaker=cfg.get("speaker"),
                tts_provider=cfg.get("tts_provider") or "volc",
                visual_style=eff_vstyle,
                studio_character=eff_char,
                studio_mascot=eff_mascot,
                studio_transitions=eff_trans,
            )
        else:
            eff_series = req_series or "AI 黑盒手记"
            eff_preset = cfg.get("editorial_preset") or resolve_editorial_preset(
                target_series, series_title=eff_series
            )
            scoped_series = None if eff_series == "AI 黑盒手记" else eff_series
            ep_num, target_id = next_episode_slot(
                ep_dir, prompt_text, series_title=scoped_series
            )
            log_fn(f"[AI] 编排科普剧本 ({target_id}, 目标 {duration_sec}s)...")
            planned_intents: dict[str, dict[str, Any]] = {}
            auto_media = bool(cfg.get("auto_source_media", True))
            script, _ = generate_script_from_prompt(
                prompt_text,
                episode_id=target_id,
                episode_number=ep_num,
                series_title=eff_series,
                editorial_preset=eff_preset,
                target_duration_sec=duration_sec,
                speaker=cfg.get("speaker"),
                tts_provider=cfg.get("tts_provider") or "volc",
                visual_style=eff_vstyle,
                studio_character=eff_char,
                studio_mascot=eff_mascot,
                studio_transitions=eff_trans,
                allow_auto_media=auto_media,
                media_intents_out=planned_intents,
            )
            if auto_media:
                if not planned_intents:
                    planned_intents = plan_fallback_media_intents(
                        script, max_scenes=2, log_fn=log_fn
                    )
                if planned_intents:
                    log_fn(f"[AI] 为 {len(planned_intents)} 个分镜检索外部素材...")
                    script, _ = auto_cast_episode_media(
                        target_id,
                        script,
                        planned_intents,
                        output_root=out_dir,
                        log_fn=log_fn,
                    )
                    check_script(script)

        script_path = ep_dir / f"{target_id.replace('-', '_')}.json"
        _atomic_write_json(script_path, script.model_dump())
        log_fn(f"剧本已保存：{script.title}（{len(script.scenes)} 分镜）")
        return {
            "detail": f"EP{script.episode_number} · {script.title[:28]}",
            "outputs": {
                "episode_id": target_id,
                "episode_number": script.episode_number,
                "series_title": script.series_title,
                "title": script.title,
            },
        }

    if step_id == "tts_and_align":
        from explainer.alignment import align_and_assemble, check_script
        from explainer.providers import synthesize_script_lines
        from explainer.schema import load_script

        episode_id = str(
            (item.get("outputs") or {}).get("episode_id") or cfg.get("episode_id") or ""
        ).strip()
        if not episode_id:
            raise ValueError("缺少科普剧集 ID")
        script_path = _find_episode_file(ctx.explainer_episodes_dir, episode_id)
        if script_path is None:
            raise ValueError(f"找不到科普剧集：{episode_id}")
        script = load_script(script_path)
        report = check_script(script)
        if not report["ok"]:
            raise ValueError("脚本预检未通过：" + "; ".join(report["errors"][:3]))

        ep_out = ctx.explainer_output_dir / episode_id
        ep_out.mkdir(parents=True, exist_ok=True)
        log_fn(f"开始合成配音与时间对齐：{episode_id} ({script.title})...")
        wav_paths, eff_provider, eff_speaker = synthesize_script_lines(
            script,
            provider=cfg.get("tts_provider"),
            speaker=cfg.get("speaker"),
        )
        log_fn(f"配音完成：{eff_provider} / {eff_speaker}（{len(wav_paths)} 句）")
        timeline, _, _ = align_and_assemble(script, wav_paths, ep_out, eff_speaker)
        dur = timeline.get("duration_sec")
        log_fn(f"对齐与混音完成：{dur}s")
        return {
            "detail": f"总时长 {dur}s",
            "outputs": {
                "episode_id": episode_id,
                "title": script.title,
                "series_title": script.series_title,
                "duration_sec": dur,
            },
        }

    if step_id == "render_video":
        from explainer.render import render_episode_incremental

        episode_id = str(
            (item.get("outputs") or {}).get("episode_id") or cfg.get("episode_id") or ""
        ).strip()
        if not episode_id:
            raise ValueError("缺少科普剧集 ID")
        ep_out = ctx.explainer_output_dir / episode_id
        timeline_path = ep_out / "timeline.json"
        master_wav = ep_out / "master_audio.wav"
        if not timeline_path.is_file() or not master_wav.is_file():
            raise ValueError(f"剧集 {episode_id} 缺少 timeline.json 或 master_audio.wav")
        timeline = json.loads(timeline_path.read_text(encoding="utf-8"))
        log_fn(f"开始 Remotion 增量渲染：{episode_id}...")
        import job_progress

        def _on_render_progress(info: dict[str, Any]) -> None:
            stage_k = str(info.get("stage") or "render")
            cur = info.get("current") or 0
            tot = info.get("total") or 0
            msg = str(info.get("message") or "").strip()
            job_progress.report(stage_k, done=cur, total=tot, note=msg)

        render_res = render_episode_incremental(
            timeline,
            timeline_path,
            master_wav,
            ep_out,
            force=bool(cfg.get("force_render", False)),
            verify_frames=bool(cfg.get("verify_frames", True)),
            on_progress=_on_render_progress,
            on_log=log_fn,
        )
        video_url = f"/media/explainer/{episode_id}/{episode_id}.mp4"
        cover_url = (
            f"/media/explainer/{episode_id}/cover.jpg"
            if (ep_out / "cover.jpg").is_file()
            else None
        )
        log_fn(f"科普成片渲染完成：{episode_id}.mp4")
        return {
            "detail": f"成片就绪 ({render_res.get('duration_sec') or timeline.get('duration_sec')}s)",
            "outputs": {
                "episode_id": episode_id,
                "video_url": video_url,
                "cover_url": cover_url,
            },
        }

    raise ValueError(f"未知的批量步骤类型：{step_id}")


def _wait_cooldown_interruptible(
    store: BatchStore,
    run_id: str,
    seconds: float,
    log_fn: Callable[[str], None],
) -> None:
    if seconds <= 0:
        return
    deadline = time.monotonic() + seconds
    log_fn(f"B 站连续投稿防频控冷却 {int(round(seconds))} 秒...")
    last_written_sec: int | None = None
    while True:
        state, pause_req = store.get_run_control(run_id)
        if state == "cancelled":
            raise BatchCancelledInterrupt()
        if state == "paused" or pause_req:
            raise BatchPausedInterrupt()
        rem = deadline - time.monotonic()
        if rem <= 0:
            break
        rem_sec = max(1, int(round(rem)))
        # Only write SQLite when displayed countdown actually changes (1/s instead of 2.5/s).
        if rem_sec != last_written_sec:
            last_written_sec = rem_sec
            store.set_run_status_note(run_id, f"B 站连续投稿防频控冷却中（剩余 {rem_sec} 秒）")
        time.sleep(min(0.4, rem))


def run_single_item(
    store: BatchStore,
    ctx: BatchExecutionContext,
    run: dict[str, Any],
    item: dict[str, Any],
    *,
    step_executor: Callable[
        [BatchExecutionContext, dict[str, Any], dict[str, Any], str, Callable[[str], None]],
        dict[str, Any],
    ] = execute_step,
    last_bili_upload_ts: dict[str, float] | None = None,
) -> None:
    """Execute one claimed batch item step-by-step with pause/cancel/timeout handling."""
    run_id = run["id"]
    item_id = item["id"]
    seq = int(item.get("seq") or 1)
    publish_policy = PublishPolicy.model_validate(run.get("publish_policy") or {})
    runtime_policy = run.get("runtime_policy") or {}
    timeout_sec = int(runtime_policy.get("task_timeout_sec") or 2400)
    bili_tracker = last_bili_upload_ts if last_bili_upload_ts is not None else {}

    def log_fn(msg: str) -> None:
        store.append_log(run_id, msg, item_seq=seq)

    log_fn(f"开始执行任务：{item['label']}（{item['task_type']}）")
    current_item = item

    try:
        for step in current_item.get("steps") or []:
            step_id = step["id"]
            if step.get("state") == "done":
                continue

            # Check pause / cancel right before starting the step
            r_state, pause_req = store.get_run_control(run_id)
            if r_state == "cancelled":
                raise BatchCancelledInterrupt()
            if r_state == "paused" or pause_req:
                raise BatchPausedInterrupt()

            # Enforce Bilibili upload cooldown if needed
            if step_id == "publish_bilibili" and publish_policy.bilibili.cooldown_sec > 0:
                prev_ts = bili_tracker.get(run_id)
                if prev_ts is not None:
                    elapsed = time.monotonic() - prev_ts
                    wait_s = publish_policy.bilibili.cooldown_sec - elapsed
                    if wait_s > 0.2:
                        _wait_cooldown_interruptible(store, run_id, wait_s, log_fn)

            current_item = store.update_step(
                run_id,
                item_id,
                step_id,
                "running",
                status_note=f"#{seq} {item['label']} · {step.get('label') or step_id}",
            )

            use_alarm = (
                timeout_sec > 0
                and hasattr(signal, "SIGALRM")
                and threading.current_thread() is threading.main_thread()
            )
            prev_alarm = None
            if use_alarm:
                def _on_alarm(_signum: int, _frame: Any, limit: int = timeout_sec) -> None:
                    raise TimeoutError(f"单步执行超过 {limit} 秒超时中止")

                prev_alarm = signal.getsignal(signal.SIGALRM)
                signal.signal(signal.SIGALRM, _on_alarm)
                signal.alarm(max(1, timeout_sec))
            try:
                with _observe_batch_progress(
                    store,
                    run_id,
                    item_id,
                    step_id,
                    seq,
                    str(item.get("label") or ""),
                    log_fn,
                ):
                    res = step_executor(ctx, run, current_item, step_id, log_fn)
            finally:
                if use_alarm:
                    signal.alarm(0)
                    if prev_alarm is not None:
                        signal.signal(signal.SIGALRM, prev_alarm)

            if step_id == "publish_bilibili":
                pub_b = ((res or {}).get("outputs") or {}).get("published", {}).get("bilibili")
                if not (isinstance(pub_b, dict) and pub_b.get("skipped_duplicate")):
                    bili_tracker[run_id] = time.monotonic()

            current_item = store.update_step(
                run_id,
                item_id,
                step_id,
                "done",
                detail=str((res or {}).get("detail") or ""),
                outputs_patch=(res or {}).get("outputs") or None,
            )

            # Check if user requested pause while this step was running
            r_state, pause_req = store.get_run_control(run_id)
            if r_state == "cancelled":
                raise BatchCancelledInterrupt()
            has_more = any(s.get("state") != "done" for s in (current_item.get("steps") or []))
            if (r_state == "paused" or pause_req) and has_more:
                raise BatchPausedInterrupt()

        store.finish_item(run_id, item_id)
        log_fn(f"任务完成：{item['label']}")
    except BatchPausedInterrupt:
        log_fn(f"已响应暂停指令，保留已完成步骤：{item['label']}")
        store.mark_item_paused(run_id, item_id)
    except BatchCancelledInterrupt:
        log_fn(f"批次已中止：{item['label']}")
    except Exception as exc:  # noqa: BLE001 - isolate item failure so batch can continue or pause per policy
        traceback.print_tb(exc.__traceback__)
        detail = format_error_detail(exc)
        friendly = sanitize_text(str(exc), max_len=240) or detail
        log_fn(f"[失败] {friendly}")
        store.finish_item(run_id, item_id, error=friendly, error_detail=detail)


def drain_batch(
    batch_dir: Path | str,
    *,
    idle_seconds: float = 0.0,
    once: bool = False,
    step_executor: Callable[
        [BatchExecutionContext, dict[str, Any], dict[str, Any], str, Callable[[str], None]],
        dict[str, Any],
    ] = execute_step,
) -> None:
    """Drain queued batch runs strictly serially under an exclusive file lock."""
    store = BatchStore(batch_dir, seed_defaults=False, auto_spawn_worker=False)
    ctx = BatchExecutionContext(store.read_runtime_context())
    tracked_env_keys = _sync_env_file(ctx.env_file, set())
    last_bili_upload_ts: dict[str, float] = {}

    with (store.directory / "worker.lock").open("a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        store.pid_file.write_text(str(os.getpid()), encoding="utf-8")
        try:
            store.recover_interrupted_on_startup()
            idle_deadline: float | None = None
            while True:
                run = store.claim_next_run()
                if run is None:
                    if once or idle_seconds <= 0:
                        break
                    now = time.monotonic()
                    if idle_deadline is None:
                        idle_deadline = now + idle_seconds
                    if now >= idle_deadline:
                        break
                    time.sleep(0.3)
                    continue
                idle_deadline = None
                run_id = run["id"]

                while True:
                    # Sync .env and runtime_context before each item
                    tracked_env_keys = _sync_env_file(ctx.env_file, tracked_env_keys)
                    item = store.claim_next_item(run_id)
                    if item is None:
                        break
                    fresh_run = store.get_run(run_id)
                    run_single_item(
                        store,
                        ctx,
                        fresh_run,
                        item,
                        step_executor=step_executor,
                        last_bili_upload_ts=last_bili_upload_ts,
                    )

                store.finalize_run_if_complete(run_id)
        finally:
            try:
                if store.pid_file.is_file() and store.pid_file.read_text(encoding="utf-8").strip() == str(os.getpid()):
                    store.pid_file.unlink(missing_ok=True)
            except OSError:
                pass
            try:
                from hexmedia import release_anchor_model

                release_anchor_model()
            except Exception:
                pass


if __name__ == "__main__":
    idle = 0.0
    try:
        idle = max(0.0, float(os.getenv("STUDIO_BATCH_WORKER_IDLE_SECONDS", "120")))
    except ValueError:
        idle = 120.0
    drain_batch(Path(sys.argv[1]), idle_seconds=idle)
