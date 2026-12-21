"""Private YouTube uploads through the official OAuth and resumable upload APIs."""

import base64
import fcntl
import hashlib
import io
import json
import math
import os
import re
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import httpx

from editorial import save_json
from job_progress import report
from media_utils import resolve_cache_dir

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels"
UPLOAD_BASE = "https://www.googleapis.com/upload/youtube/v3"
UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload"
READONLY_SCOPE = "https://www.googleapis.com/auth/youtube.readonly"
SCOPE = f"{UPLOAD_SCOPE} {READONLY_SCOPE}"
CALLBACK_PATH = "/api/youtube/oauth/callback"
DEFAULT_REDIRECT = f"http://127.0.0.1:8740{CALLBACK_PATH}"
MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024
PENDING_TTL_SECONDS = 600
MAX_PENDING_STATES = 8
CHUNK_SIZE = 8 * 1024 * 1024
VERSION = re.compile(r"[a-f0-9]{24}")
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")


class YouTubePublishError(RuntimeError):
    pass


class OAuthError(YouTubePublishError):
    def __init__(self, message: str, *, code: str = "failed"):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class OAuthConfig:
    client_id: str
    client_secret: str
    redirect_uri: str


def default_redirect_uri() -> str:
    raw_port = os.getenv("STUDIO_UI_PORT", "").strip()
    if raw_port:
        try:
            port = int(raw_port)
            if 1 <= port <= 65535:
                return f"http://127.0.0.1:{port}{CALLBACK_PATH}"
        except ValueError:
            pass
    return DEFAULT_REDIRECT


def validate_redirect_uri(redirect: str) -> str:
    value = str(redirect or "").strip()
    try:
        url = urlsplit(value)
        valid = (
            (
                url.scheme == "https"
                or (url.scheme == "http" and url.hostname in {"127.0.0.1", "localhost"})
            )
            and bool(url.hostname)
            and "@" not in url.netloc
            and (url.port is None or 1 <= url.port <= 65535)
            and url.path == CALLBACK_PATH
            and not url.query
            and not url.fragment
            and not any(c.isspace() for c in value)
        )
    except ValueError:
        valid = False
    if not valid:
        raise YouTubePublishError(
            "YouTube OAuth 回调地址无效：请使用本机 HTTP（127.0.0.1 / localhost）或 HTTPS，并以 "
            + CALLBACK_PATH
            + " 结尾。"
        )
    return value


def oauth_config() -> OAuthConfig:
    client_id = os.getenv("STUDIO_YOUTUBE_CLIENT_ID", "").strip()
    secret = os.getenv("STUDIO_YOUTUBE_CLIENT_SECRET", "").strip()
    raw_redirect = os.getenv("STUDIO_YOUTUBE_REDIRECT_URI", "").strip()
    if not client_id or not secret:
        raise YouTubePublishError(
            "请先在 .env 配置 YouTube OAuth 客户端 ID 和密钥，再发起授权。"
        )
    redirect = validate_redirect_uri(raw_redirect) if raw_redirect else default_redirect_uri()
    return OAuthConfig(client_id, secret, redirect)


def _read_object(path: Path) -> dict:
    try:
        value = json.loads(path.read_bytes())
    except FileNotFoundError:
        return {}
    if not isinstance(value, dict):
        raise ValueError("expected a JSON object")
    return value


def _connection_path() -> Path:
    return resolve_cache_dir() / "youtube" / "oauth.json"


def _pending_path() -> Path:
    return resolve_cache_dir() / "youtube" / "oauth_pending.json"


def _state_hash(state: str) -> str:
    return hashlib.sha256(state.encode("utf-8")).hexdigest()


def _write_private_json(path: Path, value: dict) -> None:
    save_json(path, value)
    try:
        path.chmod(0o600)
    except OSError:
        pass


def clear_pending_oauth() -> None:
    _pending_path().unlink(missing_ok=True)


def save_pending_oauth(
    state: str, verifier: str, config: OAuthConfig, *, ttl: int = PENDING_TTL_SECONDS
) -> None:
    now = time.time()
    path = _pending_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            existing = _read_object(path)
        except (OSError, ValueError):
            existing = {}
        entries = existing.get("entries")
        if not isinstance(entries, dict):
            entries = {}
        active = {
            k: v
            for k, v in entries.items()
            if isinstance(v, dict) and float(v.get("expires_at") or 0) > now
        }
        active[_state_hash(state)] = {
            "verifier": verifier,
            "client_id": config.client_id,
            "redirect_uri": config.redirect_uri,
            "expires_at": now + ttl,
        }
        if len(active) > MAX_PENDING_STATES:
            ordered = sorted(
                active.items(), key=lambda kv: float(kv[1].get("expires_at") or 0)
            )
            active = dict(ordered[-MAX_PENDING_STATES:])
        _write_private_json(path, {"entries": active})


def consume_pending_oauth(state: str, cookie: str) -> dict | None:
    if not state or not cookie or not secrets.compare_digest(state, cookie):
        return None
    now = time.time()
    path = _pending_path()
    if not path.is_file():
        return None
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            existing = _read_object(path)
        except (OSError, ValueError):
            return None
        entries = existing.get("entries")
        if not isinstance(entries, dict):
            return None
        key = _state_hash(state)
        entry = entries.pop(key, None)
        remaining = {
            k: v
            for k, v in entries.items()
            if isinstance(v, dict) and float(v.get("expires_at") or 0) > now
        }
        if remaining:
            _write_private_json(path, {"entries": remaining})
        else:
            path.unlink(missing_ok=True)
    if not isinstance(entry, dict):
        return None
    if float(entry.get("expires_at") or 0) <= now:
        return None
    verifier = str(entry.get("verifier") or "")
    client_id = str(entry.get("client_id") or "")
    redirect_uri = str(entry.get("redirect_uri") or "")
    if not verifier or not client_id or not redirect_uri:
        return None
    return {
        "verifier": verifier,
        "client_id": client_id,
        "redirect_uri": redirect_uri,
    }


def disconnect() -> None:
    clear_pending_oauth()
    _connection_path().unlink(missing_ok=True)


def _clean_channel_info(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    cid = str(raw.get("id") or "").strip()
    title = str(raw.get("title") or "").strip()
    if not cid and not title:
        return None
    info: dict[str, str] = {}
    if cid:
        info["id"] = cid
    if title:
        info["title"] = title
    handle = str(raw.get("handle") or "").strip()
    if handle:
        info["handle"] = handle
    thumb = str(raw.get("thumbnail_url") or "").strip()
    if thumb.startswith(("https://", "http://")):
        info["thumbnail_url"] = thumb
    return info or None


def load_connection(config: OAuthConfig) -> dict:
    try:
        value = _read_object(_connection_path())
    except (OSError, ValueError) as exc:
        raise YouTubePublishError(
            "无法读取 YouTube 登录凭据，请重新连接 Google 账号。"
        ) from exc
    if (
        value.get("client_id") == config.client_id
        and value.get("refresh_token")
        and value.get("id")
    ):
        return value
    return {}


def _status_from_connection(connection: dict) -> dict:
    result: dict = {"configured": True, "connected": bool(connection)}
    if connection:
        channel = _clean_channel_info(connection.get("channel"))
        if channel:
            result["channel"] = channel
    return result


def status() -> dict:
    try:
        config = oauth_config()
    except YouTubePublishError as exc:
        return {"configured": False, "connected": False, "message": str(exc)}
    try:
        return _status_from_connection(load_connection(config))
    except YouTubePublishError as exc:
        return {"configured": True, "connected": False, "message": str(exc)}


def authorization_url(config: OAuthConfig, state: str, verifier: str) -> str:
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .rstrip(b"=")
        .decode()
    )
    return (
        AUTH_URL
        + "?"
        + urlencode(
            {
                "client_id": config.client_id,
                "redirect_uri": config.redirect_uri,
                "response_type": "code",
                "scope": SCOPE,
                "access_type": "offline",
                "prompt": "consent select_account",
                "state": state,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            }
        )
    )


def _token(client: httpx.Client, config: OAuthConfig, grant: dict) -> dict:
    try:
        response = client.post(
            TOKEN_URL,
            data={
                "client_id": config.client_id,
                "client_secret": config.client_secret,
                **grant,
            },
        )
        data = response.json()
    except (httpx.HTTPError, ValueError):
        raise OAuthError(
            "无法连接 Google 授权服务，请检查网络或代理设置后重试。",
            code="network",
        ) from None
    if (
        not response.is_success
        or not isinstance(data, dict)
        or not data.get("access_token")
    ):
        err_code = data.get("error") if isinstance(data, dict) else ""
        if err_code == "invalid_client":
            raise OAuthError(
                "Google 拒绝了 OAuth 客户端，请检查客户端 ID 和密钥。",
                code="invalid_client",
            )
        if err_code == "invalid_grant":
            raise OAuthError(
                "Google 授权已失效或已过期（测试模式下约 7 天过期），请断开后重新连接账号。",
                code="invalid_grant",
            )
        if err_code == "redirect_uri_mismatch":
            raise OAuthError(
                "回调地址与 Google Cloud 中配置的重定向 URI 不一致，请核对协议、主机、端口和路径。",
                code="redirect_uri_mismatch",
            )
        raise OAuthError("Google 授权无效或已过期，请重新连接账号。", code="failed")
    return data


def _fetch_channel_info(client: httpx.Client, access_token: str) -> dict | None:
    try:
        response = client.get(
            CHANNELS_URL,
            params={"part": "snippet", "mine": "true"},
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if not response.is_success:
            return None
        data = response.json()
        items = data.get("items") if isinstance(data, dict) else None
        if not isinstance(items, list) or not items:
            return None
        first = items[0] if isinstance(items[0], dict) else {}
        snippet = first.get("snippet") if isinstance(first.get("snippet"), dict) else {}
        thumbs = (
            snippet.get("thumbnails")
            if isinstance(snippet.get("thumbnails"), dict)
            else {}
        )
        thumb = ""
        for size_key in ("default", "medium", "high"):
            cand = thumbs.get(size_key)
            if isinstance(cand, dict) and isinstance(cand.get("url"), str):
                thumb = cand["url"]
                break
        return _clean_channel_info(
            {
                "id": first.get("id"),
                "title": snippet.get("title"),
                "handle": snippet.get("customUrl"),
                "thumbnail_url": thumb,
            }
        )
    except (httpx.HTTPError, ValueError, TypeError):
        return None


def connect(config: OAuthConfig, code: str, verifier: str) -> None:
    with httpx.Client(timeout=20, follow_redirects=False) as client:
        data = _token(
            client,
            config,
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": config.redirect_uri,
                "code_verifier": verifier,
            },
        )
        granted = set(str(data.get("scope") or UPLOAD_SCOPE).split())
        if not data.get("refresh_token") or UPLOAD_SCOPE not in granted:
            raise OAuthError(
                "Google 未授予后台上传权限，请重新授权并允许上传视频。",
                code="missing_scope",
            )
        channel = _fetch_channel_info(client, str(data["access_token"]))
    record: dict = {
        "id": secrets.token_hex(16),
        "client_id": config.client_id,
        "refresh_token": data["refresh_token"],
    }
    if channel:
        record["channel"] = channel
    _write_private_json(_connection_path(), record)


def refresh_channel_info() -> dict:
    config = oauth_config()
    connection = load_connection(config)
    if not connection:
        return {"configured": True, "connected": False, "message": "尚未连接 Google 账号。"}
    with httpx.Client(timeout=20, follow_redirects=False) as client:
        token = _token(
            client,
            config,
            {
                "grant_type": "refresh_token",
                "refresh_token": connection["refresh_token"],
            },
        )
        channel = _fetch_channel_info(client, str(token["access_token"]))
    if channel:
        updated = {**connection, "channel": channel}
        _write_private_json(_connection_path(), updated)
        return _status_from_connection(updated)
    result = _status_from_connection(connection)
    if not result.get("channel"):
        result["message"] = "当前授权未返回频道信息，请重新授权以授予只读频道权限（不影响上传）。"
    return result


def render_assets(folder: Path, version: str) -> tuple[Path, Path, list]:
    if not VERSION.fullmatch(version):
        raise YouTubePublishError("请先制作并选择 YouTube 英文成片。")
    place = folder / ".editor" / "renders" / version
    video, cover = place / "video.mp4", place / "cover.jpg"
    try:
        quality = _read_object(place / "quality.json")
        chapters = json.loads((place / "chapters.json").read_bytes())
        if (
            quality.get("target") == "youtube"
            and quality.get("dimensions") == [1920, 1080]
            and video.stat().st_size
            and isinstance(chapters, list)
        ):
            return video, cover, chapters
    except (OSError, ValueError):
        pass
    raise YouTubePublishError("找不到通过校验的 YouTube 英文成片，请重新制作。")


def _text(value) -> str:
    return (
        str(value or "")
        .translate(str.maketrans({"<": "‹", ">": "›", "\x00": None}))
        .strip()
    )


def _chapter_lines(chapters: list) -> list[str]:
    times, lines = [], []
    for entry in chapters:
        if not isinstance(entry, dict):
            continue
        start, title = entry.get("start"), _text(entry.get("title"))
        if (
            not isinstance(start, (int, float))
            or not math.isfinite(start)
            or start < 0
            or not title
        ):
            continue
        seconds = int(start)
        times.append(seconds)
        hours, rest = divmod(seconds, 3600)
        minutes, secs = divmod(rest, 60)
        prefix = (
            f"{hours}:{minutes:02d}:{secs:02d}"
            if hours
            else f"{minutes:02d}:{secs:02d}"
        )
        lines.append(f"{prefix} {' '.join(title.split())}")
    if (
        len(times) < 3
        or times[0]
        or any(b - a < 10 for a, b in zip(times, times[1:], strict=False))
    ):
        return []
    return lines


def make_snippet(pack: dict, chapters: list) -> dict:
    first = next(iter(pack.get("titles") or []), {})
    title = " ".join(_text(pack.get("selected") or first.get("title")).split())[
        :100
    ].rstrip()
    if not title:
        raise YouTubePublishError("请先生成并选用英文发布标题。")
    description = _text(pack.get("description_long") or pack.get("description_short"))
    chapter_lines = _chapter_lines(chapters)
    if chapter_lines:
        block = "\n\nChapters:\n" + "\n".join(chapter_lines)
        if len((description + block).encode()) <= 5000:
            description = (description + block).strip()
    tags, seen, length = [], set(), 0
    for raw in pack.get("tags") or []:
        tag = " ".join(_text(raw).lstrip("#").split())
        cost = len(tag) + (2 if " " in tag else 0) + bool(tags)
        if tag and tag.casefold() not in seen and length + cost <= 500:
            seen.add(tag.casefold())
            tags.append(tag)
            length += cost
    return {
        "title": title,
        "description": description.encode()[:5000].decode(errors="ignore").rstrip(),
        "tags": tags,
        "categoryId": "25",
        "defaultLanguage": "en",
        "defaultAudioLanguage": "en",
    }


def _state_path(folder: Path, version: str) -> Path:
    if not VERSION.fullmatch(version):
        raise YouTubePublishError("YouTube 成片版本无效。")
    return folder / ".editor" / "publishes" / "youtube" / f"{version}.json"


def _load_upload(path: Path) -> dict:
    try:
        return _read_object(path)
    except (OSError, ValueError) as exc:
        raise YouTubePublishError(
            "无法读取 YouTube 上传记录；请先在 YouTube Studio 核对视频，避免重复上传。"
        ) from exc


def get_receipt(folder: Path, version: str) -> dict | None:
    return _load_upload(_state_path(folder, version)).get("receipt")


def _request(client: httpx.Client, method: str, url: str, **kwargs) -> httpx.Response:
    try:
        return client.request(method, url, **kwargs)
    except httpx.HTTPError:
        raise YouTubePublishError(
            "连接 YouTube 失败。检查网络后可在任务中心重试。"
        ) from None


def _upload_error(response: httpx.Response) -> YouTubePublishError:
    try:
        reason = response.json()["error"]["errors"][0]["reason"]
    except (ValueError, TypeError, KeyError, IndexError):
        reason = ""
    if reason in {"quotaExceeded", "dailyLimitExceeded", "uploadLimitExceeded"}:
        return YouTubePublishError("达到 YouTube API 配额或频道上传限制，请稍后重试。")
    if response.status_code == 401:
        return YouTubePublishError("YouTube 授权已失效，请重新连接 Google 账号。")
    if response.status_code == 403:
        return YouTubePublishError(
            "YouTube 拒绝此操作。请检查 API 是否已启用，以及所选账号是否拥有可上传的 YouTube 频道。"
        )
    return YouTubePublishError(
        f"YouTube 未接受此操作（HTTP {response.status_code}），请检查频道和稿件设置。"
    )


def _session_url(value: str) -> str:
    try:
        url = urlsplit(value)
        if (
            url.scheme == "https"
            and url.netloc in {"www.googleapis.com", "youtube.googleapis.com"}
            and url.path.endswith("/youtube/v3/videos")
            and url.query
            and not url.fragment
        ):
            return value
    except ValueError:
        pass
    raise YouTubePublishError("YouTube 没有返回有效的续传地址。")


def _next_offset(response: httpx.Response, total: int) -> int:
    value = response.headers.get("Range")
    match = re.fullmatch(r"bytes=0-([0-9]{1,20})", value or "")
    offset = int(match[1]) + 1 if match else 0
    if (value and not match) or offset >= total:
        raise YouTubePublishError(
            "YouTube 返回了无法识别的续传位置，请在任务中心重试。"
        )
    return offset


def _youtube_video_id(response: httpx.Response) -> str:
    try:
        video_id = response.json()["id"]
        if isinstance(video_id, str) and VIDEO_ID.fullmatch(video_id):
            return video_id
    except (ValueError, TypeError, KeyError):
        pass
    raise YouTubePublishError(
        "YouTube 没有返回有效的视频 ID。请在 YouTube Studio 核对上传结果。"
    )


def _send_video(
    client, headers, video, size, snippet, path, state, *, privacy_status: str = "private"
) -> tuple[str, str]:
    eff_privacy = privacy_status if privacy_status in {"private", "unlisted", "public"} else "private"
    offset = 0
    location = state.get("session")
    if location:
        location = _session_url(location)
        response = _request(
            client,
            "PUT",
            location,
            headers={
                **headers,
                "Content-Range": f"bytes */{size}",
                "Content-Length": "0",
            },
        )
        if response.status_code in (200, 201):
            return _youtube_video_id(response), _actual_privacy(response, eff_privacy)
        if response.status_code == 308:
            offset = _next_offset(response, size)
        elif response.status_code in (404, 410) and not state.get("final_started"):
            location = None  # The final chunk was never sent; a new session cannot duplicate the video.
        elif response.status_code in (404, 410):
            raise YouTubePublishError(
                "续传会话已失效且无法确认视频是否收到。请先在 YouTube Studio 核对，工作台不会重复上传。"
            )
        else:
            raise _upload_error(response)
    if not location:
        response = _request(
            client,
            "POST",
            f"{UPLOAD_BASE}/videos",
            params={"uploadType": "resumable", "part": "snippet,status"},
            headers={
                **headers,
                "X-Upload-Content-Length": str(size),
                "X-Upload-Content-Type": "video/mp4",
            },
            json={"snippet": snippet, "status": {"privacyStatus": eff_privacy}},
        )
        if not response.is_success:
            raise _upload_error(response)
        location = state["session"] = _session_url(response.headers.get("Location", ""))
        save_json(path, state)
    with video.open("rb") as src:
        while offset < size:
            src.seek(offset)
            content = src.read(min(CHUNK_SIZE, size - offset))
            if not content:
                raise YouTubePublishError(
                    "成片文件在上传过程中发生变化，请检查本地文件。"
                )
            end = offset + len(content)
            if end == size and not state.get("final_started"):
                # Persist before sending; a connection loss after this point may mean the video was created.
                state["final_started"] = True
                save_json(path, state)
            response = _request(
                client,
                "PUT",
                location,
                headers={
                    **headers,
                    "Content-Type": "video/mp4",
                    "Content-Range": f"bytes {offset}-{end - 1}/{size}",
                },
                content=content,
            )
            if response.status_code in (200, 201):
                return _youtube_video_id(response), _actual_privacy(response, eff_privacy)
            if response.status_code != 308:
                raise _upload_error(response)
            next_offset = _next_offset(response, size)
            if not offset < next_offset <= end:
                raise YouTubePublishError(
                    "YouTube 未确认当前上传进度，请在任务中心重试。"
                )
            offset = next_offset
            report("upload", "running", note=f"YouTube 已接收 {offset * 100 // size}%")
    raise YouTubePublishError("YouTube 上传未完成，请在任务中心重试。")


def _actual_privacy(response: httpx.Response, fallback: str) -> str:
    try:
        val = response.json().get("status", {}).get("privacyStatus")
        if val in {"private", "unlisted", "public"}:
            return val
    except (ValueError, TypeError, AttributeError):
        pass
    return fallback


def _prepare_thumbnail_bytes(cover: Path) -> bytes:
    raw = cover.read_bytes()
    if len(raw) <= MAX_THUMBNAIL_BYTES:
        return raw
    try:
        from PIL import Image, ImageOps
    except ImportError as exc:
        raise YouTubePublishError("封面大于 2 MB，且缺少 Pillow 无法自动压缩。") from exc
    try:
        with Image.open(io.BytesIO(raw)) as opened:
            img = ImageOps.exif_transpose(opened)
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                bg = Image.new("RGB", img.size, (14, 23, 43))
                rgba = img.convert("RGBA")
                bg.paste(rgba, mask=rgba.split()[-1])
                img = bg
            elif img.mode != "RGB":
                img = img.convert("RGB")
            base_w, base_h = img.size
            plans: list[tuple[tuple[int, int] | None, tuple[int, ...]]] = [
                (None, (90, 84, 78, 72, 65, 58, 50)),
            ]
            for max_w, max_h, qualities in (
                (1920, 1080, (84, 76, 68, 60)),
                (1600, 900, (82, 72, 62)),
                (1280, 720, (82, 72, 62, 52)),
            ):
                if base_w > max_w or base_h > max_h or (max_w, max_h) != (1920, 1080):
                    plans.append(((max_w, max_h), qualities))
            for bounds, qualities in plans:
                if bounds is None:
                    candidate = img
                else:
                    candidate = img.copy()
                    candidate.thumbnail(bounds, Image.Resampling.LANCZOS)
                for q in qualities:
                    buf = io.BytesIO()
                    candidate.save(
                        buf,
                        format="JPEG",
                        quality=q,
                        optimize=True,
                        progressive=True,
                    )
                    compressed = buf.getvalue()
                    if len(compressed) <= MAX_THUMBNAIL_BYTES:
                        return compressed
    except Exception as exc:
        raise YouTubePublishError("封面大于 2 MB 且自动压缩失败。") from exc
    raise YouTubePublishError("封面大于 2 MB 且自动压缩后仍超出限制。")


def publish_video_file(
    *,
    video_path: Path,
    cover_path: Path | None,
    state_path: Path,
    edition: str,
    render_version: str,
    snippet: dict,
    connection_id: str,
    privacy_status: str = "private",
    target_label: str = "youtube",
    on_log=None,
    on_progress=None,
) -> dict:
    """Upload an arbitrary MP4 video to YouTube with resumable session & duplicate guard."""
    eff_privacy = privacy_status if privacy_status in {"private", "unlisted", "public"} else "private"

    def _emit_stage(stage: str, status_val: str, note: str = "") -> None:
        report(stage, status_val, note=note)
        if callable(on_log) and note:
            on_log(f"[YouTube] {note}")
        if callable(on_progress):
            pct_map = {
                ("check", "running"): 0.05,
                ("check", "done"): 0.12,
                ("upload", "running"): 0.25,
                ("upload", "done"): 0.85,
                ("finalize", "running"): 0.90,
                ("finalize", "done"): 1.0,
            }
            if (stage, status_val) in pct_map:
                on_progress(pct_map[(stage, status_val)], note)

    _emit_stage("check", "running", "检查 YouTube 成片和授权")
    state_path.parent.mkdir(parents=True, exist_ok=True)
    with state_path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = _load_upload(state_path)
        if receipt := state.get("receipt"):
            for stage in ("check", "upload", "finalize"):
                _emit_stage(stage, "done", "已存在 YouTube 上传回执")
            return receipt
        config = oauth_config()
        connection = load_connection(config)
        if not connection or connection["id"] != connection_id:
            raise YouTubePublishError(
                "YouTube 授权已变化。请回到出片页，确认连接后重新提交。"
            )
        if not video_path.is_file() or video_path.stat().st_size <= 0:
            raise YouTubePublishError("找不到有效的 YouTube 成片 MP4 文件。")
        stat = video_path.stat()
        expected = {
            "size": stat.st_size,
            "mtime_ns": stat.st_mtime_ns,
            "snippet": snippet,
        }
        if state and any(state.get(k) != v for k, v in expected.items()):
            raise YouTubePublishError(
                "本地成片或文案与已开始的上传不一致，请在任务中心重试原任务。"
            )
        if state.get("session") and state.get("connection_id") != connection["id"]:
            if state.get("final_started"):
                raise YouTubePublishError(
                    "此上传在更换授权前可能已完成，请先在原频道的 YouTube Studio 核对。"
                )
            state = {}
        state.update(expected, connection_id=connection["id"])
        has_cover = bool(cover_path is not None and cover_path.is_file())
        with httpx.Client(
            timeout=httpx.Timeout(90, connect=15), follow_redirects=False
        ) as client:
            token = _token(
                client,
                config,
                {
                    "grant_type": "refresh_token",
                    "refresh_token": connection["refresh_token"],
                },
            )
            headers = {"Authorization": "Bearer " + token["access_token"]}
            _emit_stage("check", "done", "YouTube 授权和英文成片可用")
            _emit_stage("upload", "running", f"上传视频到 YouTube（{eff_privacy}）")
            video_id, actual_privacy = _send_video(
                client,
                headers,
                video_path,
                stat.st_size,
                snippet,
                state_path,
                state,
                privacy_status=eff_privacy,
            )
            studio_url = f"https://studio.youtube.com/video/{video_id}/edit"
            receipt = {
                "edition": edition,
                "target": target_label,
                "render_version": render_version,
                "video_id": video_id,
                "url": studio_url,
                "studio_url": studio_url,
                "visibility": actual_privacy,
                "privacy_status": actual_privacy,
                "requested_privacy": eff_privacy,
                "title": snippet["title"],
                "uploaded_at": datetime.now(UTC).isoformat(),
                "thumbnail_warning": "请在 YouTube Studio 确认封面。"
                if has_cover
                else "",
            }
            if channel := _clean_channel_info(connection.get("channel")):
                if channel.get("id"):
                    receipt["channel_id"] = channel["id"]
                if channel.get("title"):
                    receipt["channel_title"] = channel["title"]
            save_json(
                state_path, {"receipt": receipt}
            )  # Record the video ID before attempting optional assets.
            _emit_stage("upload", "done", "YouTube 已接收视频，可能仍在处理")
            _emit_stage("finalize", "running", "上传封面并保存回执")
            if has_cover and cover_path is not None:
                try:
                    cover_bytes = _prepare_thumbnail_bytes(cover_path)
                    response = _request(
                        client,
                        "POST",
                        f"{UPLOAD_BASE}/thumbnails",
                        params={
                            "videoId": video_id,
                            "uploadType": "media",
                        },
                        headers={**headers, "Content-Type": "image/jpeg"},
                        content=cover_bytes,
                    )
                    if not response.is_success:
                        raise _upload_error(response)
                    receipt["thumbnail_warning"] = ""
                except (YouTubePublishError, OSError):
                    receipt["thumbnail_warning"] = (
                        "视频已上传，但自定义封面未上传，请在 YouTube Studio 补传。"
                    )
                save_json(state_path, {"receipt": receipt})
            _emit_stage("finalize", "done", "已保存 YouTube 上传回执")
            return receipt


def publish(folder: Path, version: str, payload: dict) -> dict:
    report("check", "running", note="检查 YouTube 成片和授权")
    path = _state_path(folder, version)
    video, cover, _ = render_assets(folder, version)
    return publish_video_file(
        video_path=video,
        cover_path=cover,
        state_path=path,
        edition=f"{folder.parent.name}_{folder.name}",
        render_version=version,
        snippet=payload["snippet"],
        connection_id=payload["connection_id"],
        target_label="youtube",
    )
