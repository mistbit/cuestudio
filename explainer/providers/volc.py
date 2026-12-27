"""CueStudio Volcengine Seed-TTS adapter backed by `cuestudio_sdk.providers.volc`."""

from __future__ import annotations

from pathlib import Path

import httpx
from cuestudio_sdk.providers import volc as _sdk_volc
from cuestudio_sdk.providers.volc import (  # noqa: F401
    DEFAULT_VOLC_ENDPOINT,
    _synthesize_one_volc_pcm,
    resolve_volc_resource,
)
from dotenv import load_dotenv

from explainer.providers.base import DEFAULT_AUDIO_CACHE_DIR, ROOT

load_dotenv(ROOT / ".env", override=False)


def is_volc_configured() -> bool:
    return _sdk_volc.is_volc_configured(env_file=ROOT / ".env")


def synthesize_volc_tts_lines(
    lines: list[tuple[str, str]],
    speaker: str,
    cache_dir: Path | None = None,
    *,
    speech_rate: int = 12,
    tts_context: str = "",
    resource_id: str | None = None,
) -> list[Path]:
    return _sdk_volc.synthesize_volc_tts_lines(
        lines,
        speaker,
        cache_dir=cache_dir or DEFAULT_AUDIO_CACHE_DIR,
        speech_rate=speech_rate,
        tts_context=tts_context,
        resource_id=resource_id,
        env_file=ROOT / ".env",
        http_client_cls=httpx.Client,
    )
