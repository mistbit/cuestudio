"""Forced alignment, static preflight script checker, chapter formatter, and timeline assembly."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np
from scipy.signal import resample_poly

from broadcast import _level_voice_clip, display_caption, normalized, phrases
from explainer.pronunciation import resolve_spoken_text
from explainer.providers.base import (
    clear_mlx_cache,
    collect_script_lines,
    resolve_hf_model_dir,
)
from explainer.providers.volc import is_volc_configured
from explainer.schema import ExplainerScript, validate_scene_props
from explainer.sfx import SUPPORTED_SFX, mix_audio_track, write_pcm16_wav_multi
from hexmedia import ALIGNER_MODEL, aligner_model_id
from media_utils import SubtitleCue, write_srt_file
from narration import read_pcm

ALIGNER_REVISION = "0e1a68e91d815300c7c9754b2a7639378b23db15"


def build_char_alignment(
    spoken_text: str,
    aligned_items: list[tuple[str, float, float]],
) -> tuple[dict[int, float], list[tuple[int, int, float, float]]]:
    """Map normalized character indices in `spoken_text` to timestamps and spans."""
    chars = normalized(spoken_text)
    offsets: dict[int, float] = {}
    spans: list[tuple[int, int, float, float]] = []
    if not chars or not aligned_items:
        return offsets, spans

    cursor = 0
    for item_text, start_t, end_t in aligned_items:
        token = normalized(item_text)
        if not token:
            continue
        pos = chars.find(token, cursor)
        if pos < 0:
            continue
        s_t = max(0.0, float(start_t))
        e_t = max(s_t, float(end_t))
        offsets[pos] = s_t
        spans.append((pos, pos + len(token), s_t, e_t))
        cursor = pos + len(token)
    return offsets, spans


def lookup_char_time(
    char_pos: int,
    total_chars: int,
    offsets: dict[int, float],
    spans: list[tuple[int, int, float, float]],
    duration_sec: float,
) -> float:
    """Resolve an exact, span-interpolated, or proportional timestamp for `char_pos`."""
    if total_chars <= 0 or duration_sec <= 0.0:
        return 0.0
    pos = max(0, min(char_pos, total_chars))
    if pos in offsets:
        return max(0.0, min(duration_sec, offsets[pos]))
    if not spans:
        return max(0.0, min(duration_sec, duration_sec * pos / max(1, total_chars)))

    prev_span: tuple[int, int, float, float] | None = None
    next_span: tuple[int, int, float, float] | None = None
    for span in spans:
        s_c, e_c, s_t, e_t = span
        if s_c <= pos < e_c:
            frac = (pos - s_c) / max(1, e_c - s_c)
            return max(0.0, min(duration_sec, s_t + (e_t - s_t) * frac))
        if e_c <= pos:
            prev_span = span
        elif s_c > pos and next_span is None:
            next_span = span
            break

    if prev_span is not None and next_span is not None:
        _, p_end_c, _, p_end_t = prev_span
        n_start_c, _, n_start_t, _ = next_span
        if n_start_c > p_end_c:
            frac = (pos - p_end_c) / (n_start_c - p_end_c)
            return max(0.0, min(duration_sec, p_end_t + (n_start_t - p_end_t) * frac))
        return max(0.0, min(duration_sec, p_end_t))

    if prev_span is not None:
        _, p_end_c, _, p_end_t = prev_span
        rem_chars = max(1, total_chars - p_end_c)
        frac = (pos - p_end_c) / rem_chars
        return max(0.0, min(duration_sec, p_end_t + max(0.0, duration_sec - p_end_t) * frac))

    assert next_span is not None
    n_start_c, _, n_start_t, _ = next_span
    frac = pos / max(1, n_start_c)
    return max(0.0, min(duration_sec, n_start_t * frac))


def resolve_cue_time(
    cue_match: str,
    spoken_text: str,
    offsets: dict[int, float],
    spans: list[tuple[int, int, float, float]],
    duration_sec: float,
    min_search_char: int = 0,
) -> tuple[float, int]:
    """Locate `cue_match` in `spoken_text` and return `(time_sec, next_search_pos)`."""
    chars = normalized(spoken_text)
    needle = normalized(cue_match)
    if not chars or not needle:
        return 0.0, min_search_char
    pos = chars.find(needle, max(0, min_search_char))
    if pos < 0:
        pos = chars.find(needle)
    if pos < 0:
        fallback_pos = min(max(0, min_search_char), len(chars))
        t = lookup_char_time(fallback_pos, len(chars), offsets, spans, duration_sec)
        return t, min_search_char
    t = lookup_char_time(pos, len(chars), offsets, spans, duration_sec)
    return t, pos + len(needle)


def align_line_captions(
    display_text: str,
    spoken_text: str,
    aligned_items: list[tuple[str, float, float]],
    duration_sec: float,
    lang: str = "zh",
) -> tuple[list[tuple[float, str]], dict[int, float], list[tuple[int, int, float, float]]]:
    """Compute caption clause start timestamps and alignment maps for a single line."""
    offsets, spans = build_char_alignment(spoken_text, aligned_items)
    display_parts = phrases(display_text, lang=lang)
    if len(display_parts) <= 1:
        return [(0.0, display_caption(display_text, lang=lang))], offsets, spans

    spoken_norm = normalized(spoken_text)
    display_norm = normalized(display_text)
    spoken_parts = (
        display_parts if spoken_norm == display_norm else phrases(spoken_text, lang=lang)
    )

    times: list[tuple[float, str]] = []
    if len(spoken_parts) == len(display_parts) and spoken_norm:
        cursor = 0
        total_chars = len(spoken_norm)
        for idx, (sp_part, disp_part) in enumerate(
            zip(spoken_parts, display_parts, strict=True)
        ):
            target = lookup_char_time(cursor, total_chars, offsets, spans, duration_sec)
            start = (
                0.0
                if idx == 0
                else min(
                    max(0.0, duration_sec - 0.12 * (len(display_parts) - idx)),
                    max(times[-1][0] + 0.12, target),
                )
            )
            times.append((start, display_caption(disp_part, lang=lang)))
            cursor += len(normalized(sp_part))
        return times, offsets, spans

    total_disp = max(1, sum(max(1, len(normalized(p))) for p in display_parts))
    acc = 0
    for idx, disp_part in enumerate(display_parts):
        target = duration_sec * acc / total_disp
        start = (
            0.0
            if idx == 0
            else min(
                max(0.0, duration_sec - 0.12 * (len(display_parts) - idx)),
                max(times[-1][0] + 0.12, target),
            )
        )
        times.append((start, display_caption(disp_part, lang=lang)))
        acc += max(1, len(normalized(disp_part)))
    return times, offsets, spans


def _resolve_aligner_spec() -> tuple[str, str | None, str]:
    repo = aligner_model_id()
    rev = ALIGNER_REVISION if repo == ALIGNER_MODEL else None
    key = f"{repo}@{rev or 'latest'}"
    return repo, rev, key


def _align_sidecar_path(wav_path: Path) -> Path:
    return wav_path.with_suffix(".align.json")


def _load_cached_alignment(
    wav_path: Path, spoken_text: str, aligner_key: str
) -> list[tuple[str, float, float]] | None:
    sidecar = _align_sidecar_path(wav_path)
    if not sidecar.is_file():
        return None
    try:
        wav_size = wav_path.stat().st_size
        data = json.loads(sidecar.read_text(encoding="utf-8"))
        if (
            isinstance(data, dict)
            and data.get("v") == 1
            and data.get("aligner") == aligner_key
            and data.get("spoken") == spoken_text
            and int(data.get("wav_size") or -1) == wav_size
            and isinstance(data.get("items"), list)
        ):
            return [
                (str(it[0]), float(it[1]), float(it[2]))
                for it in data["items"]
                if isinstance(it, list) and len(it) == 3
            ]
    except Exception:
        return None
    return None


def _save_cached_alignment(
    wav_path: Path,
    spoken_text: str,
    aligner_key: str,
    items: list[tuple[str, float, float]],
) -> None:
    try:
        wav_size = wav_path.stat().st_size
        sidecar = _align_sidecar_path(wav_path)
        payload = {
            "v": 1,
            "aligner": aligner_key,
            "spoken": spoken_text,
            "wav_size": wav_size,
            "items": [[t, round(s, 4), round(e, 4)] for t, s, e in items],
        }
        tmp = sidecar.with_suffix(".align.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(sidecar)
    except Exception:
        pass


def _load_forced_aligner() -> Any | None:
    try:
        from mlx_audio.stt import load
    except ImportError:
        return None
    try:
        repo, rev, _ = _resolve_aligner_spec()
        local_dir = Path(repo).expanduser()
        if local_dir.is_dir() and (local_dir / "model.safetensors").is_file():
            model_dir = str(local_dir.resolve())
        else:
            model_dir = resolve_hf_model_dir(
                repo,
                rev,
                required_files=("model.safetensors",),
            )
        return load(model_dir)
    except Exception as exc:
        print(f"  [Aligner] 未加载强制对齐模型，回退至比例对齐：{exc}", flush=True)
        return None


def check_script(script: ExplainerScript) -> dict[str, Any]:
    """Static preflight validation for components, props, SFX names, cues, and TTS text."""
    errors: list[str] = []
    warnings: list[str] = []
    pronunciation_preview: list[dict[str, Any]] = []
    lines_checked = 0
    cues_checked = 0

    if script.bgm_path:
        bgm_file = Path(script.bgm_path).expanduser()
        if not bgm_file.is_file():
            errors.append(f"自定义 BGM 文件不存在：{bgm_file}")

    volc_ready = is_volc_configured()
    if script.tts_provider == "volc" and not volc_ready:
        warnings.append(
            "未检测到 VOLC_TTS_API_KEY（可在 .env 中配置），当前仅可检查或使用 mlx 本机配音。"
        )

    for scene in script.scenes:
        for prop_err in validate_scene_props(scene.component, scene.props):
            errors.append(f"分镜 {scene.id}: {prop_err}")

        if scene.transition_sfx and scene.transition_sfx not in SUPPORTED_SFX:
            errors.append(
                f"分镜 {scene.id} 的 transition_sfx '{scene.transition_sfx}' 不受支持，"
                f"可选：{', '.join(sorted(SUPPORTED_SFX))}"
            )

        for line in scene.lines:
            lines_checked += 1
            if line.sfx_at_start and line.sfx_at_start not in SUPPORTED_SFX:
                errors.append(
                    f"台词 {scene.id}/{line.id} 的 sfx_at_start '{line.sfx_at_start}' 不受支持。"
                )

            spoken_text, source = resolve_spoken_text(
                line.text, line.spoken, script.pronunciation_map, language=script.language
            )
            spoken_norm = normalized(spoken_text)
            line_char_len = len(spoken_norm)
            if script.language == "en":
                word_cnt = len(spoken_text.split())
                if word_cnt > 38 or line_char_len > 240:
                    warnings.append(
                        f"台词 {scene.id}/{line.id} 偏长（{word_cnt} words），建议拆成两句以提升节奏感。"
                    )
            elif line_char_len > 65:
                warnings.append(
                    f"台词 {scene.id}/{line.id} 偏长（{line_char_len} 字），建议拆成两句以提升节奏感。"
                )

            search_cursor = 0
            line_cue_ok = True
            for cue in line.cues:
                cues_checked += 1
                if cue.sfx and cue.sfx not in SUPPORTED_SFX:
                    errors.append(
                        f"节点 {scene.id}/{line.id}/{cue.id} 的音效 '{cue.sfx}' 不受支持。"
                    )
                    line_cue_ok = False
                needle = normalized(cue.match)
                if not needle:
                    errors.append(
                        f"节点 {scene.id}/{line.id}/{cue.id} 的触发词 '{cue.match}' 不含有效中英文字符。"
                    )
                    line_cue_ok = False
                    continue
                pos = spoken_norm.find(needle, search_cursor)
                if pos < 0:
                    anywhere = spoken_norm.find(needle)
                    if anywhere < 0:
                        errors.append(
                            f"节点 {scene.id}/{line.id}/{cue.id} 的触发词 '{cue.match}' "
                            f"未出现在实际读音 '{spoken_text}' 中。"
                        )
                        line_cue_ok = False
                    else:
                        warnings.append(
                            f"节点 {scene.id}/{line.id}/{cue.id} 的触发词 '{cue.match}' "
                            "顺序早于上一节点，建议使用不重叠的后置词精确对齐。"
                        )
                        search_cursor = anywhere + len(needle)
                else:
                    search_cursor = pos + len(needle)

            pronunciation_preview.append(
                {
                    "scene_id": scene.id,
                    "line_id": line.id,
                    "text": line.text,
                    "resolved_spoken": spoken_text,
                    "source": source,
                    "cues_ok": line_cue_ok,
                }
            )

    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "scenes_checked": len(script.scenes),
        "lines_checked": lines_checked,
        "cues_checked": cues_checked,
        "volc_configured": volc_ready,
        "pronunciation_preview": pronunciation_preview,
    }


def compute_voice_rms_envelope(
    voice_samples: np.ndarray,
    rate: int,
    fps: int,
    total_frames: int,
) -> list[float]:
    """Compute a normalized per-frame speech amplitude envelope [0.0..1.0] for 2D lip-sync."""
    if total_frames <= 0 or rate <= 0 or fps <= 0 or len(voice_samples) == 0:
        return [0.0] * max(0, total_frames)
    arr = np.asarray(voice_samples, dtype=np.float32)
    if arr.ndim == 2:
        arr = arr.mean(axis=1)
    samples_per_frame = rate / float(fps)
    raw_rms = np.zeros(total_frames, dtype=np.float32)
    n = len(arr)
    for f in range(total_frames):
        s0 = int(round(f * samples_per_frame))
        s1 = min(n, max(s0 + 1, int(round((f + 1) * samples_per_frame))))
        if s0 < n:
            seg = arr[s0:s1]
            raw_rms[f] = float(np.sqrt(np.mean(seg * seg)))
    # Normalize against 95th percentile of active speech frames for snappy mouth motion
    active = raw_rms[raw_rms > 0.008]
    ref = float(np.percentile(active, 92)) if len(active) > 5 else 0.12
    ref = max(0.03, ref)
    norm = np.clip((raw_rms - 0.006) / ref, 0.0, 1.0)
    # Mild temporal smoothing so mouth doesn't flicker on 1-frame noise
    smoothed = np.zeros_like(norm)
    prev = 0.0
    for f in range(total_frames):
        val = float(norm[f])
        alpha = 0.68 if val > prev else 0.42
        prev = alpha * val + (1.0 - alpha) * prev
        smoothed[f] = prev
    return [round(float(v), 2) for v in smoothed]


def compute_voice_visemes(
    voice_samples: np.ndarray,
    rate: int,
    fps: int,
    total_frames: int,
    rms_envelope: list[float] | None = None,
) -> list[int]:
    """Compute per-frame 4-state acoustic mouth visemes (0=closed, 1=o, 2=open, 3=wide).

    Uses real frame-level FFT formant band energy ratios (low rounded vs mid open vs bright wide)
    paired with speech RMS amplitude, plus 2-frame temporal hysteresis so lip-sync feels organic
    without 30Hz chatter.
    """
    if total_frames <= 0 or rate <= 0 or fps <= 0 or len(voice_samples) == 0:
        return [0] * max(0, total_frames)
    arr = np.asarray(voice_samples, dtype=np.float32)
    if arr.ndim == 2:
        arr = arr.mean(axis=1)
    rms = (
        rms_envelope
        if (rms_envelope is not None and len(rms_envelope) == total_frames)
        else compute_voice_rms_envelope(arr, rate, fps, total_frames)
    )

    samples_per_frame = rate / float(fps)
    n = len(arr)
    fft_n = 1024 if rate >= 20000 else 512
    window = np.hanning(fft_n).astype(np.float32)
    freqs = np.fft.rfftfreq(fft_n, d=1.0 / float(rate))
    low_mask = (freqs >= 120.0) & (freqs < 760.0)
    mid_mask = (freqs >= 760.0) & (freqs < 2300.0)
    high_mask = (freqs >= 2300.0) & (freqs < 5500.0)

    raw_visemes = [0] * total_frames
    for f in range(total_frames):
        amp = float(rms[f])
        if amp < 0.08:
            raw_visemes[f] = 0
            continue
        center = int(round((f + 0.5) * samples_per_frame))
        s0 = max(0, center - fft_n // 2)
        s1 = min(n, s0 + fft_n)
        seg = arr[s0:s1]
        if len(seg) < fft_n:
            seg = np.pad(seg, (0, fft_n - len(seg)))
        mag = np.abs(np.fft.rfft(seg * window))
        e_low = float(np.sum(mag[low_mask])) + 1e-6
        e_mid = float(np.sum(mag[mid_mask])) + 1e-6
        e_high = float(np.sum(mag[high_mask])) + 1e-6
        round_ratio = e_low / (e_mid + 0.65 * e_high)

        if amp >= 0.48 and round_ratio < 1.35:
            raw_visemes[f] = 3  # wide bright open vowel (a / ai / emphasis)
        elif round_ratio >= 1.18 and amp < 0.68:
            raw_visemes[f] = 1  # rounded o / u / ong vowel
        elif amp >= 0.11:
            raw_visemes[f] = 2  # mid open vowel (e / i / conversational)
        else:
            raw_visemes[f] = 1 if round_ratio >= 1.0 else 2

    # 2-frame debounce: eliminate isolated 1-frame spikes between identical neighbors
    out = list(raw_visemes)
    for f in range(1, total_frames - 1):
        if out[f - 1] == out[f + 1] and out[f] != out[f - 1]:
            out[f] = out[f - 1]
    return out


def format_bilibili_chapters(timeline: dict[str, Any]) -> str:
    """Format timeline chapters as Bilibili timestamp lines (MM:SS or HH:MM:SS)."""
    fps = float(timeline.get("fps") or 30)
    total_sec = float(timeline.get("duration_sec") or 0.0)
    use_hours = total_sec >= 3600.0
    lines: list[str] = []
    for chapter in timeline.get("chapters") or []:
        sec = max(0, int(float(chapter.get("start_frame") or 0) / fps))
        if use_hours:
            hh = sec // 3600
            mm = (sec % 3600) // 60
            ss = sec % 60
            stamp = f"{hh:02d}:{mm:02d}:{ss:02d}"
        else:
            mm = sec // 60
            ss = sec % 60
            stamp = f"{mm:02d}:{ss:02d}"
        title = str(chapter.get("title") or "").strip()
        if title:
            lines.append(f"{stamp} {title}")
    return "\n".join(lines)


def align_and_assemble(
    script: ExplainerScript,
    wav_paths: list[Path],
    out_dir: Path,
    speaker: str,
    *,
    bgm_path: Path | str | None = None,
) -> tuple[dict[str, Any], Path, Path]:
    """Align narration lines, resolve visual/audio cues, mix stereo track, and export artifacts."""
    flat_lines = collect_script_lines(script)
    if len(wav_paths) != len(flat_lines):
        raise ValueError(
            f"WAV count ({len(wav_paths)}) does not match script lines ({len(flat_lines)})."
        )
    if not wav_paths:
        raise ValueError("No audio lines provided.")

    target_dir = Path(out_dir).resolve()
    target_dir.mkdir(parents=True, exist_ok=True)

    fps = int(script.fps)
    rate, _ = read_pcm(wav_paths[0])

    def _frame_at(sample: int) -> int:
        return round(sample * fps / rate)

    lang = "en" if script.language == "en" else "zh"
    aligner_language = "English" if lang == "en" else "Chinese"
    _, _, base_aligner_key = _resolve_aligner_spec()
    aligner_key = f"{base_aligner_key}:en" if lang == "en" else base_aligner_key
    aligner: Any = None
    aligner_loaded = False
    voice_chunks: list[np.ndarray] = []
    sfx_events: list[tuple[int, str, float]] = []
    srt_cues: list[SubtitleCue] = []
    scenes_out: list[dict[str, Any]] = []
    chapters_out: list[dict[str, Any]] = []
    seen_chapters: dict[str, int] = {}

    cursor_sample = 0
    cursor_frame = 0
    wav_idx = 0

    try:
        for scene in script.scenes:
            if scene.chapter not in seen_chapters:
                seen_chapters[scene.chapter] = len(chapters_out)
                chapters_out.append(
                    {
                        "index": seen_chapters[scene.chapter],
                        "title": scene.chapter,
                        "start_frame": cursor_frame,
                    }
                )
            chapter_index = seen_chapters[scene.chapter]
            scene_start_sample = cursor_sample
            scene_start_frame = cursor_frame

            if scene.transition_sfx:
                sfx_events.append((scene_start_sample, scene.transition_sfx, 0.56))

            lead_samples = round(scene.lead_in * rate)
            if lead_samples > 0:
                voice_chunks.append(np.zeros(lead_samples, dtype=np.float32))
                cursor_sample += lead_samples

            scene_cues_local: dict[str, int] = {}
            scene_cues_abs: dict[str, int] = {}
            lines_out: list[dict[str, Any]] = []

            for line in scene.lines:
                wav_path = wav_paths[wav_idx]
                wav_idx += 1
                sr, raw = read_pcm(wav_path)
                samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
                if sr != rate:
                    factor = math.gcd(sr, rate)
                    samples = resample_poly(samples, rate // factor, sr // factor).astype(
                        np.float32, copy=False
                    )
                samples = _level_voice_clip(samples)
                dur_sec = len(samples) / rate

                line_start_sample = cursor_sample
                line_start_frame = _frame_at(line_start_sample)
                if line.sfx_at_start:
                    sfx_events.append((line_start_sample, line.sfx_at_start, 0.50))

                spoken_text, _ = resolve_spoken_text(
                    line.text, line.spoken, script.pronunciation_map, language=script.language
                )
                aligned_items: list[tuple[str, float, float]] = []
                needs_alignment = bool(line.cues) or len(phrases(line.text, lang=lang)) > 1
                if needs_alignment:
                    cached_items = _load_cached_alignment(wav_path, spoken_text, aligner_key)
                    if cached_items is not None:
                        aligned_items = cached_items
                    else:
                        if not aligner_loaded:
                            aligner = _load_forced_aligner()
                            aligner_loaded = True
                        if aligner is not None:
                            try:
                                res = aligner.generate(
                                    str(wav_path), text=spoken_text, language=aligner_language
                                )
                                aligned_items = [
                                    (item.text, float(item.start_time), float(item.end_time))
                                    for item in res.items
                                ]
                                _save_cached_alignment(wav_path, spoken_text, aligner_key, aligned_items)
                            except Exception as exc:
                                print(f"  [Aligner] {line.id} 对齐回退：{exc}", flush=True)

                caption_timings, offsets, spans = align_line_captions(
                    line.text, spoken_text, aligned_items, dur_sec, lang=lang
                )

                search_char = 0
                line_cues_local: dict[str, int] = {}
                line_cues_abs: dict[str, int] = {}
                for cue in line.cues:
                    cue_sec, search_char = resolve_cue_time(
                        cue.match,
                        spoken_text,
                        offsets,
                        spans,
                        dur_sec,
                        min_search_char=search_char,
                    )
                    cue_sample = line_start_sample + round(cue_sec * rate)
                    cue_abs_frame = _frame_at(cue_sample)
                    cue_local_frame = max(0, cue_abs_frame - scene_start_frame)
                    line_cues_local[cue.id] = cue_local_frame
                    line_cues_abs[cue.id] = cue_abs_frame
                    scene_cues_local[cue.id] = cue_local_frame
                    scene_cues_abs[cue.id] = cue_abs_frame
                    if cue.sfx:
                        sfx_events.append((cue_sample, cue.sfx, 0.48))

                audio_end_sample = line_start_sample + len(samples)
                audio_end_frame = max(line_start_frame + 1, _frame_at(audio_end_sample))

                hold_samples = round(line.hold * rate)
                voice_chunks.append(samples)
                if hold_samples > 0:
                    voice_chunks.append(np.zeros(hold_samples, dtype=np.float32))
                cursor_sample = audio_end_sample + hold_samples
                line_end_frame = max(audio_end_frame, _frame_at(cursor_sample))

                line_captions_out: list[dict[str, Any]] = []
                for idx, (t_sec, shown) in enumerate(caption_timings):
                    next_t = (
                        caption_timings[idx + 1][0]
                        if idx + 1 < len(caption_timings)
                        else dur_sec
                    )
                    c_start_f = _frame_at(line_start_sample + round(t_sec * rate))
                    c_end_f = max(
                        c_start_f + 1,
                        _frame_at(line_start_sample + round(next_t * rate)),
                    )
                    if line_captions_out and c_start_f < line_captions_out[-1]["end_frame"]:
                        c_start_f = line_captions_out[-1]["end_frame"]
                        c_end_f = max(c_start_f + 1, c_end_f)
                    line_captions_out.append(
                        {
                            "text": shown,
                            "start_frame": c_start_f,
                            "end_frame": c_end_f,
                        }
                    )
                    srt_cues.append(
                        SubtitleCue(
                            len(srt_cues) + 1,
                            c_start_f / fps,
                            c_end_f / fps,
                            [shown],
                        )
                    )

                lines_out.append(
                    {
                        "id": line.id,
                        "text": line.text,
                        "spoken": spoken_text,
                        "mood": line.mood,
                        "start_frame": line_start_frame,
                        "end_frame": line_end_frame,
                        "audio_start_frame": line_start_frame,
                        "audio_end_frame": audio_end_frame,
                        "captions": line_captions_out,
                        "cues": line_cues_local,
                        "cues_abs": line_cues_abs,
                    }
                )

            tail_samples = round(scene.tail_out * rate)
            if tail_samples > 0:
                voice_chunks.append(np.zeros(tail_samples, dtype=np.float32))
                cursor_sample += tail_samples

            scene_end_frame = max(scene_start_frame + 1, _frame_at(cursor_sample))
            cursor_frame = scene_end_frame
            eff_props = dict(scene.props or {})
            eff_surface = scene.surface
            eff_chrome = scene.chrome
            eff_transition = scene.transition
            eff_mascot = dict(scene.mascot) if isinstance(scene.mascot, dict) else None
            eff_char = (script.studio_character or "momo").strip() or "momo"

            if script.visual_style == "classic":
                eff_surface = None
                eff_chrome = None
                eff_transition = None
                eff_mascot = None
            else:
                if scene.component == "TalkingHostScene":
                    eff_props["character"] = eff_char
                if not script.studio_transitions:
                    eff_transition = None
                if not script.studio_mascot or scene.component == "TalkingHostScene":
                    eff_mascot = None
                elif eff_mascot is not None:
                    eff_mascot["character"] = eff_char

            scenes_out.append(
                {
                    "id": scene.id,
                    "component": scene.component,
                    "chapter": scene.chapter,
                    "chapter_index": chapter_index,
                    "title": scene.title,
                    "subtitle": scene.subtitle,
                    "surface": eff_surface,
                    "chrome": eff_chrome,
                    "transition": eff_transition,
                    "mascot": eff_mascot,
                    "props": eff_props,
                    "start_frame": scene_start_frame,
                    "end_frame": scene_end_frame,
                    "duration_frames": scene_end_frame - scene_start_frame,
                    "cues": scene_cues_local,
                    "cues_abs": scene_cues_abs,
                    "lines": lines_out,
                }
            )
    finally:
        if aligner is not None:
            del aligner
            clear_mlx_cache()

    total_frames = scenes_out[-1]["end_frame"]
    target_samples = round(total_frames * rate / fps)
    voice_track = np.concatenate(voice_chunks) if voice_chunks else np.zeros(0, dtype=np.float32)
    if len(voice_track) < target_samples:
        voice_track = np.pad(voice_track, (0, target_samples - len(voice_track)))
    elif len(voice_track) > target_samples:
        voice_track = voice_track[:target_samples]

    voice_rms_all = compute_voice_rms_envelope(voice_track, rate, fps, total_frames)
    voice_viseme_all = compute_voice_visemes(
        voice_track, rate, fps, total_frames, rms_envelope=voice_rms_all
    )
    for sc in scenes_out:
        s0 = int(sc["start_frame"])
        s1 = int(sc["end_frame"])
        sc["voice_rms"] = voice_rms_all[s0:s1]
        sc["voice_viseme"] = voice_viseme_all[s0:s1]

    mixed = mix_audio_track(
        voice_track,
        rate,
        sfx_events,
        bgm_enabled=script.bgm_enabled,
        bgm_gain=script.bgm_gain,
        bgm_path=bgm_path if bgm_path is not None else script.bgm_path,
        stereo=True,
    )

    master_wav = target_dir / "master_audio.wav"
    write_pcm16_wav_multi(master_wav, mixed, rate)

    srt_path = target_dir / "captions.srt"
    write_srt_file(srt_cues, srt_path)

    timeline = {
        "episode_id": script.episode_id,
        "series_title": script.series_title,
        "episode_number": script.episode_number,
        "title": script.title,
        "cover_headline": script.cover_headline or script.title,
        "cover_highlight": script.cover_highlight,
        "cover_badge": script.cover_badge or script.series_title,
        "fps": fps,
        "width": script.width,
        "height": script.height,
        "total_frames": total_frames,
        "duration_sec": round(total_frames / fps, 3),
        "speaker": speaker,
        "visual_style": script.visual_style,
        "studio_character": (script.studio_character or "momo").strip() or "momo",
        "source_repo": script.source_repo.model_dump() if script.source_repo else None,
        "chapters": chapters_out,
        "scenes": scenes_out,
    }
    if lang != "zh":
        timeline["language"] = lang
    timeline_path = target_dir / "timeline.json"
    timeline_path.write_text(
        json.dumps(timeline, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return timeline, timeline_path, master_wav
