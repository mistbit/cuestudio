"""CueStudio TTS backend adapter backed by standalone `cuestudio_sdk.tts_backends`."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

import httpx
from cuestudio_sdk import tts_backends as _sdk_tts
from cuestudio_sdk.tts_backends import (  # noqa: F401
    DEFAULT_VOLC_EN_VOICE,
    DEFAULT_VOLC_SPEECH_RATE,
    DEFAULT_VOLC_ZH_VOICE,
    MLX_SPEAKER_PRESETS,
    TTSError,
    TTSProvider,
    _has_edge_tts,
    _run_coro,
    _sanitize,
    _synthesize_edge,
    _synthesize_volc,
    _try_write_native_pcm16_24k_wav,
    normalize_tts_provider,
    resolve_external_voice,
    resolve_tts_config,
)

from media_utils import inspect_wav_file


def _probe_mlx_local() -> dict[str, Any]:
    from hexmedia import resolve_cached_hf_model, zh_ref_audio_path, zh_tts_spec

    repo, rev = zh_tts_spec()
    cached = resolve_cached_hf_model(
        repo, ("model.safetensors", "speech_tokenizer/model.safetensors"), revision=rev
    )
    ref = zh_ref_audio_path()
    ref_info = inspect_wav_file(ref)
    mlx_installed = bool(importlib.util.find_spec("mlx_audio"))
    ok = bool(cached and ref_info["valid"] and mlx_installed)
    problems = []
    if not mlx_installed:
        problems.append("未安装 mlx-audio")
    if not cached:
        problems.append("中文 TTS 模型权重未下载")
    if not ref_info["valid"]:
        problems.append(f"参考音频不可用 ({ref})")
    return {
        "ok": ok,
        "provider": "mlx",
        "detail": (
            f"MLX 本机配音就绪 · 模型 {repo} · 参考音频 {ref_info['duration_sec']}s"
            if ok
            else "；".join(problems)
        ),
        "error": "" if ok else "；".join(problems),
    }


def synthesize_to_wav(
    text: str,
    dest_wav: Path,
    *,
    lang: str = "zh",
    voice: str | None = None,
    config_override: dict[str, Any] | None = None,
    http_client_cls: Any = None,
    http_client: Any = None,
) -> Path:
    return _sdk_tts.synthesize_to_wav(
        text,
        dest_wav,
        lang=lang,
        voice=voice,
        config_override=config_override,
        http_client_cls=http_client_cls or httpx.Client,
        http_client=http_client,
        edge_synth_fn=_synthesize_edge,
    )


def probe_tts_backend(
    *,
    provider: str | None = None,
    base_url: str | None = None,
    api_key: str | None = None,
    model: str | None = None,
    zh_voice: str | None = None,
    edge_zh_voice: str | None = None,
    volc_resource_id: str | None = None,
    volc_zh_voice: str | None = None,
    volc_speech_rate: int | None = None,
    volc_context: str | None = None,
    http_client_cls: Any = None,
) -> dict[str, Any]:
    return _sdk_tts.probe_tts_backend(
        provider=provider,
        base_url=base_url,
        api_key=api_key,
        model=model,
        zh_voice=zh_voice,
        edge_zh_voice=edge_zh_voice,
        volc_resource_id=volc_resource_id,
        volc_zh_voice=volc_zh_voice,
        volc_speech_rate=volc_speech_rate,
        volc_context=volc_context,
        http_client_cls=http_client_cls or httpx.Client,
        edge_synth_fn=_synthesize_edge,
        mlx_probe_fn=_probe_mlx_local,
    )
