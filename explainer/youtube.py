"""Private YouTube publishing bridge for Explainer Studio episodes."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

from explainer.bilibili import explainer_render_version
from explainer.schema import ExplainerScript
from youtube_publish import (
    YouTubePublishError,
    _chapter_lines,
    _text,
    load_connection,
    oauth_config,
    publish_video_file,
)
from youtube_publish import (
    status as youtube_status,
)


def _youtube_state_path(ep_out: Path, render_version: str) -> Path:
    safe_ver = re.sub(r"[^a-zA-Z0-9._-]", "_", render_version)
    return Path(ep_out).resolve() / ".editor" / "publishes" / "youtube" / f"{safe_ver}.json"


def _load_chapters_from_timeline(ep_out: Path) -> list[dict[str, Any]]:
    tl_path = Path(ep_out).resolve() / "timeline.json"
    if not tl_path.is_file():
        return []
    try:
        data = json.loads(tl_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    fps = float(data.get("fps") or 30) or 30.0
    out: list[dict[str, Any]] = []
    for ch in data.get("chapters") or []:
        if not isinstance(ch, dict):
            continue
        title = _text(ch.get("title"))
        start_f = ch.get("start_frame")
        if not title or not isinstance(start_f, (int, float)):
            continue
        out.append({"start": max(0.0, float(start_f) / fps), "title": title})
    return out


def _default_youtube_title(script: ExplainerScript) -> str:
    clean_title = _text(script.title)
    clean_series = _text(script.series_title)
    if clean_series and clean_series.casefold() not in clean_title.casefold():
        candidate = f"{clean_title} | {clean_series} EP{script.episode_number}"
        if len(candidate) <= 100:
            return candidate
    return clean_title[:100].rstrip()


def _default_youtube_description(script: ExplainerScript, chapters: list[dict[str, Any]]) -> str:
    is_en = script.language == "en"
    parts: list[str] = []
    repo = script.source_repo
    if repo is not None:
        header = "Open-source project" if is_en else "开源项目"
        parts.append(f"{header}: {repo.full_name}\nGitHub: {repo.url}")

    parts.append(_text(script.title))
    highlights = [
        f"- {_text(sc.title)}" if _text(sc.title) else f"- {_text(sc.chapter)}"
        for sc in script.scenes
        if _text(sc.title) or _text(sc.chapter)
    ]
    if highlights:
        heading = "What you'll learn:" if is_en else "本期拆解内容："
        parts.append(heading + "\n" + "\n".join(highlights))

    description = "\n\n".join(p for p in parts if p)
    chapter_lines = _chapter_lines(chapters)
    if chapter_lines:
        block = "\n\nChapters:\n" + "\n".join(chapter_lines)
        if len((description + block).encode("utf-8")) <= 5000:
            description = (description + block).strip()

    return description.encode("utf-8")[:5000].decode("utf-8", errors="ignore").rstrip()


def _default_youtube_tags(script: ExplainerScript) -> list[str]:
    candidates: list[str] = [
        "AI",
        "Machine Learning",
        "Deep Learning",
        "Artificial Intelligence",
        "Tech Explained",
    ]
    if script.language == "en":
        candidates.append("AI Blackbox Notes")
    else:
        candidates.append(script.series_title)
    if script.source_repo and script.source_repo.topics:
        candidates.extend(script.source_repo.topics[:5])
    # Extract technical acronyms/identifiers (all-caps, mixed-case, or containing digits)
    for tok in re.findall(r"\b(?:[A-Z]{2,}[A-Za-z0-9+_-]*|[A-Za-z]+[0-9][A-Za-z0-9+_-]*|[a-z]+[A-Z][A-Za-z0-9+_-]*)\b", script.title):
        candidates.append(tok)

    tags: list[str] = []
    seen: set[str] = set()
    total_len = 0
    for raw in candidates:
        tag = " ".join(_text(raw).lstrip("#").split())
        cost = len(tag) + (2 if " " in tag else 0) + (1 if tags else 0)
        if tag and tag.casefold() not in seen and total_len + cost <= 500:
            seen.add(tag.casefold())
            tags.append(tag)
            total_len += cost
    return tags


def load_explainer_youtube_history(ep_out: Path) -> list[dict[str, Any]]:
    pub_dir = Path(ep_out).resolve() / ".editor" / "publishes" / "youtube"
    if not pub_dir.is_dir():
        return []
    rows: list[dict[str, Any]] = []
    for f in sorted(pub_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        receipt = data.get("receipt")
        if isinstance(receipt, dict) and receipt.get("video_id"):
            rows.append(receipt)
    return rows


def build_explainer_youtube_payload(
    script: ExplainerScript,
    ep_out: Path,
    *,
    title: str | None = None,
    description: str | None = None,
    tags: list[str] | None = None,
) -> dict[str, Any]:
    out_dir = Path(ep_out).resolve()
    video_path = out_dir / f"{script.episode_id}.mp4"
    if not video_path.is_file() or video_path.stat().st_size <= 0:
        raise YouTubePublishError("请先渲染生成完整成片 MP4 后再上传 YouTube。")

    cover_path = out_dir / "cover.jpg"
    srt_path = out_dir / "captions.srt"
    render_ver = explainer_render_version(video_path)
    state_path = _youtube_state_path(out_dir, render_ver)
    existing_receipt = None
    if state_path.is_file():
        try:
            existing_receipt = json.loads(state_path.read_text(encoding="utf-8")).get("receipt")
        except (OSError, ValueError):
            existing_receipt = None

    chapters = _load_chapters_from_timeline(out_dir)
    final_title = " ".join(_text(title if title is not None else _default_youtube_title(script)).split())[:100].rstrip()
    if not final_title:
        raise YouTubePublishError("YouTube 视频标题不能为空。")
    final_desc = (
        _text(description).encode("utf-8")[:5000].decode("utf-8", errors="ignore").rstrip()
        if description is not None
        else _default_youtube_description(script, chapters)
    )
    if tags is not None:
        final_tags: list[str] = []
        seen: set[str] = set()
        length = 0
        for raw in tags:
            tag = " ".join(_text(raw).lstrip("#").split())
            cost = len(tag) + (2 if " " in tag else 0) + (1 if final_tags else 0)
            if tag and tag.casefold() not in seen and length + cost <= 500:
                seen.add(tag.casefold())
                final_tags.append(tag)
                length += cost
    else:
        final_tags = _default_youtube_tags(script)

    lang_code = "en" if script.language == "en" else "zh-Hans"
    snippet = {
        "title": final_title,
        "description": final_desc,
        "tags": final_tags,
        "categoryId": "28",  # Science & Technology
        "defaultLanguage": lang_code,
        "defaultAudioLanguage": lang_code,
    }
    preview_key = hashlib.sha256(
        json.dumps({"version": render_ver, "snippet": snippet}, sort_keys=True).encode("utf-8")
    ).hexdigest()

    return {
        "episode_id": script.episode_id,
        "render_version": render_ver,
        "video_path": str(video_path),
        "cover_path": str(cover_path) if cover_path.is_file() else "",
        "has_cover": cover_path.is_file(),
        "has_srt": srt_path.is_file(),
        "srt_path": str(srt_path) if srt_path.is_file() else "",
        "snippet": snippet,
        "preview_key": preview_key,
        "existing_receipt": existing_receipt,
    }


def preflight_explainer_youtube_upload(
    script: ExplainerScript,
    ep_out: Path,
    *,
    title: str | None = None,
    description: str | None = None,
    tags: list[str] | None = None,
) -> dict[str, Any]:
    config = oauth_config()
    connection = load_connection(config)
    if not connection:
        raise YouTubePublishError("请先在「设置与环境 → 发布账号」连接 Google / YouTube 账号。")
    payload = build_explainer_youtube_payload(
        script, ep_out, title=title, description=description, tags=tags
    )
    if payload.get("existing_receipt"):
        vid = payload["existing_receipt"].get("video_id") or "已有视频"
        raise YouTubePublishError(f"当前成片版本已上传至 YouTube（{vid}），不会重复上传。")
    return {**payload, "connection_id": connection["id"]}


def publish_explainer_to_youtube(
    script: ExplainerScript,
    ep_out: Path,
    *,
    title: str | None = None,
    description: str | None = None,
    tags: list[str] | None = None,
    privacy_status: str = "private",
    on_log: Callable[[str], None] | None = None,
    on_progress: Callable[[float, str], None] | None = None,
) -> dict[str, Any]:
    prepared = preflight_explainer_youtube_upload(
        script, ep_out, title=title, description=description, tags=tags
    )
    out_dir = Path(ep_out).resolve()
    render_ver = prepared["render_version"]
    state_path = _youtube_state_path(out_dir, render_ver)
    cover = out_dir / "cover.jpg"
    return publish_video_file(
        video_path=Path(prepared["video_path"]),
        cover_path=cover if cover.is_file() else None,
        state_path=state_path,
        edition=script.episode_id,
        render_version=render_ver,
        snippet=prepared["snippet"],
        connection_id=prepared["connection_id"],
        privacy_status=privacy_status,
        target_label="explainer_youtube",
        on_log=on_log,
        on_progress=on_progress,
    )


__all__ = [
    "YouTubePublishError",
    "build_explainer_youtube_payload",
    "load_explainer_youtube_history",
    "preflight_explainer_youtube_upload",
    "publish_explainer_to_youtube",
    "youtube_status",
]
