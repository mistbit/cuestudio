"""Pytest configuration ensuring developer local `.env` and macOS `/var` symlinks never pollute unit tests."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

import dotenv
import pytest

ROOT_ENV = (Path(__file__).resolve().parent.parent / ".env").resolve()

# Canonicalize TMPDIR on macOS (/var/folders -> /private/var/folders) so Path(tmp) == Path(tmp).resolve()
_real_tmp = str(Path(tempfile.gettempdir()).resolve())
os.environ["TMPDIR"] = _real_tmp
tempfile.tempdir = _real_tmp

_ISOLATED_PREFIXES = (
    "LLM_",
    "MAGPIE_",
    "VOLC_",
    "STUDIO_",
    "OPENAI_",
    "ANTHROPIC_",
    "GEMINI_",
    "OPENROUTER_",
    "ARTIFICIAL_ANALYSIS_",
    "PEXELS_",
    "PIXABAY_",
)

for _key in list(os.environ):
    if _key.startswith(_ISOLATED_PREFIXES):
        os.environ.pop(_key, None)

_orig_load_dotenv = dotenv.load_dotenv


def _guarded_load_dotenv(dotenv_path=None, *args, **kwargs):
    if dotenv_path is None:
        return False
    try:
        if Path(dotenv_path).resolve() == ROOT_ENV:
            return False
    except OSError:
        pass
    return _orig_load_dotenv(dotenv_path, *args, **kwargs)


dotenv.load_dotenv = _guarded_load_dotenv


@pytest.fixture(autouse=True)
def _isolate_env_and_local_editor(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import local_editor

    monkeypatch.setattr(local_editor, "ENV_FILE", tmp_path / ".isolated.env")
    snap = dict(os.environ)
    try:
        yield
    finally:
        os.environ.clear()
        os.environ.update(snap)
