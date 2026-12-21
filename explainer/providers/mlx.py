"""Local Apple Silicon Qwen3-TTS CustomVoice offline synthesis."""

from __future__ import annotations

import hashlib
import os
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

from explainer.providers.base import (
    DEFAULT_AUDIO_CACHE_DIR,
    clear_mlx_cache,
    compress_internal_pauses,
    resolve_hf_model_dir,
)
from media_utils import trim_and_normalize_waveform, write_pcm16_wav
from narration import CUSTOM_REVISION, CUSTOM_VOICE


def resolve_explainer_mlx_model() -> tuple[str, str | None]:
    """Honor optional `STUDIO_EXPLAINER_MLX_MODEL` / `STUDIO_EN_TTS_MODEL` override."""
    override = (
        os.getenv("STUDIO_EXPLAINER_MLX_MODEL", "").strip()
        or os.getenv("STUDIO_EN_TTS_MODEL", "").strip()
    )
    if override and override != CUSTOM_VOICE:
        return override, None
    return CUSTOM_VOICE, CUSTOM_REVISION


def synthesize_custom_voice_lines(
    lines: list[tuple[str, str]],
    speaker: str,
    cache_dir: Path | None = None,
    *,
    seed: int = 31,
    language: str = "zh",
    engine: Any = None,
) -> list[Path]:
    """Synthesize (text, direction) tuples with Qwen3-TTS CustomVoice and cache per-line WAVs."""
    target_cache = (cache_dir or DEFAULT_AUDIO_CACHE_DIR).resolve()
    target_cache.mkdir(parents=True, exist_ok=True)
    speaker_clean = speaker.strip()
    speaker_key = speaker_clean.lower()
    lang_norm = "en" if str(language).lower().startswith("en") else "zh"
    lang_code = "english" if lang_norm == "en" else "chinese"
    model_repo, model_rev = resolve_explainer_mlx_model()
    model_key = model_rev or model_repo

    paths: list[Path] = []
    missing_indices: list[int] = []
    for idx, (text, direction) in enumerate(lines):
        ver_tag = "explainer-cv-v1-en" if lang_norm == "en" else "explainer-cv-v1"
        digest_key = "\0".join([ver_tag, model_key, speaker_key, direction, text])
        wav_path = target_cache / (
            hashlib.sha256(digest_key.encode("utf-8")).hexdigest() + ".wav"
        )
        paths.append(wav_path)
        if not wav_path.is_file():
            missing_indices.append(idx)

    if not missing_indices:
        return paths

    import mlx.core as mx
    from mlx_audio.tts.utils import load_model

    owns_engine = engine is None
    if owns_engine:
        model_dir = resolve_hf_model_dir(
            model_repo,
            model_rev,
            required_files=("model.safetensors", "speech_tokenizer/model.safetensors"),
        )
        engine = load_model(model_dir)
    try:
        def _save_clip(idx: int, text: str, pieces: list[np.ndarray], rate: int) -> None:
            if not pieces:
                raise RuntimeError(f"CustomVoice 未返回第 {idx + 1} 句音频：{text}")
            samples = trim_and_normalize_waveform(
                np.concatenate(pieces), rate, pad_head_ms=25, pad_tail_ms=60
            )
            samples = compress_internal_pauses(
                samples, rate, max_pause_sec=0.24, target_pause_sec=0.14
            )
            if len(samples) < 0.30 * rate or float(np.sqrt(np.mean(samples**2))) < 0.004:
                raise RuntimeError(f"第 {idx + 1} 句音频过短或近静音：{text}")
            with tempfile.TemporaryDirectory(dir=target_cache) as tmp:
                tmp_wav = Path(tmp) / "voice.wav"
                write_pcm16_wav(tmp_wav, samples, rate)
                tmp_wav.replace(paths[idx])

        def _synth_one(idx: int) -> None:
            text, direction = lines[idx]
            mx.random.seed(seed)
            pieces: list[np.ndarray] = []
            rate = 24000
            for result in engine.generate(
                text=text,
                voice=speaker_clean,
                instruct=direction,
                lang_code=lang_code,
                temperature=0.7,
                top_p=0.9,
                top_k=40,
                repetition_penalty=1.08,
                max_tokens=min(1200, max(100, int(len(text) * 3.5) + 45)),
                split_pattern="",
                verbose=False,
            ):
                pieces.append(np.array(result.audio, dtype=np.float32).reshape(-1))
                rate = int(result.sample_rate)
            _save_clip(idx, text, pieces, rate)
            print(f"  [TTS:mlx/{speaker_clean}] 合成 {idx + 1}/{len(lines)}", flush=True)

        try:
            batch_size = max(1, min(4, int(os.getenv("STUDIO_MLX_TTS_BATCH_SIZE", "3") or 3)))
        except ValueError:
            batch_size = 3
        can_batch = (
            batch_size > 1
            and len(missing_indices) >= 2
            and hasattr(engine, "batch_generate")
            and (
                not hasattr(engine, "supports_tts_batch")
                or engine.supports_tts_batch(voice=speaker_clean, instruct=lines[missing_indices[0]][1])
            )
        )
        if can_batch:
            ordered = sorted(missing_indices, key=lambda i: len(lines[i][0]))
            done_n = len(lines) - len(missing_indices)
            for b_start in range(0, len(ordered), batch_size):
                chunk = ordered[b_start : b_start + batch_size]
                if len(chunk) == 1:
                    _synth_one(chunk[0])
                    done_n += 1
                    continue
                mx.random.seed(seed)
                texts_c = [lines[i][0] for i in chunk]
                dirs_c = [lines[i][1] for i in chunk]
                max_tok = max(min(1200, max(100, int(len(t) * 3.5) + 45)) for t in texts_c)
                try:
                    buckets: dict[int, list[np.ndarray]] = {i: [] for i in range(len(chunk))}
                    rates: dict[int, int] = {}
                    for result in engine.batch_generate(
                        texts=texts_c,
                        voices=[speaker_clean] * len(chunk),
                        instructs=dirs_c,
                        lang_code="chinese",
                        temperature=0.7,
                        top_p=0.9,
                        top_k=40,
                        repetition_penalty=1.08,
                        max_tokens=max_tok,
                        verbose=False,
                    ):
                        s_idx = int(result.sequence_idx)
                        rates[s_idx] = int(result.sample_rate)
                        buckets[s_idx].append(np.array(result.audio, dtype=np.float32).reshape(-1))
                    for local_i, orig_idx in enumerate(chunk):
                        try:
                            _save_clip(orig_idx, lines[orig_idx][0], buckets[local_i], rates.get(local_i, 24000))
                            done_n += 1
                            print(f"  [TTS:mlx/{speaker_clean}] 批合成 {done_n}/{len(lines)}", flush=True)
                        except Exception:
                            _synth_one(orig_idx)
                            done_n += 1
                except Exception as exc:
                    print(f"  [TTS:mlx/{speaker_clean}] batch_generate 回退逐句：{exc}", flush=True)
                    for orig_idx in chunk:
                        if not paths[orig_idx].is_file():
                            _synth_one(orig_idx)
                            done_n += 1
        else:
            for idx in missing_indices:
                _synth_one(idx)
    finally:
        if owns_engine:
            del engine
            clear_mlx_cache()

    return paths
