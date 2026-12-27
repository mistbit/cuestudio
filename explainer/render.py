"""Scene-level incremental Remotion renderer, audio muxer, and keyframe extractor."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from typing import Any

from broadcast import _supports_videotoolbox, video_encoder_args
from explainer.alignment import format_bilibili_chapters
from media_utils import (
    check_job_cancelled,
    heavy_compute_lock,
    resolve_cache_dir,
    resolve_ffmpeg,
    resolve_ffprobe,
    track_job_subprocess,
)

ROOT = Path(__file__).resolve().parent.parent
STUDIO_DIR = ROOT / "explainer_studio"
STUDIO_PREVIEW_AUDIO = STUDIO_DIR / "public" / "preview_audio.wav"
CHROME_APP_BIN = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")


def list_studio_characters(studio_dir: Path | None = None) -> list[dict[str, Any]]:
    """Scan `explainer_studio/public/characters/` for reusable anime host & chibi packs."""
    chars_root = ((studio_dir or STUDIO_DIR) / "public" / "characters").resolve()
    builtin_labels = {
        "momo": "Momo · 暖阳书桌主播（内置）",
    }
    results: list[dict[str, Any]] = []
    if chars_root.is_dir():
        for entry in sorted(chars_root.iterdir()):
            if not entry.is_dir() or entry.name.startswith("."):
                continue
            cid = entry.name.strip()
            has_host = (entry / "host_base_closed.jpg").is_file() or (
                entry / "host_base_closed.png"
            ).is_file()
            has_chibi = (entry / "chibi_point.png").is_file()
            if not (has_host or has_chibi):
                continue
            label = builtin_labels.get(cid, cid)
            desc = "书桌口播立绘 + 4 款 Q 版动态贴纸" if (has_host and has_chibi) else (
                "仅书桌主播立绘" if has_host else "仅 Q 版动态贴纸"
            )
            meta_file = entry / "meta.json"
            if meta_file.is_file():
                try:
                    meta = json.loads(meta_file.read_text(encoding="utf-8"))
                    if isinstance(meta, dict):
                        if str(meta.get("label") or "").strip():
                            label = str(meta["label"]).strip()
                        if str(meta.get("description") or "").strip():
                            desc = str(meta["description"]).strip()
                except Exception:
                    pass
            results.append(
                {
                    "id": cid,
                    "label": label,
                    "description": desc,
                    "has_host": has_host,
                    "has_chibi": has_chibi,
                }
            )
    if not results:
        results.append(
            {
                "id": "momo",
                "label": builtin_labels["momo"],
                "description": "书桌口播立绘 + 4 款 Q 版动态贴纸",
                "has_host": True,
                "has_chibi": True,
            }
        )
    return results


def _find_system_browser() -> str | None:
    if CHROME_APP_BIN.is_file():
        return str(CHROME_APP_BIN)
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found
    return None


def _has_remotion_headless_shell(studio_dir: Path | None = None) -> bool:
    remotion_dir = ((studio_dir or STUDIO_DIR) / "node_modules" / ".remotion").resolve()
    if not remotion_dir.is_dir():
        return False
    return any(remotion_dir.glob("chrome-headless-shell*"))


def resolve_remotion_browser_executable(studio_dir: Path | None = None) -> str | None:
    """Resolve optional browser override; returns None to let Remotion use its zero-copy headless-shell."""
    explicit = os.getenv("STUDIO_REMOTION_BROWSER", "").strip()
    if explicit and Path(explicit).expanduser().is_file():
        return str(Path(explicit).expanduser())
    if os.getenv("STUDIO_REMOTION_USE_SYSTEM_CHROME", "").strip().lower() in ("1", "true", "yes"):
        return _find_system_browser()
    # In offline Linux/Docker containers with pre-installed Chromium and no headless-shell cache,
    # fall back to system Chromium rather than attempting a runtime download.
    if (
        sys.platform != "darwin"
        and os.getenv("PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD", "").strip() == "1"
        and not _has_remotion_headless_shell(studio_dir)
    ):
        return _find_system_browser()
    return None


def browser_executable_args(studio_dir: Path | None = None) -> list[str]:
    """Return `--browser-executable` CLI flags only when explicitly configured or required."""
    browser = resolve_remotion_browser_executable(studio_dir=studio_dir)
    return ["--browser-executable", browser] if browser else []


def _use_remotion_hw_accel() -> bool:
    pref = os.getenv("STUDIO_VIDEO_ENCODER", "auto").strip().lower()
    if pref in ("libx264", "x264", "cpu", "software"):
        return False
    if sys.platform != "darwin":
        return False
    try:
        return _supports_videotoolbox(resolve_ffmpeg())
    except Exception:
        return False


def _remotion_encode_options() -> dict[str, Any]:
    """Return optimal Remotion video encode options (VideoToolbox HW accel on macOS, ultrafast x264 elsewhere)."""
    bitrate = os.getenv("STUDIO_REMOTION_BITRATE", "8M").strip() or "8M"
    if _use_remotion_hw_accel():
        # Remotion disables hardware acceleration if `crf` is set, and falls back to low bitrate
        # if `videoBitrate` is omitted under VideoToolbox.
        return {
            "codec": "h264",
            "pixelFormat": "yuv420p",
            "imageFormat": "jpeg",
            "jpegQuality": 92,
            "hardwareAcceleration": "if-possible",
            "videoBitrate": bitrate,
            "colorSpace": "bt709",
            "muted": True,
        }
    return {
        "codec": "h264",
        "pixelFormat": "yuv420p",
        "imageFormat": "jpeg",
        "jpegQuality": 92,
        "x264Preset": "ultrafast",
        "crf": 16,
        "colorSpace": "bt709",
        "muted": True,
    }


def _remotion_encode_cli_args() -> list[str]:
    opts = _remotion_encode_options()
    args = [
        f"--pixel-format={opts['pixelFormat']}",
        f"--codec={opts['codec']}",
        f"--image-format={opts['imageFormat']}",
        f"--jpeg-quality={opts['jpegQuality']}",
        f"--color-space={opts['colorSpace']}",
    ]
    if opts.get("muted"):
        args.append("--muted")
    if opts.get("hardwareAcceleration"):
        args.append(f"--hardware-acceleration={opts['hardwareAcceleration']}")
        args.append(f"--video-bitrate={opts['videoBitrate']}")
    else:
        args.append(f"--x264-preset={opts['x264Preset']}")
        args.append(f"--crf={opts['crf']}")
    return args


def _emit_log(msg: str, log_fn: Callable[[str], None] | None) -> None:
    if log_fn is not None:
        log_fn(msg)
    else:
        print(msg, flush=True)


def run_remotion(
    args: list[str],
    *,
    studio_dir: Path | None = None,
    log_fn: Callable[[str], None] | None = None,
) -> None:
    """Invoke `npx remotion ...` inside `explainer_studio/`, streaming output cleanly."""
    target_studio = (studio_dir or STUDIO_DIR).resolve()
    npx = shutil.which("npx")
    if not npx:
        raise FileNotFoundError("未找到 `npx`，请先安装 Node.js。")
    if not (target_studio / "node_modules").is_dir():
        raise FileNotFoundError(
            f"未检测到 {target_studio / 'node_modules'}，请先在 explainer_studio/ 执行 npm install。"
        )
    cmd = [npx, "remotion", *args, *browser_executable_args(studio_dir=target_studio)]
    _emit_log(f"  [Remotion] {' '.join(cmd)}", log_fn)

    with heavy_compute_lock("remotion"):
        proc = subprocess.Popen(
            cmd,
            cwd=target_studio,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        tail: list[str] = []
        with track_job_subprocess(proc):
            if proc.stdout is not None:
                for raw_line in proc.stdout:
                    check_job_cancelled()
                    line = raw_line.rstrip("\r\n")
                    if line:
                        tail.append(line)
                        if len(tail) > 25:
                            tail.pop(0)
                        _emit_log(f"    {line}", log_fn)
            rc = proc.wait()
        check_job_cancelled()
        if rc != 0:
            detail = "\n".join(tail[-8:])
            raise RuntimeError(f"Remotion 命令失败（退出码 {rc}）：{detail}")


_ORIGINAL_RUN_REMOTION = run_remotion


def _run_batch_via_cli_fallback(
    jobs: list[dict[str, Any]],
    *,
    studio_dir: Path,
    concurrency: int,
    log_fn: Callable[[str], None] | None = None,
    on_job_event: Callable[[dict[str, Any]], None] | None = None,
) -> None:
    """Fallback executor calling `run_remotion` per job (preserves CLI mode & unit-test mocks)."""
    total = len(jobs)
    encode_args = _remotion_encode_cli_args()
    for idx, job in enumerate(jobs):
        job_id = str(job.get("id") or f"job_{idx}")
        kind = str(job.get("kind") or "media")
        comp_id = str(job.get("compositionId") or "ExplainerScene")
        props_file = str(job["propsFile"])
        out_path = Path(str(job["outputLocation"]))
        final_path = Path(str(job["finalOutputLocation"])) if job.get("finalOutputLocation") else None
        if on_job_event:
            on_job_event({"type": "job_start", "index": idx, "total": total, "id": job_id, "kind": kind})
        if kind == "still":
            cli_args = [
                "still",
                "src/index.ts",
                comp_id,
                str(out_path),
                f"--props={props_file}",
                f"--image-format={job.get('imageFormat') or 'jpeg'}",
                f"--jpeg-quality={int(job.get('jpegQuality') or 92)}",
                "--overwrite",
            ]
            if job.get("frame") is not None and int(job["frame"]) > 0:
                cli_args.insert(5, f"--frame={int(job['frame'])}")
        else:
            cli_args = [
                "render",
                "src/index.ts",
                comp_id,
                str(out_path),
                f"--props={props_file}",
                f"--concurrency={concurrency}",
                "--timeout=90000",
                *encode_args,
                "--overwrite",
            ]
        run_remotion(cli_args, studio_dir=studio_dir, log_fn=log_fn)
        if final_path is not None and final_path != out_path:
            final_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.replace(final_path)
        if on_job_event:
            on_job_event({"type": "job_done", "index": idx, "total": total, "id": job_id, "kind": kind})


def run_remotion_batch(
    jobs: list[dict[str, Any]],
    *,
    studio_dir: Path | None = None,
    log_fn: Callable[[str], None] | None = None,
    on_job_event: Callable[[dict[str, Any]], None] | None = None,
) -> None:
    """Render multiple Remotion scenes/stills in one persistent Node process (1 bundle + 1 browser)."""
    if not jobs:
        return
    target_studio = (studio_dir or STUDIO_DIR).resolve()
    concurrency = _remotion_concurrency()
    worker_script = target_studio / "scripts" / "batch_render.mjs"
    node_bin = shutil.which("node")
    cli_mode = os.getenv("STUDIO_REMOTION_CLI_MODE", "").strip().lower() in ("1", "true", "yes")

    # Preserve monkeypatched `run_remotion` hooks in unit tests and explicit CLI fallback mode.
    if cli_mode or run_remotion is not _ORIGINAL_RUN_REMOTION or not worker_script.is_file() or not node_bin:
        _run_batch_via_cli_fallback(
            jobs,
            studio_dir=target_studio,
            concurrency=concurrency,
            log_fn=log_fn,
            on_job_event=on_job_event,
        )
        return

    if not (target_studio / "node_modules").is_dir():
        raise FileNotFoundError(
            f"未检测到 {target_studio / 'node_modules'}，请先在 explainer_studio/ 执行 npm install。"
        )

    bundle_cache_dir: str | None = None
    if os.getenv("STUDIO_DISABLE_BUNDLE_CACHE", "").strip().lower() not in ("1", "true", "yes"):
        src_digest = compute_studio_source_digest(studio_dir=target_studio)
        pkg_file = target_studio / "package.json"
        pkg_hash = (
            hashlib.sha256(pkg_file.read_bytes()).hexdigest()[:8]
            if pkg_file.is_file()
            else "nopkg"
        )
        bundle_root = resolve_cache_dir(ROOT) / "remotion_bundle"
        bundle_cache_dir = str(bundle_root / f"bundle_{src_digest}_{pkg_hash}")

    manifest = {
        "entryPoint": "src/index.ts",
        "publicDir": "public",
        "bundleCacheDir": bundle_cache_dir,
        "browserExecutable": resolve_remotion_browser_executable(studio_dir=target_studio),
        "concurrency": concurrency,
        "timeoutInMilliseconds": 90000,
        "videoOptions": _remotion_encode_options(),
        "jobs": jobs,
    }
    with heavy_compute_lock("remotion_batch"), tempfile.TemporaryDirectory() as tmp:
        manifest_path = Path(tmp) / "remotion_batch_manifest.json"
        manifest_path.write_text(
            json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
        )
        cmd = [node_bin, str(worker_script), str(manifest_path)]
        _emit_log(
            f"  [RemotionBatch] {len(jobs)} job(s), concurrency={concurrency} -> {' '.join(cmd)}",
            log_fn,
        )
        proc = subprocess.Popen(
            cmd,
            cwd=target_studio,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )
        tail: list[str] = []
        with track_job_subprocess(proc):
            if proc.stdout is not None:
                for raw_line in proc.stdout:
                    check_job_cancelled()
                    line = raw_line.rstrip("\r\n")
                    if not line:
                        continue
                    if line.startswith("@@REMOTION_EVENT "):
                        try:
                            evt = json.loads(line[len("@@REMOTION_EVENT ") :])
                            if on_job_event and isinstance(evt, dict):
                                on_job_event(evt)
                        except ValueError:
                            pass
                        continue
                    tail.append(line)
                    if len(tail) > 25:
                        tail.pop(0)
                    _emit_log(f"    {line}", log_fn)
            rc = proc.wait()
        check_job_cancelled()
        if rc != 0:
            detail = "\n".join(tail[-10:])
            raise RuntimeError(f"Remotion 批量渲染失败（退出码 {rc}）：{detail}")


def compute_studio_source_digest(studio_dir: Path | None = None) -> str:
    """Hash all TS/TSX files in `explainer_studio/src` to auto-invalidate cache on UI edits."""
    src_root = ((studio_dir or STUDIO_DIR) / "src").resolve()
    if not src_root.is_dir():
        return "missing-studio-src"
    hasher = hashlib.sha256()
    files = sorted(
        p
        for p in src_root.rglob("*")
        if p.is_file() and p.suffix in (".ts", ".tsx", ".css", ".json")
    )
    for path in files:
        rel = path.relative_to(src_root).as_posix()
        hasher.update(rel.encode("utf-8"))
        hasher.update(b"\0")
        hasher.update(path.read_bytes())
        hasher.update(b"\0")
    return hasher.hexdigest()[:16]


_ALLOWED_MEDIA_EXTS = frozenset(
    {".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".webm", ".mov"}
)


def _resolve_public_media_file(
    rel_path: str, *, studio_dir: Path | None = None
) -> Path | None:
    clean = str(rel_path or "").strip().replace("\\", "/")
    if not clean or clean.startswith("/"):
        return None
    parts = Path(clean).parts
    if any(p in ("", ".", "..") or p.startswith(".") for p in parts):
        return None
    public_root = ((studio_dir or STUDIO_DIR) / "public").resolve()
    candidate = (public_root / clean).resolve()
    if not candidate.is_relative_to(public_root):
        return None
    return candidate if candidate.is_file() else None


@lru_cache(maxsize=512)
def _cached_file_sha256_prefix(path_str: str, size: int, mtime_ns: int, length: int) -> str:
    del size, mtime_ns
    digest = hashlib.sha256()
    with Path(path_str).open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()[:length]


def _file_sha256_prefix(path: Path, length: int = 16) -> str:
    st = path.stat()
    return _cached_file_sha256_prefix(str(path), st.st_size, st.st_mtime_ns, length)


def _copy_file_atomic(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        tmp_file = Path(tmp) / src.name
        try:
            os.link(src, tmp_file)
        except OSError:
            with src.open("rb") as sf, tmp_file.open("wb") as df:
                for chunk in iter(lambda: sf.read(1024 * 1024), b""):
                    df.write(chunk)
        tmp_file.replace(dest)


def sync_episode_media_to_studio(
    out_dir: Path,
    episode_id: str,
    *,
    studio_dir: Path | None = None,
) -> dict[str, str]:
    """Copy episode media images to `explainer_studio/public/episode_media/<episode_id>`."""
    clean_id = str(episode_id or "").strip()
    if not clean_id or "/" in clean_id or "\\" in clean_id or clean_id in (".", ".."):
        return {}
    src_dir = (Path(out_dir) / "media").resolve()
    dest_dir = ((studio_dir or STUDIO_DIR) / "public" / "episode_media" / clean_id).resolve()

    if not src_dir.is_dir():
        if dest_dir.is_dir():
            for existing in list(dest_dir.iterdir()):
                if existing.is_file():
                    existing.unlink(missing_ok=True)
        return {}

    dest_dir.mkdir(parents=True, exist_ok=True)
    active_files: set[str] = set()
    digests: dict[str, str] = {}

    for src_file in sorted(src_dir.iterdir()):
        if not src_file.is_file() or src_file.suffix.lower() not in _ALLOWED_MEDIA_EXTS:
            continue
        active_files.add(src_file.name)
        dest_file = dest_dir / src_file.name
        digest = _file_sha256_prefix(src_file)
        if not dest_file.is_file() or _file_sha256_prefix(dest_file) != digest:
            _copy_file_atomic(src_file, dest_file)
        digests[f"episode_media/{clean_id}/{src_file.name}"] = digest

    for existing in list(dest_dir.iterdir()):
        if existing.is_file() and existing.name not in active_files:
            existing.unlink(missing_ok=True)

    return digests


def _sanitize_scene_props_media(
    props_map: dict[str, Any], *, studio_dir: Path | None = None
) -> dict[str, Any]:
    cleaned = dict(props_map)
    for media_key in ("imageFile", "videoFile", "leftArt", "rightArt"):
        raw_media = cleaned.get(media_key)
        if isinstance(raw_media, str) and raw_media.strip():
            resolved_media = _resolve_public_media_file(raw_media, studio_dir=studio_dir)
            cleaned[media_key] = (
                raw_media.strip().replace("\\", "/") if resolved_media else ""
            )
    if isinstance(cleaned.get("stops"), list):
        new_stops = []
        for st in cleaned["stops"]:
            if not isinstance(st, dict):
                new_stops.append(st)
                continue
            item = dict(st)
            raw_img = item.get("imageFile")
            if isinstance(raw_img, str) and raw_img.strip():
                resolved_img = _resolve_public_media_file(raw_img, studio_dir=studio_dir)
                item["imageFile"] = (
                    raw_img.strip().replace("\\", "/") if resolved_img else ""
                )
            new_stops.append(item)
        cleaned["stops"] = new_stops
    return cleaned


def _collect_props_media_digests(
    props_map: dict[str, Any], *, studio_dir: Path | None = None
) -> list[str]:
    media_digests: list[str] = []
    for media_key in ("imageFile", "videoFile", "leftArt", "rightArt"):
        media_rel = str(props_map.get(media_key) or "").strip()
        if media_rel:
            media_file = _resolve_public_media_file(media_rel, studio_dir=studio_dir)
            if media_file is not None:
                media_digests.append(f"{media_key}:{_file_sha256_prefix(media_file)}")
    if isinstance(props_map.get("stops"), list):
        for idx, st in enumerate(props_map["stops"]):
            if not isinstance(st, dict):
                continue
            media_rel = str(st.get("imageFile") or "").strip()
            if media_rel:
                media_file = _resolve_public_media_file(media_rel, studio_dir=studio_dir)
                if media_file is not None:
                    media_digests.append(f"stop_{idx}:{_file_sha256_prefix(media_file)}")
    return media_digests


_TRANSITION_FRAMES = 12
_XFADE_MAP: dict[str, str] = {
    "fade": "fade",
    "slide": "slideleft",
    "wipe": "wipeleft",
    "flip": "smoothleft",
}


def _scene_has_incoming_transition(timeline: dict[str, Any], scene_index: int) -> bool:
    scenes = timeline.get("scenes") or []
    if scene_index <= 0 or scene_index >= len(scenes):
        return False
    tr = str(scenes[scene_index].get("transition") or "").strip().lower()
    if tr not in _XFADE_MAP:
        return False
    prev_dur = int(scenes[scene_index - 1].get("duration_frames") or 0)
    cur_dur = int(scenes[scene_index].get("duration_frames") or 0)
    return prev_dur >= _TRANSITION_FRAMES and cur_dur >= _TRANSITION_FRAMES


def _scene_outgoing_pad_frames(timeline: dict[str, Any], scene_index: int) -> int:
    """Extra tail hold frames needed so FFmpeg xfade overlap stays frame-locked to audio."""
    return _TRANSITION_FRAMES if _scene_has_incoming_transition(timeline, scene_index + 1) else 0


def _remotion_concurrency() -> int:
    raw = os.getenv("STUDIO_REMOTION_CONCURRENCY", "").strip()
    if raw.isdigit():
        return max(1, min(12, int(raw)))
    cpus = os.cpu_count() or 4
    if cpus >= 8:
        return min(6, max(2, cpus - 2))
    return min(4, max(2, cpus // 2))


def _timeline_has_transitions(timeline: dict[str, Any]) -> bool:
    scenes = timeline.get("scenes") or []
    return any(_scene_has_incoming_transition(timeline, idx) for idx in range(1, len(scenes)))


def build_scene_render_props(
    timeline: dict[str, Any],
    scene_index: int,
    *,
    studio_dir: Path | None = None,
    tail_pad_frames: int = 0,
) -> dict[str, Any]:
    """Build cache-invariant single-scene input props (`ExplainerSceneInputProps`).

    All frame numbers inside lines and captions are shifted relative to `scene.start_frame`,
    so changing another scene's length never alters this scene's props or cache key.
    """
    scenes = timeline.get("scenes") or []
    if not (0 <= scene_index < len(scenes)):
        raise IndexError(f"scene_index {scene_index} out of range (0..{len(scenes) - 1})")

    scene = scenes[scene_index]
    s0 = int(scene["start_frame"])
    base_dur = max(1, int(scene.get("duration_frames") or (int(scene["end_frame"]) - s0)))
    dur = base_dur + max(0, int(tail_pad_frames))

    normalized_lines: list[dict[str, Any]] = []
    for line in scene.get("lines") or []:
        caps = [
            {
                "text": str(cap["text"]),
                "start_frame": max(0, int(cap["start_frame"]) - s0),
                "end_frame": max(1, int(cap["end_frame"]) - s0),
            }
            for cap in (line.get("captions") or [])
        ]
        normalized_lines.append(
            {
                "id": line["id"],
                "text": line["text"],
                "mood": str(line.get("mood") or ""),
                "start_frame": max(0, int(line["start_frame"]) - s0),
                "end_frame": max(1, int(line["end_frame"]) - s0),
                "audio_start_frame": max(0, int(line["audio_start_frame"]) - s0),
                "audio_end_frame": max(1, int(line["audio_end_frame"]) - s0),
                "captions": caps,
                "cues": dict(line.get("cues") or {}),
                "cues_abs": dict(line.get("cues") or {}),
            }
        )

    cues_local = dict(scene.get("cues") or {})
    scene_props = _sanitize_scene_props_media(
        dict(scene.get("props") or {}), studio_dir=studio_dir
    )

    scene_local = {
        "id": scene["id"],
        "component": scene["component"],
        "chapter": scene["chapter"],
        "chapter_index": int(scene.get("chapter_index") or 0),
        "title": str(scene.get("title") or ""),
        "subtitle": str(scene.get("subtitle") or ""),
        "surface": scene.get("surface"),
        "chrome": scene.get("chrome"),
        "transition": scene.get("transition"),
        "mascot": scene.get("mascot"),
        "voice_rms": list(scene.get("voice_rms") or []),
        "voice_viseme": list(scene.get("voice_viseme") or []),
        "props": scene_props,
        "start_frame": 0,
        "end_frame": dur,
        "duration_frames": dur,
        "cues": cues_local,
        "cues_abs": cues_local,
        "lines": normalized_lines,
    }
    result = {
        "episode_id": timeline["episode_id"],
        "series_title": timeline["series_title"],
        "episode_number": timeline["episode_number"],
        "title": "" if scene.get("title") else str(timeline.get("title") or ""),
        "fps": int(timeline["fps"]),
        "width": int(timeline["width"]),
        "height": int(timeline["height"]),
        "scene_index": int(scene_index),
        "total_scenes": len(scenes),
        "total_chapters": len(timeline.get("chapters") or []) or len(scenes),
        "scene": scene_local,
    }
    if timeline.get("language") == "en":
        result["language"] = "en"
    return result


def scene_cache_hash(
    timeline: dict[str, Any],
    scene_index: int,
    *,
    studio_digest: str | None = None,
    studio_dir: Path | None = None,
    tail_pad_frames: int = 0,
) -> str:
    """Compute a deterministic hash for one scene, invariant to sibling scene timings."""
    digest = studio_digest if studio_digest is not None else compute_studio_source_digest(studio_dir=studio_dir)
    scene_props = build_scene_render_props(
        timeline, scene_index, studio_dir=studio_dir, tail_pad_frames=tail_pad_frames
    )
    props_map = (scene_props.get("scene") or {}).get("props", {})
    media_digests = _collect_props_media_digests(props_map, studio_dir=studio_dir)
    # `ExplainerScene` never renders incoming transitions (FFmpeg xfade applies them);
    # excluding `transition` prevents full scene re-renders when only transition style changes.
    scene_for_hash = dict(scene_props)
    if isinstance(scene_for_hash.get("scene"), dict):
        sc_copy = dict(scene_for_hash["scene"])
        sc_copy.pop("transition", None)
        scene_for_hash["scene"] = sc_copy
    payload = {
        "version": "explainer-scene-v4",
        "studio": digest,
        "media_digest": "|".join(media_digests),
        "scene_props": scene_for_hash,
    }
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]


def full_episode_cache_hash(
    timeline: dict[str, Any],
    *,
    studio_digest: str | None = None,
    studio_dir: Path | None = None,
) -> str:
    """Compute a deterministic cache hash for a full `ExplainerVideo` transition render."""
    digest = (
        studio_digest
        if studio_digest is not None
        else compute_studio_source_digest(studio_dir=studio_dir)
    )
    sanitized_scenes: list[dict[str, Any]] = []
    media_digests: list[str] = []
    for idx, sc in enumerate(timeline.get("scenes") or []):
        sc_copy = dict(sc)
        clean_props = _sanitize_scene_props_media(
            dict(sc.get("props") or {}), studio_dir=studio_dir
        )
        sc_copy["props"] = clean_props
        sanitized_scenes.append(sc_copy)
        for item in _collect_props_media_digests(clean_props, studio_dir=studio_dir):
            media_digests.append(f"s{idx}_{item}")
    payload = {
        "version": "explainer-full-v1",
        "studio": digest,
        "media_digest": "|".join(media_digests),
        "timeline": {**timeline, "scenes": sanitized_scenes},
    }
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]


def cover_cache_hash(
    timeline: dict[str, Any],
    *,
    studio_digest: str | None = None,
) -> str:
    """Compute a deterministic cache hash for `ExplainerCover` still image."""
    digest = studio_digest if studio_digest is not None else compute_studio_source_digest()
    scenes = timeline.get("scenes") or []
    token_source = next(
        (
            s.get("props")
            for s in scenes
            if s.get("component") in ("TitleRevealScene", "TokenSplitScene")
            and isinstance((s.get("props") or {}).get("tokens"), list)
            and isinstance((s.get("props") or {}).get("tokenIds"), list)
            and len((s.get("props") or {}).get("tokens") or []) > 0
        ),
        {},
    )
    repo_hero_props = next(
        (
            s.get("props")
            for s in scenes
            if s.get("component") == "RepoHeroScene" and isinstance(s.get("props"), dict)
        ),
        {},
    )
    host_props = next(
        (
            s.get("props")
            for s in scenes
            if s.get("component") == "TalkingHostScene" and isinstance(s.get("props"), dict)
        ),
        {},
    )
    scene_summaries = [
        {
            "id": s.get("id"),
            "component": s.get("component"),
            "chapter": s.get("chapter"),
            "title": s.get("title"),
            "subtitle": s.get("subtitle"),
            "surface": s.get("surface"),
            "mascot": s.get("mascot"),
        }
        for s in scenes
    ]
    payload = {
        "version": "explainer-cover-v4",
        "studio": digest,
        "visual_style": timeline.get("visual_style"),
        "studio_character": timeline.get("studio_character"),
        "host_props": host_props,
        "series_title": timeline.get("series_title"),
        "episode_number": timeline.get("episode_number"),
        "title": timeline.get("title"),
        "cover_headline": timeline.get("cover_headline"),
        "cover_highlight": timeline.get("cover_highlight"),
        "cover_badge": timeline.get("cover_badge"),
        "duration_sec": timeline.get("duration_sec"),
        "chapters": timeline.get("chapters") or [],
        "scene_summaries": scene_summaries,
        "width": int(timeline.get("width") or 1920),
        "height": int(timeline.get("height") or 1080),
        "word": (token_source or {}).get("word"),
        "decimalNote": (token_source or {}).get("decimalNote"),
        "tokens": (token_source or {}).get("tokens"),
        "tokenIds": (token_source or {}).get("tokenIds"),
        "source_repo": timeline.get("source_repo"),
        "repo_hero_highlights": (repo_hero_props or {}).get("highlights"),
    }
    if timeline.get("language") == "en":
        payload["language"] = "en"
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]


def concat_scene_mp4s(scene_videos: list[Path], out_mp4: Path) -> None:
    """Concatenate per-scene MP4 clips losslessly via FFmpeg concat demuxer."""
    if not scene_videos:
        raise ValueError("scene_videos must not be empty.")
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    if len(scene_videos) == 1:
        shutil.copy2(scene_videos[0], out_mp4)
        return

    ff = resolve_ffmpeg()
    with tempfile.TemporaryDirectory(dir=out_mp4.parent) as tmp:
        tmp_dir = Path(tmp)
        concat_list = tmp_dir / "concat.txt"
        entries = []
        for clip in scene_videos:
            escaped = str(clip.resolve()).replace("'", "'\\''")
            entries.append(f"file '{escaped}'")
        concat_list.write_text("\n".join(entries) + "\n", encoding="utf-8")

        tmp_out = tmp_dir / "raw_concat.mp4"
        subprocess.run(
            [
                ff,
                "-hide_banner",
                "-v",
                "warning",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                str(tmp_out),
            ],
            check=True,
        )
        tmp_out.replace(out_mp4)


def concat_scene_mp4s_with_transitions(
    scene_videos: list[Path],
    timeline: dict[str, Any],
    out_mp4: Path,
) -> None:
    """Stitch per-scene MP4 clips with frame-exact FFmpeg `xfade` smooth transitions.

    Each scene `i` preceding an active transition was rendered with `+_TRANSITION_FRAMES`
    extra tail hold frames, so overlapping by `_TRANSITION_FRAMES` keeps total duration
    and every scene's start timestamp locked to the audio track with zero drift.
    """
    if not scene_videos:
        raise ValueError("scene_videos must not be empty.")
    if len(scene_videos) == 1 or not _timeline_has_transitions(timeline):
        concat_scene_mp4s(scene_videos, out_mp4)
        return

    ff = resolve_ffmpeg()
    fps = int(timeline.get("fps") or 30)
    scenes = timeline.get("scenes") or []
    trans_sec = _TRANSITION_FRAMES / float(fps)
    out_mp4.parent.mkdir(parents=True, exist_ok=True)

    inputs: list[str] = []
    # Cap per-input software decoder threads when stitching many scenes to prevent
    # thread oversubscription (e.g. 16 inputs x 9 threads = 144 threads on 8 cores).
    per_input_threads = "2" if len(scene_videos) >= 6 else None
    for clip in scene_videos:
        if per_input_threads:
            inputs.extend(["-threads", per_input_threads])
        inputs.extend(["-i", str(clip.resolve())])

    filters: list[str] = []
    for idx in range(len(scene_videos)):
        filters.append(f"[{idx}:v]fps={fps},settb=1/{fps * 1000},format=yuv420p[v{idx}]")

    cur_label = "v0"
    for idx in range(1, len(scene_videos)):
        out_label = f"x{idx}" if idx < len(scene_videos) - 1 else "vout"
        if _scene_has_incoming_transition(timeline, idx):
            tr_key = str(scenes[idx].get("transition") or "fade").strip().lower()
            xf_name = _XFADE_MAP.get(tr_key, "fade")
            offset_sec = max(0.0, int(scenes[idx]["start_frame"]) / float(fps))
            filters.append(
                f"[{cur_label}][v{idx}]xfade=transition={xf_name}:duration={trans_sec:.6f}:offset={offset_sec:.6f}[{out_label}]"
            )
        else:
            filters.append(f"[{cur_label}][v{idx}]concat=n=2:v=1:a=0[{out_label}]")
        cur_label = out_label

    v_args = video_encoder_args(ff)
    with tempfile.TemporaryDirectory(dir=out_mp4.parent) as tmp:
        tmp_out = Path(tmp) / "xfade_concat.mp4"
        subprocess.run(
            [
                ff,
                "-hide_banner",
                "-v",
                "warning",
                "-y",
                *inputs,
                "-filter_complex",
                ";".join(filters),
                "-map",
                f"[{cur_label}]",
                *v_args,
                "-an",
                "-movflags",
                "+faststart",
                str(tmp_out),
            ],
            check=True,
        )
        tmp_out.replace(out_mp4)


from cuestudio_sdk.mastering import explainer_master_filter  # noqa: F401


def mux_video_and_audio(
    raw_video: Path,
    master_wav: Path,
    final_mp4: Path,
    *,
    audio_polish: bool = True,
    audio_offset_sec: float = 0.0,
    audio_duration_sec: float | None = None,
    copy_video: bool = True,
) -> None:
    """Mux silent rendered video with mastered audio slice or full episode WAV."""
    ff = resolve_ffmpeg()
    with tempfile.TemporaryDirectory(dir=final_mp4.parent) as tmp:
        tmp_dir = Path(tmp)
        audio_input = master_wav
        if audio_duration_sec is not None or audio_offset_sec > 0.0:
            sliced_wav = tmp_dir / "slice.wav"
            trim_cmd = [ff, "-hide_banner", "-v", "warning", "-y"]
            if audio_offset_sec > 0.0:
                trim_cmd.extend(["-ss", f"{audio_offset_sec:.6f}"])
            trim_cmd.extend(["-i", str(master_wav)])
            if audio_duration_sec is not None:
                trim_cmd.extend(["-t", f"{audio_duration_sec:.6f}"])
            trim_cmd.extend(["-c", "copy", str(sliced_wav)])
            subprocess.run(trim_cmd, check=True)
            audio_input = sliced_wav

        audio_chain = (
            explainer_master_filter(ff, audio_input)
            if audio_polish
            else "aresample=48000"
        )
        v_args = ["-c:v", "copy"] if copy_video else video_encoder_args(ff)
        tmp_mp4 = tmp_dir / "final.mp4"
        subprocess.run(
            [
                ff,
                "-hide_banner",
                "-v",
                "warning",
                "-y",
                "-i",
                str(raw_video),
                "-i",
                str(audio_input),
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                *v_args,
                "-af",
                audio_chain,
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                "-shortest",
                str(tmp_mp4),
            ],
            check=True,
        )
        tmp_mp4.replace(final_mp4)


def extract_preview_frames(
    final_mp4: Path,
    timeline: dict[str, Any],
    frames_dir: Path,
    *,
    max_frames: int = 12,
) -> list[Path]:
    """Extract representative cue & midpoint keyframes across all scenes."""
    ff = resolve_ffmpeg()
    frames_dir.mkdir(parents=True, exist_ok=True)
    for stale in frames_dir.glob("*.png"):
        stale.unlink()

    fps = float(timeline.get("fps") or 30)
    min_gap_frames = max(8, round(fps * 0.45))
    scenes = timeline.get("scenes") or []

    sample_points: list[tuple[str, int]] = []
    for scene in scenes:
        sid = str(scene["id"])
        start_f = int(scene["start_frame"])
        end_f = int(scene["end_frame"])
        dur_f = max(2, end_f - start_f)
        mid_f = start_f + dur_f // 2
        cues_abs = sorted(
            ((k, int(v)) for k, v in (scene.get("cues_abs") or {}).items()),
            key=lambda item: item[1],
        )

        candidates: list[tuple[str, int]] = []
        if cues_abs:
            selected_cues: list[tuple[str, int]]
            if len(cues_abs) <= 2:
                selected_cues = cues_abs
            else:
                selected_cues = [cues_abs[0], cues_abs[len(cues_abs) // 2], cues_abs[-1]]
            for cue_id, cue_f in selected_cues:
                candidates.append(
                    (f"{sid}_{cue_id}", min(end_f - 3, max(start_f + 2, cue_f + 12)))
                )
        else:
            candidates.append((f"{sid}_mid", min(end_f - 3, mid_f)))

        # Keep spaced frames within the scene
        last_picked: int | None = None
        for label, f_no in candidates:
            if last_picked is None or abs(f_no - last_picked) >= min_gap_frames:
                sample_points.append((label, f_no))
                last_picked = f_no

    extracted: list[Path] = []
    for idx, (label, frame_no) in enumerate(sample_points[:max_frames], 1):
        ts = max(0.0, frame_no / fps)
        safe_label = "".join(ch if ch.isalnum() or ch in ("_", "-") else "_" for ch in label)
        out_png = frames_dir / f"{idx:02d}_{safe_label}_f{frame_no:04d}.png"
        subprocess.run(
            [
                ff,
                "-hide_banner",
                "-v",
                "error",
                "-y",
                "-ss",
                f"{ts:.3f}",
                "-i",
                str(final_mp4),
                "-frames:v",
                "1",
                str(out_png),
            ],
            check=True,
        )
        extracted.append(out_png)
    return extracted


def sync_studio_preview_audio(master_wav: Path, *, studio_dir: Path | None = None) -> Path:
    """Copy `master_audio.wav` into `explainer_studio/public/preview_audio.wav` for Remotion Studio."""
    dest = ((studio_dir or STUDIO_DIR) / "public" / "preview_audio.wav").resolve()
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        tmp_wav = Path(tmp) / "preview_audio.wav"
        shutil.copy2(master_wav, tmp_wav)
        tmp_wav.replace(dest)
    return dest


def probe_media_summary(media_path: Path) -> str:
    """Return `ffprobe` format & stream summary text for a rendered MP4."""
    ffprobe = resolve_ffprobe()
    probe = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,channels,sample_rate",
            "-of",
            "default=noprint_wrappers=1",
            str(media_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return probe.stdout.strip()


def _render_single_scene_mp4(
    timeline: dict[str, Any],
    scene_index: int,
    dest_mp4: Path,
    *,
    studio_dir: Path | None = None,
    tail_pad_frames: int = 0,
    log_fn: Callable[[str], None] | None = None,
) -> None:
    scene_props = build_scene_render_props(
        timeline, scene_index, studio_dir=studio_dir, tail_pad_frames=tail_pad_frames
    )
    dest_mp4.parent.mkdir(parents=True, exist_ok=True)
    concurrency = _remotion_concurrency()
    with tempfile.TemporaryDirectory(dir=dest_mp4.parent) as tmp:
        tmp_dir = Path(tmp)
        props_file = tmp_dir / "scene_props.json"
        props_file.write_text(
            json.dumps(scene_props, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        tmp_mp4 = tmp_dir / "scene.mp4"
        run_remotion(
            [
                "render",
                "src/index.ts",
                "ExplainerScene",
                str(tmp_mp4),
                f"--props={props_file}",
                f"--concurrency={concurrency}",
                "--timeout=90000",
                *_remotion_encode_cli_args(),
                "--overwrite",
            ],
            studio_dir=studio_dir,
            log_fn=log_fn,
        )
        tmp_mp4.replace(dest_mp4)


def _render_full_episode_mp4(
    timeline: dict[str, Any],
    dest_mp4: Path,
    *,
    studio_dir: Path | None = None,
    log_fn: Callable[[str], None] | None = None,
) -> None:
    """Render full `ExplainerVideo` composition with Remotion `<TransitionSeries>` transitions."""
    sanitized_scenes: list[dict[str, Any]] = []
    for sc in timeline.get("scenes") or []:
        sc_copy = dict(sc)
        sc_copy["props"] = _sanitize_scene_props_media(
            dict(sc.get("props") or {}), studio_dir=studio_dir
        )
        sanitized_scenes.append(sc_copy)
    clean_timeline = {**timeline, "scenes": sanitized_scenes}
    concurrency = min(8, max(2, os.cpu_count() or 4))

    dest_mp4.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest_mp4.parent) as tmp:
        tmp_dir = Path(tmp)
        props_file = tmp_dir / "timeline_props.json"
        props_file.write_text(
            json.dumps(clean_timeline, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        tmp_mp4 = tmp_dir / "episode_raw.mp4"
        run_remotion(
            [
                "render",
                "src/index.ts",
                "ExplainerVideo",
                str(tmp_mp4),
                f"--props={props_file}",
                f"--concurrency={concurrency}",
                *_remotion_encode_cli_args(),
                "--overwrite",
            ],
            studio_dir=studio_dir,
            log_fn=log_fn,
        )
        tmp_mp4.replace(dest_mp4)


def _prune_stale_cache(cache_dir: Path, active_names: set[str], max_extra: int = 12) -> None:
    extras = sorted(
        (p for p in cache_dir.iterdir() if p.is_file() and p.name not in active_names),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for stale in extras[max_extra:]:
        stale.unlink(missing_ok=True)


def render_episode_incremental(
    timeline: dict[str, Any],
    timeline_path: Path,
    master_wav: Path,
    out_dir: Path,
    *,
    only_scenes: set[str] | None = None,
    force: bool = False,
    verify_frames: bool = False,
    audio_polish: bool = True,
    studio_dir: Path | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    on_log: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Render an explainer episode with per-scene MP4 caching, or render only `--scene` previews."""
    target_dir = Path(out_dir).resolve()
    target_dir.mkdir(parents=True, exist_ok=True)
    cache_dir = target_dir / ".scene_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)

    scenes: list[dict[str, Any]] = list(timeline.get("scenes") or [])
    if not scenes:
        raise ValueError("timeline contains no scenes.")

    fps = float(timeline.get("fps") or 30)
    if os.getenv("STUDIO_SYNC_PREVIEW_AUDIO", "").strip().lower() in ("1", "true", "yes"):
        sync_studio_preview_audio(master_wav, studio_dir=studio_dir)
    sync_episode_media_to_studio(target_dir, str(timeline["episode_id"]), studio_dir=studio_dir)
    studio_digest = compute_studio_source_digest(studio_dir=studio_dir)

    if only_scenes:
        known_ids = {str(s["id"]) for s in scenes}
        unknown = sorted(only_scenes - known_ids)
        if unknown:
            raise ValueError(
                f"指定的分镜 ID 不存在：{', '.join(unknown)}（可用：{', '.join(s['id'] for s in scenes)}）"
            )

        previews: list[str] = []
        rendered_ids: list[str] = []
        total_sel = len(only_scenes)
        done_sel = 0
        for idx, scene in enumerate(scenes):
            sid = str(scene["id"])
            if sid not in only_scenes:
                continue
            done_sel += 1
            if on_progress:
                on_progress(
                    {
                        "stage": "render_scene_preview",
                        "scene_id": sid,
                        "current": done_sel,
                        "total": total_sel,
                    }
                )
            s_hash = scene_cache_hash(timeline, idx, studio_digest=studio_digest, studio_dir=studio_dir)
            cached_clip = cache_dir / f"{sid}_{s_hash}.mp4"
            if force or not cached_clip.is_file() or cached_clip.stat().st_size <= 1024:
                _emit_log(f"  [ScenePreview] 渲染分镜 {sid} ({done_sel}/{total_sel})...", on_log)
                _render_single_scene_mp4(
                    timeline, idx, cached_clip, studio_dir=studio_dir, log_fn=on_log
                )
            else:
                _emit_log(f"  [ScenePreview] 命中分镜缓存 {sid} -> {cached_clip.name}", on_log)

            preview_mp4 = target_dir / f"preview_{sid}.mp4"
            start_sec = max(0.0, int(scene["start_frame"]) / fps)
            dur_sec = max(0.2, int(scene["duration_frames"]) / fps)
            mux_video_and_audio(
                cached_clip,
                master_wav,
                preview_mp4,
                audio_polish=audio_polish,
                audio_offset_sec=start_sec,
                audio_duration_sec=dur_sec,
            )
            previews.append(str(preview_mp4))
            rendered_ids.append(sid)

        return {
            "mode": "scene_preview",
            "previews": previews,
            "rendered_scenes": rendered_ids,
            "cache_hits": [],
            "final_mp4": None,
            "cover_jpg": None,
            "master_wav": str(master_wav),
            "timeline_path": str(timeline_path),
            "srt_path": str(target_dir / "captions.srt"),
            "preview_frames": [],
            "chapters_text": format_bilibili_chapters(timeline),
        }

    # Full episode incremental build: ALWAYS render per-scene clips with cache so long videos
    # never OOM Chromium or lose progress, then apply frame-exact FFmpeg xfade transitions!
    has_transitions = _timeline_has_transitions(timeline)
    scene_mp4s: list[Path] = []
    cache_hits: list[str] = []
    rendered_scenes: list[str] = []
    active_cache_names: set[str] = set()
    total = len(scenes)
    raw_video = target_dir / "video_raw.mp4"

    for idx, scene in enumerate(scenes):
        sid = str(scene["id"])
        pad_f = _scene_outgoing_pad_frames(timeline, idx) if has_transitions else 0
        s_hash = scene_cache_hash(
            timeline,
            idx,
            studio_digest=studio_digest,
            studio_dir=studio_dir,
            tail_pad_frames=pad_f,
        )
        cached_clip = cache_dir / f"{sid}_{s_hash}.mp4"
        active_cache_names.add(cached_clip.name)

        hit = not force and cached_clip.is_file() and cached_clip.stat().st_size > 1024
        if hit:
            cache_hits.append(sid)
            _emit_log(f"  [Cache HIT] {sid} ({idx + 1}/{total}) <- {cached_clip.name}", on_log)
            if on_progress:
                on_progress(
                    {
                        "stage": "render_scenes",
                        "scene_id": sid,
                        "current": idx + 1,
                        "total": total,
                        "cached": True,
                    }
                )
        else:
            rendered_scenes.append(sid)
        scene_mp4s.append(cached_clip)

    c_hash = cover_cache_hash(timeline, studio_digest=studio_digest)
    cached_cover = cache_dir / f"cover_{c_hash}.jpg"
    active_cache_names.add(cached_cover.name)
    cover_jpg = target_dir / "cover.jpg"
    need_cover = force or not cached_cover.is_file() or cached_cover.stat().st_size <= 1024

    # Batch ALL cache-missed scenes + cover still into a single persistent Remotion worker
    # (1 webpack bundle + 1 browser instance instead of N+1 cold launches).
    if rendered_scenes or need_cover:
        with tempfile.TemporaryDirectory(dir=cache_dir) as batch_tmp_str:
            batch_tmp = Path(batch_tmp_str)
            batch_jobs: list[dict[str, Any]] = []
            job_meta_by_id: dict[str, tuple[int, str]] = {}
            for idx, scene in enumerate(scenes):
                sid = str(scene["id"])
                if sid not in rendered_scenes:
                    continue
                pad_f = _scene_outgoing_pad_frames(timeline, idx) if has_transitions else 0
                scene_props = build_scene_render_props(
                    timeline, idx, studio_dir=studio_dir, tail_pad_frames=pad_f
                )
                props_file = batch_tmp / f"scene_{idx:02d}_props.json"
                props_file.write_text(
                    json.dumps(scene_props, ensure_ascii=False), encoding="utf-8"
                )
                tmp_clip = batch_tmp / f"scene_{idx:02d}.mp4"
                job_meta_by_id[sid] = (idx + 1, sid)
                batch_jobs.append(
                    {
                        "kind": "media",
                        "id": sid,
                        "compositionId": "ExplainerScene",
                        "propsFile": str(props_file),
                        "outputLocation": str(tmp_clip),
                        "finalOutputLocation": str(scene_mp4s[idx]),
                    }
                )
            if need_cover:
                tmp_cover = batch_tmp / "cover.jpg"
                batch_jobs.append(
                    {
                        "kind": "still",
                        "id": "cover",
                        "compositionId": "ExplainerCover",
                        "propsFile": str(timeline_path),
                        "outputLocation": str(tmp_cover),
                        "finalOutputLocation": str(cached_cover),
                        "imageFormat": "jpeg",
                        "jpegQuality": 92,
                    }
                )

            def _on_batch_event(evt: dict[str, Any]) -> None:
                if evt.get("type") == "job_start":
                    jid = str(evt.get("id") or "")
                    if jid in job_meta_by_id:
                        cur_i, sid_i = job_meta_by_id[jid]
                        _emit_log(f"  [Render] {sid_i} ({cur_i}/{total})...", on_log)
                        if on_progress:
                            on_progress(
                                {
                                    "stage": "render_scenes",
                                    "scene_id": sid_i,
                                    "current": cur_i,
                                    "total": total,
                                    "cached": False,
                                }
                            )

            run_remotion_batch(
                batch_jobs,
                studio_dir=studio_dir,
                log_fn=on_log,
                on_job_event=_on_batch_event,
            )

    if has_transitions:
        _emit_log(
            f"  [XFade] 平滑转场拼接 {len(scene_mp4s)} 段分镜（命中缓存 {len(cache_hits)}/{total}）...",
            on_log,
        )
        concat_scene_mp4s_with_transitions(scene_mp4s, timeline, raw_video)
    else:
        _emit_log(
            f"  [Concat] 无损拼接 {len(scene_mp4s)} 段分镜（命中缓存 {len(cache_hits)}/{total}）...",
            on_log,
        )
        concat_scene_mp4s(scene_mp4s, raw_video)

    shutil.copy2(cached_cover, cover_jpg)

    final_mp4 = target_dir / f"{timeline['episode_id']}.mp4"
    if on_progress:
        on_progress({"stage": "mux_audio", "current": total, "total": total})
    _emit_log("  [Mux] 合成最终成片与 -13 LUFS 立体声响度母带（视频流无损直拷）...", on_log)
    mux_video_and_audio(
        raw_video, master_wav, final_mp4, audio_polish=audio_polish, copy_video=True
    )
    if os.getenv("STUDIO_KEEP_RAW_VIDEO", "").strip().lower() not in ("1", "true", "yes"):
        raw_video.unlink(missing_ok=True)

    probe_text = probe_media_summary(final_mp4)
    preview_frames: list[Path] = []
    if verify_frames:
        preview_frames = extract_preview_frames(
            final_mp4, timeline, target_dir / "preview_frames"
        )

    _prune_stale_cache(cache_dir, active_cache_names)

    return {
        "mode": "full",
        "final_mp4": str(final_mp4),
        "cover_jpg": str(cover_jpg),
        "master_wav": str(master_wav),
        "timeline_path": str(timeline_path),
        "srt_path": str(target_dir / "captions.srt"),
        "cache_hits": cache_hits,
        "rendered_scenes": rendered_scenes,
        "total_scenes": total,
        "preview_frames": [str(p) for p in preview_frames],
        "probe": probe_text,
        "chapters_text": format_bilibili_chapters(timeline),
    }
