"""CueStudio forced alignment & timeline assembly backed by `cuestudio_sdk.alignment`."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from cuestudio_sdk import alignment as _sdk_align
from cuestudio_sdk.alignment import (  # noqa: F401
    ALIGNER_REVISION,
    align_line_captions,
    build_char_alignment,
    compute_voice_rms_envelope,
    compute_voice_visemes,
    format_bilibili_chapters,
    lookup_char_time,
    resolve_cue_time,
)
from cuestudio_sdk.alignment import (  # noqa: F401
    align_sidecar_path as _align_sidecar_path,
)
from cuestudio_sdk.alignment import (  # noqa: F401
    load_cached_alignment as _load_cached_alignment,
)
from cuestudio_sdk.alignment import (  # noqa: F401
    save_cached_alignment as _save_cached_alignment,
)

from explainer.schema import ExplainerScript, validate_scene_props
from hexmedia import ALIGNER_MODEL, aligner_model_id


def _resolve_aligner_spec() -> tuple[str, str | None, str]:
    return _sdk_align.resolve_aligner_spec(
        model_id=aligner_model_id(),
        default_model=ALIGNER_MODEL,
    )


def _load_forced_aligner() -> Any | None:
    return _sdk_align.load_forced_aligner(
        model_id=aligner_model_id(),
        default_model=ALIGNER_MODEL,
    )


def check_script(script: ExplainerScript) -> dict[str, Any]:
    return _sdk_align.check_script(
        script,
        validate_scene_props_fn=validate_scene_props,
    )


def align_and_assemble(
    script: ExplainerScript,
    wav_paths: list[Path],
    out_dir: Path,
    speaker: str,
    *,
    bgm_path: Path | str | None = None,
) -> tuple[dict[str, Any], Path, Path]:
    return _sdk_align.align_and_assemble(
        script,
        wav_paths,
        out_dir,
        speaker,
        bgm_path=bgm_path,
        load_aligner_fn=_load_forced_aligner,
    )
