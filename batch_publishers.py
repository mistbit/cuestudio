"""Pluggable publisher adapters, staggered scheduling, and preflight checks for Batch Studio."""

from __future__ import annotations

import json
import shutil
import time
from abc import ABC, abstractmethod
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from batch_models import (
    SHANGHAI_TZ,
    BatchItemTemplate,
    BilibiliBatchPolicy,
    PublishPolicy,
    plan_steps_for_item,
    resolve_day_string,
    shanghai_now,
)
from bilibili_publish import (
    MAX_SCHEDULE_LEAD_SECONDS,
    MIN_SCHEDULE_LEAD_SECONDS,
    BilibiliPublishError,
    BilibiliUploadRequest,
    build_publish_payload,
    parse_schedule_time,
    publish_to_bilibili,
    resolve_biliup_bin,
    resolve_cookies_path,
)


def compute_staggered_schedule(
    bili_policy: BilibiliBatchPolicy,
    count: int,
    *,
    now: float | None = None,
) -> list[dict[str, Any]]:
    """Compute staggered Bilibili scheduled timestamps for `count` items."""
    if count <= 0:
        return []
    now_ts = time.time() if now is None else float(now)
    if bili_policy.stagger_start:
        base_ts = parse_schedule_time(bili_policy.stagger_start, now=now_ts)
    else:
        # Next round hour at least 4.5 hours ahead of now in Asia/Shanghai
        dt = datetime.fromtimestamp(now_ts + MIN_SCHEDULE_LEAD_SECONDS + 1800, tz=SHANGHAI_TZ)
        dt = dt.replace(minute=0, second=0, microsecond=0)
        if dt.timestamp() < now_ts + MIN_SCHEDULE_LEAD_SECONDS:
            dt = dt + timedelta(hours=1)
        base_ts = int(dt.timestamp())

    step_sec = int(bili_policy.stagger_interval_minutes) * 60
    slots: list[dict[str, Any]] = []
    for idx in range(count):
        ts = base_ts + idx * step_sec
        if ts < now_ts + MIN_SCHEDULE_LEAD_SECONDS:
            raise BilibiliPublishError("第 1 条定时发布时间须至少晚于当前时间 4 小时")
        if ts > now_ts + MAX_SCHEDULE_LEAD_SECONDS:
            raise BilibiliPublishError(
                f"第 {idx + 1} 条错峰定时时间超出 B 站 15 天上限，请缩短错峰间隔或减少条数"
            )
        dt_str = datetime.fromtimestamp(ts, tz=SHANGHAI_TZ).strftime("%Y-%m-%d %H:%M")
        slots.append({"dtime": ts, "display": dt_str})
    return slots


def merge_bilibili_request(
    policy: BilibiliBatchPolicy,
    overrides: dict[str, Any] | None = None,
    *,
    dtime_override: int | None = None,
) -> dict[str, Any]:
    """Merge batch-level Bilibili policy with item-level overrides into a BilibiliUploadRequest dict."""
    merged: dict[str, Any] = {
        "publish_mode": policy.publish_mode,
        "force": policy.force,
        "dry_run": False,
    }
    for key in (
        "tid",
        "tid_v2",
        "copyright",
        "source",
        "section_id",
        "include_chapters",
        "no_reprint",
        "desc_mode",
        "dynamic",
        "submit",
        "line",
        "limit",
        "extra_fields",
    ):
        val = getattr(policy, key, None)
        if val is not None and val != "":
            merged[key] = val

    for key, val in (overrides or {}).items():
        if val is not None and val != "":
            merged[key] = val

    if merged.get("publish_mode") == "scheduled":
        if dtime_override is not None:
            merged["dtime"] = dtime_override
        elif not merged.get("dtime"):
            merged["dtime"] = compute_staggered_schedule(policy, 1)[0]["dtime"]
    else:
        merged.pop("dtime", None)

    return BilibiliUploadRequest.model_validate(merged).model_dump(exclude_none=True)


class PublisherAdapter(ABC):
    """Extensible publishing adapter interface for future platforms (Xiaohongshu, WeChat, etc.)."""

    platform_id: str
    label: str

    @abstractmethod
    def check_ready(self) -> tuple[bool, str]:
        """Return (ready, message) for preflight checks."""


class BilibiliAdapter(PublisherAdapter):
    platform_id = "bilibili"
    label = "B 站"

    def check_ready(self) -> tuple[bool, str]:
        if not resolve_biliup_bin():
            return False, "未检测到 biliup，请先在「设置与环境 → 系统与账号」一键安装 biliup"
        if not resolve_cookies_path().is_file():
            return False, "尚未登录 B 站，请先在「设置与环境 → 系统与账号」扫码登录"
        return True, "biliup 与 B 站登录态已就绪"


class YouTubeAdapter(PublisherAdapter):
    platform_id = "youtube"
    label = "YouTube"

    def check_ready(self) -> tuple[bool, str]:
        import youtube_publish

        st = youtube_publish.status()
        if not st.get("configured"):
            return False, st.get("message") or "未配置 YouTube OAuth 客户端凭据"
        if not st.get("connected"):
            return False, st.get("message") or "尚未连接 Google 账号"
        return True, "YouTube OAuth 已连接"


class DouyinExportAdapter(PublisherAdapter):
    platform_id = "douyin"
    label = "抖音交付包"

    def check_ready(self) -> tuple[bool, str]:
        return True, "本地 9:16 成片与文案交付包就绪"


PUBLISHER_ADAPTERS: dict[str, PublisherAdapter] = {
    "bilibili": BilibiliAdapter(),
    "youtube": YouTubeAdapter(),
    "douyin": DouyinExportAdapter(),
}


def publish_news_to_bilibili_batch(
    folder: Path,
    ch_root: Path,
    *,
    channel: str,
    policy: BilibiliBatchPolicy,
    overrides: dict[str, Any] | None = None,
    dtime_override: int | None = None,
    log_fn: Any = None,
) -> dict[str, Any]:
    req_dict = merge_bilibili_request(policy, overrides, dtime_override=dtime_override)
    req = BilibiliUploadRequest.model_validate(req_dict)
    prepared = build_publish_payload(folder, ch_root, channel=channel, req=req)
    existing = prepared.get("existing_receipt")
    if existing and not req.force:
        bvid = existing.get("bvid") or "已有稿件"
        if log_fn:
            log_fn(f"当前成片版本已投稿至 B 站（{bvid}），按防重规则自动跳过重复上传")
        return {**existing, "skipped_duplicate": True}

    if log_fn:
        mode_zh = {"public": "立即公开", "only_self": "仅自己可见", "scheduled": "定时发布"}.get(
            prepared["publish_mode"], prepared["publish_mode"]
        )
        log_fn(f"开始投稿 B 站（{mode_zh}）：{prepared['title']}")
    receipt = publish_to_bilibili(
        folder,
        ch_root,
        channel=channel,
        req=req,
        use_job_progress=False,
    )
    if log_fn:
        log_fn(f"B 站投稿完成：{receipt.get('bvid') or receipt.get('url') or '成功'}")
    return receipt


def publish_explainer_to_bilibili_batch(
    script_path: Path,
    ep_out: Path,
    explainer_output_dir: Path,
    *,
    policy: BilibiliBatchPolicy,
    overrides: dict[str, Any] | None = None,
    dtime_override: int | None = None,
    log_fn: Any = None,
) -> dict[str, Any]:
    from explainer.bilibili import (
        build_explainer_bilibili_payload,
        publish_explainer_to_bilibili,
    )
    from explainer.schema import load_script

    script = load_script(script_path)
    req_dict = merge_bilibili_request(policy, overrides, dtime_override=dtime_override)
    req = BilibiliUploadRequest.model_validate(req_dict)
    prepared = build_explainer_bilibili_payload(
        script, ep_out, explainer_output_dir, req=req
    )
    existing = prepared.get("existing_receipt")
    if existing and not req.force:
        bvid = existing.get("bvid") or "已有稿件"
        if log_fn:
            log_fn(f"科普剧集 {script.episode_id} 当前成片已投稿 B 站（{bvid}），自动跳过重复上传")
        return {**existing, "skipped_duplicate": True}

    if log_fn:
        log_fn(f"开始投稿科普动画至 B 站：{prepared['title']}")
    receipt = publish_explainer_to_bilibili(
        script,
        ep_out,
        explainer_output_dir,
        req=req,
        on_log=log_fn,
    )
    if log_fn:
        log_fn(f"科普 B 站投稿完成：{receipt.get('bvid') or receipt.get('url') or '成功'}")
    return receipt


def publish_news_to_youtube_batch(
    folder: Path,
    ch_root: Path,
    *,
    channel: str,
    log_fn: Any = None,
) -> dict[str, Any]:
    import youtube_publish
    from editorial import Brief
    from local_editor import (
        apply_plan,
        ensure_publish_titles,
        latest_render_path_for,
        load_copy,
        load_plan,
        read,
    )

    pointer = latest_render_path_for(folder, "youtube")
    if not pointer.is_file():
        raise youtube_publish.YouTubePublishError("尚未生成 YouTube 英文成片")
    version = str(read(pointer).get("version") or "").strip()
    if not version:
        raise youtube_publish.YouTubePublishError("YouTube 最新成片版本指针为空")

    existing = youtube_publish.get_receipt(folder, version)
    if existing:
        if log_fn:
            log_fn(f"当前英文成片已上传至 YouTube（{existing.get('video_id')}），自动跳过")
        return {**existing, "skipped_duplicate": True}

    config = youtube_publish.oauth_config()
    connection = youtube_publish.load_connection(config)
    if not connection:
        raise youtube_publish.YouTubePublishError("请先连接 Google 账号")

    brief = Brief.model_validate_json((folder / "brief.json").read_bytes())
    script, _ = load_copy(folder, lang="en")
    order = [s.id for s in brief.stories]
    plan = load_plan(folder, order, lang="en")
    active_brief, active_script = apply_plan(brief, script, plan, drop_excluded=True)
    pack = ensure_publish_titles(folder, active_brief, active_script, lang="en")
    if not pack:
        raise youtube_publish.YouTubePublishError("无法生成英文发布标题包")
    _, _, chapters = youtube_publish.render_assets(folder, version)
    snippet = youtube_publish.make_snippet(pack, chapters)
    if log_fn:
        log_fn(f"开始上传至 YouTube（私密视频）：{snippet.get('title')}")
    receipt = youtube_publish.publish(
        folder,
        version,
        {"snippet": snippet, "connection_id": connection["id"]},
    )
    if log_fn:
        log_fn(f"YouTube 上传完成：{receipt.get('video_id') or receipt.get('studio_url')}")
    return receipt


def export_douyin_bundle_item(
    folder: Path,
    *,
    run_id: str,
    channel: str,
    item_seq: int,
    export_root: Path,
    log_fn: Any = None,
) -> dict[str, Any]:
    from channels import get_channel
    from editorial import Brief
    from local_editor import latest_render_path_for, read, render_dir, titles_path_for

    pointer = latest_render_path_for(folder, "douyin")
    if not pointer.is_file():
        raise RuntimeError("尚未生成抖音 9:16 竖屏成片")
    version = str(read(pointer).get("version") or "").strip()
    rdir = render_dir(folder, version)
    video_src = rdir / "video.mp4"
    if not video_src.is_file():
        raise RuntimeError("抖音成片文件 video.mp4 不存在")

    brief = Brief.model_validate_json((folder / "brief.json").read_bytes())
    ch_obj = get_channel(brief.channel or channel)
    bundle_dir = export_root / run_id / "douyin"
    item_dir = bundle_dir / f"{item_seq:02d}_{ch_obj.id}_{brief.date}"
    item_dir.mkdir(parents=True, exist_ok=True)

    for fname in ("video.mp4", "cover.jpg", "captions.srt"):
        src = rdir / fname
        if src.is_file():
            shutil.copy2(src, item_dir / fname)

    titles_path = titles_path_for(folder, "zh")
    pack = read(titles_path) if titles_path.is_file() else {}
    title = (
        pack.get("selected")
        or (pack.get("titles") or [{}])[0].get("title", "")
        or f"{brief.date} {ch_obj.label_zh}"
    )
    copy_text = (
        pack.get("description_short")
        or pack.get("summary")
        or "\n".join(f"- {s.topic}" for s in brief.stories[:3])
    )
    tags = ch_obj.douyin_tags or "#科技资讯"
    md_block = (
        f"## #{item_seq:02d} {ch_obj.label_zh} ({brief.date})\n\n"
        f"- **文件**：`{item_dir.name}/video.mp4`\n"
        f"- **建议标题**：{title}\n"
        f"- **文案**：\n\n{copy_text}\n\n"
        f"- **话题标签**：{tags}\n\n---\n\n"
    )
    summary_md = bundle_dir / "发布文案汇总.md"
    with summary_md.open("a", encoding="utf-8") as fh:
        fh.write(md_block)

    manifest_path = item_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "channel": ch_obj.id,
                "date": brief.date,
                "version": version,
                "title": title,
                "copy": copy_text,
                "tags": tags,
                "video": str(item_dir / "video.mp4"),
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    if log_fn:
        log_fn(f"已归集抖音竖屏交付包：{item_dir}")
    return {"bundle_dir": str(bundle_dir), "item_dir": str(item_dir), "summary_md": str(summary_md)}


def run_batch_preflight(
    items: list[BatchItemTemplate],
    publish_policy: PublishPolicy,
    *,
    channel_roots: dict[str, Path],
    explainer_episodes_dir: Path,
    explainer_output_dir: Path,
    day_override: str | None = None,
    now: float | None = None,
) -> dict[str, Any]:
    """Zero-side-effect preflight check before launching a batch run."""
    from channels import all_channels
    from explainer.planner import llm_status
    from explainer.schema import load_script

    channels_map = all_channels()
    channel_labels = {cid: ch.label_zh for cid, ch in channels_map.items()}
    enabled_items = [it for it in items if it.enabled]

    blockers: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    checks: list[dict[str, Any]] = []

    if not enabled_items:
        blockers.append({"code": "empty_items", "message": "至少需要启用 1 条子任务"})

    needs_llm = False
    needs_bili = False
    needs_yt = False
    needs_render = False
    scheduled_bili_item_ids: list[str] = []
    public_bili_count = 0

    for it in enabled_items:
        steps = plan_steps_for_item(it, publish_policy)
        step_ids = {s["id"] for s in steps}
        if step_ids & {"prepare", "prepare_and_render", "plan_script", "titles_zh", "titles_en"}:
            needs_llm = True
        if step_ids & {"prepare_and_render", "tts_and_align", "render_video"}:
            needs_render = True
        if "publish_bilibili" in step_ids:
            needs_bili = True
            eff_mode = (it.bilibili_overrides or {}).get("publish_mode") or publish_policy.bilibili.publish_mode
            if eff_mode == "scheduled":
                scheduled_bili_item_ids.append(it.id)
            elif eff_mode == "public":
                public_bili_count += 1
        if "publish_youtube" in step_ids:
            needs_yt = True

        # Per-item validation
        if it.task_type in ("news_prepare", "news_produce", "news_publish"):
            if it.channel not in channels_map:
                blockers.append(
                    {
                        "code": "invalid_channel",
                        "item_id": it.id,
                        "message": f"任务「{it.display_title(channel_labels)}」引用的频道 '{it.channel}' 不存在",
                    }
                )
        if it.task_type == "news_publish" and it.channel in channels_map:
            ch_root = channel_roots.get(it.channel)
            if ch_root is None or not ch_root.is_dir():
                blockers.append(
                    {
                        "code": "missing_edition",
                        "item_id": it.id,
                        "message": f"频道「{channel_labels.get(it.channel, it.channel)}」尚无可补发的期号成片",
                    }
                )
            else:
                from local_editor import editions as list_editions

                ed_folders = list_editions(ch_root)
                if not ed_folders:
                    blockers.append(
                        {
                            "code": "missing_edition",
                            "item_id": it.id,
                            "message": f"频道「{channel_labels.get(it.channel, it.channel)}」尚无已有期号，无法执行补发",
                        }
                    )
                elif it.edition_ref != "latest":
                    matched = any(
                        f"{f.parent.name}_{f.name}" == it.edition_ref for f in ed_folders
                    )
                    if not matched:
                        blockers.append(
                            {
                                "code": "missing_edition",
                                "item_id": it.id,
                                "message": f"找不到期号 '{it.edition_ref}'",
                            }
                        )
        if it.task_type == "explainer_generate":
            if not (it.prompt.strip() or (it.repo_url or "").strip()):
                blockers.append(
                    {
                        "code": "missing_prompt",
                        "item_id": it.id,
                        "message": f"科普策划任务「{it.display_title(channel_labels)}」缺少主题提示词或 GitHub 仓库链接",
                    }
                )
        if it.task_type in ("explainer_build", "explainer_publish"):
            ep_id = (it.episode_id or "").strip()
            if not ep_id:
                blockers.append(
                    {
                        "code": "missing_episode",
                        "item_id": it.id,
                        "message": f"任务「{it.display_title(channel_labels)}」尚未选择目标科普剧集",
                    }
                )
            else:
                ep_file = _find_explainer_script(explainer_episodes_dir, ep_id)
                if ep_file is None:
                    blockers.append(
                        {
                            "code": "missing_episode",
                            "item_id": it.id,
                            "message": f"找不到科普剧集 '{ep_id}'",
                        }
                    )
                elif it.task_type == "explainer_publish":
                    video_file = explainer_output_dir / ep_id / f"{ep_id}.mp4"
                    if not video_file.is_file():
                        blockers.append(
                            {
                                "code": "missing_video",
                                "item_id": it.id,
                                "message": f"科普剧集 '{ep_id}' 尚未渲染出成片 MP4，请先改用「科普渲染」或先出片",
                            }
                        )
                    else:
                        try:
                            load_script(ep_file)
                        except Exception as exc:
                            blockers.append(
                                {
                                    "code": "invalid_script",
                                    "item_id": it.id,
                                    "message": f"科普剧集 '{ep_id}' 脚本解析异常：{exc}",
                                }
                            )

    # Global environment checks
    if needs_llm:
        llm = llm_status()
        if llm.get("ready"):
            checks.append(
                {
                    "label": "文稿大模型",
                    "status": "ok",
                    "detail": f"{llm.get('provider') or 'LLM'} · {llm.get('model') or '已配置'}",
                }
            )
        else:
            blockers.append(
                {
                    "code": "llm_not_ready",
                    "message": "尚未配置文稿大模型 API Key，请先到「设置与环境 → 模型与语音」完成配置",
                }
            )
            checks.append({"label": "文稿大模型", "status": "error", "detail": "未配置 API Key"})

    if needs_bili:
        ok, msg = PUBLISHER_ADAPTERS["bilibili"].check_ready()
        checks.append({"label": "B 站发布通道", "status": "ok" if ok else "error", "detail": msg})
        if not ok:
            blockers.append({"code": "bilibili_not_ready", "message": msg})

    if needs_yt:
        ok, msg = PUBLISHER_ADAPTERS["youtube"].check_ready()
        checks.append({"label": "YouTube 发布通道", "status": "ok" if ok else "error", "detail": msg})
        if not ok:
            blockers.append({"code": "youtube_not_ready", "message": msg})

    # Staggered schedule computation for scheduled Bilibili items
    stagger_map: dict[str, dict[str, Any]] = {}
    if scheduled_bili_item_ids:
        try:
            slots = compute_staggered_schedule(
                publish_policy.bilibili, len(scheduled_bili_item_ids), now=now
            )
            for item_id, slot in zip(scheduled_bili_item_ids, slots, strict=True):
                stagger_map[item_id] = slot
            checks.append(
                {
                    "label": "B 站错峰定时排期",
                    "status": "ok",
                    "detail": f"共 {len(slots)} 条，首条 {slots[0]['display']}",
                }
            )
        except BilibiliPublishError as exc:
            blockers.append({"code": "invalid_stagger", "message": str(exc)})
            checks.append({"label": "B 站错峰定时排期", "status": "error", "detail": str(exc)})

    # Disk free check
    if needs_render:
        probe_dir = next(iter(channel_roots.values()), Path.cwd())
        probe_dir.mkdir(parents=True, exist_ok=True)
        try:
            free_gb = shutil.disk_usage(probe_dir).free / (1024**3)
            if free_gb < 1.5:
                blockers.append(
                    {
                        "code": "low_disk",
                        "message": f"本地可用磁盘空间仅剩 {free_gb:.1f} GB，不足以安全渲染成片，请先清理缓存",
                    }
                )
                checks.append({"label": "磁盘空间", "status": "error", "detail": f"剩余 {free_gb:.1f} GB"})
            elif free_gb < 5.0:
                warnings.append(
                    {
                        "code": "low_disk_warn",
                        "message": f"本地可用磁盘空间偏紧（剩余 {free_gb:.1f} GB），建议渲染后及时清理旧版本缓存",
                    }
                )
                checks.append({"label": "磁盘空间", "status": "warn", "detail": f"剩余 {free_gb:.1f} GB"})
            else:
                checks.append({"label": "磁盘空间", "status": "ok", "detail": f"剩余 {free_gb:.1f} GB"})
        except OSError:
            pass

    if public_bili_count > 0:
        warnings.append(
            {
                "code": "public_bilibili",
                "message": f"本次共有 {public_bili_count} 条任务将直接以「立即公开」模式发布到 B 站",
            }
        )

    now_dt = datetime.fromtimestamp(now, tz=SHANGHAI_TZ) if now is not None else shanghai_now()
    resolved_items: list[dict[str, Any]] = []
    for it in items:
        try:
            rday = (
                resolve_day_string("fixed", day_override, now=now_dt)
                if day_override
                else resolve_day_string(it.day_mode, it.fixed_day, now=now_dt)
            )
        except ValueError as exc:
            rday = ""
            blockers.append(
                {
                    "code": "invalid_day",
                    "item_id": it.id,
                    "message": f"任务「{it.display_title(channel_labels)}」日期格式无效：{exc}",
                }
            )
        steps = plan_steps_for_item(it, publish_policy)
        eff_bili_mode = (it.bilibili_overrides or {}).get("publish_mode") or publish_policy.bilibili.publish_mode
        slot = stagger_map.get(it.id)
        resolved_items.append(
            {
                "id": it.id,
                "enabled": it.enabled,
                "task_type": it.task_type,
                "label": it.display_title(channel_labels),
                "resolved_day": rday,
                "steps": [s["label"] for s in steps],
                "publish_targets": list(it.publish_targets or []),
                "bilibili_mode": eff_bili_mode if "bilibili" in (it.publish_targets or []) else None,
                "scheduled_time_text": slot["display"] if slot else None,
            }
        )

    return {
        "ok": len(blockers) == 0,
        "enabled_count": len(enabled_items),
        "public_publish_count": public_bili_count,
        "blockers": blockers,
        "warnings": warnings,
        "checks": checks,
        "resolved_items": resolved_items,
    }


def _find_explainer_script(episodes_dir: Path, episode_id: str) -> Path | None:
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
