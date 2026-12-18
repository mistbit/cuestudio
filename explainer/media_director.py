"""AI visual research, multimodal contact-sheet casting, smart focus, and asset enrichment."""

from __future__ import annotations

import io
import json
import math
import re
import subprocess
import tempfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo

import cv2
import httpx
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

import llm_client
from explainer.media_assets import (
    ALLOWED_VIDEO_EXTS,
    capture_web_media,
    episode_media_dir,
    ingest_remote_media,
    is_safe_http_url,
    list_episode_media,
    load_episode_casting,
    save_episode_casting,
    search_arxiv_papers,
    search_external_media,
    update_episode_media_meta,
    validate_public_http_url,
)
from explainer.schema import ExplainerScript, SceneSpec
from media_utils import resolve_ffmpeg

TZ = ZoneInfo("Asia/Shanghai")
_USER_AGENT = "CueStudio/1.0 (+https://github.com/openai-video-factory)"


def _now_iso() -> str:
    return datetime.now(TZ).isoformat(timespec="seconds")


def _emit(log_fn: Callable[[str], None] | None, msg: str) -> None:
    if log_fn is not None:
        log_fn(msg)


def _extract_json_obj(raw: str) -> dict[str, Any]:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9_-]*\s*\n?", "", text)
        text = re.sub(r"\n?```\s*$", "", text).strip()
    if "{" not in text:
        raise ValueError("视觉模型未返回 JSON 对象")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        parsed, _ = json.JSONDecoder().raw_decode(text[text.index("{") :])
    if not isinstance(parsed, dict):
        raise ValueError("视觉模型返回 JSON 非对象")
    return parsed


def _load_font(size: int) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def extract_asset_preview_jpeg(
    file_path: Path,
    kind: str,
    duration_sec: float = 0.0,
) -> bytes:
    """Return a compressed RGB JPEG thumbnail (max 960px) for an image or video asset."""
    if not file_path.is_file():
        raise FileNotFoundError(f"素材文件不存在：{file_path}")

    if kind == "video" or file_path.suffix.lower() in ALLOWED_VIDEO_EXTS:
        ffmpeg = resolve_ffmpeg()
        seek_s = max(0.0, min(max(0.3, float(duration_sec or 0.0) * 0.4), 8.0))
        with tempfile.TemporaryDirectory() as tmp:
            frame_path = Path(tmp) / "frame.jpg"
            for ss in (seek_s, 0.0):
                proc = subprocess.run(
                    [
                        ffmpeg,
                        "-y",
                        "-ss",
                        f"{ss:.2f}",
                        "-i",
                        str(file_path),
                        "-vframes",
                        "1",
                        "-q:v",
                        "3",
                        str(frame_path),
                    ],
                    capture_output=True,
                    timeout=25,
                    check=False,
                )
                if proc.returncode == 0 and frame_path.is_file() and frame_path.stat().st_size > 200:
                    return extract_asset_preview_jpeg(frame_path, "image")
        raise RuntimeError(f"无法抽取视频关键帧：{file_path.name}")

    with Image.open(file_path) as img:
        oriented = ImageOps.exif_transpose(img).convert("RGB")
        w, h = oriented.size
        if max(w, h) > 960:
            scale = 960.0 / float(max(w, h))
            oriented = oriented.resize(
                (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                Image.Resampling.LANCZOS,
            )
        buf = io.BytesIO()
        oriented.save(buf, format="JPEG", quality=88, optimize=True)
        return buf.getvalue()


def enrich_episode_media_summaries(
    episode_id: str,
    *,
    output_root: Path | None = None,
    vision_fn: Callable[[str, str, bytes], tuple[str, str]] | None = None,
    log_fn: Callable[[str], None] | None = None,
) -> list[dict[str, Any]]:
    """Populate `vision_summary` for pre-staged assets lacking one (with non-vision fallback)."""
    assets = list_episode_media(episode_id, output_root=output_root)
    if not assets:
        return []
    media_dir = episode_media_dir(episode_id, output_root=output_root)

    def _call_vision(sys_p: str, usr_p: str, img_bytes: bytes) -> tuple[str, str]:
        if vision_fn is not None:
            return vision_fn(sys_p, usr_p, img_bytes)
        return llm_client.complete_vision_json(sys_p, usr_p, img_bytes, max_tokens=240, timeout=30.0)

    updated: list[dict[str, Any]] = []
    for asset in assets:
        if str(asset.get("vision_summary") or "").strip():
            updated.append(asset)
            continue

        kind_label = "视频关键帧" if asset.get("kind") == "video" else "图片"
        w = int(asset.get("width") or 0)
        h = int(asset.get("height") or 0)
        dim_str = f"{w}×{h} " if w > 0 and h > 0 else ""
        fallback = f"{asset.get('title') or asset['filename']}（{dim_str}{kind_label}）"
        summary = fallback

        try:
            jpg = extract_asset_preview_jpeg(
                media_dir / asset["filename"],
                str(asset.get("kind") or "image"),
                float(asset.get("duration_sec") or 0.0),
            )
            raw_reply, _ = _call_vision(
                "你是技术科普制片助理，负责用一句简短中文概括素材画面内容。仅输出 JSON：{\"summary\": \"...\"}。",
                f"这是用户前置上传的{kind_label}（标题：{asset.get('title') or asset['filename']}，备注：{asset.get('note') or '无'}）。请用 45 字以内客观描述画面中的主体、文字标题或图表内容。",
                jpg,
            )
            parsed = _extract_json_obj(raw_reply)
            cand = str(parsed.get("summary") or "").strip()
            if cand:
                summary = cand[:120]
        except Exception:
            pass

        saved = update_episode_media_meta(
            episode_id,
            asset["id"],
            vision_summary=summary,
            output_root=output_root,
        )
        updated.append(saved or {**asset, "vision_summary": summary})
        _emit(log_fn, f"  [素材理解] {asset['filename']} -> {summary}")
    return updated


def build_contact_sheet(tiles: list[tuple[int, bytes, str]]) -> bytes:
    """Arrange numbered candidate thumbnails `(idx_1based, jpeg_bytes, caption)` into a crisp grid JPEG."""
    if not tiles:
        raise ValueError("联系表不能为空")

    count = len(tiles)
    cols = min(3, max(1, count))
    rows = math.ceil(count / cols)
    tile_w, tile_h, footer_h, pad = 420, 236, 36, 14
    cell_h = tile_h + footer_h
    canvas_w = pad + cols * (tile_w + pad)
    canvas_h = pad + rows * (cell_h + pad)

    canvas = Image.new("RGB", (canvas_w, canvas_h), (247, 244, 238))
    draw = ImageDraw.Draw(canvas)
    badge_font = _load_font(22)
    cap_font = _load_font(15)

    for slot_idx, (num_label, raw_bytes, caption) in enumerate(tiles):
        r, c = divmod(slot_idx, cols)
        x0 = pad + c * (tile_w + pad)
        y0 = pad + r * (cell_h + pad)

        # Card background & border
        draw.rectangle([x0, y0, x0 + tile_w, y0 + cell_h], fill=(253, 251, 247), outline=(210, 200, 184), width=2)

        try:
            with Image.open(io.BytesIO(raw_bytes)) as im:
                rgb = ImageOps.exif_transpose(im).convert("RGB")
                fitted = ImageOps.fit(rgb, (tile_w - 4, tile_h - 4), method=Image.Resampling.LANCZOS)
                canvas.paste(fitted, (x0 + 2, y0 + 2))
        except Exception:
            draw.rectangle([x0 + 2, y0 + 2, x0 + tile_w - 2, y0 + tile_h - 2], fill=(235, 230, 220))

        # High-contrast circular index badge top-left
        cx, cy, rad = x0 + 26, y0 + 26, 18
        draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=(31, 35, 40), outline=(255, 255, 255), width=2)
        draw.text((cx, cy), str(num_label), fill=(255, 255, 255), font=badge_font, anchor="mm")

        # Footer caption
        short_cap = (caption or f"Candidate #{num_label}").strip()[:42]
        draw.text((x0 + 10, y0 + tile_h + 10), short_cap, fill=(56, 61, 68), font=cap_font)

    out = io.BytesIO()
    canvas.save(out, format="JPEG", quality=88, optimize=True)
    return out.getvalue()


def _download_thumbnails(
    candidates: list[dict[str, Any]],
) -> dict[int, bytes]:
    targets = candidates[:6]

    def _fetch(idx_item: tuple[int, dict[str, Any]]) -> tuple[int, bytes]:
        idx, item = idx_item
        url = str(item.get("thumb_url") or item.get("download_url") or "").strip()
        if not is_safe_http_url(url):
            return idx, b""
        try:
            with httpx.Client(timeout=8.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
                r = client.get(url)
                if r.status_code == 200 and len(r.content) <= 8_000_000:
                    return idx, r.content
        except Exception:
            pass
        return idx, b""

    out: dict[int, bytes] = {}
    with ThreadPoolExecutor(max_workers=min(6, max(1, len(targets)))) as pool:
        for idx, data in pool.map(_fetch, enumerate(targets)):
            if data:
                out[idx] = data
    return out


def _image_sharpness_ok(raw_bytes: bytes) -> tuple[bool, float]:
    try:
        arr = np.frombuffer(raw_bytes, dtype=np.uint8)
        gray = cv2.imdecode(arr, cv2.IMREAD_GRAYSCALE)
        if gray is None or gray.size < 100:
            return False, 0.0
        std = float(np.std(gray))
        lap = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        return std > 8.0 and lap > 15.0, lap
    except Exception:
        return True, 50.0


def _heuristic_rank_candidates(
    candidates: list[dict[str, Any]],
    query: str,
    prefer_kind: str,
    thumb_bytes_map: dict[int, bytes],
) -> tuple[list[int], str]:
    tokens = [t.lower() for t in re.findall(r"[A-Za-z0-9]{2,}", query or "")]
    scored: list[tuple[float, int]] = []
    for idx, item in enumerate(candidates[:6]):
        score = 0.0
        kind = str(item.get("kind") or "image")
        w = int(item.get("width") or 0)
        h = int(item.get("height") or 0)
        if prefer_kind in ("image", "video") and kind == prefer_kind:
            score += 25.0
        if w > 0 and h > 0:
            ratio = w / float(h)
            if 1.15 <= ratio <= 2.3:
                score += 20.0
            elif ratio < 0.9:
                score -= 18.0
            if w >= 1000:
                score += 14.0
            elif w >= 640:
                score += 8.0
        title_low = f"{item.get('title', '')} {item.get('attribution', '')}".lower()
        score += sum(6.0 for tok in tokens if tok in title_low)

        raw = thumb_bytes_map.get(idx)
        if raw:
            ok, lap = _image_sharpness_ok(raw)
            if not ok:
                score -= 90.0
            else:
                score += min(12.0, lap / 40.0)
        elif not item.get("thumb_url"):
            score -= 10.0
        scored.append((score, idx))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    ranked = [idx for _, idx in scored]
    reason = "按横屏比例、清晰度与关键词相关性自动优选（文本回退排序）"
    return ranked, reason


def _inspect_screenshot_focus(
    image_bytes: bytes,
    narration_text: str,
    *,
    vision_fn: Callable[[str, str, bytes], tuple[str, str]] | None = None,
) -> dict[str, Any] | None:
    def _call(sys_p: str, usr_p: str, jpg: bytes) -> tuple[str, str]:
        if vision_fn is not None:
            return vision_fn(sys_p, usr_p, jpg)
        return llm_client.complete_vision_json(sys_p, usr_p, jpg, max_tokens=320, timeout=30.0)

    try:
        raw, _ = _call(
            "你是视觉导演，负责查看网页截图并给出最适合放大的焦点百分比区域。仅输出 JSON："
            "{\"x\": 50, \"y\": 45, \"scale\": 1.16, \"showRing\": true, \"layout\": \"split\", \"reason\": \"...\"}。",
            f"分镜口播内容：{narration_text[:180]}\n请指出最贴合口播的画面位置百分比 x(15-85)、y(15-85)、缩放倍数 scale(1.08-1.30)、是否需要手绘圈标 showRing 以及版式 layout（split 或 full）。",
            image_bytes,
        )
        data = _extract_json_obj(raw)
        x = max(15.0, min(85.0, float(data.get("x") or 50)))
        y = max(15.0, min(85.0, float(data.get("y") or 44)))
        sc = max(1.05, min(1.32, float(data.get("scale") or 1.15)))
        layout = "full" if data.get("layout") == "full" else "split"
        return {
            "focusRegion": {
                "x": round(x, 1),
                "y": round(y, 1),
                "scale": round(sc, 2),
                "showRing": bool(data.get("showRing", True)),
            },
            "layout": layout,
            "reason": str(data.get("reason") or "视觉模型定位网页重点区域").strip()[:80],
        }
    except Exception:
        return None


def _asset_to_props_patch(
    asset: dict[str, Any],
    *,
    layout: Literal["split", "full"] | None = None,
    focus_region: dict[str, Any] | None = None,
) -> dict[str, Any]:
    is_vid = asset.get("kind") == "video"
    patch: dict[str, Any] = {
        "imageFile": "" if is_vid else asset["studio_rel"],
        "videoFile": asset["studio_rel"] if is_vid else "",
        "videoDurationSec": float(asset.get("duration_sec") or 0.0) if is_vid else 0,
        "layout": layout or ("full" if is_vid else "split"),
        "kenBurns": not is_vid,
    }
    if asset.get("source_url"):
        patch["browserUrl"] = asset["source_url"]
    if asset.get("attribution") or asset.get("license"):
        patch["sourceLabel"] = asset.get("attribution") or asset.get("license")
    if asset.get("title"):
        patch["caption"] = asset["title"]
    if focus_region and not is_vid:
        patch["focusRegion"] = focus_region
    return patch


def _import_search_candidate(
    episode_id: str,
    item: dict[str, Any],
    *,
    output_root: Path | None = None,
) -> dict[str, Any]:
    is_vid = item.get("kind") == "video"
    return ingest_remote_media(
        episode_id,
        str(item["download_url"]),
        kind="video" if is_vid else "image",
        source=str(item.get("source") or "external"),
        title=str(item.get("title") or ""),
        attribution=str(item.get("attribution") or ""),
        page_url=str(item.get("page_url") or ""),
        license_name=str(item.get("license") or ""),
        trim_start_sec=0.0,
        trim_end_sec=10.0 if is_vid else 0.0,
        output_root=output_root,
    )


def cast_media_for_scene(
    episode_id: str,
    scene: SceneSpec,
    media_plan: dict[str, Any],
    *,
    output_root: Path | None = None,
    vision_fn: Callable[[str, str, bytes], tuple[str, str]] | None = None,
    log_fn: Callable[[str], None] | None = None,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """Search, visually cast, and ingest best-matching media for a single scene."""
    mode = str(media_plan.get("mode") or "search").strip().lower()
    query = str(media_plan.get("query") or scene.title or "").strip()
    fallback_query = str(media_plan.get("fallback_query") or "").strip()
    prefer_kind = str(media_plan.get("prefer_kind") or "any").strip().lower()
    explicit_url = str(media_plan.get("url") or "").strip()
    narration = " ".join(line.text for line in scene.lines)

    if mode in ("web_screenshot", "web_scroll") and explicit_url:
        try:
            validate_public_http_url(explicit_url)
            cap_mode: Literal["screenshot", "scroll_video"] = (
                "scroll_video" if mode == "web_scroll" else "screenshot"
            )
            asset = capture_web_media(
                episode_id,
                explicit_url,
                mode=cap_mode,
                scroll_sec=5.0,
                title=scene.title or explicit_url,
                output_root=output_root,
            )
            focus = None
            reason = f"已采集网页{'滚动录屏' if cap_mode == 'scroll_video' else '高清截图'}"
            layout: Literal["split", "full"] = "full" if cap_mode == "scroll_video" else "split"
            if cap_mode == "screenshot":
                jpg = extract_asset_preview_jpeg(
                    episode_media_dir(episode_id, output_root=output_root) / asset["filename"],
                    "image",
                )
                hint = _inspect_screenshot_focus(jpg, narration, vision_fn=vision_fn)
                if hint:
                    focus = hint["focusRegion"]
                    layout = hint["layout"]
                    reason = hint["reason"]
            patch = _asset_to_props_patch(asset, layout=layout, focus_region=focus)
            entry = {
                "scene_id": scene.id,
                "mode": mode,
                "query": explicit_url,
                "reason": reason,
                "selected_index": 0,
                "updated_at": _now_iso(),
                "candidates": [
                    {
                        "id": asset["id"],
                        "source": asset["source"],
                        "kind": asset["kind"],
                        "title": asset["title"],
                        "thumb_url": asset["url"],
                        "download_url": explicit_url,
                        "page_url": explicit_url,
                        "attribution": asset.get("attribution") or "",
                        "license": "",
                        "width": asset.get("width") or 0,
                        "height": asset.get("height") or 0,
                        "duration_sec": asset.get("duration_sec") or 0.0,
                        "studio_rel": asset["studio_rel"],
                    }
                ],
            }
            return patch, entry
        except Exception as exc:
            _emit(log_fn, f"  [网页采集回退检索] {scene.id}: {exc}")
            mode = "search"

    if mode == "arxiv_paper" and query:
        try:
            papers = search_arxiv_papers(query, limit=3)
            if papers:
                paper = papers[0]
                asset = capture_web_media(
                    episode_id,
                    paper["url"],
                    mode="screenshot",
                    selector=".ltx_abstract" if paper.get("has_html") else "",
                    title=paper["title"],
                    output_root=output_root,
                )
                jpg = extract_asset_preview_jpeg(
                    episode_media_dir(episode_id, output_root=output_root) / asset["filename"],
                    "image",
                )
                hint = _inspect_screenshot_focus(jpg, narration, vision_fn=vision_fn)
                focus = hint["focusRegion"] if hint else {"x": 50, "y": 55, "scale": 1.15, "showRing": bool(paper.get("has_html"))}
                layout = hint["layout"] if hint else "split"
                reason = hint["reason"] if hint else f"arXiv 论文原文实拍：{paper['arxiv_id']}"
                patch = _asset_to_props_patch(asset, layout=layout, focus_region=focus)
                entry = {
                    "scene_id": scene.id,
                    "mode": "arxiv_paper",
                    "query": query,
                    "reason": reason,
                    "selected_index": 0,
                    "updated_at": _now_iso(),
                    "candidates": [
                        {
                            "id": asset["id"],
                            "source": "web_screenshot",
                            "kind": "image",
                            "title": asset["title"],
                            "thumb_url": asset["url"],
                            "download_url": paper["url"],
                            "page_url": paper["url"],
                            "attribution": asset.get("attribution") or "arXiv.org",
                            "license": "",
                            "width": asset.get("width") or 0,
                            "height": asset.get("height") or 0,
                            "duration_sec": 0.0,
                            "studio_rel": asset["studio_rel"],
                        }
                    ],
                }
                return patch, entry
        except Exception as exc:
            _emit(log_fn, f"  [arXiv 抓取回退检索] {scene.id}: {exc}")

    # Search external photo/video repositories and run visual casting (or heuristic fallback)
    def _search_and_rank(q_text: str) -> tuple[list[dict[str, Any]], list[int], str, Literal["split", "full"] | None, dict[str, Any] | None, bool]:
        sr_kind: Literal["all", "image", "video"] = (
            "video" if prefer_kind == "video" else ("image" if prefer_kind == "image" else "all")
        )
        res = search_external_media(q_text, kind=sr_kind, limit=12)
        cands = list(res.get("items") or [])
        if sr_kind != "all" and len(cands) < 2:
            wider = search_external_media(q_text, kind="all", limit=12)
            seen = {c.get("id") for c in cands}
            cands.extend(c for c in wider.get("items") or [] if c.get("id") not in seen)
        cands = cands[:6]
        if not cands:
            return [], [], "", None, None, False

        thumbs = _download_thumbnails(cands)
        tiles: list[tuple[int, bytes, str]] = []
        valid_slot_to_idx: dict[int, int] = {}
        for idx, item in enumerate(cands):
            raw = thumbs.get(idx)
            if raw:
                slot = len(tiles) + 1
                valid_slot_to_idx[slot] = idx
                tiles.append((slot, raw, f"[{item.get('kind', 'img')}] {item.get('title', '')}"))

        vlm_layout: Literal["split", "full"] | None = None
        vlm_focus: dict[str, Any] | None = None
        if tiles:
            sheet = build_contact_sheet(tiles)

            def _call_cast(sys_p: str, usr_p: str, jpg: bytes) -> tuple[str, str]:
                if vision_fn is not None:
                    return vision_fn(sys_p, usr_p, jpg)
                return llm_client.complete_vision_json(sys_p, usr_p, jpg, max_tokens=360, timeout=35.0)

            try:
                raw_reply, _ = _call_cast(
                    "你是科普视频视觉导演。请审阅编号网格图并选出最贴合分镜口播、无水印、构图最专业的一张；"
                    "如果全都不相关或画质差，请将 best_index 设为 0（宁缺毋滥）。仅输出 JSON："
                    "{\"best_index\": 1, \"runner_up_indices\": [2], \"reason\": \"...\", \"layout\": \"split\", "
                    "\"focusRegion\": {\"x\": 50, \"y\": 45, \"scale\": 1.14, \"showRing\": false}}。",
                    f"分镜标题：{scene.title}\n分镜口播：{narration[:220]}\n检索关键词：{q_text}\n请从图上编号 1~{len(tiles)} 中挑选最佳画面。",
                    sheet,
                )
                verdict = _extract_json_obj(raw_reply)
                best_slot = int(verdict.get("best_index") if verdict.get("best_index") is not None else -1)
                if best_slot == 0:
                    return cands, [], str(verdict.get("reason") or "视觉挑片认为候选图与口播契合度不足"), None, None, True
                if best_slot in valid_slot_to_idx:
                    ranked_idxs: list[int] = [valid_slot_to_idx[best_slot]]
                    for ru in verdict.get("runner_up_indices") or []:
                        try:
                            ru_i = int(ru)
                            if ru_i in valid_slot_to_idx and valid_slot_to_idx[ru_i] not in ranked_idxs:
                                ranked_idxs.append(valid_slot_to_idx[ru_i])
                        except (TypeError, ValueError):
                            pass
                    for _, mapped_idx in valid_slot_to_idx.items():
                        if mapped_idx not in ranked_idxs:
                            ranked_idxs.append(mapped_idx)
                    reason_str = str(verdict.get("reason") or "多模态视觉挑片优选").strip()[:90]
                    vlm_layout = "full" if verdict.get("layout") == "full" else "split"
                    if isinstance(verdict.get("focusRegion"), dict):
                        fr = verdict["focusRegion"]
                        vlm_focus = {
                            "x": round(max(15.0, min(85.0, float(fr.get("x") or 50))), 1),
                            "y": round(max(15.0, min(85.0, float(fr.get("y") or 45))), 1),
                            "scale": round(max(1.05, min(1.32, float(fr.get("scale") or 1.14))), 2),
                            "showRing": bool(fr.get("showRing", False)),
                        }
                    return cands, ranked_idxs, reason_str, vlm_layout, vlm_focus, False
            except Exception:
                pass

        ranked, h_reason = _heuristic_rank_candidates(cands, q_text, prefer_kind, thumbs)
        return cands, ranked, h_reason, None, None, False

    if not query:
        return {}, None

    cands, ranked, reason, vlm_layout, vlm_focus, rejected = _search_and_rank(query)
    if (rejected or not ranked) and fallback_query and fallback_query.lower() != query.lower():
        _emit(log_fn, f"  [换词重搜] {scene.id}: '{query}' -> '{fallback_query}'")
        cands, ranked, reason, vlm_layout, vlm_focus, _ = _search_and_rank(fallback_query)
        query = fallback_query

    if not ranked:
        return {}, None

    top_candidates = [cands[i] for i in ranked[:3]]
    chosen_asset: dict[str, Any] | None = None
    chosen_slot = 0
    for idx_in_top, cand in enumerate(top_candidates):
        try:
            chosen_asset = _import_search_candidate(episode_id, cand, output_root=output_root)
            chosen_slot = idx_in_top
            break
        except Exception as exc:
            _emit(log_fn, f"  [候选导入失败] {cand.get('download_url')}: {exc}")

    if chosen_asset is None:
        return {}, None

    persisted_cands: list[dict[str, Any]] = []
    for idx_in_top, cand in enumerate(top_candidates):
        rec = {
            "id": cand.get("id") or f"cand_{idx_in_top}",
            "source": cand.get("source") or "external",
            "kind": cand.get("kind") or "image",
            "title": cand.get("title") or "",
            "thumb_url": cand.get("thumb_url") or "",
            "download_url": cand.get("download_url") or "",
            "page_url": cand.get("page_url") or "",
            "attribution": cand.get("attribution") or "",
            "license": cand.get("license") or "",
            "width": int(cand.get("width") or 0),
            "height": int(cand.get("height") or 0),
            "duration_sec": float(cand.get("duration_sec") or 0.0),
            "studio_rel": chosen_asset["studio_rel"] if idx_in_top == chosen_slot else "",
        }
        persisted_cands.append(rec)

    patch = _asset_to_props_patch(chosen_asset, layout=vlm_layout, focus_region=vlm_focus)
    entry = {
        "scene_id": scene.id,
        "mode": "search",
        "query": query,
        "reason": reason or "已匹配高契合度外部素材",
        "selected_index": chosen_slot,
        "updated_at": _now_iso(),
        "candidates": persisted_cands,
    }
    return patch, entry


_STALE_VISUAL_JARGON_RE = re.compile(
    r"(?:3D\s*柱阵|3D\s*柱状|柱状图|等轴测|绿板|粉笔|剪报桌|粒子流|路由器)"
)
_CHART_AXIS_NARRATION_RE = re.compile(r"(?:横轴|纵轴|3D\s*柱阵|柱状图|条形图)")


def upgrade_scene_to_media_showcase(sc: SceneSpec, patch: dict[str, Any]) -> SceneSpec:
    """Merge a media patch into `sc`, cleanly upgrading non-MediaShowcase scenes."""
    if sc.component == "MediaShowcaseScene":
        next_props = dict(sc.props or {})
        next_props.update(patch)
        return sc.model_copy(update={"props": next_props})

    is_vid = bool(str(patch.get("videoFile") or "").strip())
    raw_subtitle = str(sc.subtitle or "").strip()
    subtitle_is_stale = bool(raw_subtitle and _STALE_VISUAL_JARGON_RE.search(raw_subtitle))
    clean_caption = str(patch.get("caption") or "").strip()
    clean_subtitle = (
        clean_caption[:64]
        if subtitle_is_stale and clean_caption
        else ("" if subtitle_is_stale else raw_subtitle)
    )

    bullets: list[str] = []
    if clean_subtitle:
        bullets.append(clean_subtitle[:64])
    for line in sc.lines[:4]:
        txt = str(line.text or "").strip()
        if not txt or _STALE_VISUAL_JARGON_RE.search(txt) or _CHART_AXIS_NARRATION_RE.search(txt):
            continue
        if txt not in bullets:
            bullets.append(txt[:58])
        if len(bullets) >= 3:
            break
    if not bullets:
        bullets = [sc.title or "关键技术画面拆解", "音画节奏同步对照解释"]

    base_props: dict[str, Any] = {
        "badge": "MOTION CAPTURE · 实景动态" if is_vid else "VISUAL EVIDENCE · 真实资料",
        "imageFile": "",
        "videoFile": "",
        "browserUrl": str(patch.get("browserUrl") or "local://studio-media"),
        "caption": clean_caption or sc.title or "真实画面拆解",
        "sourceLabel": "",
        "layout": "full" if is_vid else "split",
        "kenBurns": not is_vid,
        "trimStartSec": 0,
        "trimEndSec": 0,
        "videoDurationSec": 0,
        "calloutTitle": sc.title or "核心画面拆解",
        "calloutBody": (
            clean_subtitle
            or clean_caption
            or "结合真实论文页面与外部资料直观对照讲解。"
        )[:110],
        "focusRegion": {"x": 50, "y": 42, "scale": 1.15},
        "fallbackBullets": bullets,
    }
    base_props.update(patch)
    updates: dict[str, Any] = {"component": "MediaShowcaseScene", "props": base_props}
    if subtitle_is_stale:
        updates["subtitle"] = clean_subtitle
    return sc.model_copy(update=updates)


_PAPER_TOKEN_RE = re.compile(
    r"\b(Switch Transformers?|GShard|Mixtral|DeepSeek(?:-V[23]|-R1)?|FlashAttention|Attention Is All You Need|Transformer|RoPE|Rotary Position|LoRA|ResNet|Mamba|BERT|GPT-[234o]|Mixture of Experts|MoE)\b",
    re.IGNORECASE,
)
_HARDWARE_HINTS = (
    "gpu",
    "算力",
    "集群",
    "显存",
    "数据中心",
    "芯片",
    "服务器",
    "带宽",
    "硬件",
    "吞吐",
    "推理",
    "flops",
    "机房",
    "超算",
    "计算",
)
_PAPER_HINTS = ("论文", "演进", "历史", "提出", "发表", "arxiv")
_STOP_ASCII = {
    "token",
    "tokens",
    "model",
    "models",
    "top",
    "step",
    "json",
    "props",
    "pipeline",
    "compare",
    "intro",
}


def plan_fallback_media_intents(
    script: ExplainerScript,
    *,
    max_scenes: int = 2,
    llm_fn: Callable[[list[dict[str, str]]], tuple[str, str]] | None = None,
    log_fn: Callable[[str], None] | None = None,
) -> dict[str, dict[str, Any]]:
    """Select 1~`max_scenes` candidate scenes needing real arXiv papers or external media."""
    cap = max(1, min(4, int(max_scenes)))
    candidates: list[SceneSpec] = []
    for sc in script.scenes:
        if sc.component == "TakeawaySheetScene":
            continue
        props = sc.props or {}
        if str(props.get("imageFile") or "").strip() or str(props.get("videoFile") or "").strip():
            continue
        candidates.append(sc)

    if not candidates:
        return {}

    if len(script.scenes) >= 4:
        hook_id = script.scenes[0].id
        non_hook = [sc for sc in candidates if sc.id != hook_id]
        if non_hook:
            candidates = non_hook

    # Prefer scenes whose narration doesn't hard-code chart axes or 3D bar metaphors
    non_axis_chart = [
        sc
        for sc in candidates
        if not (
            sc.component in ("ThreeDMetricScene", "BarDistributionScene")
            and _CHART_AXIS_NARRATION_RE.search(
                f"{sc.subtitle or ''} {' '.join(line.text for line in sc.lines[:2])}"
            )
        )
    ]
    if non_axis_chart:
        candidates = non_axis_chart

    cand_ids = {sc.id for sc in candidates}

    # 1. Try lightweight text LLM selection when available
    try:
        can_call_llm = llm_fn is not None or bool(llm_client.resolve_llm_config().get("ready"))
        if can_call_llm:
            scene_briefs = [
                {
                    "scene_id": sc.id,
                    "chapter": sc.chapter,
                    "title": sc.title,
                    "subtitle": sc.subtitle,
                    "component": sc.component,
                    "text": " ".join(line.text for line in sc.lines[:3])[:180],
                }
                for sc in candidates
            ]
            messages = [
                {
                    "role": "system",
                    "content": (
                        "你是科普视频视觉采编导演。请从候选分镜中挑选最适合展示真实论文原页（arxiv_paper）"
                        "或真实科技设备/科研实拍（search）的 1~"
                        + str(cap)
                        + " 个分镜。纯公式/口号幕不要勉强配图。仅输出严格 JSON："
                        '{"intents": [{"scene_id": "s02", "mode": "arxiv_paper | search", '
                        '"query": "2~5个英文检索词", "fallback_query": "备用英文词", '
                        '"prefer_kind": "image | video | any"}]}。'
                    ),
                },
                {
                    "role": "user",
                    "content": (
                        f"剧集标题：{script.title}\n"
                        f"候选分镜：\n{json.dumps(scene_briefs, ensure_ascii=False)}"
                    ),
                },
            ]
            raw_reply, _ = (
                llm_fn(messages)
                if llm_fn is not None
                else llm_client.complete_json(messages, max_tokens=600, timeout=30.0)
            )
            parsed = _extract_json_obj(raw_reply)
            llm_intents: dict[str, dict[str, Any]] = {}
            for item in parsed.get("intents") or []:
                if not isinstance(item, dict):
                    continue
                sid = str(item.get("scene_id") or "").strip()
                if sid not in cand_ids or sid in llm_intents:
                    continue
                mode = str(item.get("mode") or "search").strip().lower()
                if mode not in ("search", "arxiv_paper"):
                    mode = "search"
                query = str(item.get("query") or "").strip()[:160]
                if not query:
                    continue
                fb = str(item.get("fallback_query") or "").strip()[:160]
                pk = str(item.get("prefer_kind") or "image").strip().lower()
                if pk not in ("image", "video", "any"):
                    pk = "image"
                llm_intents[sid] = {
                    "mode": mode,
                    "query": query,
                    "fallback_query": fb,
                    "prefer_kind": pk,
                    "url": "",
                }
                if len(llm_intents) >= cap:
                    break
            if llm_intents:
                _emit(log_fn, f"  [采编策划] AI 为已有剧本选中 {len(llm_intents)} 幕匹配素材")
                return llm_intents
    except Exception as exc:
        _emit(log_fn, f"  [采编策划回退] {exc}")

    # 2. Deterministic rule-based fallback (works even offline / no LLM key)
    rule_intents: dict[str, dict[str, Any]] = {}
    for sc in candidates:
        if len(rule_intents) >= cap:
            break
        props_text = json.dumps(sc.props or {}, ensure_ascii=False)
        blob = " ".join(
            [
                sc.chapter or "",
                sc.title or "",
                sc.subtitle or "",
                " ".join(line.text for line in sc.lines[:4]),
                props_text[:400],
            ]
        )
        blob_low = blob.lower()
        paper_hits: list[str] = []
        for match in _PAPER_TOKEN_RE.finditer(blob):
            tok = match.group(1)
            if tok.lower() not in {t.lower() for t in paper_hits}:
                paper_hits.append(tok)

        if paper_hits or any(k in blob_low for k in _PAPER_HINTS):
            # Prefer specific milestone names over generic acronyms like "MoE" when searching arXiv
            specific = [t for t in paper_hits if len(t) >= 5 and t.lower() != "gshard"] or paper_hits
            q = " ".join(specific[:2]).strip()
            if not q:
                ascii_terms = [
                    t
                    for t in re.findall(r"[A-Za-z][A-Za-z0-9-]{2,}", script.title + " " + sc.title)
                    if t.lower() not in _STOP_ASCII
                ]
                q = " ".join(ascii_terms[:3]) or "transformer neural network"
            rule_intents[sc.id] = {
                "mode": "arxiv_paper",
                "query": q,
                "fallback_query": "neural network architecture diagram",
                "prefer_kind": "image",
                "url": "",
            }
            continue

        if any(k in blob_low for k in _HARDWARE_HINTS):
            rule_intents[sc.id] = {
                "mode": "search",
                "query": "supercomputer gpu cluster server",
                "fallback_query": "data center server hardware",
                "prefer_kind": "any",
                "url": "",
            }

    if not rule_intents and candidates:
        sc0 = candidates[0]
        ascii_terms = [
            t
            for t in re.findall(r"[A-Za-z][A-Za-z0-9-]{2,}", script.title + " " + sc0.title)
            if t.lower() not in _STOP_ASCII
        ]
        if ascii_terms:
            rule_intents[sc0.id] = {
                "mode": "arxiv_paper",
                "query": " ".join(ascii_terms[:3]),
                "fallback_query": "artificial intelligence neural network",
                "prefer_kind": "image",
                "url": "",
            }

    return rule_intents


def auto_cast_episode_media(
    episode_id: str,
    script: ExplainerScript,
    media_intents: dict[str, dict[str, Any]],
    *,
    output_root: Path | None = None,
    vision_fn: Callable[[str, str, bytes], tuple[str, str]] | None = None,
    log_fn: Callable[[str], None] | None = None,
    max_scenes: int = 3,
) -> tuple[ExplainerScript, dict[str, Any]]:
    """Cast real external media or web captures for planned scenes lacking assets."""
    casting = load_episode_casting(episode_id, output_root=output_root)
    new_scenes: list[SceneSpec] = []
    casted = 0

    for sc in script.scenes:
        props = dict(sc.props or {})
        has_bound = bool(str(props.get("imageFile") or "").strip()) or bool(
            str(props.get("videoFile") or "").strip()
        )
        plan = media_intents.get(sc.id)
        if not has_bound and casted < max_scenes and (
            plan is not None or sc.component == "MediaShowcaseScene"
        ):
            eff_plan = dict(plan or {"mode": "search", "query": sc.title, "prefer_kind": "any"})
            _emit(log_fn, f"  [智能选片] {sc.id} ({eff_plan.get('mode', 'search')}: {eff_plan.get('query', '')})")
            patch, entry = cast_media_for_scene(
                episode_id,
                sc,
                eff_plan,
                output_root=output_root,
                vision_fn=vision_fn,
                log_fn=log_fn,
            )
            if patch and entry:
                upgraded = upgrade_scene_to_media_showcase(sc, patch)
                casting[sc.id] = entry
                casted += 1
                _emit(
                    log_fn,
                    f"    ✓ 已配入：{upgraded.props.get('videoFile') or upgraded.props.get('imageFile')} ({entry.get('reason', '')})",
                )
                new_scenes.append(upgraded)
            else:
                new_scenes.append(sc)
        else:
            new_scenes.append(sc)

    save_episode_casting(episode_id, casting, output_root=output_root)
    updated_script = script.model_copy(update={"scenes": new_scenes})
    return updated_script, casting


def apply_casting_candidate(
    episode_id: str,
    script: ExplainerScript,
    scene_id: str,
    candidate_index: int,
    *,
    output_root: Path | None = None,
) -> tuple[ExplainerScript, dict[str, Any]]:
    """Switch a scene to one of its stored runner-up candidates (importing on first use)."""
    casting = load_episode_casting(episode_id, output_root=output_root)
    entry = casting.get(scene_id)
    if not isinstance(entry, dict):
        raise ValueError(f"分镜 '{scene_id}' 没有可用的 AI 备选素材记录。")
    cands = entry.get("candidates") or []
    if not isinstance(cands, list) or not (0 <= candidate_index < len(cands)):
        raise ValueError("备选素材序号超出范围。")

    cand = dict(cands[candidate_index])
    studio_rel = str(cand.get("studio_rel") or "").strip()
    media_dir = episode_media_dir(episode_id, output_root=output_root)
    existing_map = {item["studio_rel"]: item for item in list_episode_media(episode_id, output_root=output_root)}

    asset: dict[str, Any] | None = existing_map.get(studio_rel) if studio_rel else None
    if asset is None or not (media_dir / asset["filename"]).is_file():
        asset = _import_search_candidate(episode_id, cand, output_root=output_root)
        cand["studio_rel"] = asset["studio_rel"]
        cands[candidate_index] = cand

    entry["candidates"] = cands
    entry["selected_index"] = candidate_index
    entry["updated_at"] = _now_iso()
    casting[scene_id] = entry
    save_episode_casting(episode_id, casting, output_root=output_root)

    patch = _asset_to_props_patch(asset)
    new_scenes: list[SceneSpec] = []
    found = False
    for sc in script.scenes:
        if sc.id == scene_id:
            found = True
            new_scenes.append(upgrade_scene_to_media_showcase(sc, patch))
        else:
            new_scenes.append(sc)
    if not found:
        raise ValueError(f"剧本中找不到分镜 '{scene_id}'。")
    return script.model_copy(update={"scenes": new_scenes}), casting
