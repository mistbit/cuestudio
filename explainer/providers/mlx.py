"""CueStudio MLX Qwen3-TTS adapter backed by `cuestudio_sdk.providers.mlx`."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from cuestudio_sdk.providers import mlx as _sdk_mlx
from cuestudio_sdk.providers.mlx import resolve_explainer_mlx_model  # noqa: F401

from explainer.providers.base import DEFAULT_AUDIO_CACHE_DIR


def synthesize_custom_voice_lines(
    lines: list[tuple[str, str]],
    speaker: str,
    cache_dir: Path | None = None,
    *,
    seed: int = 31,
    language: str = "zh",
    engine: Any = None,
) -> list[Path]:
    return _sdk_mlx.synthesize_custom_voice_lines(
        lines,
        speaker,
        cache_dir=cache_dir or DEFAULT_AUDIO_CACHE_DIR,
        seed=seed,
        language=language,
        engine=engine,
    )
