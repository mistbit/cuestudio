"""CueStudio cross-platform TTS adapter backed by `cuestudio_sdk.providers.cross_platform`."""

from __future__ import annotations

from pathlib import Path

from cuestudio_sdk.providers import cross_platform as _sdk_cp
from cuestudio_sdk.providers.cross_platform import (  # noqa: F401
    PROVIDER_WORD_ALIGNER_KEY,
    _compress_pauses_and_remap_boundaries,
    _format_edge_rate,
    _parse_vtt_boundaries,
    _parse_vtt_seconds,
    _stream_edge_one,
    _write_alignment_sidecar,
    is_edge_tts_available,
)

from explainer.providers.base import DEFAULT_AUDIO_CACHE_DIR
from media_utils import decode_audio_to_pcm16_wav  # noqa: F401


def synthesize_edge_tts_lines(
    lines: list[tuple[str, str]],
    speaker: str,
    cache_dir: Path | None = None,
    *,
    speech_rate: int = 0,
    language: str = "zh",
) -> list[Path]:
    return _sdk_cp.synthesize_edge_tts_lines(
        lines,
        speaker,
        cache_dir=cache_dir or DEFAULT_AUDIO_CACHE_DIR,
        speech_rate=speech_rate,
        language=language,
        stream_edge_fn=_stream_edge_one,
        decode_wav_fn=decode_audio_to_pcm16_wav,
    )


def synthesize_external_backend_lines(
    lines: list[tuple[str, str]],
    speaker: str,
    cache_dir: Path | None = None,
    *,
    provider: str = "openai",
    speech_rate: int = 0,
    language: str = "zh",
) -> list[Path]:
    return _sdk_cp.synthesize_external_backend_lines(
        lines,
        speaker,
        cache_dir=cache_dir or DEFAULT_AUDIO_CACHE_DIR,
        provider=provider,
        speech_rate=speech_rate,
        language=language,
    )
