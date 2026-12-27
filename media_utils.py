"""CueStudio media utilities backed by standalone `cuestudio_sdk.media`."""

from __future__ import annotations

import shutil  # noqa: F401
from pathlib import Path

from cuestudio_sdk import media as _sdk_media
from cuestudio_sdk.media import (  # noqa: F401
    JobCancelledError,
    SubtitleCue,
    _format_srt_ts,
    _is_runnable,
    bind_job_cancellation,
    check_job_cancelled,
    clear_tool_cache,
    decode_audio_to_pcm16_wav,
    find_browser_executable,
    heavy_compute_lock,
    inspect_wav_file,
    track_job_subprocess,
    trim_and_normalize_waveform,
    write_pcm16_wav,
    write_srt_file,
)


def detect_browser() -> tuple[bool, str, str]:
    prev = _sdk_media.shutil
    _sdk_media.shutil = shutil
    try:
        return _sdk_media.detect_browser()
    finally:
        _sdk_media.shutil = prev

ROOT = Path(__file__).resolve().parent
_sdk_media.set_default_root(ROOT)


def resolve_cache_dir(project_root: Path | str | None = None) -> Path:
    return _sdk_media.resolve_cache_dir(ROOT if project_root is None else project_root)


def resolve_ffmpeg() -> str:
    return _sdk_media.resolve_ffmpeg(project_root=ROOT)


def resolve_ffprobe() -> str:
    return _sdk_media.resolve_ffprobe(project_root=ROOT)
