"""Structure-preserving LLM localization of Explainer Studio episodes to English."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from copy import deepcopy
from typing import Any

from broadcast import normalized
from explainer.schema import ExplainerScript
from llm_client import complete_json

DEFAULT_EN_SERIES_TITLE = "AI Blackbox Notes"
DEFAULT_EN_VOLC_SPEAKER = "en_female_dacey_uranus_bigtts"
DEFAULT_EN_TTS_CONTEXT = (
    "Deliver as a crisp, engaging English tech educator breaking down AI systems clearly."
)

# Structural / non-translatable keys inside scene.props that must stay untouched.
_PRESERVE_PROP_KEYS = frozenset(
    {
        "cue",
        "stampCue",
        "imageFile",
        "videoFile",
        "browserUrl",
        "leftArt",
        "rightArt",
        "leftIcon",
        "rightIcon",
        "character",
        "tone",
        "layout",
        "kenBurns",
        "cameraScale",
        "rotateDeg",
        "x",
        "y",
        "width",
        "height",
        "scale",
        "value",
        "metricValue",
        "year",
        "url",
        "id",
        "start_frame",
        "end_frame",
        "frame",
        "pose",
        "defaultPose",
        "defaultMood",
        "poseCues",
        "moodCues",
        "showRing",
        "ringWidth",
        "ringHeight",
        "pullOutAtEnd",
    }
)

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def _extract_json_object(raw: str) -> dict[str, Any]:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start < 0 or end <= start:
            raise ValueError(f"LLM 未返回有效 JSON：{text[:200]}") from None
        parsed = json.loads(text[start : end + 1])
    if not isinstance(parsed, dict):
        raise ValueError("LLM 翻译结果不是 JSON 对象")
    return parsed


def _collect_translatable_props(obj: Any, prefix: str = "") -> dict[str, str]:
    out: dict[str, str] = {}
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in _PRESERVE_PROP_KEYS:
                continue
            path = f"{prefix}.{k}" if prefix else k
            if isinstance(v, str) and v.strip():
                if _CJK_RE.search(v) or (
                    k not in ("sourceLabel", "domain")
                    and len(v.strip()) >= 2
                    and not v.strip().startswith(("http://", "https://", "episode_media/", "characters/"))
                ):
                    out[path] = v
            elif isinstance(v, (dict, list)):
                out.update(_collect_translatable_props(v, path))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            path = f"{prefix}[{idx}]"
            if isinstance(item, str) and item.strip():
                if _CJK_RE.search(item) or (
                    not item.strip().startswith(("http://", "https://", "episode_media/", "characters/"))
                ):
                    out[path] = item
            elif isinstance(item, (dict, list)):
                out.update(_collect_translatable_props(item, path))
    return out


def _apply_path_value(obj: Any, path: str, value: str) -> None:
    tokens = re.findall(r"[^.\[\]]+|\[\d+\]", path)
    cur = obj
    for tok in tokens[:-1]:
        if tok.startswith("["):
            cur = cur[int(tok[1:-1])]
        else:
            cur = cur[tok]
    last = tokens[-1]
    if last.startswith("["):
        cur[int(last[1:-1])] = value
    else:
        cur[last] = value


def _pick_fallback_match(line_text: str, *, min_pos: int = 0) -> str:
    words = [w.strip(".,!?;:\"'()[]{}") for w in line_text.split()]
    words = [w for w in words if len(normalized(w)) >= 3]
    if not words:
        stripped = line_text.strip()
        return stripped[:12] if stripped else "key"
    # Pick a word occurring at or after min_pos when possible
    norm_full = normalized(line_text)
    for w in words:
        nw = normalized(w)
        pos = norm_full.find(nw, min_pos)
        if pos >= 0:
            return w
    return words[-1]


def _ensure_cues_match_text(line_dict: dict[str, Any], cue_matches: dict[str, str]) -> None:
    text = str(line_dict.get("text") or "")
    norm_text = normalized(text)
    cursor = 0
    for cue in line_dict.get("cues") or []:
        cid = str(cue.get("id") or "")
        proposed = str(cue_matches.get(cid) or cue.get("match") or "").strip()
        needle = normalized(proposed)
        if needle and norm_text.find(needle, cursor) >= 0:
            cue["match"] = proposed
            cursor = norm_text.find(needle, cursor) + len(needle)
            continue
        if needle and norm_text.find(needle) >= 0:
            cue["match"] = proposed
            cursor = norm_text.find(needle) + len(needle)
            continue
        fallback = _pick_fallback_match(text, min_pos=cursor)
        cue["match"] = fallback
        fb_norm = normalized(fallback)
        pos = norm_text.find(fb_norm, cursor)
        if pos >= 0:
            cursor = pos + len(fb_norm)


def _translate_metadata(source: ExplainerScript, series_title: str) -> dict[str, str]:
    prompt_payload = {
        "series_title_target": series_title,
        "episode_number": source.episode_number,
        "title": source.title,
        "cover_headline": source.cover_headline or source.title,
        "cover_highlight": source.cover_highlight,
        "cover_badge": source.cover_badge,
    }
    raw, _ = complete_json(
        [
            {
                "role": "system",
                "content": (
                    "You are a senior YouTube tech script editor (think 3Blue1Brown, Two Minute Papers, Fireship). "
                    "Translate and adapt Chinese AI explainer metadata into crisp, high-CTR natural English. "
                    "Keep cover_headline concise (ideally 4-8 words, punchy for a thumbnail). "
                    "cover_highlight MUST be an exact contiguous substring of cover_headline. "
                    "Return JSON with exactly keys: title, cover_headline, cover_highlight, cover_badge."
                ),
            },
            {
                "role": "user",
                "content": json.dumps(prompt_payload, ensure_ascii=False, indent=2),
            },
        ],
        max_tokens=1024,
        timeout=60.0,
    )
    data = _extract_json_object(raw)
    title = str(data.get("title") or "").strip()
    headline = str(data.get("cover_headline") or title).strip()
    highlight = str(data.get("cover_highlight") or "").strip()
    if highlight and highlight not in headline:
        highlight = ""
    badge = str(data.get("cover_badge") or series_title).strip()
    if not title:
        raise ValueError("LLM 未返回有效的英文标题")
    return {
        "title": title,
        "cover_headline": headline or title,
        "cover_highlight": highlight,
        "cover_badge": badge,
    }


def _translate_scene(scene_dict: dict[str, Any], *, episode_title_en: str) -> dict[str, Any]:
    out = deepcopy(scene_dict)
    prop_strings = _collect_translatable_props(out.get("props") or {})
    mascot_bubbles: dict[str, str] = {}
    mascot = out.get("mascot")
    if isinstance(mascot, dict):
        for idx, mc in enumerate(mascot.get("cues") or []):
            if isinstance(mc, dict) and str(mc.get("bubble") or "").strip():
                mascot_bubbles[str(idx)] = str(mc["bubble"])

    lines_input = []
    for ln in out.get("lines") or []:
        lines_input.append(
            {
                "id": ln["id"],
                "text": ln["text"],
                "cues": [
                    {"id": c["id"], "match": c["match"]} for c in (ln.get("cues") or [])
                ],
            }
        )

    payload = {
        "episode_title_en": episode_title_en,
        "chapter": out.get("chapter", ""),
        "title": out.get("title", ""),
        "subtitle": out.get("subtitle", ""),
        "props_strings": prop_strings,
        "mascot_bubbles": mascot_bubbles,
        "lines": lines_input,
    }

    system = (
        "You are a senior English YouTube scriptwriter adapting a Chinese AI/CS explainer scene into idiomatic, "
        "engaging spoken English for YouTube viewers.\n"
        "Rules:\n"
        "1. Preserve technical accuracy, numbers, paper names, equations, acronyms (JEPA, V-JEPA, I-JEPA, LLM, MoE, RoPE, etc.).\n"
        "2. Keep on-screen props_strings crisp and concise so they fit cleanly in visual cards/diagrams (no Chinese characters left!).\n"
        "3. Keep narration lines natural and punchy for text-to-speech (spoken English, short rhythmic sentences, NO markdown/emojis).\n"
        "4. For every line's cue, return `cues: {\"<cue_id>\": \"<exact English phrase>\"}` where the phrase MUST appear verbatim (in order) inside that line's translated English `text`.\n"
        "5. Do NOT rename any keys in `props_strings`, `mascot_bubbles`, or `lines[*].id`.\n"
        "Return strict JSON with keys:\n"
        "{\n"
        '  "chapter": "01 · ...",\n'
        '  "title": "...",\n'
        '  "subtitle": "...",\n'
        '  "props_strings": { "<same key>": "<English string>" },\n'
        '  "mascot_bubbles": { "<same index>": "<short English bubble>" },\n'
        '  "lines": [ { "id": "<same id>", "text": "<English narration>", "cues": { "<cue_id>": "<exact substring in text>" } } ]\n'
        "}"
    )

    raw, _ = complete_json(
        [
            {"role": "system", "content": system},
            {"role": "user", "content": json.dumps(payload, ensure_ascii=False, indent=2)},
        ],
        max_tokens=4096,
        timeout=120.0,
    )
    translated = _extract_json_object(raw)

    if isinstance(translated.get("chapter"), str) and translated["chapter"].strip():
        out["chapter"] = translated["chapter"].strip()
    if isinstance(translated.get("title"), str) and translated["title"].strip():
        out["title"] = translated["title"].strip()
    if isinstance(translated.get("subtitle"), str):
        out["subtitle"] = translated["subtitle"].strip()

    t_props = translated.get("props_strings")
    if isinstance(t_props, dict):
        for path, orig_val in prop_strings.items():
            val = t_props.get(path)
            if isinstance(val, str) and val.strip():
                _apply_path_value(out["props"], path, val.strip())
            else:
                _apply_path_value(out["props"], path, orig_val)

    t_bubbles = translated.get("mascot_bubbles")
    if isinstance(mascot, dict) and isinstance(t_bubbles, dict):
        for idx_str, val in t_bubbles.items():
            if idx_str.isdigit() and isinstance(val, str) and val.strip():
                idx_i = int(idx_str)
                if 0 <= idx_i < len(out["mascot"].get("cues") or []):
                    out["mascot"]["cues"][idx_i]["bubble"] = val.strip()

    t_lines = translated.get("lines")
    by_id: dict[str, dict[str, Any]] = {}
    if isinstance(t_lines, list):
        for row in t_lines:
            if isinstance(row, dict) and row.get("id"):
                by_id[str(row["id"])] = row

    for ln in out.get("lines") or []:
        row = by_id.get(str(ln["id"]))
        if not row:
            raise ValueError(f"分镜 {out.get('id')} 缺少台词 {ln['id']} 的英文翻译")
        en_text = str(row.get("text") or "").strip()
        if not en_text:
            raise ValueError(f"分镜 {out.get('id')}/{ln['id']} 英文台词为空")
        ln["text"] = en_text
        # Drop Chinese spoken override so TTS reads the English line cleanly
        ln["spoken"] = None
        cue_map = row.get("cues") if isinstance(row.get("cues"), dict) else {}
        _ensure_cues_match_text(ln, {str(k): str(v) for k, v in cue_map.items()})

    return out


def translate_episode_to_english(
    source: ExplainerScript,
    *,
    episode_id: str | None = None,
    series_title: str = DEFAULT_EN_SERIES_TITLE,
    speaker: str = DEFAULT_EN_VOLC_SPEAKER,
    tts_provider: str = "volc",
    speech_rate: int = 0,
    tts_context: str = DEFAULT_EN_TTS_CONTEXT,
    on_log: Callable[[str], None] | None = None,
) -> ExplainerScript:
    """Create a standalone English `ExplainerScript` preserving structure, visuals, and cue IDs."""
    target_id = (episode_id or f"{source.episode_id}-en").strip()
    if on_log:
        on_log(f"[EN] 正在翻译元数据：{source.episode_id} -> {target_id}")
    meta = _translate_metadata(source, series_title)

    src_dict = source.model_dump(mode="python")
    en_scenes: list[dict[str, Any]] = []
    total = len(src_dict["scenes"])
    for idx, sc in enumerate(src_dict["scenes"], 1):
        if on_log:
            on_log(f"[EN] 正在改编分镜 {idx}/{total}：{sc.get('id')} ({sc.get('component')})")
        en_scenes.append(_translate_scene(sc, episode_title_en=meta["title"]))

    new_dict = {
        **src_dict,
        "episode_id": target_id,
        "language": "en",
        "series_title": series_title,
        "title": meta["title"],
        "cover_headline": meta["cover_headline"],
        "cover_highlight": meta["cover_highlight"],
        "cover_badge": meta["cover_badge"],
        "tts_provider": tts_provider,
        "default_speaker": speaker,
        "speech_rate": int(speech_rate),
        "tts_context": tts_context,
        "pronunciation_map": {},
        "scenes": en_scenes,
    }
    return ExplainerScript.model_validate(new_dict)
