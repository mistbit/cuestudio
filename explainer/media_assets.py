"""External media search, web screenshot/scroll recording, upload ingestion, and episode media ledger."""

from __future__ import annotations

import hashlib
import html
import importlib.util
import io
import ipaddress
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote, urljoin, urlparse
from zoneinfo import ZoneInfo

import httpx
from PIL import Image, ImageOps

from hexmedia import playwright_env
from media_utils import detect_browser, resolve_ffmpeg, resolve_ffprobe

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EXPLAINER_OUTPUT_DIR = ROOT / "output" / "explainer"
DEFAULT_STUDIO_DIR = ROOT / "explainer_studio"
TZ = ZoneInfo("Asia/Shanghai")

ALLOWED_IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif"})
ALLOWED_VIDEO_EXTS = frozenset({".mp4", ".webm", ".mov"})
ALLOWED_MEDIA_EXTS = ALLOWED_IMAGE_EXTS | ALLOWED_VIDEO_EXTS

EPISODE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_SLUG_CLEAN_RE = re.compile(r"[^a-z0-9_-]+")
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_HTML_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)
_HTML_VIDEO_ATTR_RE = re.compile(
    r"""<(?:video|source|meta)\b[^>]*?\b(?:src|content|data-src)=["']([^"']+\.(?:mp4|webm|mov|m4v)(?:\?[^"']*)?)["'][^>]*>""",
    re.IGNORECASE,
)
_RAW_VIDEO_URL_RE = re.compile(
    r"""["'](https?://[^"'<>\s]+\.(?:mp4|webm)(?:\?[^"'<>\s]*)?|[^"'<>\s]+\.(?:mp4|webm)(?:\?[^"'<>\s]*)?)["']""",
    re.IGNORECASE,
)

MAX_IMAGE_BYTES = 25 * 1024 * 1024
MAX_UPLOAD_BYTES = 120 * 1024 * 1024
MAX_IMAGE_DIM = 2400
MAX_VIDEO_SEC = 25.0

_BLOCKED_HOSTS = frozenset(
    {
        "localhost",
        "127.0.0.1",
        "0.0.0.0",
        "::1",
        "[::1]",
        "metadata.google.internal",
        "169.254.169.254",
    }
)

_MANIFEST_LOCK = threading.RLock()
_USER_AGENT = "CueStudio/1.0 (+https://github.com/openai-video-factory)"

_WEB_SCREENSHOT_CODE = r"""
const { chromium } = require('playwright');
const fs = require('fs');
const spec = SPEC;

(async () => {
  const launchOpts = { headless: true };
  if (spec.executablePath) {
    launchOpts.executablePath = spec.executablePath;
  } else if (spec.channel && spec.channel !== 'chromium') {
    launchOpts.channel = spec.channel;
  }
  const browser = await chromium.launch(launchOpts);
  try {
    const context = await browser.newContext({
      viewport: { width: spec.width || 1440, height: spec.height || 900 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const resp = await page.goto(spec.url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    if (!resp || resp.status() >= 400) {
      throw new Error('页面加载失败：HTTP ' + (resp ? resp.status() : 'no response'));
    }
    await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2500))]));
    await page.addStyleTag({
      content: `
        #onetrust-consent-sdk,
        [id*="cookie-banner"],
        [class*="cookie-banner"],
        [class*="cookie-consent"],
        [aria-label*="cookie" i] {
          display: none !important;
          visibility: hidden !important;
        }
      `,
    }).catch(() => {});

    if (spec.selector) {
      const target = page.locator(spec.selector).first();
      await target.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
      await target.evaluate((el) => {
        el.style.outline = '3px solid #D97706';
        el.style.outlineOffset = '4px';
        el.style.borderRadius = '6px';
      }).catch(() => {});
    }
    await page.waitForTimeout(900);
    await page.screenshot({ path: spec.outPath, animations: 'disabled' });
    const title = await page.title().catch(() => '');
    console.log(JSON.stringify({ ok: true, url: page.url(), title }));
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
"""

_WEB_SCROLL_CAPTURE_CODE = r"""
const { chromium } = require('playwright');
const path = require('path');
const spec = SPEC;

(async () => {
  const launchOpts = { headless: true };
  if (spec.executablePath) {
    launchOpts.executablePath = spec.executablePath;
  } else if (spec.channel && spec.channel !== 'chromium') {
    launchOpts.channel = spec.channel;
  }
  const browser = await chromium.launch(launchOpts);
  try {
    const width = spec.width || 1440;
    const height = spec.height || 810;
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const resp = await page.goto(spec.url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    if (!resp || resp.status() >= 400) {
      throw new Error('页面加载失败：HTTP ' + (resp ? resp.status() : 'no response'));
    }
    await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2500))]));
    await page.addStyleTag({
      content: `
        #onetrust-consent-sdk,
        [id*="cookie-banner"],
        [class*="cookie-banner"],
        [class*="cookie-consent"],
        [aria-label*="cookie" i] {
          display: none !important;
          visibility: hidden !important;
        }
      `,
    }).catch(() => {});
    await page.waitForTimeout(800);

    let startY = 0;
    if (spec.selector) {
      const box = await page.locator(spec.selector).first().boundingBox().catch(() => null);
      if (box && box.y > 240) {
        startY = Math.max(0, Math.round(box.y - 120));
      }
    }
    const totalScrollable = await page.evaluate(() => {
      const h = Math.max(
        document.body ? document.body.scrollHeight : 0,
        document.documentElement ? document.documentElement.scrollHeight : 0
      );
      return Math.max(0, h - window.innerHeight);
    });
    const distance = Math.min(Math.max(0, totalScrollable - startY), 2400);
    const fps = spec.fps || 24;
    const durationSec = spec.scrollSec || 5;
    const totalFrames = Math.max(24, Math.round(fps * durationSec));
    const leadFrames = Math.max(6, Math.round(fps * 0.45));
    const tailFrames = Math.max(6, Math.round(fps * 0.55));
    const moveFrames = Math.max(12, totalFrames - leadFrames - tailFrames);

    for (let i = 0; i < totalFrames; i++) {
      let y = startY;
      if (distance > 0) {
        if (i >= leadFrames && i < leadFrames + moveFrames) {
          const p = (i - leadFrames) / Math.max(1, moveFrames - 1);
          const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
          y = startY + Math.round(distance * eased);
        } else if (i >= leadFrames + moveFrames) {
          y = startY + distance;
        }
      }
      await page.evaluate((posY) => window.scrollTo(0, posY), y);
      await page.waitForTimeout(16);
      const frameName = 'f_' + String(i).padStart(4, '0') + '.jpg';
      await page.screenshot({
        path: path.join(spec.frameDir, frameName),
        type: 'jpeg',
        quality: 90,
      });
    }
    const title = await page.title().catch(() => '');
    console.log(JSON.stringify({ ok: true, url: page.url(), title, frames: totalFrames }));
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
"""


_WEB_EXTRACT_VIDEOS_CODE = r"""
const { chromium } = require('playwright');
const spec = SPEC;

(async () => {
  const launchOpts = { headless: true };
  if (spec.executablePath) {
    launchOpts.executablePath = spec.executablePath;
  } else if (spec.channel && spec.channel !== 'chromium') {
    launchOpts.channel = spec.channel;
  }
  const browser = await chromium.launch(launchOpts);
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const resp = await page.goto(spec.url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    if (!resp || resp.status() >= 400) {
      throw new Error('页面加载失败：HTTP ' + (resp ? resp.status() : 'no response'));
    }
    await page.waitForTimeout(1600);
    const data = await page.evaluate(() => {
      const seen = new Set();
      const items = [];
      const videos = Array.from(document.querySelectorAll('video'));
      for (const v of videos) {
        const candidates = [];
        if (v.currentSrc) candidates.push(v.currentSrc);
        if (v.getAttribute('src')) candidates.push(v.getAttribute('src'));
        for (const s of v.querySelectorAll('source')) {
          if (s.getAttribute('src')) candidates.push(s.getAttribute('src'));
        }
        const headingEl = v.closest('section, figure, article, div')?.querySelector('h1, h2, h3, figcaption, p');
        const label = headingEl ? String(headingEl.textContent || '').trim().slice(0, 100) : '';
        for (const raw of candidates) {
          if (!raw || raw.startsWith('blob:') || raw.startsWith('data:')) continue;
          let abs = raw;
          try { abs = new URL(raw, window.location.href).href; } catch (_) {}
          if (seen.has(abs)) continue;
          seen.add(abs);
          items.push({
            url: abs,
            poster: v.poster || '',
            title: label,
            width: Number(v.videoWidth || 0),
            height: Number(v.videoHeight || 0),
            duration_sec: Number.isFinite(v.duration) ? Math.round(v.duration * 100) / 100 : 0,
          });
        }
      }
      return { page_title: document.title || '', videos: items };
    });
    console.log(JSON.stringify({ ok: true, page_url: page.url(), ...data }));
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
"""


def _now_iso() -> str:
    return datetime.now(TZ).isoformat(timespec="seconds")


def _clean_episode_id(episode_id: str) -> str:
    clean = (episode_id or "").strip()
    if not EPISODE_ID_RE.fullmatch(clean):
        raise ValueError(
            "episode_id 必须以字母或数字开头，仅允许字母、数字、点、下划线和连字符（1~64 位）。"
        )
    return clean


def _safe_slug(text: str, *, fallback: str = "asset", max_len: int = 28) -> str:
    lowered = (text or "").strip().lower()
    cleaned = _SLUG_CLEAN_RE.sub("-", lowered).strip("-_")
    return (cleaned[:max_len].strip("-_") or fallback) if cleaned else fallback


def is_safe_http_url(raw: str) -> bool:
    """Return True if `raw` is a public http/https URL (rejecting loopback/private/link-local hosts)."""
    text = (raw or "").strip()
    if not text or len(text) > 2048:
        return False
    parsed = urlparse(text)
    if parsed.scheme.lower() not in ("http", "https"):
        return False
    host = (parsed.hostname or "").strip().lower()
    if not host or host in _BLOCKED_HOSTS:
        return False
    if host.endswith(".local") or host.endswith(".internal"):
        return False
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            return False
    except ValueError:
        pass
    return True


def validate_public_http_url(raw: str) -> str:
    """Validate and normalize a public http/https URL."""
    text = (raw or "").strip()
    if text and not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", text):
        text = f"https://{text}"
    if not is_safe_http_url(text):
        raise ValueError("请输入合法的公网 http/https 网址（禁止访问本机或内网地址）。")
    return text


def yt_dlp_available() -> bool:
    """Return True if `yt-dlp` CLI or module is available for video URL clipping."""
    venv_bin = ROOT / ".venv" / "bin" / "yt-dlp"
    return (
        venv_bin.is_file()
        or bool(shutil.which("yt-dlp"))
        or importlib.util.find_spec("yt_dlp") is not None
    )


def media_provider_status() -> list[dict[str, Any]]:
    """Return availability status of external media search providers."""
    return [
        {
            "id": "openverse",
            "label": "Openverse",
            "kind": "image",
            "requires_key": False,
            "configured": True,
            "note": "免 Key · CC 开源图片库",
        },
        {
            "id": "wikimedia",
            "label": "Wikimedia Commons",
            "kind": "both",
            "requires_key": False,
            "configured": True,
            "note": "免 Key · 维基共享高清图文与开源视频",
        },
        {
            "id": "nasa",
            "label": "NASA 影像库",
            "kind": "video",
            "requires_key": False,
            "configured": True,
            "note": "免 Key · 公共领域超算模拟、航天与科研高清视频",
        },
        {
            "id": "archive",
            "label": "Internet Archive",
            "kind": "video",
            "requires_key": False,
            "configured": True,
            "note": "免 Key · 计算机史与公开学术视频归档",
        },
        {
            "id": "pexels",
            "label": "Pexels",
            "kind": "both",
            "requires_key": True,
            "configured": bool(os.getenv("PEXELS_API_KEY", "").strip()),
            "note": "照片与 1080p 视频片段（需配置 PEXELS_API_KEY）",
        },
        {
            "id": "pixabay",
            "label": "Pixabay",
            "kind": "both",
            "requires_key": True,
            "configured": bool(os.getenv("PIXABAY_API_KEY", "").strip()),
            "note": "照片、插画与视频片段（需配置 PIXABAY_API_KEY）",
        },
    ]


def episode_media_dir(episode_id: str, output_root: Path | None = None) -> Path:
    """Return `<output_root>/<episode_id>/media`."""
    clean_id = _clean_episode_id(episode_id)
    base = output_root or DEFAULT_EXPLAINER_OUTPUT_DIR
    return base / clean_id / "media"


def _studio_rel(episode_id: str, filename: str) -> str:
    return f"episode_media/{_clean_episode_id(episode_id)}/{filename}"


def _media_url(episode_id: str, filename: str) -> str:
    return f"/media/explainer/{_clean_episode_id(episode_id)}/media/{filename}"


def _manifest_path(media_dir: Path) -> Path:
    return media_dir / "manifest.json"


def _read_manifest_unlocked(media_dir: Path) -> list[dict[str, Any]]:
    path = _manifest_path(media_dir)
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        raw_assets = data.get("assets") if isinstance(data, dict) else []
        if not isinstance(raw_assets, list):
            return []
        return [dict(item) for item in raw_assets if isinstance(item, dict)]
    except Exception:
        return []


def _write_manifest_unlocked(media_dir: Path, assets: list[dict[str, Any]]) -> None:
    media_dir.mkdir(parents=True, exist_ok=True)
    path = _manifest_path(media_dir)
    payload = {"version": 1, "assets": assets}
    encoded = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    with tempfile.TemporaryDirectory(dir=media_dir) as tmp:
        tmp_file = Path(tmp) / "manifest.json"
        tmp_file.write_text(encoded, encoding="utf-8")
        tmp_file.replace(path)


def _atomic_write_bytes(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        tmp_file = Path(tmp) / target.name
        tmp_file.write_bytes(data)
        tmp_file.replace(target)


def _probe_video_meta(video_path: Path) -> tuple[int, int, float]:
    """Return `(width, height, duration_sec)` using `ffprobe`."""
    if not video_path.is_file():
        return 0, 0, 0.0
    ffprobe = resolve_ffprobe()
    proc = subprocess.run(
        [
            ffprobe,
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(video_path),
        ],
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        return 0, 0, 0.0
    try:
        info = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return 0, 0, 0.0
    width = 0
    height = 0
    duration = 0.0
    for st in info.get("streams") or []:
        if st.get("codec_type") == "video":
            width = int(st.get("width") or 0)
            height = int(st.get("height") or 0)
            if st.get("duration") is not None:
                try:
                    duration = float(st["duration"])
                except (TypeError, ValueError):
                    pass
            break
    if duration <= 0 and isinstance(info.get("format"), dict):
        try:
            duration = float(info["format"].get("duration") or 0.0)
        except (TypeError, ValueError):
            duration = 0.0
    return width, height, round(max(0.0, duration), 2)


def _normalize_image_bytes(raw: bytes, ext_hint: str = "") -> tuple[bytes, str, int, int]:
    """Verify, orient, resize large images, and return `(bytes, ext, width, height)`."""
    if not raw:
        raise ValueError("图片内容为空。")
    if len(raw) > MAX_IMAGE_BYTES:
        raise ValueError(f"图片文件过大（上限 {MAX_IMAGE_BYTES // (1024 * 1024)} MB）。")
    try:
        with Image.open(io.BytesIO(raw)) as probe:
            fmt = (probe.format or "").upper()
            probe.verify()
    except Exception as exc:
        raise ValueError("无法解析图片文件，请确认是有效的 PNG / JPG / WEBP / GIF 图片。") from exc

    with Image.open(io.BytesIO(raw)) as img:
        is_animated = bool(getattr(img, "is_animated", False))
        if fmt == "GIF" and is_animated:
            return raw, ".gif", img.width, img.height

        oriented = ImageOps.exif_transpose(img)
        width, height = oriented.size
        if max(width, height) > MAX_IMAGE_DIM:
            scale = MAX_IMAGE_DIM / float(max(width, height))
            new_size = (max(1, int(round(width * scale))), max(1, int(round(height * scale))))
            oriented = oriented.resize(new_size, Image.Resampling.LANCZOS)
            width, height = oriented.size

        hint = ext_hint.lower()
        has_alpha = oriented.mode in ("RGBA", "LA") or (
            oriented.mode == "P" and "transparency" in oriented.info
        )
        buf = io.BytesIO()
        if fmt == "WEBP" or hint == ".webp":
            save_img = oriented if oriented.mode in ("RGB", "RGBA") else oriented.convert("RGBA" if has_alpha else "RGB")
            save_img.save(buf, format="WEBP", quality=92)
            return buf.getvalue(), ".webp", width, height
        if fmt == "PNG" or has_alpha or hint == ".png":
            save_img = oriented if oriented.mode in ("RGB", "RGBA") else oriented.convert("RGBA" if has_alpha else "RGB")
            save_img.save(buf, format="PNG", optimize=True)
            return buf.getvalue(), ".png", width, height
        save_img = oriented.convert("RGB")
        save_img.save(buf, format="JPEG", quality=92, optimize=True)
        return buf.getvalue(), ".jpg", width, height


def _normalize_video_file(
    src_path: Path | str,
    dst_path: Path,
    *,
    start_sec: float = 0.0,
    max_duration_sec: float = MAX_VIDEO_SEC,
    is_remote_url: bool = False,
) -> tuple[int, int, float]:
    """Transcode any uploaded/downloaded/remote video segment to muted 30fps H.264 MP4 bounded to 1080p."""
    ffmpeg = resolve_ffmpeg()
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    cmd: list[str] = [ffmpeg, "-y"]
    if is_remote_url:
        cmd.extend(
            [
                "-protocol_whitelist",
                "https,http,tcp,tls,crypto",
                "-user_agent",
                _USER_AGENT,
            ]
        )
    if start_sec > 0.05:
        cmd.extend(["-ss", f"{float(start_sec):.2f}"])
    cmd.extend(
        [
            "-i",
            str(src_path),
            "-t",
            f"{max(1.0, min(float(max_duration_sec), MAX_VIDEO_SEC)):.2f}",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-r",
            "30",
            "-vf",
            "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-movflags",
            "+faststart",
            str(dst_path),
        ]
    )
    timeout_s = 75 if is_remote_url else 180
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, check=False)
    if proc.returncode != 0 or not dst_path.is_file() or dst_path.stat().st_size < 1000:
        err = (proc.stderr or proc.stdout or "").strip()[-400:]
        raise ValueError(f"视频标准化转码失败：{err or 'ffmpeg error'}")
    w, h, dur = _probe_video_meta(dst_path)
    if w <= 0 or h <= 0:
        raise ValueError("上传或下载的视频不包含有效视频流。")
    return w, h, dur


def _hydrate_loose_asset(episode_id: str, file_path: Path) -> dict[str, Any]:
    ext = file_path.suffix.lower()
    kind = "video" if ext in ALLOWED_VIDEO_EXTS else "image"
    width, height, duration = 0, 0, 0.0
    if kind == "video":
        width, height, duration = _probe_video_meta(file_path)
    else:
        try:
            with Image.open(file_path) as im:
                width, height = im.size
        except Exception:
            pass
    name = file_path.name
    if name.startswith(("github_", "readme_")):
        source = "github_capture"
        title = name.rsplit(".", 1)[0]
    else:
        source = "local"
        title = name.rsplit(".", 1)[0]
    mtime = datetime.fromtimestamp(file_path.stat().st_mtime, tz=TZ).isoformat(timespec="seconds")
    digest_id = hashlib.sha1(name.encode("utf-8")).hexdigest()[:10]
    return {
        "id": f"local_{digest_id}",
        "filename": name,
        "kind": kind,
        "source": source,
        "title": title,
        "attribution": "",
        "source_url": "",
        "license": "",
        "width": width,
        "height": height,
        "duration_sec": duration,
        "size_bytes": file_path.stat().st_size,
        "studio_rel": _studio_rel(episode_id, name),
        "url": _media_url(episode_id, name),
        "note": "",
        "vision_summary": "",
        "created_at": mtime,
    }


def list_episode_media(
    episode_id: str,
    *,
    output_root: Path | None = None,
) -> list[dict[str, Any]]:
    """List all valid media assets in `<output_root>/<episode_id>/media`, merging loose files."""
    clean_id = _clean_episode_id(episode_id)
    media_dir = episode_media_dir(clean_id, output_root=output_root)
    if not media_dir.is_dir():
        return []

    with _MANIFEST_LOCK:
        manifest_items = _read_manifest_unlocked(media_dir)
        by_name: dict[str, dict[str, Any]] = {}
        dirty = False

        for rec in manifest_items:
            fname = Path(str(rec.get("filename") or "")).name
            if not fname:
                dirty = True
                continue
            target = media_dir / fname
            if not target.is_file() or target.suffix.lower() not in ALLOWED_MEDIA_EXTS:
                dirty = True
                continue
            item = dict(rec)
            item["filename"] = fname
            item["kind"] = "video" if target.suffix.lower() in ALLOWED_VIDEO_EXTS else "image"
            item["size_bytes"] = target.stat().st_size
            item["studio_rel"] = _studio_rel(clean_id, fname)
            item["url"] = _media_url(clean_id, fname)
            item.setdefault("note", "")
            item.setdefault("vision_summary", "")
            if not item.get("id"):
                item["id"] = f"asset_{uuid.uuid4().hex[:10]}"
                dirty = True
            by_name[fname] = item

        for entry in sorted(media_dir.iterdir()):
            if not entry.is_file() or entry.name.startswith("."):
                continue
            if entry.suffix.lower() not in ALLOWED_MEDIA_EXTS:
                continue
            if entry.name not in by_name:
                by_name[entry.name] = _hydrate_loose_asset(clean_id, entry)
                dirty = True

        ordered = sorted(
            by_name.values(),
            key=lambda x: str(x.get("created_at") or ""),
            reverse=True,
        )
        if dirty:
            _write_manifest_unlocked(media_dir, ordered)
        return ordered


def _register_asset(
    episode_id: str,
    *,
    filename: str,
    kind: Literal["image", "video"],
    source: str,
    title: str,
    attribution: str = "",
    source_url: str = "",
    license_name: str = "",
    width: int = 0,
    height: int = 0,
    duration_sec: float = 0.0,
    note: str = "",
    vision_summary: str = "",
    output_root: Path | None = None,
) -> dict[str, Any]:
    clean_id = _clean_episode_id(episode_id)
    media_dir = episode_media_dir(clean_id, output_root=output_root)
    target = media_dir / filename
    if not target.is_file():
        raise FileNotFoundError(f"媒体文件写入失败：{target}")

    record: dict[str, Any] = {
        "id": f"ast_{uuid.uuid4().hex[:10]}",
        "filename": filename,
        "kind": kind,
        "source": source,
        "title": (title or filename.rsplit(".", 1)[0]).strip()[:120],
        "attribution": (attribution or "").strip()[:160],
        "source_url": (source_url or "").strip()[:500],
        "license": (license_name or "").strip()[:80],
        "width": int(width or 0),
        "height": int(height or 0),
        "duration_sec": round(float(duration_sec or 0.0), 2),
        "size_bytes": target.stat().st_size,
        "studio_rel": _studio_rel(clean_id, filename),
        "url": _media_url(clean_id, filename),
        "note": (note or "").strip()[:300],
        "vision_summary": (vision_summary or "").strip()[:300],
        "created_at": _now_iso(),
    }

    with _MANIFEST_LOCK:
        existing = [
            item
            for item in _read_manifest_unlocked(media_dir)
            if Path(str(item.get("filename") or "")).name != filename
            and (media_dir / Path(str(item.get("filename") or "")).name).is_file()
        ]
        updated = [record, *existing]
        _write_manifest_unlocked(media_dir, updated)
    return record


def delete_episode_media(
    episode_id: str,
    asset_id_or_filename: str,
    *,
    output_root: Path | None = None,
    studio_dir: Path | None = None,
) -> bool:
    """Remove an asset file and its manifest entry for `episode_id`."""
    clean_id = _clean_episode_id(episode_id)
    token = (asset_id_or_filename or "").strip()
    if not token or "/" in token or "\\" in token or token in (".", ".."):
        raise ValueError("无效的素材标识。")

    media_dir = episode_media_dir(clean_id, output_root=output_root)
    if not media_dir.is_dir():
        return False

    removed_filename: str | None = None
    with _MANIFEST_LOCK:
        current = list_episode_media(clean_id, output_root=output_root)
        kept: list[dict[str, Any]] = []
        for item in current:
            if item.get("id") == token or item.get("filename") == token:
                removed_filename = str(item.get("filename") or "")
                continue
            kept.append(item)

        if removed_filename is None:
            candidate = media_dir / token
            if candidate.is_file() and candidate.suffix.lower() in ALLOWED_MEDIA_EXTS:
                removed_filename = candidate.name

        if removed_filename is None:
            return False

        target = media_dir / removed_filename
        if target.is_file():
            target.unlink()
        _write_manifest_unlocked(media_dir, kept)

    pub_file = (studio_dir or DEFAULT_STUDIO_DIR) / "public" / _studio_rel(clean_id, removed_filename)
    if pub_file.is_file():
        try:
            pub_file.unlink()
        except OSError:
            pass
    return True


def update_episode_media_meta(
    episode_id: str,
    asset_id_or_filename: str,
    *,
    title: str | None = None,
    note: str | None = None,
    vision_summary: str | None = None,
    output_root: Path | None = None,
) -> dict[str, Any] | None:
    """Update editable metadata (`title`, `note`, `vision_summary`) for an episode asset."""
    clean_id = _clean_episode_id(episode_id)
    token = (asset_id_or_filename or "").strip()
    if not token or "/" in token or "\\" in token:
        raise ValueError("无效的素材标识。")
    media_dir = episode_media_dir(clean_id, output_root=output_root)
    if not media_dir.is_dir():
        return None

    with _MANIFEST_LOCK:
        items = list_episode_media(clean_id, output_root=output_root)
        updated_item: dict[str, Any] | None = None
        for item in items:
            if item.get("id") == token or item.get("filename") == token:
                if title is not None:
                    item["title"] = title.strip()[:120] or item["filename"]
                if note is not None:
                    item["note"] = note.strip()[:300]
                if vision_summary is not None:
                    item["vision_summary"] = vision_summary.strip()[:300]
                updated_item = dict(item)
                break
        if updated_item is None:
            return None
        _write_manifest_unlocked(media_dir, items)
        return updated_item


def load_episode_casting(
    episode_id: str,
    *,
    output_root: Path | None = None,
) -> dict[str, Any]:
    """Load AI visual casting ledger (`casting.json`) keyed by `scene_id`."""
    clean_id = _clean_episode_id(episode_id)
    path = episode_media_dir(clean_id, output_root=output_root) / "casting.json"
    if not path.is_file():
        return {}
    with _MANIFEST_LOCK:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return {}
        scenes = raw.get("scenes") if isinstance(raw, dict) else raw
        if not isinstance(scenes, dict):
            return {}
        return {str(k): dict(v) for k, v in scenes.items() if isinstance(v, dict)}


def save_episode_casting(
    episode_id: str,
    casting: dict[str, Any],
    *,
    output_root: Path | None = None,
) -> None:
    """Atomically persist AI visual casting ledger (`casting.json`) for an episode."""
    clean_id = _clean_episode_id(episode_id)
    media_dir = episode_media_dir(clean_id, output_root=output_root)
    media_dir.mkdir(parents=True, exist_ok=True)
    path = media_dir / "casting.json"
    encoded = json.dumps({"version": 1, "scenes": casting}, ensure_ascii=False, indent=2) + "\n"
    with _MANIFEST_LOCK:
        with tempfile.TemporaryDirectory(dir=media_dir) as tmp:
            tmp_file = Path(tmp) / "casting.json"
            tmp_file.write_text(encoded, encoding="utf-8")
            tmp_file.replace(path)


def search_arxiv_papers(query: str, *, limit: int = 3) -> list[dict[str, Any]]:
    """Query arXiv public Atom API and prefer entries that expose an HTML full-text page."""
    clean_q = (query or "").strip()
    if not clean_q:
        return []
    per = max(1, min(int(limit), 5))
    with httpx.Client(timeout=12.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
        resp = client.get(
            "https://export.arxiv.org/api/query",
            params={"search_query": f"all:{clean_q}", "start": 0, "max_results": per},
        )
        resp.raise_for_status()
        root = ET.fromstring(resp.text)

        ns = {"atom": "http://www.w3.org/2005/Atom"}
        papers: list[dict[str, Any]] = []
        for entry in root.findall("atom:entry", ns)[:per]:
            raw_id = (entry.findtext("atom:id", "", ns) or "").strip()
            m = re.search(r"arxiv\.org/abs/([A-Za-z0-9.\-]+)", raw_id)
            if not m:
                continue
            arxiv_id = m.group(1)
            title = re.sub(r"\s+", " ", (entry.findtext("atom:title", "", ns) or "").strip())
            summary = re.sub(r"\s+", " ", (entry.findtext("atom:summary", "", ns) or "").strip())[:320]
            html_cand = f"https://arxiv.org/html/{arxiv_id}"
            abs_url = f"https://arxiv.org/abs/{arxiv_id}"
            has_html = False
            try:
                chk = client.head(html_cand, timeout=6.0)
                has_html = chk.status_code == 200
            except Exception:
                has_html = False
            papers.append(
                {
                    "arxiv_id": arxiv_id,
                    "title": title,
                    "summary": summary,
                    "url": html_cand if has_html else abs_url,
                    "abs_url": abs_url,
                    "has_html": has_html,
                }
            )
    papers.sort(key=lambda p: bool(p["has_html"]), reverse=True)
    return papers


def _strip_html(text: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(_HTML_TAG_RE.sub("", text or ""))).strip()


def _search_openverse(query: str, limit: int) -> list[dict[str, Any]]:
    with httpx.Client(timeout=15.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
        resp = client.get(
            "https://api.openverse.org/v1/images/",
            params={"q": query, "page_size": max(1, min(limit, 20)), "mature": "false"},
        )
        resp.raise_for_status()
        payload = resp.json()

    results: list[dict[str, Any]] = []
    for item in payload.get("results") or []:
        if not isinstance(item, dict):
            continue
        dl_url = str(item.get("url") or "").strip()
        if not is_safe_http_url(dl_url):
            continue
        thumb = str(item.get("thumbnail") or dl_url).strip()
        creator = str(item.get("creator") or "").strip()
        lic = str(item.get("license") or "CC").upper()
        lic_ver = str(item.get("license_version") or "").strip()
        lic_label = f"{lic} {lic_ver}".strip() if lic else "Open License"
        results.append(
            {
                "id": f"openverse:{item.get('id') or uuid.uuid4().hex[:8]}",
                "source": "openverse",
                "kind": "image",
                "title": str(item.get("title") or query).strip()[:120] or query,
                "thumb_url": thumb if is_safe_http_url(thumb) else dl_url,
                "download_url": dl_url,
                "page_url": str(item.get("foreign_landing_url") or dl_url).strip(),
                "author": creator,
                "license": lic_label,
                "attribution": (
                    f"Openverse · {creator} ({lic_label})" if creator else f"Openverse ({lic_label})"
                ),
                "width": int(item.get("width") or 0),
                "height": int(item.get("height") or 0),
                "duration_sec": 0.0,
            }
        )
    return results


def _query_wikimedia_raw(gsrsearch: str, limit: int) -> dict[str, Any]:
    with httpx.Client(timeout=15.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
        resp = client.get(
            "https://commons.wikimedia.org/w/api.php",
            params={
                "action": "query",
                "generator": "search",
                "gsrsearch": gsrsearch,
                "gsrnamespace": 6,
                "gsrlimit": max(1, min(limit, 20)),
                "prop": "imageinfo",
                "iiprop": "url|size|mime|extmetadata",
                "iiurlwidth": 640,
                "format": "json",
            },
        )
        resp.raise_for_status()
        payload = resp.json()
    return ((payload.get("query") or {}).get("pages") or {}) if isinstance(payload, dict) else {}


def _search_wikimedia(
    query: str,
    kind: Literal["all", "image", "video"],
    limit: int,
) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    if kind in ("all", "image"):
        img_limit = limit if kind == "image" else max(2, limit // 2)
        pages = _query_wikimedia_raw(query, img_limit)
        for page_id, page in pages.items():
            if not isinstance(page, dict):
                continue
            infos = page.get("imageinfo") or []
            if not infos or not isinstance(infos[0], dict):
                continue
            info = infos[0]
            mime = str(info.get("mime") or "").lower()
            if mime not in ("image/jpeg", "image/png", "image/webp"):
                continue
            dl_url = str(info.get("url") or "").strip()
            if not is_safe_http_url(dl_url):
                continue
            thumb = str(info.get("thumburl") or dl_url).strip()
            meta = info.get("extmetadata") or {}
            artist = _strip_html(str((meta.get("Artist") or {}).get("value") or ""))[:60]
            lic = _strip_html(str((meta.get("LicenseShortName") or {}).get("value") or "")) or "Commons"
            raw_title = str(page.get("title") or "").replace("File:", "").rsplit(".", 1)[0]
            results.append(
                {
                    "id": f"wikimedia:img:{page_id}",
                    "source": "wikimedia",
                    "kind": "image",
                    "title": raw_title[:120] or query,
                    "thumb_url": thumb if is_safe_http_url(thumb) else dl_url,
                    "download_url": dl_url,
                    "page_url": str(info.get("descriptionurl") or dl_url).strip(),
                    "author": artist,
                    "license": lic,
                    "attribution": f"Wikimedia Commons · {artist or lic}",
                    "width": int(info.get("width") or 0),
                    "height": int(info.get("height") or 0),
                    "duration_sec": 0.0,
                }
            )

    if kind in ("all", "video"):
        vid_limit = limit if kind == "video" else max(2, limit // 2)
        pages = _query_wikimedia_raw(f"filetype:video {query}", vid_limit)
        for page_id, page in pages.items():
            if not isinstance(page, dict):
                continue
            infos = page.get("imageinfo") or []
            if not infos or not isinstance(infos[0], dict):
                continue
            info = infos[0]
            mime = str(info.get("mime") or "").lower()
            if not mime.startswith("video/"):
                continue
            dl_url = str(info.get("url") or "").strip()
            if not is_safe_http_url(dl_url):
                continue
            thumb = str(info.get("thumburl") or "").strip()
            meta = info.get("extmetadata") or {}
            artist = _strip_html(str((meta.get("Artist") or {}).get("value") or ""))[:60]
            lic = _strip_html(str((meta.get("LicenseShortName") or {}).get("value") or "")) or "Commons"
            raw_title = str(page.get("title") or "").replace("File:", "").rsplit(".", 1)[0]
            try:
                dur = round(float(info.get("duration") or 0.0), 1)
            except (TypeError, ValueError):
                dur = 0.0
            results.append(
                {
                    "id": f"wikimedia:vid:{page_id}",
                    "source": "wikimedia",
                    "kind": "video",
                    "title": raw_title[:120] or query,
                    "thumb_url": thumb if is_safe_http_url(thumb) else "",
                    "download_url": dl_url,
                    "page_url": str(info.get("descriptionurl") or dl_url).strip(),
                    "author": artist,
                    "license": lic,
                    "attribution": f"Wikimedia Video · {artist or lic}",
                    "width": int(info.get("width") or 0),
                    "height": int(info.get("height") or 0),
                    "duration_sec": dur,
                }
            )
    return results


def _search_nasa(query: str, limit: int) -> list[dict[str, Any]]:
    per = max(2, min(limit, 8))
    with httpx.Client(timeout=15.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
        resp = client.get(
            "https://images-api.nasa.gov/search",
            params={"q": query, "media_type": "video", "page_size": per},
        )
        resp.raise_for_status()
        raw_items = ((resp.json().get("collection") or {}).get("items") or [])[: min(per, 6)]

        def _hydrate(raw_it: dict[str, Any]) -> dict[str, Any] | None:
            data0 = (raw_it.get("data") or [{}])[0] if isinstance(raw_it.get("data"), list) else {}
            nasa_id = str(data0.get("nasa_id") or "").strip()
            col_href = str(raw_it.get("href") or "").strip()
            if not nasa_id or not is_safe_http_url(col_href):
                return None
            col_resp = client.get(col_href, timeout=10.0)
            col_resp.raise_for_status()
            assets = col_resp.json()
            if not isinstance(assets, list):
                return None
            mp4s = [
                re.sub(r"^http://", "https://", str(u).strip(), flags=re.IGNORECASE)
                for u in assets
                if isinstance(u, str) and str(u).strip().lower().endswith(".mp4")
            ]
            if not mp4s:
                return None
            dl_url = ""
            for suffix in ("~medium.mp4", "~large.mp4", "~small.mp4", "~orig.mp4"):
                match = next((u for u in mp4s if u.lower().endswith(suffix)), "")
                if match:
                    dl_url = match
                    break
            dl_url = dl_url or mp4s[0]
            if not is_safe_http_url(dl_url):
                return None
            links = raw_it.get("links") or []
            thumb = ""
            for lk in links:
                if isinstance(lk, dict) and lk.get("render") == "image":
                    thumb = str(lk.get("href") or "").strip()
                    break
            center = str(data0.get("center") or "NASA").strip()
            title = str(data0.get("title") or nasa_id).strip()[:120]
            return {
                "id": f"nasa:{nasa_id}",
                "source": "nasa",
                "kind": "video",
                "title": title,
                "thumb_url": thumb if is_safe_http_url(thumb) else "",
                "download_url": dl_url,
                "page_url": f"https://images.nasa.gov/details/{nasa_id}",
                "author": center,
                "license": "Public Domain (NASA)",
                "attribution": f"NASA · {center}",
                "width": 1280,
                "height": 720,
                "duration_sec": 0.0,
            }

        results: list[dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=4) as pool:
            for item in pool.map(_hydrate, [it for it in raw_items if isinstance(it, dict)]):
                if item is not None:
                    results.append(item)
        return results


def _search_internet_archive(query: str, limit: int) -> list[dict[str, Any]]:
    per = max(2, min(limit, 8))
    with httpx.Client(timeout=15.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
        resp = client.get(
            "https://archive.org/advancedsearch.php",
            params={
                "q": f"mediatype:movies AND format:MPEG4 AND ({query})",
                "fl[]": ["identifier", "title", "creator", "licenseurl", "runtime"],
                "sort[]": "downloads desc",
                "rows": per,
                "output": "json",
            },
        )
        resp.raise_for_status()
        docs = ((resp.json().get("response") or {}).get("docs") or [])[: min(per, 6)]

        def _hydrate(doc: dict[str, Any]) -> dict[str, Any] | None:
            ident = str(doc.get("identifier") or "").strip()
            if not ident:
                return None
            meta_resp = client.get(f"https://archive.org/metadata/{ident}/files", timeout=10.0)
            meta_resp.raise_for_status()
            files = meta_resp.json().get("result") or []
            mp4s = [
                f
                for f in files
                if isinstance(f, dict)
                and str(f.get("name") or "").lower().endswith(".mp4")
                and not str(f.get("name") or "").lower().endswith("_512kb.mp4")
                and int(f.get("size") or 0) <= 150_000_000
            ]
            if not mp4s:
                mp4s = [
                    f
                    for f in files
                    if isinstance(f, dict) and str(f.get("name") or "").lower().endswith(".mp4")
                ]
            if not mp4s:
                return None
            best = max(
                mp4s,
                key=lambda f: (
                    int(f.get("height") or 0) if int(f.get("height") or 0) <= 1080 else 720,
                    -int(f.get("size") or 0),
                ),
            )
            fname = str(best.get("name") or "").lstrip("/")
            dl_url = f"https://archive.org/download/{ident}/{quote(fname)}"
            if not is_safe_http_url(dl_url):
                return None
            creator = doc.get("creator")
            if isinstance(creator, list):
                creator = creator[0] if creator else ""
            creator_str = str(creator or "").strip()[:60]
            try:
                dur = round(float(best.get("length") or 0.0), 1)
            except (TypeError, ValueError):
                dur = 0.0
            title_val = doc.get("title")
            if isinstance(title_val, list):
                title_val = title_val[0] if title_val else ident
            return {
                "id": f"archive:{ident}",
                "source": "archive",
                "kind": "video",
                "title": str(title_val or ident).strip()[:120],
                "thumb_url": f"https://archive.org/services/img/{ident}",
                "download_url": dl_url,
                "page_url": f"https://archive.org/details/{ident}",
                "author": creator_str,
                "license": "Internet Archive",
                "attribution": f"Internet Archive · {creator_str or ident}",
                "width": int(best.get("width") or 0),
                "height": int(best.get("height") or 0),
                "duration_sec": dur,
            }

        results: list[dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=4) as pool:
            for item in pool.map(_hydrate, [d for d in docs if isinstance(d, dict)]):
                if item is not None:
                    results.append(item)
        return results


def _search_pexels(query: str, kind: Literal["all", "image", "video"], limit: int) -> list[dict[str, Any]]:
    api_key = os.getenv("PEXELS_API_KEY", "").strip()
    if not api_key:
        return []
    headers = {"Authorization": api_key, "User-Agent": _USER_AGENT}
    per_page = max(2, min(limit, 15))
    results: list[dict[str, Any]] = []

    with httpx.Client(timeout=15.0, follow_redirects=True, headers=headers) as client:
        if kind in ("all", "image"):
            resp = client.get(
                "https://api.pexels.com/v1/search",
                params={"query": query, "per_page": per_page},
            )
            resp.raise_for_status()
            for p in resp.json().get("photos") or []:
                if not isinstance(p, dict):
                    continue
                src = p.get("src") or {}
                dl_url = str(src.get("large2x") or src.get("original") or src.get("large") or "").strip()
                if not is_safe_http_url(dl_url):
                    continue
                photographer = str(p.get("photographer") or "").strip()
                results.append(
                    {
                        "id": f"pexels:img:{p.get('id')}",
                        "source": "pexels",
                        "kind": "image",
                        "title": str(p.get("alt") or query).strip()[:120] or query,
                        "thumb_url": str(src.get("medium") or src.get("small") or dl_url).strip(),
                        "download_url": dl_url,
                        "page_url": str(p.get("url") or dl_url).strip(),
                        "author": photographer,
                        "license": "Pexels License",
                        "attribution": f"Pexels · {photographer}" if photographer else "Pexels",
                        "width": int(p.get("width") or 0),
                        "height": int(p.get("height") or 0),
                        "duration_sec": 0.0,
                    }
                )
        if kind in ("all", "video"):
            resp = client.get(
                "https://api.pexels.com/videos/search",
                params={"query": query, "per_page": per_page},
            )
            resp.raise_for_status()
            for v in resp.json().get("videos") or []:
                if not isinstance(v, dict):
                    continue
                files = [
                    f
                    for f in (v.get("video_files") or [])
                    if isinstance(f, dict) and str(f.get("file_type") or "").lower() == "video/mp4"
                ]
                if not files:
                    continue
                preferred = [f for f in files if int(f.get("height") or 9999) <= 1080] or files
                best = max(preferred, key=lambda f: (int(f.get("height") or 0), int(f.get("width") or 0)))
                dl_url = str(best.get("link") or "").strip()
                if not is_safe_http_url(dl_url):
                    continue
                user = (v.get("user") or {}) if isinstance(v.get("user"), dict) else {}
                author = str(user.get("name") or "").strip()
                results.append(
                    {
                        "id": f"pexels:vid:{v.get('id')}",
                        "source": "pexels",
                        "kind": "video",
                        "title": f"{query} #{v.get('id')}",
                        "thumb_url": str(v.get("image") or "").strip(),
                        "download_url": dl_url,
                        "page_url": str(v.get("url") or dl_url).strip(),
                        "author": author,
                        "license": "Pexels License",
                        "attribution": f"Pexels Video · {author}" if author else "Pexels Video",
                        "width": int(best.get("width") or v.get("width") or 0),
                        "height": int(best.get("height") or v.get("height") or 0),
                        "duration_sec": float(v.get("duration") or 0.0),
                    }
                )
    return results


def _search_pixabay(query: str, kind: Literal["all", "image", "video"], limit: int) -> list[dict[str, Any]]:
    api_key = os.getenv("PIXABAY_API_KEY", "").strip()
    if not api_key:
        return []
    per_page = max(3, min(limit, 15))
    results: list[dict[str, Any]] = []

    with httpx.Client(timeout=15.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
        if kind in ("all", "image"):
            resp = client.get(
                "https://pixabay.com/api/",
                params={"key": api_key, "q": query, "per_page": per_page, "image_type": "photo", "safesearch": "true"},
            )
            resp.raise_for_status()
            for h in resp.json().get("hits") or []:
                if not isinstance(h, dict):
                    continue
                dl_url = str(h.get("largeImageURL") or h.get("webformatURL") or "").strip()
                if not is_safe_http_url(dl_url):
                    continue
                user = str(h.get("user") or "").strip()
                tags = str(h.get("tags") or query).strip()
                results.append(
                    {
                        "id": f"pixabay:img:{h.get('id')}",
                        "source": "pixabay",
                        "kind": "image",
                        "title": tags[:120] or query,
                        "thumb_url": str(h.get("previewURL") or h.get("webformatURL") or dl_url).strip(),
                        "download_url": dl_url,
                        "page_url": str(h.get("pageURL") or dl_url).strip(),
                        "author": user,
                        "license": "Pixabay License",
                        "attribution": f"Pixabay · {user}" if user else "Pixabay",
                        "width": int(h.get("imageWidth") or 0),
                        "height": int(h.get("imageHeight") or 0),
                        "duration_sec": 0.0,
                    }
                )
        if kind in ("all", "video"):
            resp = client.get(
                "https://pixabay.com/api/videos/",
                params={"key": api_key, "q": query, "per_page": per_page, "safesearch": "true"},
            )
            resp.raise_for_status()
            for h in resp.json().get("hits") or []:
                if not isinstance(h, dict):
                    continue
                videos = h.get("videos") or {}
                variant = videos.get("large") or videos.get("medium") or videos.get("small") or {}
                dl_url = str(variant.get("url") or "").strip()
                if not is_safe_http_url(dl_url):
                    continue
                user = str(h.get("user") or "").strip()
                tags = str(h.get("tags") or query).strip()
                results.append(
                    {
                        "id": f"pixabay:vid:{h.get('id')}",
                        "source": "pixabay",
                        "kind": "video",
                        "title": tags[:120] or query,
                        "thumb_url": str(variant.get("thumbnail") or h.get("userImageURL") or "").strip(),
                        "download_url": dl_url,
                        "page_url": str(h.get("pageURL") or dl_url).strip(),
                        "author": user,
                        "license": "Pixabay License",
                        "attribution": f"Pixabay Video · {user}" if user else "Pixabay Video",
                        "width": int(variant.get("width") or 0),
                        "height": int(variant.get("height") or 0),
                        "duration_sec": float(h.get("duration") or 0.0),
                    }
                )
    return results


def search_external_media(
    query: str,
    *,
    kind: Literal["all", "image", "video"] = "all",
    sources: list[str] | None = None,
    limit: int = 12,
) -> dict[str, Any]:
    """Search configured external media repositories concurrently with graceful per-provider fallback."""
    clean_query = (query or "").strip()
    if not clean_query:
        raise ValueError("请输入素材检索关键词。")
    bounded_limit = max(1, min(int(limit or 12), 24))
    provider_map = {p["id"]: p for p in media_provider_status()}
    requested = [s.strip().lower() for s in (sources or []) if s and s.strip()]
    if not requested:
        requested = [pid for pid, p in provider_map.items() if p["configured"]]
    else:
        requested = [pid for pid in requested if pid in provider_map]

    active_sources: list[str] = []
    for pid in requested:
        info = provider_map[pid]
        if not info["configured"]:
            continue
        if kind == "video" and info["kind"] == "image":
            continue
        if kind == "image" and info["kind"] == "video":
            continue
        active_sources.append(pid)

    items: list[dict[str, Any]] = []
    errors: dict[str, str] = {}
    if active_sources:
        per_source = max(4, min(15, bounded_limit))

        def _run_one(src_id: str) -> list[dict[str, Any]]:
            if src_id == "openverse":
                return _search_openverse(clean_query, per_source)
            if src_id == "wikimedia":
                return _search_wikimedia(clean_query, kind, per_source)
            if src_id == "nasa":
                return _search_nasa(clean_query, per_source)
            if src_id == "archive":
                return _search_internet_archive(clean_query, per_source)
            if src_id == "pexels":
                return _search_pexels(clean_query, kind, per_source)
            if src_id == "pixabay":
                return _search_pixabay(clean_query, kind, per_source)
            return []

        with ThreadPoolExecutor(max_workers=len(active_sources)) as pool:
            futs = {pool.submit(_run_one, sid): sid for sid in active_sources}
            by_source: dict[str, list[dict[str, Any]]] = {}
            for fut in as_completed(futs):
                sid = futs[fut]
                try:
                    by_source[sid] = fut.result()
                except Exception as exc:
                    errors[sid] = str(exc) or exc.__class__.__name__

            # Interleave providers in requested order so results stay diverse
            max_len = max((len(v) for v in by_source.values()), default=0)
            for idx in range(max_len):
                for sid in active_sources:
                    bucket = by_source.get(sid) or []
                    if idx < len(bucket):
                        items.append(bucket[idx])
                        if len(items) >= bounded_limit:
                            break
                if len(items) >= bounded_limit:
                    break

    return {
        "query": clean_query,
        "kind": kind,
        "items": items[:bounded_limit],
        "providers": list(provider_map.values()),
        "errors": errors,
    }


def ingest_uploaded_media(
    episode_id: str,
    filename: str,
    raw_bytes: bytes,
    *,
    title: str = "",
    attribution: str = "",
    source: str = "upload",
    output_root: Path | None = None,
) -> dict[str, Any]:
    """Validate, normalize, and register an uploaded image or video for an episode."""
    clean_id = _clean_episode_id(episode_id)
    if not raw_bytes:
        raise ValueError("上传内容为空。")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise ValueError(f"上传文件超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB 限制。")

    base_name = Path(filename or "upload").name
    stem_slug = _safe_slug(Path(base_name).stem, fallback="upload")
    ext = Path(base_name).suffix.lower()
    media_dir = episode_media_dir(clean_id, output_root=output_root)

    if ext in ALLOWED_VIDEO_EXTS:
        out_name = f"vid_{stem_slug}_{uuid.uuid4().hex[:6]}.mp4"
        out_path = media_dir / out_name
        with tempfile.TemporaryDirectory() as tmp:
            raw_vid = Path(tmp) / f"input{ext}"
            raw_vid.write_bytes(raw_bytes)
            w, h, dur = _normalize_video_file(raw_vid, out_path)
        return _register_asset(
            clean_id,
            filename=out_name,
            kind="video",
            source=source or "upload",
            title=title or Path(base_name).stem,
            attribution=attribution,
            width=w,
            height=h,
            duration_sec=dur,
            output_root=output_root,
        )

    if ext in ALLOWED_IMAGE_EXTS or not ext:
        norm_bytes, final_ext, w, h = _normalize_image_bytes(raw_bytes, ext_hint=ext)
        out_name = f"img_{stem_slug}_{uuid.uuid4().hex[:6]}{final_ext}"
        _atomic_write_bytes(media_dir / out_name, norm_bytes)
        return _register_asset(
            clean_id,
            filename=out_name,
            kind="image",
            source=source or "upload",
            title=title or Path(base_name).stem,
            attribution=attribution,
            width=w,
            height=h,
            output_root=output_root,
        )

    raise ValueError("仅支持 PNG / JPG / WEBP / GIF 图片或 MP4 / WEBM / MOV 视频。")


def ingest_remote_media(
    episode_id: str,
    download_url: str,
    *,
    kind: Literal["auto", "image", "video"] = "auto",
    source: str = "external",
    title: str = "",
    attribution: str = "",
    page_url: str = "",
    license_name: str = "",
    trim_start_sec: float = 0.0,
    trim_end_sec: float = 0.0,
    output_root: Path | None = None,
) -> dict[str, Any]:
    """Download an image or video from a validated public URL, normalize it, and register it."""
    clean_id = _clean_episode_id(episode_id)
    safe_url = validate_public_http_url(download_url)
    media_dir = episode_media_dir(clean_id, output_root=output_root)

    url_path_ext = Path(urlparse(safe_url).path).suffix.lower()
    start_s = max(0.0, float(trim_start_sec or 0.0))
    dur_s = min(
        MAX_VIDEO_SEC,
        max(1.0, (float(trim_end_sec) - start_s) if float(trim_end_sec or 0.0) > start_s else 15.0),
    )
    slug = _safe_slug(title or Path(urlparse(safe_url).path).stem, fallback=source or "media")

    # Fast path for remote videos: verify redirect target safety first, then let FFmpeg range-seek.
    if kind == "video" or url_path_ext in ALLOWED_VIDEO_EXTS:
        resolved_url = safe_url
        try:
            with httpx.Client(
                timeout=15.0,
                follow_redirects=True,
                headers={"User-Agent": _USER_AGENT},
            ) as probe_client:
                with probe_client.stream("GET", safe_url) as probe_resp:
                    probe_resp.raise_for_status()
                    if not is_safe_http_url(str(probe_resp.url)):
                        raise ValueError("重定向目标指向受限地址，已拒绝下载。")
                    resolved_url = str(probe_resp.url)
        except ValueError:
            raise
        except Exception:
            resolved_url = safe_url

        out_name = f"vid_{slug}_{uuid.uuid4().hex[:6]}.mp4"
        out_path = media_dir / out_name
        try:
            w, h, dur = _normalize_video_file(
                resolved_url,
                out_path,
                start_sec=start_s,
                max_duration_sec=dur_s,
                is_remote_url=True,
            )
            return _register_asset(
                clean_id,
                filename=out_name,
                kind="video",
                source=source or "external",
                title=title or slug,
                attribution=attribution,
                source_url=page_url or safe_url,
                license_name=license_name,
                width=w,
                height=h,
                duration_sec=dur,
                output_root=output_root,
            )
        except Exception:
            if out_path.is_file():
                out_path.unlink(missing_ok=True)

    with httpx.Client(timeout=45.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
        with client.stream("GET", safe_url) as resp:
            resp.raise_for_status()
            if not is_safe_http_url(str(resp.url)):
                raise ValueError("重定向目标指向受限地址，已拒绝下载。")
            ctype = str(resp.headers.get("content-type") or "").split(";")[0].strip().lower()
            clen = resp.headers.get("content-length")
            if clen and clen.isdigit() and int(clen) > MAX_UPLOAD_BYTES:
                raise ValueError("远程素材体积超过 120 MB 上限。")
            chunks: list[bytes] = []
            total = 0
            for chunk in resp.iter_bytes():
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_UPLOAD_BYTES:
                    raise ValueError("远程素材体积超过 120 MB 上限。")
                chunks.append(chunk)
            raw = b"".join(chunks)

    inferred_kind = kind
    if inferred_kind == "auto":
        if ctype.startswith("video/") or url_path_ext in ALLOWED_VIDEO_EXTS:
            inferred_kind = "video"
        else:
            inferred_kind = "image"

    if inferred_kind == "video":
        vid_ext = url_path_ext if url_path_ext in ALLOWED_VIDEO_EXTS else ".mp4"
        out_name = f"vid_{slug}_{uuid.uuid4().hex[:6]}.mp4"
        out_path = media_dir / out_name
        with tempfile.TemporaryDirectory() as tmp:
            raw_vid = Path(tmp) / f"download{vid_ext}"
            raw_vid.write_bytes(raw)
            w, h, dur = _normalize_video_file(
                raw_vid,
                out_path,
                start_sec=start_s,
                max_duration_sec=dur_s,
            )
        return _register_asset(
            clean_id,
            filename=out_name,
            kind="video",
            source=source or "external",
            title=title or slug,
            attribution=attribution,
            source_url=page_url or safe_url,
            license_name=license_name,
            width=w,
            height=h,
            duration_sec=dur,
            output_root=output_root,
        )

    norm_bytes, final_ext, w, h = _normalize_image_bytes(raw, ext_hint=url_path_ext)
    out_name = f"img_{slug}_{uuid.uuid4().hex[:6]}{final_ext}"
    _atomic_write_bytes(media_dir / out_name, norm_bytes)
    return _register_asset(
        clean_id,
        filename=out_name,
        kind="image",
        source=source or "external",
        title=title or slug,
        attribution=attribution,
        source_url=page_url or safe_url,
        license_name=license_name,
        width=w,
        height=h,
        output_root=output_root,
    )


def extract_web_videos(url: str, *, timeout_sec: int = 45) -> dict[str, Any]:
    """Discover embedded HTML5 `<video>` / MP4 / WebM URLs from a public webpage."""
    safe_url = validate_public_http_url(url)
    page_title = ""
    videos: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    def _add_candidate(raw_src: str, base: str, title_hint: str = "") -> None:
        if len(videos) >= 24:
            return
        cand = str(raw_src or "").strip()
        if not cand or cand.startswith(("blob:", "data:")):
            return
        abs_url = urljoin(base, cand)
        if not is_safe_http_url(abs_url) or abs_url in seen_urls:
            return
        seen_urls.add(abs_url)
        stem = Path(urlparse(abs_url).path).stem or "video"
        videos.append(
            {
                "url": abs_url,
                "poster": "",
                "title": (title_hint or stem).strip()[:120],
                "width": 0,
                "height": 0,
                "duration_sec": 0.0,
                "page_url": base,
            }
        )

    try:
        with httpx.Client(timeout=18.0, follow_redirects=True, headers={"User-Agent": _USER_AGENT}) as client:
            resp = client.get(safe_url)
            resp.raise_for_status()
            if not is_safe_http_url(str(resp.url)):
                raise ValueError("重定向目标指向受限地址，已拒绝读取。")
            final_url = str(resp.url)
            ctype = str(resp.headers.get("content-type") or "").split(";")[0].strip().lower()
            if ctype.startswith("video/"):
                _add_candidate(final_url, final_url)
                return {"page_url": final_url, "page_title": Path(urlparse(final_url).path).name, "videos": videos}
            html_text = resp.text[:1_500_000]
            tm = _HTML_TITLE_RE.search(html_text)
            if tm:
                page_title = _strip_html(tm.group(1))[:120]
            for m in _HTML_VIDEO_ATTR_RE.finditer(html_text):
                _add_candidate(m.group(1), final_url)
            for m in _RAW_VIDEO_URL_RE.finditer(html_text):
                _add_candidate(m.group(1), final_url)
    except ValueError:
        raise
    except Exception:
        pass

    if videos:
        return {"page_url": safe_url, "page_title": page_title, "videos": videos}

    # Phase 2 fallback: headless Playwright renders JS-heavy pages and queries DOM <video> tags
    node_bin, pw_modules, browser_cfg = _resolve_playwright_node()
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        env = playwright_env(ROOT, cwd=ROOT)
        env["NODE_PATH"] = str(pw_modules)
        script_file = tmp_dir / "extract_videos.cjs"
        spec = {"url": safe_url, **browser_cfg}
        script_file.write_text(
            _WEB_EXTRACT_VIDEOS_CODE.replace("SPEC", json.dumps(spec, ensure_ascii=False)),
            encoding="utf-8",
        )
        proc = subprocess.run(
            [node_bin, str(script_file)],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=max(25, int(timeout_sec)),
            check=False,
        )
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "").strip()[-400:]
            raise RuntimeError(f"页面内嵌视频探测失败：{err or 'Playwright error'}")
        for line in reversed((proc.stdout or "").splitlines()):
            if line.strip().startswith("{"):
                parsed = json.loads(line.strip())
                page_title = page_title or str(parsed.get("page_title") or "").strip()[:120]
                final_page = str(parsed.get("page_url") or safe_url)
                for v in parsed.get("videos") or []:
                    if not isinstance(v, dict):
                        continue
                    vurl = str(v.get("url") or "").strip()
                    if not is_safe_http_url(vurl) or vurl in seen_urls:
                        continue
                    seen_urls.add(vurl)
                    videos.append(
                        {
                            "url": vurl,
                            "poster": str(v.get("poster") or "").strip()
                            if is_safe_http_url(str(v.get("poster") or ""))
                            else "",
                            "title": str(v.get("title") or Path(urlparse(vurl).path).stem).strip()[:120],
                            "width": int(v.get("width") or 0),
                            "height": int(v.get("height") or 0),
                            "duration_sec": float(v.get("duration_sec") or 0.0),
                            "page_url": final_page,
                        }
                    )
                    if len(videos) >= 24:
                        break
                break
    return {"page_url": safe_url, "page_title": page_title, "videos": videos}


def ingest_video_clip(
    episode_id: str,
    url: str,
    *,
    start_sec: float = 0.0,
    end_sec: float = 8.0,
    title: str = "",
    attribution: str = "",
    output_root: Path | None = None,
) -> dict[str, Any]:
    """Download & trim a time-bounded muted MP4 clip from a direct video file or yt-dlp page URL."""
    clean_id = _clean_episode_id(episode_id)
    safe_url = validate_public_http_url(url)
    host = (urlparse(safe_url).hostname or "video").lower()
    start_s = max(0.0, float(start_sec or 0.0))
    raw_end = float(end_sec or 0.0)
    dur_s = max(1.0, min(MAX_VIDEO_SEC, (raw_end - start_s) if raw_end > start_s else 10.0))
    end_s = start_s + dur_s

    path_ext = Path(urlparse(safe_url).path).suffix.lower()
    if path_ext in (ALLOWED_VIDEO_EXTS | {".m4v"}):
        return ingest_remote_media(
            clean_id,
            safe_url,
            kind="video",
            source="video_clip",
            title=title or Path(urlparse(safe_url).path).stem,
            attribution=attribution or f"视频片段 · {host}",
            page_url=safe_url,
            trim_start_sec=start_s,
            trim_end_sec=end_s,
            output_root=output_root,
        )

    venv_ytdlp = ROOT / ".venv" / "bin" / "yt-dlp"
    ytdlp_bin = str(venv_ytdlp) if venv_ytdlp.is_file() else shutil.which("yt-dlp")
    if not ytdlp_bin:
        raise RuntimeError(
            "未安装 yt-dlp，无法从网页视频平台链接截取片段（可在 .venv 中运行 uv pip install yt-dlp）。"
        )

    ffmpeg_bin = resolve_ffmpeg()
    media_dir = episode_media_dir(clean_id, output_root=output_root)
    media_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        out_tmpl = str(tmp_dir / "clip.%(ext)s")
        cmd = [
            ytdlp_bin,
            "--no-playlist",
            "--no-warnings",
            "--restrict-filenames",
            "-f",
            "bv*[height<=1080][ext=mp4]/b[height<=1080][ext=mp4]/bv*[height<=1080]/best",
            "--download-sections",
            f"*{start_s:.2f}-{end_s:.2f}",
            "--force-keyframes-at-cuts",
            "--ffmpeg-location",
            str(Path(ffmpeg_bin).parent),
            "--write-info-json",
            "-o",
            out_tmpl,
            safe_url,
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180, check=False)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "").strip()[-400:]
            raise RuntimeError(f"视频链接片段裁切失败：{err or 'yt-dlp error'}")

        info_title = ""
        info_author = ""
        info_url = safe_url
        for info_file in tmp_dir.glob("*.info.json"):
            try:
                meta = json.loads(info_file.read_text(encoding="utf-8"))
                info_title = str(meta.get("title") or "").strip()
                info_author = str(meta.get("uploader") or meta.get("channel") or "").strip()
                if is_safe_http_url(str(meta.get("webpage_url") or "")):
                    info_url = str(meta["webpage_url"])
                break
            except Exception:
                pass

        media_candidates = [
            p
            for p in sorted(tmp_dir.iterdir())
            if p.is_file()
            and not p.name.endswith(".json")
            and not p.name.endswith(".part")
            and p.suffix.lower() in (ALLOWED_VIDEO_EXTS | {".mkv", ".m4v", ".ts"})
        ]
        if not media_candidates:
            raise RuntimeError("yt-dlp 未下载到有效的视频文件。")

        final_title = (title or info_title or f"{host} 视频片段").strip()[:120]
        final_attr = (attribution or (f"视频切片 · {info_author or host}")).strip()[:160]
        slug = _safe_slug(final_title, fallback="clip")
        out_name = f"vid_clip_{slug}_{uuid.uuid4().hex[:6]}.mp4"
        out_path = media_dir / out_name
        w, h, dur = _normalize_video_file(
            media_candidates[0],
            out_path,
            start_sec=0.0,
            max_duration_sec=dur_s,
        )
        return _register_asset(
            clean_id,
            filename=out_name,
            kind="video",
            source="video_clip",
            title=final_title,
            attribution=final_attr,
            source_url=info_url,
            width=w,
            height=h,
            duration_sec=dur,
            output_root=output_root,
        )


def _resolve_playwright_node() -> tuple[str, Path, dict[str, str | None]]:
    node_bin = shutil.which("node")
    if not node_bin:
        raise RuntimeError("未检测到 Node.js，无法运行 Playwright 网页采集。")
    pw_modules = ROOT / ".tools" / "playwright-cli" / "node_modules"
    if not (pw_modules / "playwright").is_dir():
        raise RuntimeError("未找到本地 Playwright 依赖（.tools/playwright-cli/node_modules/playwright）。")
    ok, channel, _ = detect_browser()
    if not ok:
        raise RuntimeError("未检测到 Google Chrome 或 Chromium，无法执行网页截图或录屏。")
    exe_path: str | None = None
    if channel == "chromium":
        exe_path = shutil.which("chromium") or shutil.which("chromium-browser")
    return node_bin, pw_modules, {"channel": channel, "executablePath": exe_path}


def capture_web_media(
    episode_id: str,
    url: str,
    *,
    mode: Literal["screenshot", "scroll_video"] = "screenshot",
    scroll_sec: float = 5.0,
    selector: str = "",
    title: str = "",
    output_root: Path | None = None,
    timeout_sec: int = 90,
) -> dict[str, Any]:
    """Capture a crisp webpage screenshot or smooth-scroll MP4 video into an episode's media folder."""
    clean_id = _clean_episode_id(episode_id)
    safe_url = validate_public_http_url(url)
    host = (urlparse(safe_url).hostname or "webpage").lower()
    node_bin, pw_modules, browser_cfg = _resolve_playwright_node()
    media_dir = episode_media_dir(clean_id, output_root=output_root)
    media_dir.mkdir(parents=True, exist_ok=True)
    slug = _safe_slug(host, fallback="web")
    clamped_scroll = max(2.0, min(float(scroll_sec or 5.0), 10.0))

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        env = playwright_env(ROOT, cwd=ROOT)
        env["NODE_PATH"] = str(pw_modules)
        script_file = tmp_dir / "capture.cjs"

        if mode == "scroll_video":
            frame_dir = tmp_dir / "frames"
            frame_dir.mkdir(parents=True, exist_ok=True)
            spec = {
                "url": safe_url,
                "frameDir": str(frame_dir),
                "scrollSec": clamped_scroll,
                "fps": 24,
                "selector": (selector or "").strip(),
                "width": 1440,
                "height": 810,
                **browser_cfg,
            }
            script_file.write_text(
                _WEB_SCROLL_CAPTURE_CODE.replace("SPEC", json.dumps(spec, ensure_ascii=False)),
                encoding="utf-8",
            )
            proc = subprocess.run(
                [node_bin, str(script_file)],
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                timeout=max(45, int(timeout_sec)),
                check=False,
            )
            if proc.returncode != 0:
                err = (proc.stderr or proc.stdout or "").strip()[-400:]
                raise RuntimeError(f"网页平滑录屏失败：{err or 'Playwright error'}")
            frames = sorted(frame_dir.glob("f_*.jpg"))
            if not frames:
                raise RuntimeError("网页录屏未生成有效画面帧。")

            page_title = title.strip()
            for line in reversed((proc.stdout or "").splitlines()):
                if line.strip().startswith("{"):
                    try:
                        meta = json.loads(line.strip())
                        page_title = page_title or str(meta.get("title") or "").strip()
                        break
                    except json.JSONDecodeError:
                        pass

            out_name = f"vid_scroll_{slug}_{uuid.uuid4().hex[:6]}.mp4"
            out_path = media_dir / out_name
            ffmpeg = resolve_ffmpeg()
            enc = subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-framerate",
                    "24",
                    "-i",
                    str(frame_dir / "f_%04d.jpg"),
                    "-an",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "fast",
                    "-crf",
                    "20",
                    "-pix_fmt",
                    "yuv420p",
                    "-r",
                    "30",
                    "-vf",
                    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                    "-movflags",
                    "+faststart",
                    str(out_path),
                ],
                capture_output=True,
                text=True,
                timeout=90,
                check=False,
            )
            if enc.returncode != 0 or not out_path.is_file():
                err = (enc.stderr or enc.stdout or "").strip()[-400:]
                raise RuntimeError(f"网页录屏编码 MP4 失败：{err or 'ffmpeg error'}")
            w, h, dur = _probe_video_meta(out_path)
            return _register_asset(
                clean_id,
                filename=out_name,
                kind="video",
                source="web_scroll",
                title=page_title or f"{host} 网页滚动演示",
                attribution=f"网页平滑录屏 · {host}",
                source_url=safe_url,
                width=w,
                height=h,
                duration_sec=dur,
                output_root=output_root,
            )

        raw_shot = tmp_dir / "shot.png"
        spec = {
            "url": safe_url,
            "outPath": str(raw_shot),
            "selector": (selector or "").strip(),
            "width": 1440,
            "height": 900,
            **browser_cfg,
        }
        script_file.write_text(
            _WEB_SCREENSHOT_CODE.replace("SPEC", json.dumps(spec, ensure_ascii=False)),
            encoding="utf-8",
        )
        proc = subprocess.run(
            [node_bin, str(script_file)],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=max(30, int(timeout_sec)),
            check=False,
        )
        if proc.returncode != 0 or not raw_shot.is_file() or raw_shot.stat().st_size < 1200:
            err = (proc.stderr or proc.stdout or "").strip()[-400:]
            raise RuntimeError(f"网页截图失败：{err or 'Playwright error'}")

        page_title = title.strip()
        for line in reversed((proc.stdout or "").splitlines()):
            if line.strip().startswith("{"):
                try:
                    meta = json.loads(line.strip())
                    page_title = page_title or str(meta.get("title") or "").strip()
                    break
                except json.JSONDecodeError:
                    pass

        norm_bytes, final_ext, w, h = _normalize_image_bytes(raw_shot.read_bytes(), ext_hint=".png")
        out_name = f"img_web_{slug}_{uuid.uuid4().hex[:6]}{final_ext}"
        _atomic_write_bytes(media_dir / out_name, norm_bytes)
        return _register_asset(
            clean_id,
            filename=out_name,
            kind="image",
            source="web_screenshot",
            title=page_title or f"{host} 网页截图",
            attribution=f"网页真机截图 · {host}",
            source_url=safe_url,
            width=w,
            height=h,
            output_root=output_root,
        )
