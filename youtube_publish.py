"""CueStudio YouTube publisher backed by standalone `cuestudio_sdk.publishing.youtube`."""

from __future__ import annotations

from cuestudio_sdk.publishing import youtube as _sdk_yt

from editorial import save_json as _cs_save_json
from job_progress import report as _cs_report
from media_utils import resolve_cache_dir as _cs_resolve_cache_dir

_sdk_yt.resolve_cache_dir = _cs_resolve_cache_dir
_sdk_yt.report = _cs_report
_sdk_yt.save_json = _cs_save_json

AUTH_URL = _sdk_yt.AUTH_URL
TOKEN_URL = _sdk_yt.TOKEN_URL
CHANNELS_URL = _sdk_yt.CHANNELS_URL
UPLOAD_BASE = _sdk_yt.UPLOAD_BASE
UPLOAD_SCOPE = _sdk_yt.UPLOAD_SCOPE
READONLY_SCOPE = _sdk_yt.READONLY_SCOPE
SCOPE = _sdk_yt.SCOPE
CALLBACK_PATH = _sdk_yt.CALLBACK_PATH
DEFAULT_REDIRECT = _sdk_yt.DEFAULT_REDIRECT
MAX_THUMBNAIL_BYTES = _sdk_yt.MAX_THUMBNAIL_BYTES
PENDING_TTL_SECONDS = _sdk_yt.PENDING_TTL_SECONDS
MAX_PENDING_STATES = _sdk_yt.MAX_PENDING_STATES
CHUNK_SIZE = _sdk_yt.CHUNK_SIZE
VERSION = _sdk_yt.VERSION
VIDEO_ID = _sdk_yt.VIDEO_ID

YouTubePublishError = _sdk_yt.YouTubePublishError
OAuthError = _sdk_yt.OAuthError
OAuthConfig = _sdk_yt.OAuthConfig

# Re-export full public & internal API from standalone SDK.
for _name in dir(_sdk_yt):
    if _name.startswith("__") or _name in globals():
        continue
    globals()[_name] = getattr(_sdk_yt, _name)


_ORIG_PUBLISH = _sdk_yt.publish
_ORIG_PUBLISH_FILE = _sdk_yt.publish_video_file


def publish(folder, version, payload):
    prev = _sdk_yt.CHUNK_SIZE
    _sdk_yt.CHUNK_SIZE = CHUNK_SIZE
    try:
        return _ORIG_PUBLISH(folder, version, payload)
    finally:
        _sdk_yt.CHUNK_SIZE = prev


def publish_video_file(*args, **kwargs):
    prev = _sdk_yt.CHUNK_SIZE
    _sdk_yt.CHUNK_SIZE = CHUNK_SIZE
    try:
        return _ORIG_PUBLISH_FILE(*args, **kwargs)
    finally:
        _sdk_yt.CHUNK_SIZE = prev


def resolve_cache_dir():
    return _cs_resolve_cache_dir()


def report(*args, **kwargs):
    return _cs_report(*args, **kwargs)
