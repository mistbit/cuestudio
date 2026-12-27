"""CueStudio provider catalogs & helpers backed by `cuestudio_sdk.providers.base`."""

from __future__ import annotations

from pathlib import Path

from cuestudio_sdk.providers import base as _sdk_base
from cuestudio_sdk.providers.base import (  # noqa: F401
    DEFAULT_EDGE_SPEAKERS,
    DEFAULT_HTTP_SPEAKERS,
    DEFAULT_MLX_SPEAKERS,
    DEFAULT_OPENAI_SPEAKERS,
    DEFAULT_VOLC_SPEAKERS,
    EDGE_SPEAKER_CATALOG,
    HTTP_SPEAKER_CATALOG,
    MLX_SPEAKER_CATALOG,
    OPENAI_SPEAKER_CATALOG,
    VOLC_SPEAKER_CATALOG,
    clear_mlx_cache,
    collect_script_lines,
    compress_internal_pauses,
    default_speaker_for_provider,
)

from hexmedia import resolve_hf_cache_dir

ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_AUDIO_CACHE_DIR = ROOT / "output" / "explainer" / ".audio_cache"


def resolve_hf_model_dir(
    repo_id: str,
    revision: str | None = None,
    required_files: tuple[str, ...] = ("model.safetensors",),
) -> str:
    return _sdk_base.resolve_hf_model_dir(
        repo_id,
        revision,
        required_files=required_files,
        extra_cache_dirs=(resolve_hf_cache_dir(),),
    )
