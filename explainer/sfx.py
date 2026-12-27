"""Thin CueStudio re-export of standalone `cuestudio_sdk.sfx`."""

from cuestudio_sdk.sfx import (  # noqa: F401
    ASSETS_DIR,
    PAGE_TURN_WAV,
    SUPPORTED_SFX,
    TARGET_BGM_RMS,
    _add_wrapped,
    _bandpass,
    _normalize_peak,
    _resample_if_needed,
    get_sfx,
    load_custom_bgm_stereo,
    mix_audio_track,
    synthesize_notebook_bgm,
    synthesize_notebook_bgm_stereo,
    write_pcm16_wav_multi,
)

__all__ = [
    "ASSETS_DIR",
    "PAGE_TURN_WAV",
    "SUPPORTED_SFX",
    "TARGET_BGM_RMS",
    "get_sfx",
    "load_custom_bgm_stereo",
    "mix_audio_track",
    "synthesize_notebook_bgm",
    "synthesize_notebook_bgm_stereo",
    "write_pcm16_wav_multi",
]
