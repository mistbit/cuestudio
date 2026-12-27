"""CueStudio Bilibili publisher backed by standalone `cuestudio_sdk.publishing.bilibili`."""

from __future__ import annotations

import os  # noqa: F401
import platform  # noqa: F401
import pty  # noqa: F401
import subprocess  # noqa: F401
import time  # noqa: F401
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import httpx  # noqa: F401
from cuestudio_sdk.publishing import bilibili as _sdk_bili

import job_progress
from channels import get_channel
from editorial import Brief
from media_utils import resolve_cache_dir  # noqa: F401

ROOT = Path(__file__).resolve().parent
DEFAULT_BINARY = ROOT / ".tools" / "bin" / "biliup"
DEFAULT_COOKIES = ROOT / ".cache" / "bilibili" / "cookies.json"

_sdk_bili.ROOT = ROOT
_sdk_bili.DEFAULT_BINARY = DEFAULT_BINARY
_sdk_bili.DEFAULT_COOKIES = DEFAULT_COOKIES

_ORIG_SDK = {
    name: getattr(_sdk_bili, name)
    for name in (
        "resolve_biliup_bin",
        "resolve_cookies_path",
        "biliup_version",
        "probe_upload_flags",
        "_platform_asset_candidates",
        "resolve_cache_dir",
        "time",
        "platform",
        "httpx",
        "pty",
        "subprocess",
        "os",
    )
}

# Re-export constants, models, exceptions, and pure helpers from standalone SDK.
for _name in dir(_sdk_bili):
    if _name.startswith("__") or _name in {
        "ROOT",
        "DEFAULT_BINARY",
        "DEFAULT_COOKIES",
        "os",
        "platform",
        "pty",
        "subprocess",
        "time",
        "httpx",
        "resolve_cache_dir",
    }:
        continue
    globals()[_name] = getattr(_sdk_bili, _name)


def _brief_loader(path: Path) -> Brief:
    return Brief.model_validate_json(path.read_bytes())


def _channel_label(channel_id: str) -> Any:
    return get_channel(channel_id)


def resolve_biliup_bin() -> Path | None:
    with _sync_hooks():
        return _ORIG_SDK["resolve_biliup_bin"]()


def resolve_cookies_path(override: Path | str | None = None) -> Path:
    with _sync_hooks():
        return _ORIG_SDK["resolve_cookies_path"](override)


def biliup_version(binary: Path | None = None) -> str:
    with _sync_hooks():
        return _ORIG_SDK["biliup_version"](binary)


def _platform_asset_candidates() -> tuple[str, ...]:
    with _sync_hooks():
        return _ORIG_SDK["_platform_asset_candidates"]()


def probe_upload_flags(binary: Path | None = None) -> set[str]:
    with _sync_hooks():
        return _ORIG_SDK["probe_upload_flags"](binary)


_WRAPPERS = {
    "resolve_biliup_bin": resolve_biliup_bin,
    "resolve_cookies_path": resolve_cookies_path,
    "biliup_version": biliup_version,
    "probe_upload_flags": probe_upload_flags,
    "_platform_asset_candidates": _platform_asset_candidates,
}


@contextmanager
def _sync_hooks():
    """Forward module-level mocks to the SDK without ever creating recursion."""
    saved = {
        n: getattr(_sdk_bili, n)
        for n in ("ROOT", "DEFAULT_BINARY", "DEFAULT_COOKIES", *_ORIG_SDK.keys())
    }
    g = globals()
    try:
        _sdk_bili.ROOT = ROOT
        _sdk_bili.DEFAULT_BINARY = DEFAULT_BINARY
        _sdk_bili.DEFAULT_COOKIES = DEFAULT_COOKIES
        for n, orig in _ORIG_SDK.items():
            cur = g[n]
            if n in _WRAPPERS and cur is _WRAPPERS[n]:
                setattr(_sdk_bili, n, orig)
            else:
                setattr(_sdk_bili, n, cur)
        yield
    finally:
        for n, v in saved.items():
            setattr(_sdk_bili, n, v)


def bilibili_status(
    ch_root: Path,
    *,
    channel: str = "ai",
    cookies_path: Path | None = None,
) -> dict[str, Any]:
    with _sync_hooks():
        return _sdk_bili.bilibili_status(
            ch_root, channel=channel, cookies_path=cookies_path
        )


def install_biliup(*args: Any, **kwargs: Any) -> Path:
    with _sync_hooks():
        return _sdk_bili.install_biliup(*args, **kwargs)


def start_qr_login(*args: Any, **kwargs: Any) -> dict[str, Any]:
    with _sync_hooks():
        return _sdk_bili.start_qr_login(*args, **kwargs)


def build_publish_payload(
    folder: Path,
    ch_root: Path,
    *,
    channel: str = "ai",
    req: Any = None,
    now: float | None = None,
) -> dict[str, Any]:
    with _sync_hooks():
        return _sdk_bili.build_publish_payload(
            folder,
            ch_root,
            channel=channel,
            req=req,
            now=now,
            brief_loader=_brief_loader,
            channel_label_fn=_channel_label,
        )


def run_biliup_upload(*args: Any, **kwargs: Any):
    with _sync_hooks():
        return _sdk_bili.run_biliup_upload(*args, **kwargs)


def _add_to_season(*args: Any, **kwargs: Any):
    with _sync_hooks():
        return _sdk_bili._add_to_season(*args, **kwargs)


def publish_to_bilibili(
    folder: Path,
    ch_root: Path,
    *,
    channel: str = "ai",
    req: Any = None,
    cookies_path: Path | None = None,
    binary: Path | None = None,
    use_job_progress: bool = False,
) -> dict[str, Any]:
    with _sync_hooks():
        return _sdk_bili.publish_to_bilibili(
            folder,
            ch_root,
            channel=channel,
            req=req,
            cookies_path=cookies_path,
            binary=binary,
            use_job_progress=use_job_progress,
            stage_ctx_fn=job_progress.stage,
            progress_report_fn=job_progress.report,
            brief_loader=_brief_loader,
            channel_label_fn=_channel_label,
        )
