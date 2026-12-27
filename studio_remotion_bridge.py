"""Remotion Tier-1 Studio bridge for News Briefings and Leaderboard Editions.

Converts any aligned briefing/leaderboard edition (`Brief`, `Script`, `clips`,
`voice` samples, `screens/`, `charts/`, `chart_data.json`) into a frame-accurate
Remotion `ExplainerTimelineProps` payload and renders `video.mp4` + `cover.jpg`
with zero extra LLM or image/video API cost.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from channels import channel_for_brief
from explainer.alignment import compute_voice_rms_envelope, compute_voice_visemes
from explainer.render import (
    STUDIO_DIR,
    _scene_outgoing_pad_frames,
    _timeline_has_transitions,
    concat_scene_mp4s,
    concat_scene_mp4s_with_transitions,
)
from media_utils import resolve_ffmpeg

_POSITIVE_RE = re.compile(
    r"(批准|获批|通过|突破|暴涨|第一|领先|居首|发布|上线|开源|融资|创新高|夺冠|领跑|增长|利好|升级|launch|approv|record|breakthrough|surge|open[- ]source|win|top\s*#?1)",
    re.IGNORECASE,
)
_ALERT_RE = re.compile(
    r"(裁员|暴跌|下滑|漏洞|罚款|召回|警告|延期|停产|危机|起诉|封禁|亏损|过载|断供|layoff|crash|fine|recall|delay|warning|lawsuit|breach|ban|drop)",
    re.IGNORECASE,
)
_DEBATE_RE = re.compile(
    r"(分化|对比|争议|博弈|竞争|对手|压力|挑战|抉择|价差|vs\.?|versus|debate|rival|pressure|diverge)",
    re.IGNORECASE,
)


def _infer_story_mood(text: str) -> tuple[str, str]:
    """Return `(line_mood, mascot_pose)` from headline + narration text without LLM calls."""
    s = (text or "").strip()
    if _ALERT_RE.search(s):
        return ("sweat", "sweat")
    if _DEBATE_RE.search(s):
        return ("think", "shrug")
    if _POSITIVE_RE.search(s):
        return ("excited", "sparkle")
    return ("explain", "point")


def _truncate_text(text: str, limit: int) -> str:
    clean = " ".join((text or "").split())
    if len(clean) <= limit:
        return clean
    return clean[: max(1, limit - 1)].rstrip() + "…"


def _file_sha256_prefix(path: Path, length: int = 12) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(512 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()[:length]


def _copy_atomic(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dst.parent) as tmp:
        tmp_f = Path(tmp) / src.name
        try:
            os.link(src, tmp_f)
        except OSError:
            shutil.copy2(src, tmp_f)
        tmp_f.replace(dst)


def _resolve_story_image(materials_dir: Path, story_source: Any) -> Path | None:
    """Locate the best existing local evidence/chart screenshot for a briefing story."""
    if not materials_dir or not materials_dir.is_dir():
        return None
    candidates: list[str] = []
    ev_img = str(getattr(story_source, "evidence_image", "") or "").strip()
    if ev_img:
        candidates.append(ev_img)
    sid = str(getattr(story_source, "id", "") or "").strip()
    if sid:
        candidates.extend(
            [
                f"charts/{sid}.png",
                f"screens/{sid}-source.png",
                f"screens/{sid}-digest.png",
            ]
        )
    root = materials_dir.resolve()
    for rel in candidates:
        norm = rel.replace("\\", "/").lstrip("/")
        if ".." in Path(norm).parts:
            continue
        cand = (root / norm).resolve()
        if cand.is_relative_to(root) and cand.is_file() and cand.stat().st_size > 256:
            return cand
    return None


def _probe_image_aspect(path: Path | None) -> float:
    """Return image width / height ratio (defaults to 16/9 on read error)."""
    if path is None or not path.is_file():
        return 16.0 / 9.0
    try:
        from PIL import Image

        with Image.open(path) as im:
            w, h = im.size
            if h > 0:
                return float(w) / float(h)
    except Exception:
        pass
    return 16.0 / 9.0


def _stage_story_image(
    src_img: Path,
    bundle_slug: str,
    story_id: str,
    *,
    studio_dir: Path | None = None,
    stage_assets: bool = True,
) -> str:
    """Stage a local edition screenshot under `explainer_studio/public/episode_media/<bundle_slug>/`."""
    safe_id = re.sub(r"[^A-Za-z0-9._-]+", "_", story_id or src_img.stem).strip("_") or "img"
    ext = src_img.suffix.lower() if src_img.suffix else ".png"
    filename = f"{safe_id}{ext}"
    rel_path = f"episode_media/{bundle_slug}/{filename}"
    if not stage_assets:
        return rel_path
    dest = ((studio_dir or STUDIO_DIR) / "public" / rel_path).resolve()
    if not dest.is_file() or _file_sha256_prefix(dest) != _file_sha256_prefix(src_img):
        _copy_atomic(src_img, dest)
    return rel_path


def _load_chart_data(materials_dir: Path) -> dict[str, Any]:
    if not materials_dir or not materials_dir.is_dir():
        return {}
    path = materials_dir / "chart_data.json"
    if not path.is_file():
        return {}
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _map_leaderboard_side_cards(raw_cards: Any) -> list[dict[str, str]]:
    if not isinstance(raw_cards, list):
        return []
    out: list[dict[str, str]] = []
    for card in raw_cards[:3]:
        if not isinstance(card, dict):
            continue
        kind = str(card.get("kind") or "stat").strip()
        title = str(card.get("title") or "").strip()
        if kind == "spotlight":
            model = str(card.get("model") or "").strip()
            badge = str(card.get("badge") or "").strip()
            val = f"{model} {badge}".strip() or badge or model
            detail = str(card.get("subtitle") or "").strip()
        elif kind == "mini_list":
            items = [it for it in (card.get("items") or []) if isinstance(it, dict)]
            if not items:
                continue
            top = items[0]
            top_name = _truncate_text(str(top.get("name") or ""), 18)
            top_score = str(top.get("score") or "")
            val = f"{top_name} · {top_score}".strip(" ·")
            rest = [
                f"#{it.get('rank', i + 2)} {_truncate_text(str(it.get('name') or ''), 14)} ({it.get('score', '')})"
                for i, it in enumerate(items[1:3])
            ]
            detail = " / ".join(rest)
        else:
            val = str(card.get("value") or "").strip()
            detail = str(card.get("subtitle") or card.get("detail") or "").strip()
        if title and val:
            out.append({"title": title, "value": val, "detail": detail})
    return out


def _build_leaderboard_scene_spec(
    *,
    chart_entry: dict[str, Any],
    source: Any,
    story: Any,
    section_short: str,
    staged_img: str,
    mascot_pose: str,
    lang: str,
) -> tuple[str, str, str, str, dict[str, Any], dict[str, Any]]:
    """Map one `chart_data.json` leaderboard entry into a native Tier-1 Remotion scene."""
    is_en = lang == "en"
    headline = str(getattr(story, "headline", "") or getattr(source, "topic", "")).strip()
    source_name = str(getattr(source, "source", "") or "").strip()

    # 1) Ranked bar chart (`lb-usage`, `lb-coding`, etc.) -> 3D Isometric Ranking Towers
    raw_rows = chart_entry.get("rows")
    if isinstance(raw_rows, list) and raw_rows:
        bars: list[dict[str, Any]] = []
        for idx, row in enumerate(raw_rows[:6]):
            if not isinstance(row, dict):
                continue
            name = str(row.get("name") or f"#{idx + 1}").strip()
            creator = str(row.get("creator") or "").strip()
            try:
                score = float(row.get("score", 0))
            except (TypeError, ValueError):
                score = float(max(10, 100 - idx * 12))
            display_score = str(row.get("display_score") or f"{score:g}").strip()
            badge = str(row.get("badge") or "").strip()
            if not badge and row.get("is_open"):
                badge = "OPEN" if is_en else "开源"
            is_hi = bool(row.get("highlight")) or idx == 0
            bars.append(
                {
                    "label": name,
                    "sublabel": creator,
                    "value": score,
                    "displayValue": display_score,
                    "badge": badge,
                    "highlight": is_hi,
                    "tone": "gold" if idx == 0 else ("emerald" if idx == 1 else ("blue" if idx == 2 else "slate")),
                }
            )
        side_cards = _map_leaderboard_side_cards(chart_entry.get("side_cards"))
        props = {
            "badge": f"{section_short} · {source_name}" if source_name else section_short,
            "mode": "ranking",
            "title": headline,
            "subtitle": str(chart_entry.get("subtitle") or "").strip(),
            "unitLabel": str(chart_entry.get("unit_label") or "").strip(),
            "bars": bars,
            "sideCards": side_cards,
            "stampText": "TOP RANKING" if is_en else "实时榜单",
        }
        mascot = {
            "enabled": True,
            "position": "bottom_right",
            "defaultPose": "sparkle" if mascot_pose == "point" else mascot_pose,
            "scale": 0.88,
        }
        return ("ThreeDMetricScene", "dark_slate", "minimal", "fade", props, mascot)

    # 2) Two-column divergence (`lb-divergence`) -> Chalkboard Lightning Showdown
    left_rows = chart_entry.get("left_rows")
    right_rows = chart_entry.get("right_rows")
    if isinstance(left_rows, list) and isinstance(right_rows, list) and left_rows and right_rows:
        left_pts = [
            f"#{r.get('rank', i + 1)} {_truncate_text(str(r.get('name') or ''), 20)} · {r.get('metric', '')}"
            for i, r in enumerate(left_rows[:4])
            if isinstance(r, dict)
        ]
        right_pts = [
            f"#{r.get('rank', i + 1)} {_truncate_text(str(r.get('name') or ''), 20)} · {r.get('metric', '')}"
            for i, r in enumerate(right_rows[:4])
            if isinstance(r, dict)
        ]
        props = {
            "leftTitle": str(chart_entry.get("left_title") or "智力跑分 Top 5"),
            "leftSubtitle": str(chart_entry.get("left_subtitle") or ""),
            "leftBadge": "BENCHMARK",
            "leftIcon": "brain",
            "leftPoints": left_pts,
            "leftTag": "跑分领跑" if not is_en else "TOP SCORE",
            "rightTitle": str(chart_entry.get("right_title") or "真实调用 Top 5"),
            "rightSubtitle": str(chart_entry.get("right_subtitle") or ""),
            "rightBadge": "REAL USAGE",
            "rightIcon": "rocket",
            "rightPoints": right_pts,
            "rightTag": "高频主力" if not is_en else "HIGH VOLUME",
            "stampText": str(chart_entry.get("center_badge") or "CONTRAST"),
            "bottomNote": str(chart_entry.get("center_sub") or headline),
        }
        mascot = {"enabled": True, "position": "bottom_right", "defaultPose": "shrug", "scale": 0.88}
        return ("ChalkboardDiagramScene", "chalkboard", "minimal", "wipe", props, mascot)

    # 3) Actionable scenario picks (`lb-picks`) -> 2x2 TakeawaySheetScene
    raw_cards = chart_entry.get("cards")
    if isinstance(raw_cards, list) and raw_cards:
        cards = []
        for idx, c in enumerate(raw_cards[:4]):
            if not isinstance(c, dict):
                continue
            tag = str(c.get("tag") or f"0{idx + 1}").strip()
            models = str(c.get("models") or "").strip()
            metric = str(c.get("metric") or "").strip()
            reason = str(c.get("reason") or "").strip()
            body = f"[{metric}] {reason}" if metric else reason
            cards.append(
                {
                    "badge": _truncate_text(tag, 20),
                    "title": _truncate_text(models, 34) or tag,
                    "body": _truncate_text(body, 96),
                    "highlight": idx == 0,
                }
            )
        props = {
            "headline": headline,
            "stampText": "WEEKLY PICKS" if is_en else "本周抄作业",
            "footerNote": str(chart_entry.get("footer_note") or "").strip(),
            "cards": cards,
        }
        mascot = None
        return ("TakeawaySheetScene", "paper", "minimal", "slide", props, mascot)

    # 4) Value quadrant scatter (`lb-value`) -> Pinned Chart Scrapbook OR 3D Pareto Top-6
    raw_points = chart_entry.get("points")
    callouts = [c for c in (chart_entry.get("callouts") or []) if isinstance(c, dict)]
    if staged_img:
        sticky = ""
        if len(callouts) >= 2:
            sticky = f"{callouts[1].get('tag', '')}: {callouts[1].get('metric', '')}".strip(": ")
        elif callouts:
            sticky = str(callouts[0].get("tag") or "")
        props = {
            "badge": f"{section_short} · {source_name}",
            "worldTitle": f"PARETO FRONTIER · {section_short}",
            "pullOutAtEnd": False,
            "stops": [
                {
                    "id": str(getattr(source, "id", "lb-value")),
                    "year": section_short,
                    "title": headline,
                    "body": _truncate_text(str(getattr(source, "evidence_text", "") or ""), 90),
                    "imageFile": staged_img,
                    "imageFit": "contain",
                    "sourceLabel": source_name or "PARETO CHART",
                    "stickyNote": _truncate_text(sticky, 24) if sticky else "",
                    "tone": "dark",
                }
            ],
        }
        mascot = {"enabled": True, "position": "bottom_right", "defaultPose": "point", "scale": 0.88}
        return ("ScrapbookDeskScene", "scrapbook", "minimal", "slide", props, mascot)

    if isinstance(raw_points, list) and raw_points:
        pareto = [pt for pt in raw_points if isinstance(pt, dict) and pt.get("is_pareto")]
        chosen = (pareto or [pt for pt in raw_points if isinstance(pt, dict)])[:6]
        chosen.sort(key=lambda pt: float(pt.get("score") or 0), reverse=True)
        bars = [
            {
                "label": str(pt.get("short_name") or pt.get("name") or ""),
                "sublabel": f"${float(pt.get('price') or 0):.2f}/1M",
                "value": float(pt.get("score") or 0),
                "displayValue": f"{float(pt.get('score') or 0):.1f}",
                "badge": "PARETO" if pt.get("is_pareto") else "",
                "highlight": idx == 0 or pt.get("role") == "value_pick",
            }
            for idx, pt in enumerate(chosen)
        ]
        side_cards = [
            {
                "title": str(c.get("tag") or ""),
                "value": str(c.get("metric") or c.get("model") or ""),
                "detail": f"{c.get('model', '')} · {c.get('note', '')}".strip(" ·"),
            }
            for c in callouts[:3]
        ]
        props = {
            "badge": f"{section_short} · {source_name}",
            "mode": "ranking",
            "title": headline,
            "subtitle": str(chart_entry.get("y_label") or ""),
            "unitLabel": "SCORE",
            "bars": bars,
            "sideCards": side_cards,
        }
        mascot = {"enabled": True, "position": "bottom_right", "defaultPose": "sparkle", "scale": 0.88}
        return ("ThreeDMetricScene", "dark_slate", "minimal", "fade", props, mascot)

    # Generic fallback
    return (
        "TalkingHostScene",
        "cinema",
        "none",
        "fade",
        {"character": "momo", "eyebrow": section_short, "headline": headline, "defaultPose": "base"},
        {},
    )


def _group_clips_into_scene_runs(clips: list[Any]) -> list[list[Any]]:
    """Group contiguous `story` clips sharing the same `story_index` into one visual scene."""
    runs: list[list[Any]] = []
    for clip in clips:
        if (
            runs
            and clip.kind == "story"
            and runs[-1][0].kind == "story"
            and clip.story_index == runs[-1][0].story_index
        ):
            runs[-1].append(clip)
        else:
            runs.append([clip])
    return runs


def _clip_captions_to_timeline(
    clip: Any,
    *,
    rate: int,
    fps: int,
    clip_end_frame: int,
) -> list[dict[str, Any]]:
    raw_caps = list(getattr(clip, "captions", None) or [])
    if not raw_caps:
        return []
    audio_end_f = min(clip_end_frame, round((clip.start + len(clip.samples)) * fps / rate))
    out: list[dict[str, Any]] = []
    for idx, (f_start, text) in enumerate(raw_caps):
        s_f = int(f_start)
        if idx + 1 < len(raw_caps):
            e_f = max(s_f + 1, int(raw_caps[idx + 1][0]))
        else:
            e_f = max(s_f + 1, audio_end_f)
        out.append({"text": str(text), "start_frame": s_f, "end_frame": e_f})
    return out


def build_studio_timeline(
    brief: Any,
    script: Any,
    clips: list[Any],
    voice: np.ndarray,
    rate: int,
    materials_dir: Path,
    *,
    story_entries: list[dict[str, Any]] | None = None,
    lang: str = "zh",
    fps: int = 30,
    studio_dir: Path | None = None,
    stage_assets: bool = True,
    studio_character: str = "momo",
    studio_host_mode: str = "every_3",
    studio_mascot: bool = True,
    studio_transitions: bool = True,
) -> dict[str, Any]:
    """Convert an aligned news briefing or leaderboard edition into `ExplainerTimelineProps`."""
    if not clips:
        raise ValueError("clips must not be empty.")

    eff_char = (studio_character or "momo").strip() or "momo"
    eff_host_mode = (
        studio_host_mode if studio_host_mode in ("every_3", "bookends", "off") else "every_3"
    )
    eff_mascot = bool(studio_mascot)
    eff_transitions = bool(studio_transitions)

    is_en = lang == "en"
    ch = channel_for_brief(brief)
    channel_label = ch.label_en if is_en else ch.label_zh
    issue_date_str = brief.date.isoformat()
    total_samples = int(clips[-1].stop)
    total_frames = max(1, round(total_samples * fps / rate))
    voice_rms_all = compute_voice_rms_envelope(voice, rate, fps, total_frames)
    voice_viseme_all = compute_voice_visemes(
        voice, rate, fps, total_frames, rms_envelope=voice_rms_all
    )

    # Deterministic per-edition staging folder under explainer_studio/public/episode_media/
    slug_seed = f"{brief.channel}:{issue_date_str}:{len(brief.stories)}:{script.stories[0].headline if script.stories else ''}"
    slug_hash = hashlib.sha1(slug_seed.encode("utf-8")).hexdigest()[:10]
    bundle_slug = f"briefing_{brief.channel}_{issue_date_str}_{slug_hash}"

    chart_data = _load_chart_data(materials_dir)
    entries_by_index: dict[int, dict[str, Any]] = {
        int(e["index"]): e for e in (story_entries or []) if "index" in e
    }

    runs = _group_clips_into_scene_runs(clips)
    scenes: list[dict[str, Any]] = []
    chapters: list[dict[str, Any]] = []
    story_counter = 0

    for run_idx, run in enumerate(runs):
        first_clip = run[0]
        last_clip = run[-1]
        kind = str(first_clip.kind)
        start_f = round(first_clip.start * fps / rate)
        end_f = round(last_clip.stop * fps / rate)
        if scenes:
            start_f = scenes[-1]["end_frame"]
        if run_idx == len(runs) - 1:
            end_f = max(start_f + 1, total_frames)
        dur_f = max(1, end_f - start_f)
        scene_rms = voice_rms_all[start_f:end_f]
        if len(scene_rms) < dur_f:
            scene_rms = scene_rms + [0.0] * (dur_f - len(scene_rms))
        scene_viseme = voice_viseme_all[start_f:end_f]
        if len(scene_viseme) < dur_f:
            scene_viseme = scene_viseme + [0] * (dur_f - len(scene_viseme))

        lines_json: list[dict[str, Any]] = []
        full_text_parts: list[str] = []
        for l_idx, c_item in enumerate(run):
            c_start_f = round(c_item.start * fps / rate)
            c_end_f = max(c_start_f + 1, round(c_item.stop * fps / rate))
            c_audio_end_f = min(
                c_end_f,
                max(c_start_f + 1, round((c_item.start + len(c_item.samples)) * fps / rate)),
            )
            full_text_parts.append(str(c_item.line or ""))
            lines_json.append(
                {
                    "id": f"l_{run_idx}_{l_idx}",
                    "text": str(c_item.line or ""),
                    "mood": "",
                    "start_frame": c_start_f,
                    "end_frame": c_end_f,
                    "audio_start_frame": c_start_f,
                    "audio_end_frame": c_audio_end_f,
                    "captions": _clip_captions_to_timeline(
                        c_item, rate=rate, fps=fps, clip_end_frame=c_end_f
                    ),
                    "cues": {},
                    "cues_abs": {},
                }
            )
        combined_text = " ".join(full_text_parts)

        # Default scene metadata
        sid = f"b{run_idx + 1:02d}_{kind}"
        chapter_title = channel_label
        title = ""
        subtitle = ""
        component = "TalkingHostScene"
        surface = "cinema"
        chrome = "none"
        transition: str = "fade" if (run_idx > 0 and dur_f >= 24) else "none"
        mascot: dict[str, Any] | None = None
        props: dict[str, Any] = {}

        if kind == "opening":
            bullets = [
                _truncate_text(str(e.get("headline") or ""), 28)
                for e in (story_entries or [])[:4]
                if str(e.get("headline") or "").strip()
            ]
            if not bullets:
                bullets = [_truncate_text(st.headline, 28) for st in script.stories[:4]]
            top_hl = (
                f"{channel_label} · 今日速览"
                if not is_en
                else f"{channel_label} · Today's Brief"
            )
            sub = (
                f"本期精选 {len(brief.stories)} 条核心动态"
                if not is_en
                else f"{len(brief.stories)} curated stories for {issue_date_str}"
            )
            chapter_title = "开场导览" if not is_en else "Opening"
            title = top_hl
            subtitle = sub
            transition = "none"
            if eff_host_mode == "off":
                component = "KineticTitleScene"
                surface = "dark_slate"
                chrome = "none"
                props = {
                    "eyebrow": f"{channel_label} · {issue_date_str}",
                    "headline": top_hl,
                    "subtitle": " · ".join(bullets[:2]) if bullets else sub,
                    "accent": "amber",
                }
            else:
                component = "TalkingHostScene"
                surface = "cinema"
                chrome = "none"
                props = {
                    "character": eff_char,
                    "eyebrow": f"{channel_label} · {issue_date_str}",
                    "headline": top_hl,
                    "subhead": sub,
                    "bullets": bullets,
                    "callout": (
                        "点击下方章节进度条可一键直达单条热点"
                        if not is_en
                        else "Use chapter markers below to jump to any story"
                    ),
                    "stampText": "LIVE BRIEF" if is_en else "今日速递",
                    "defaultPose": "excited",
                    "poseCues": [{"frame": max(18, dur_f // 3), "pose": "base"}],
                }
            for ln in lines_json:
                ln["mood"] = "excited"

        elif kind == "section":
            sec_meta = getattr(first_clip, "section_meta", None) or ("", 1, 1, [])
            sec_name = str(sec_meta[0] or "板块切换")
            sec_idx = int(sec_meta[1] or 1)
            sec_total = int(sec_meta[2] or 1)
            sec_headlines = list(sec_meta[3] or [])
            chapter_title = sec_name
            title = sec_name
            subtitle = _truncate_text(" / ".join(sec_headlines[:2]), 48)
            component = "KineticTitleScene"
            surface = "dark_slate"
            chrome = "none"
            transition = "fade" if dur_f >= 24 else "none"
            props = {
                "eyebrow": f"SECTION {sec_idx:02d} / {sec_total:02d}",
                "headline": sec_name,
                "subtitle": subtitle,
                "accent": "amber",
            }

        elif kind == "closing":
            chapter_title = "尾声总结" if not is_en else "Closing"
            title = "本期简讯播报完毕" if not is_en else "That's Today's Briefing"
            subtitle = (
                f"全部 {len(brief.stories)} 条原始信源已整理在简介区"
                if not is_en
                else f"All {len(brief.stories)} sources are linked below"
            )
            transition = "fade" if dur_f >= 24 else "none"
            if eff_host_mode == "off":
                component = "KineticTitleScene"
                surface = "dark_slate"
                chrome = "none"
                props = {
                    "eyebrow": f"{channel_label} · {issue_date_str}",
                    "headline": title,
                    "subtitle": subtitle,
                    "accent": "emerald",
                }
            else:
                component = "TalkingHostScene"
                surface = "cinema"
                chrome = "none"
                props = {
                    "character": eff_char,
                    "eyebrow": f"{channel_label} · {issue_date_str}",
                    "headline": title,
                    "subhead": subtitle,
                    "callout": (
                        "感谢收看！一键三连关注，下期带你看最新科技动态"
                        if not is_en
                        else "Thanks for watching! Subscribe for the next briefing."
                    ),
                    "stampText": "SEE YOU!" if is_en else "下期再见 ✓",
                    "defaultPose": "excited",
                }
            for ln in lines_json:
                ln["mood"] = "excited"

        else:
            # Main Story Scene (either Leaderboard chart_data OR News Briefing clipping)
            s_idx = int(first_clip.story_index or 0)
            source = brief.stories[s_idx]
            story = script.stories[s_idx]
            entry = entries_by_index.get(s_idx, {})
            section_short = str(
                entry.get("section_short")
                or getattr(source, "section", "")
                or channel_label
            ).strip()
            metric_callout = str(entry.get("metric") or "").strip()
            line_mood, mascot_pose = _infer_story_mood(f"{story.headline} {combined_text}")
            for ln in lines_json:
                ln["mood"] = line_mood

            sid = f"s{story_counter + 1:02d}_{re.sub(r'[^A-Za-z0-9_-]+', '_', str(source.id))}"
            chapter_title = f"{story_counter + 1:02d} · {section_short}"
            title = str(story.headline or source.topic).strip()
            subtitle = str(source.source or "").strip()

            raw_img = _resolve_story_image(materials_dir, source)
            img_aspect = _probe_image_aspect(raw_img)
            is_wide_clipping = img_aspect >= 2.4
            staged_img = (
                _stage_story_image(
                    raw_img,
                    bundle_slug,
                    str(source.id),
                    studio_dir=studio_dir,
                    stage_assets=stage_assets,
                )
                if raw_img is not None
                else ""
            )

            cd_entry = chart_data.get(str(source.id))
            if isinstance(cd_entry, dict) and cd_entry:
                component, surface, chrome, transition, props, mascot = (
                    _build_leaderboard_scene_spec(
                        chart_entry=cd_entry,
                        source=source,
                        story=story,
                        section_short=section_short,
                        staged_img=staged_img,
                        mascot_pose=mascot_pose,
                        lang=lang,
                    )
                )
            elif staged_img and story_counter % 3 == 2 and (
                not is_wide_clipping or eff_host_mode == "every_3"
            ):
                concise_body = _truncate_text(
                    combined_text or str(story.deck or getattr(source, "evidence_text", "")),
                    88,
                )
                if is_wide_clipping:
                    # Every 3rd text-clipping news story: bring host back at the studio desk for rhythm!
                    component = "TalkingHostScene"
                    surface = "cinema"
                    chrome = "none"
                    transition = "fade"
                    stats_cards = (
                        [
                            {
                                "label": section_short,
                                "value": _truncate_text(metric_callout, 14),
                                "sublabel": str(getattr(source, "source", "") or ""),
                                "tone": "amber" if mascot_pose != "sweat" else "red",
                            }
                        ]
                        if metric_callout
                        else []
                    )
                    host_bullets = [
                        _truncate_text(str(f), 36)
                        for f in (list(getattr(story, "highlights", []) or []) + list(getattr(source, "facts", []) or []))
                        if str(f).strip()
                    ][:2]
                    props = {
                        "character": eff_char,
                        "eyebrow": f"#{story_counter + 1:02d} · {section_short} · {source.source}",
                        "headline": _truncate_text(title, 30),
                        "subhead": "",
                        "stats": stats_cards,
                        "bullets": [] if stats_cards else host_bullets,
                        "callout": concise_body,
                        "stampText": (
                            ("HIGHLIGHT" if is_en else "重点关注")
                            if mascot_pose == "sparkle"
                            else ""
                        ),
                        "defaultPose": (
                            "excited"
                            if mascot_pose == "sparkle"
                            else ("think" if mascot_pose in ("sweat", "shrug") else "base")
                        ),
                    }
                    mascot = None
                else:
                    # True 16:9 / 4:3 webpage capture: crisp browser showcase with real story bullets
                    real_bullets = [
                        _truncate_text(str(f), 44)
                        for f in (list(getattr(story, "highlights", []) or []) + list(getattr(source, "facts", []) or []))
                        if str(f).strip()
                    ][:3]
                    component = "MediaShowcaseScene"
                    surface = "paper"
                    chrome = "minimal"
                    transition = "fade"
                    props = {
                        "badge": f"#{story_counter + 1:02d} · {section_short}",
                        "imageFile": staged_img,
                        "videoFile": "",
                        "browserUrl": str(getattr(source, "url", "") or ""),
                        "caption": _truncate_text(title, 44),
                        "sourceLabel": str(getattr(source, "source", "") or ""),
                        "layout": "split",
                        "kenBurns": True,
                        "calloutTitle": _truncate_text(title, 32),
                        "calloutBody": concise_body,
                        "fallbackBullets": real_bullets or [concise_body],
                    }
                    mascot = {
                        "enabled": True,
                        "position": "bottom_right",
                        "defaultPose": mascot_pose,
                        "scale": 0.86,
                    }
            elif staged_img:
                concise_body = _truncate_text(
                    combined_text or str(story.deck or getattr(source, "evidence_text", "")),
                    92,
                )
                # Flagship 2.5D Scrapbook Desk evidence clipping with zero-crop strip mode for wide quotes!
                component = "ScrapbookDeskScene"
                surface = "scrapbook"
                chrome = "minimal"
                transition = "slide" if story_counter % 2 == 0 else "wipe"
                stamp_text = ""
                if mascot_pose == "sparkle":
                    stamp_text = "HIGHLIGHT" if is_en else "重点突破"
                elif mascot_pose == "sweat":
                    stamp_text = "ALERT !" if is_en else "风险警示"
                highlight_line = metric_callout or (
                    _truncate_text(str(story.highlights[0]), 26)
                    if getattr(story, "highlights", None)
                    else ""
                )
                props = {
                    "badge": f"{channel_label} · #{story_counter + 1:02d}",
                    "worldTitle": f"{channel_label} · {issue_date_str}",
                    "pullOutAtEnd": False,
                    "stops": [
                        {
                            "id": str(source.id),
                            "year": f"#{story_counter + 1:02d} · {section_short}",
                            "title": _truncate_text(title, 42),
                            "body": concise_body,
                            "highlight": highlight_line if is_wide_clipping else "",
                            "imageFile": staged_img,
                            "imageFit": "clipping" if is_wide_clipping else "cover",
                            "sourceLabel": str(getattr(source, "source", "") or ""),
                            "stickyNote": _truncate_text(
                                metric_callout or section_short, 20
                            ),
                            "tone": "cream" if story_counter % 2 == 0 else "kraft",
                            "stampText": stamp_text,
                        }
                    ],
                }
                mascot = {
                    "enabled": True,
                    "position": "bottom_right",
                    "defaultPose": mascot_pose,
                    "scale": 0.9,
                }
            else:
                # No screenshot available: crisp anchor studio update (or kinetic card when host is off)
                if eff_host_mode == "off":
                    component = "ScrapbookDeskScene"
                    surface = "scrapbook"
                    chrome = "minimal"
                    transition = "slide"
                    props = {
                        "badge": f"{channel_label} · #{story_counter + 1:02d}",
                        "worldTitle": f"{channel_label} · {issue_date_str}",
                        "pullOutAtEnd": False,
                        "stops": [
                            {
                                "id": str(source.id),
                                "year": f"#{story_counter + 1:02d} · {section_short}",
                                "title": _truncate_text(title, 42),
                                "body": _truncate_text(combined_text, 108),
                                "highlight": _truncate_text(metric_callout, 24) if metric_callout else "",
                                "sourceLabel": str(getattr(source, "source", "") or ""),
                                "stickyNote": _truncate_text(metric_callout or section_short, 20),
                                "tone": "cream" if story_counter % 2 == 0 else "kraft",
                            }
                        ],
                    }
                    mascot = {
                        "enabled": True,
                        "position": "bottom_right",
                        "defaultPose": mascot_pose,
                        "scale": 0.9,
                    }
                else:
                    component = "TalkingHostScene"
                    surface = "cinema"
                    chrome = "none"
                    transition = "fade"
                    stats_cards = (
                        [
                            {
                                "label": section_short,
                                "value": _truncate_text(metric_callout, 14),
                                "sublabel": str(getattr(source, "source", "") or ""),
                                "tone": "amber" if mascot_pose != "sweat" else "red",
                            }
                        ]
                        if metric_callout
                        else []
                    )
                    props = {
                        "character": eff_char,
                        "eyebrow": f"#{story_counter + 1:02d} · {section_short}",
                        "headline": _truncate_text(title, 34),
                        "subhead": str(getattr(source, "source", "") or ""),
                        "stats": stats_cards,
                        "callout": _truncate_text(combined_text, 78),
                        "defaultPose": "excited" if mascot_pose == "sparkle" else ("think" if mascot_pose in ("sweat", "shrug") else "base"),
                    }
                    mascot = None

            if dur_f < 24:
                transition = "none"
            story_counter += 1

        # Apply studio master switches cleanly to every scene
        if not eff_transitions:
            transition = "none"
        if not eff_mascot:
            mascot = None
        elif isinstance(mascot, dict):
            mascot = {**mascot, "character": eff_char}
        if component == "TalkingHostScene":
            props["character"] = eff_char

        chapter_idx = len(chapters)
        chapters.append(
            {
                "index": chapter_idx,
                "title": chapter_title,
                "start_frame": start_f,
            }
        )
        scenes.append(
            {
                "id": sid,
                "component": component,
                "chapter": chapter_title,
                "chapter_index": chapter_idx,
                "title": title,
                "subtitle": subtitle,
                "surface": surface,
                "chrome": chrome,
                "transition": transition if run_idx > 0 else "none",
                "mascot": mascot,
                "voice_rms": scene_rms,
                "voice_viseme": scene_viseme,
                "props": props,
                "start_frame": start_f,
                "end_frame": end_f,
                "duration_frames": dur_f,
                "cues": {},
                "cues_abs": {},
                "lines": lines_json,
            }
        )

    lead_headline = (
        _truncate_text(script.stories[0].headline, 24)
        if script.stories
        else f"{channel_label} · {issue_date_str}"
    )
    return {
        "episode_id": bundle_slug,
        "series_title": channel_label,
        "episode_number": issue_date_str,
        "title": f"{channel_label} · {issue_date_str} | {lead_headline}",
        "cover_headline": lead_headline,
        "cover_highlight": lead_headline[:4],
        "cover_badge": f"{channel_label} · {issue_date_str}",
        "fps": fps,
        "width": 1920,
        "height": 1080,
        "total_frames": total_frames,
        "duration_sec": round(total_frames / fps, 3),
        "speaker": "studio_host",
        "visual_style": "studio",
        "studio_character": eff_char,
        "chapters": chapters,
        "scenes": scenes,
    }


def render_studio_broadcast(
    *,
    brief: Any,
    script: Any,
    clips: list[Any],
    voice: np.ndarray,
    mix_wav: Path,
    rate: int,
    out_folder: Path,
    materials_dir: Path,
    story_entries: list[dict[str, Any]],
    audio_filter: str,
    video_encoder: list[str],
    chapter_file: Path | None = None,
    lang: str = "zh",
    fps: int = 30,
    studio_dir: Path | None = None,
    studio_character: str = "momo",
    studio_host_mode: str = "every_3",
    studio_mascot: bool = True,
    studio_transitions: bool = True,
    report_fn: Callable[..., None] | None = None,
) -> Path:
    """Render a 16:9 briefing/leaderboard edition with Remotion Tier-1 Studio + FFmpeg mux."""
    if report_fn:
        report_fn("render", done=0, total=3, note="编排 Remotion 演播室时间线")

    timeline = build_studio_timeline(
        brief,
        script,
        clips,
        voice,
        rate,
        materials_dir,
        story_entries=story_entries,
        lang=lang,
        fps=fps,
        studio_dir=studio_dir,
        stage_assets=True,
        studio_character=studio_character,
        studio_host_mode=studio_host_mode,
        studio_mascot=studio_mascot,
        studio_transitions=studio_transitions,
    )
    timeline_path = out_folder / "studio_timeline.json"
    timeline_path.write_text(
        json.dumps(timeline, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    from explainer.render import (
        _prune_stale_cache,
        build_scene_render_props,
        compute_studio_source_digest,
        run_remotion_batch,
        scene_cache_hash,
    )

    scenes = timeline.get("scenes") or []
    total_scenes = len(scenes)
    has_transitions = _timeline_has_transitions(timeline)
    studio_digest = compute_studio_source_digest(studio_dir=studio_dir)
    scene_cache_dir = materials_dir / ".editor" / "studio_scene_cache"
    scene_cache_dir.mkdir(parents=True, exist_ok=True)
    active_cache_names: set[str] = set()

    with tempfile.TemporaryDirectory(dir=out_folder) as scratch_str:
        scratch = Path(scratch_str)
        raw_mp4 = scratch / "studio_raw.mp4"
        scene_clips: list[Path] = []
        batch_jobs: list[dict[str, Any]] = []
        job_index_map: dict[str, int] = {}

        for idx, sc in enumerate(scenes):
            sid = str(sc.get("id") or f"scene_{idx:02d}")
            pad_f = _scene_outgoing_pad_frames(timeline, idx) if has_transitions else 0
            s_hash = scene_cache_hash(
                timeline,
                idx,
                studio_digest=studio_digest,
                studio_dir=studio_dir,
                tail_pad_frames=pad_f,
            )
            cached_clip = scene_cache_dir / f"{sid}_{s_hash}.mp4"
            active_cache_names.add(cached_clip.name)
            scene_clips.append(cached_clip)
            if cached_clip.is_file() and cached_clip.stat().st_size > 1024:
                continue
            scene_props = build_scene_render_props(
                timeline, idx, studio_dir=studio_dir, tail_pad_frames=pad_f
            )
            props_file = scratch / f"scene_{idx:02d}_props.json"
            props_file.write_text(
                json.dumps(scene_props, ensure_ascii=False), encoding="utf-8"
            )
            tmp_clip = scratch / f"scene_{idx:02d}.mp4"
            job_id = f"scene_{idx:02d}"
            job_index_map[job_id] = idx
            batch_jobs.append(
                {
                    "kind": "media",
                    "id": job_id,
                    "compositionId": "ExplainerScene",
                    "propsFile": str(props_file),
                    "outputLocation": str(tmp_clip),
                    "finalOutputLocation": str(cached_clip),
                }
            )

        # Include cover still in the SAME persistent Remotion batch (0 extra bundle/Chrome boots!).
        cover_jpg = out_folder / "cover.jpg"
        tmp_cover = scratch / "cover.jpg"
        cover_ok = False
        first_comp = (timeline.get("scenes") or [{}])[0].get("component") if scenes else None
        if scenes:
            cover_props = scratch / "cover_props.json"
            if first_comp == "TalkingHostScene":
                cover_scene_props = build_scene_render_props(
                    timeline, 0, studio_dir=studio_dir, tail_pad_frames=0
                )
                for ln in (cover_scene_props.get("scene") or {}).get("lines") or []:
                    ln["captions"] = []
                cover_props.write_text(
                    json.dumps(cover_scene_props, ensure_ascii=False), encoding="utf-8"
                )
                hero_frame = min(36, max(12, int(timeline["scenes"][0]["duration_frames"]) // 3))
                batch_jobs.append(
                    {
                        "kind": "still",
                        "id": "cover",
                        "compositionId": "ExplainerScene",
                        "propsFile": str(cover_props),
                        "outputLocation": str(tmp_cover),
                        "frame": hero_frame,
                        "imageFormat": "jpeg",
                        "jpegQuality": 93,
                    }
                )
            else:
                cover_timeline = json.loads(json.dumps(timeline, ensure_ascii=False))
                for sc in cover_timeline.get("scenes") or []:
                    for ln in sc.get("lines") or []:
                        ln["captions"] = []
                cover_props.write_text(
                    json.dumps(cover_timeline, ensure_ascii=False), encoding="utf-8"
                )
                batch_jobs.append(
                    {
                        "kind": "still",
                        "id": "cover",
                        "compositionId": "ExplainerCover",
                        "propsFile": str(cover_props),
                        "outputLocation": str(tmp_cover),
                        "frame": 0,
                        "imageFormat": "jpeg",
                        "jpegQuality": 93,
                    }
                )

        def _on_studio_job_event(evt: dict[str, Any]) -> None:
            if not report_fn:
                return
            if evt.get("type") == "job_start":
                jid = str(evt.get("id") or "")
                if jid in job_index_map:
                    sc_idx = job_index_map[jid]
                    report_fn(
                        "render",
                        done=sc_idx,
                        total=total_scenes + 2,
                        note=f"Remotion 渲染演播室镜头 {sc_idx + 1}/{total_scenes}",
                    )

        if batch_jobs:
            try:
                run_remotion_batch(
                    batch_jobs,
                    studio_dir=studio_dir,
                    on_job_event=_on_studio_job_event,
                )
                cover_ok = tmp_cover.is_file() and tmp_cover.stat().st_size > 1024
            except Exception as exc:
                # If only the cover job failed while all scene clips succeeded, fall back to classic cover.
                if all(p.is_file() and p.stat().st_size > 1024 for p in scene_clips):
                    print(f"  [StudioCover] Remotion 封面回退到 Classic 封面：{exc}", flush=True)
                else:
                    raise

        if cover_ok:
            tmp_cover.replace(cover_jpg)
        else:
            from broadcast import render_cover_image

            render_cover_image(
                brief, script, portrait=False, lang=lang, theme="paper"
            ).save(cover_jpg, quality=95)

        _prune_stale_cache(scene_cache_dir, active_cache_names, max_extra=48)

        if report_fn:
            report_fn(
                "render",
                done=total_scenes,
                total=total_scenes + 2,
                note="合成平滑转场与高清画面",
            )
        if has_transitions:
            concat_scene_mp4s_with_transitions(scene_clips, timeline, raw_mp4)
        else:
            concat_scene_mp4s(scene_clips, raw_mp4)

        if report_fn:
            report_fn("render", done=total_scenes + 1, total=total_scenes + 2, note="合成播报母带与章节封装")

        ff = resolve_ffmpeg()
        final_tmp = scratch / "video.mp4"
        cmd = [
            ff,
            "-hide_banner",
            "-v",
            "error",
            "-y",
            "-i",
            str(raw_mp4),
            "-i",
            str(mix_wav),
        ]
        if chapter_file is not None and chapter_file.is_file():
            cmd.extend(["-f", "ffmetadata", "-i", str(chapter_file), "-map_chapters", "2"])
        # `raw_mp4` is already H.264 yuv420p BT.709 (from xfade or Remotion --color-space=bt709);
        # stream-copy video instead of performing a redundant 3rd full H.264 encode!
        del video_encoder
        cmd.extend(
            [
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-c:v",
                "copy",
                "-af",
                audio_filter,
                "-ar",
                "48000",
                "-ac",
                "2",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                "-shortest",
                str(final_tmp),
            ]
        )
        subprocess.run(cmd, check=True)
        dest_mp4 = out_folder / "video.mp4"
        final_tmp.replace(dest_mp4)
        if report_fn:
            report_fn("render", done=total_scenes + 2, total=total_scenes + 2, note="演播室成片封装完成")
        return dest_mp4
