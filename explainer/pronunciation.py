"""Thin CueStudio re-export of standalone `cuestudio_sdk.pronunciation`."""

from cuestudio_sdk.pronunciation import (  # noqa: F401
    _apply_glossary,
    decimal_to_chinese,
    frac_to_chinese,
    int_to_chinese,
    normalize_spoken_text,
    resolve_spoken_text,
)

__all__ = [
    "decimal_to_chinese",
    "frac_to_chinese",
    "int_to_chinese",
    "normalize_spoken_text",
    "resolve_spoken_text",
]
