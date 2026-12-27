"""CueStudio TTS provider registry backed by `cuestudio_sdk.providers`."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from cuestudio_sdk import providers as _sdk_providers
from cuestudio_sdk.providers import (  # noqa: F401
    DEFAULT_EDGE_SPEAKERS,
    DEFAULT_HTTP_SPEAKERS,
    DEFAULT_MLX_SPEAKERS,
    DEFAULT_OPENAI_SPEAKERS,
    DEFAULT_VOLC_ENDPOINT,
    DEFAULT_VOLC_SPEAKERS,
    EDGE_SPEAKER_CATALOG,
    HTTP_SPEAKER_CATALOG,
    MLX_SPEAKER_CATALOG,
    OPENAI_SPEAKER_CATALOG,
    PROVIDER_WORD_ALIGNER_KEY,
    VOLC_SPEAKER_CATALOG,
    clear_mlx_cache,
    collect_script_lines,
    compress_internal_pauses,
    default_speaker_for_provider,
    is_edge_tts_available,
    resolve_volc_resource,
)

from explainer.providers.base import DEFAULT_AUDIO_CACHE_DIR, resolve_hf_model_dir  # noqa: F401
from explainer.providers.cross_platform import (  # noqa: F401
    synthesize_edge_tts_lines,
    synthesize_external_backend_lines,
)
from explainer.providers.mlx import synthesize_custom_voice_lines  # noqa: F401
from explainer.providers.volc import (  # noqa: F401
    is_volc_configured,
    synthesize_volc_tts_lines,
)
from explainer.schema import VALID_EXPLAINER_TTS_PROVIDERS, ExplainerScript


def synthesize_script_lines(
    script: ExplainerScript,
    *,
    provider: str | None = None,
    speaker: str | None = None,
    speech_rate: int | None = None,
    tts_context: str | None = None,
    cache_dir: Path | None = None,
) -> tuple[list[Path], str, str]:
    return _sdk_providers.synthesize_script_lines(
        script,
        provider=provider,
        speaker=speaker,
        speech_rate=speech_rate,
        tts_context=tts_context,
        cache_dir=cache_dir or DEFAULT_AUDIO_CACHE_DIR,
        valid_providers=VALID_EXPLAINER_TTS_PROVIDERS,
    )


def generate_voice_auditions(
    script: ExplainerScript,
    out_dir: Path,
    speakers: list[str] | None = None,
    cache_dir: Path | None = None,
    *,
    provider: str | None = None,
    speech_rate: int | None = None,
    tts_context: str | None = None,
    with_bgm: bool = True,
) -> list[dict[str, Any]]:
    return _sdk_providers.generate_voice_auditions(
        script,
        out_dir,
        speakers=speakers,
        cache_dir=cache_dir or DEFAULT_AUDIO_CACHE_DIR,
        provider=provider,
        speech_rate=speech_rate,
        tts_context=tts_context,
        with_bgm=with_bgm,
        valid_providers=VALID_EXPLAINER_TTS_PROVIDERS,
    )
