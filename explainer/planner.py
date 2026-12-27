"""LLM-powered script generation and natural-language revision for the explainer pipeline."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

import llm_client
from broadcast import normalized
from explainer.alignment import check_script
from explainer.github_ingest import dossier_to_source_repo_meta, format_star_count
from explainer.pronunciation import resolve_spoken_text
from explainer.providers.base import default_speaker_for_provider
from explainer.schema import (
    REGISTERED_COMPONENTS,
    VALID_EXPLAINER_TTS_PROVIDERS,
    ExplainerScript,
    SourceRepoMeta,
    load_script,
    validate_scene_props,
)
from explainer.series import VALID_EDITORIAL_PRESETS, resolve_editorial_preset
from explainer.sfx import SUPPORTED_SFX

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_TTS_CONTEXT = (
    "请用标准大陆普通话、年轻清亮、干脆利落的硬核科技科普解说女声来讲述，语调自然克制不拖腔。"
)
DEFAULT_GITHUB_SERIES_TITLE = "3分钟开源拆解"
DEFAULT_GITHUB_DURATION_SEC = 180

LlmJsonFn = Callable[..., tuple[str, str]]

_IPA_RE = re.compile(r"[\u0250-\u02AF\u02B0-\u02FF\u0300-\u036F]")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_ASCII_WORD_RE = re.compile(r"[A-Za-z0-9]+")

_ZH_DIGITS: dict[str, int] = {
    "零": 0,
    "一": 1,
    "二": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
}

_SELF_REF_DURATION_RE = re.compile(
    r"(?:今天|本期|这期|本集|这集|本视频|这条视频|这个视频|接下来|下面)"
    r"(?:我们|就|来|一起|只需|只要|只|直接|带大家|带你)?"
    r"(?:用|花|大约|约|不到|短短|仅需|仅用)?\s*"
    r"(?P<num>\d+(?:\.\d+)?|[一二两三四五六七八九十半]+)\s*"
    r"(?P<unit>分钟|分(?=半)|秒钟?)(?P<half>半)?"
)

_EXPLAINER_DURATION_RE = re.compile(
    r"(?:用|花|只需|只要|仅需|仅用|不到|短短|^|[，,。！？：:\s])\s*"
    r"(?P<num>\d+(?:\.\d+)?|[一二两三四五六七八九十半]+)\s*"
    r"(?P<unit>分钟|分(?=半)|秒钟?)(?P<half>半)?(?:时间)?(?:内|里)?[，,\s]*"
    r"(?:带你|带大家|彻底|快速|一口气|讲清|讲透|拆解|拆开|看懂|搞懂|读懂|理解|掌握|学会|梳理|揭秘|聊聊|说完)"
)

_NEXT_EPISODE_TEASER_RE = re.compile(
    r"(?:下[一]?[集期回]|下[一个条]?视频|下集预告|下期预告|敬请期待)"
)

_NEXT_EPISODE_INLINE_RE = re.compile(
    r"(?:下[一]?[集期]预告|下[一]?[集期回](?:我们|我|带你|带大家|来|再来|继续|接着|讲|聊|拆|看|见|分享)|下[一个条]视频(?:我们|带你|讲|聊|拆|见))"
)

_WEAK_HOOK_PREFIX_RE = re.compile(
    r"^\s*(?:大家好|嗨大家好|哈喽大家好|你有没有想过|你有没有遇到过|你是否想过|今天我们来聊聊|今天我们聊聊|今天带你了解|本期我们来聊聊)"
)


def _format_duration_label(target_duration_sec: int) -> str:
    sec = max(1, int(target_duration_sec))
    if sec < 60:
        return f"{sec} 秒"
    if sec % 60 == 0:
        return f"{sec // 60} 分钟"
    return f"{sec / 60:.1f} 分钟"


def _parse_zh_number(token: str) -> float | None:
    clean = (token or "").strip()
    if not clean:
        return None
    if clean == "半":
        return 0.5
    try:
        return float(clean)
    except ValueError:
        pass
    if clean in _ZH_DIGITS:
        return float(_ZH_DIGITS[clean])
    if clean == "十":
        return 10.0
    if "十" in clean:
        left, _, right = clean.partition("十")
        tens = 1 if left == "" else _ZH_DIGITS.get(left)
        ones = 0 if right == "" else _ZH_DIGITS.get(right)
        if tens is not None and ones is not None:
            return float(tens * 10 + ones)
    return None


def _find_duration_mismatch_issues(
    script: ExplainerScript,
    target_duration_sec: int,
) -> list[str]:
    target_sec = float(max(1, int(target_duration_sec)))
    target_label = _format_duration_label(int(target_sec))
    tolerance = max(20.0, target_sec * 0.25)

    texts: list[str] = [script.title, script.cover_headline]
    for sc in script.scenes:
        if sc.title:
            texts.append(sc.title)
        for line in sc.lines:
            texts.append(line.text)
            if line.spoken:
                texts.append(line.spoken)

    seen_phrases: set[str] = set()
    issues: list[str] = []
    for txt in texts:
        if not txt:
            continue
        for regex in (_SELF_REF_DURATION_RE, _EXPLAINER_DURATION_RE):
            for match in regex.finditer(txt):
                val = _parse_zh_number(match.group("num"))
                if val is None:
                    continue
                if match.group("half"):
                    val += 0.5
                claimed_sec = val * 60.0 if match.group("unit").startswith("分") else val
                if abs(claimed_sec - target_sec) <= tolerance:
                    continue
                phrase = match.group(0).strip(" ，,。！？：:")
                if not phrase or phrase in seen_phrases:
                    continue
                seen_phrases.add(phrase)
                issues.append(
                    f"台词或标题中出现与目标时长不符的表述「{phrase}」"
                    f"（当前目标时长为 {target_label} / {int(target_sec)} 秒，请删除时长表述或改为与 {target_label} 一致）。"
                )
    return issues


def _find_next_episode_issues(script: ExplainerScript) -> list[str]:
    issues: list[str] = []
    seen: set[str] = set()

    def _add(msg: str) -> None:
        if msg not in seen:
            seen.add(msg)
            issues.append(msg)

    for s_idx, sc in enumerate(script.scenes):
        if sc.component == "TakeawaySheetScene":
            for key in ("nextEpisode", "footerNote", "headline"):
                val = str(sc.props.get(key) or "").strip()
                if val and _NEXT_EPISODE_TEASER_RE.search(val):
                    _add(
                        f"TakeawaySheetScene.props.{key} 包含下集预告「{val}」，请移除下集预告或改为独立总结金句。"
                    )
            if sc.subtitle and _NEXT_EPISODE_TEASER_RE.search(sc.subtitle):
                _add(
                    f"TakeawaySheetScene.subtitle 包含下集预告「{sc.subtitle}」，请改为本集总结。"
                )

        is_last_scene = s_idx == len(script.scenes) - 1
        for line in sc.lines:
            combined = f"{line.text} {line.spoken or ''}".strip()
            has_inline = bool(_NEXT_EPISODE_INLINE_RE.search(combined))
            has_end_teaser = is_last_scene and bool(_NEXT_EPISODE_TEASER_RE.search(combined))
            if has_inline or has_end_teaser:
                _add(
                    f"台词「{line.text}」包含下集预告/下一集引导语，本系列要求每集独立收尾，请删去该句或改为本集总结收束。"
                )
    return issues


def _find_editorial_preset_issues(
    script: ExplainerScript,
    editorial_preset: str | None,
) -> list[str]:
    clean = str(editorial_preset or "default").strip().lower()
    if clean not in ("counterintuitive", "oss_alt"):
        return []
    issues: list[str] = []
    if script.scenes and script.scenes[0].lines:
        first_line = (script.scenes[0].lines[0].text or "").strip()
        if _WEAK_HOOK_PREFIX_RE.search(first_line):
            issues.append(
                f"第 1 幕首句「{first_line[:24]}」使用了平淡铺垫开场，请直接用反常识结论或具体痛点冷启动（禁止「你有没有想过/遇到过」「今天我们来聊聊」「大家好」）。"
            )
    headline = (script.cover_headline or "").strip()
    if len(headline) > 14:
        issues.append(
            f"封面主标题 cover_headline「{headline}」偏长（{len(headline)} 字），请精简至 6~12 字以内以免手机端折行截断。"
        )
    return issues


def _check_narrative_constraints(
    script: ExplainerScript,
    *,
    target_duration_sec: int | None,
    editorial_preset: str | None = None,
) -> list[str]:
    issues: list[str] = []
    if target_duration_sec is not None:
        issues.extend(_find_duration_mismatch_issues(script, target_duration_sec))
    issues.extend(_find_next_episode_issues(script))
    issues.extend(_find_editorial_preset_issues(script, editorial_preset))
    return issues


def _strip_trailing_next_episode_lines(script: ExplainerScript) -> ExplainerScript:
    if not script.scenes:
        return script
    data = script.model_dump()
    last_lines = data["scenes"][-1]["lines"]
    changed = False
    while (
        len(last_lines) > 1
        and not last_lines[-1].get("cues")
        and _NEXT_EPISODE_TEASER_RE.search(
            f"{last_lines[-1].get('text') or ''} {last_lines[-1].get('spoken') or ''}"
        )
    ):
        last_lines.pop()
        changed = True
    if not changed:
        return script
    return ExplainerScript.model_validate(data)


def _contains_ipa(text: str) -> bool:
    return bool(_IPA_RE.search(text or ""))


def estimate_script_duration_sec(script: ExplainerScript) -> float:
    """Estimate total narrated duration (seconds) from resolved spoken text, holds, and scene pads."""
    rate_scale = 1.0 + max(-30, min(50, int(script.speech_rate))) / 100.0
    chars_per_sec = 5.6 * rate_scale
    total_sec = 0.0
    for scene in script.scenes:
        total_sec += float(scene.lead_in) + float(scene.tail_out)
        for line in scene.lines:
            spoken, _ = resolve_spoken_text(line.text, line.spoken, script.pronunciation_map)
            cjk_count = len(_CJK_RE.findall(spoken))
            ascii_units = len(_ASCII_WORD_RE.findall(spoken)) * 2.0
            units = max(1.0, float(cjk_count) + ascii_units)
            total_sec += units / chars_per_sec + float(line.hold)
    return round(total_sec, 2)


def _plan_duration_budget(target_duration_sec: int, speech_rate: int = 12) -> dict[str, int]:
    dur = max(20, int(target_duration_sec))
    rate_scale = 1.0 + max(-30, min(50, int(speech_rate))) / 100.0
    est_chars = max(140, int(dur * 5.6 * rate_scale))
    if dur <= 55:
        scene_count = 3
    elif dur <= 95:
        scene_count = 4
    elif dur <= 150:
        scene_count = 5
    elif dur <= 210:
        scene_count = 6
    elif dur <= 270:
        scene_count = 8
    elif dur <= 360:
        scene_count = 9
    else:
        scene_count = min(12, max(10, round(dur / 40)))
    min_lines_per_scene = max(2, round((est_chars / 28.0) / scene_count))
    max_tokens = max(4096, min(16384, int(dur * 42)))
    return {
        "est_chars": est_chars,
        "scene_count": scene_count,
        "min_lines_per_scene": min_lines_per_scene,
        "max_tokens": max_tokens,
    }


def llm_status() -> dict[str, Any]:
    """Return readiness summary for the configured studio LLM without leaking credentials."""
    load_dotenv(ROOT / ".env", override=False)
    cfg = llm_client.resolve_llm_config()
    return {
        "ready": bool(cfg["ready"]),
        "provider": str(cfg["provider"]),
        "model": str(cfg["model"]),
        "is_local": bool(cfg["is_local"]),
    }


def _extract_json_object(raw: str) -> dict[str, Any]:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9_-]*\s*\n?", "", text)
        text = re.sub(r"\n?```\s*$", "", text).strip()
    if "{" not in text:
        raise ValueError("模型未返回合法的 JSON 对象。")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        start = text.index("{")
        parsed, _ = json.JSONDecoder().raw_decode(text[start:])
    if not isinstance(parsed, dict):
        raise ValueError("模型返回的顶层 JSON 必须是对象。")
    return parsed


def _slugify_episode_id(
    prompt: str, episode_number: str, *, id_prefix: str = "ep"
) -> str:
    tokens = re.findall(r"[A-Za-z0-9]+", prompt.lower())
    # Drop pure short noise numbers if there are meaningful ascii tokens
    words = [t for t in tokens if len(t) >= 2 or not t.isdigit()][:3]
    slug = "-".join(words)[:28].strip("-")
    if not slug:
        slug = hashlib.sha1(prompt.encode("utf-8")).hexdigest()[:6]
    num_clean = re.sub(r"[^A-Za-z0-9]+", "", episode_number) or "02"
    prefix_clean = re.sub(r"[^A-Za-z0-9]+", "", id_prefix.lower()) or "ep"
    cand = f"{prefix_clean}{num_clean}-{slug}"
    return cand[:56].rstrip("-")


def next_episode_slot(
    episodes_dir: Path,
    prompt: str,
    *,
    series_title: str | None = None,
    id_prefix: str = "ep",
    reserved_ids: set[str] | None = None,
    reserved_numbers: set[int] | None = None,
) -> tuple[str, str]:
    """Pick the next available sequential `episode_number` and safe `episode_id`."""
    existing_ids: set[str] = set(reserved_ids or set())
    existing_nums: list[int] = list(reserved_numbers or set())
    target_series = series_title.strip() if series_title and series_title.strip() else None

    if target_series is None:
        for rid in existing_ids:
            m = re.search(r"\d+", rid)
            if m:
                existing_nums.append(int(m.group(0)))

    if episodes_dir.is_dir():
        for path in sorted(episodes_dir.glob("*.json")):
            try:
                sc = load_script(path)
                existing_ids.add(sc.episode_id)
                if target_series is not None and sc.series_title.strip() != target_series:
                    continue
                m = re.search(r"\d+", sc.episode_number)
                if m:
                    existing_nums.append(int(m.group(0)))
            except Exception:
                continue

    default_start = 1 if target_series is not None else 2
    next_num = (max(existing_nums) + 1) if existing_nums else default_start
    ep_num_str = f"{next_num:02d}"
    base_id = _slugify_episode_id(prompt, ep_num_str, id_prefix=id_prefix)
    cand = base_id
    suffix = 2
    while cand in existing_ids or (episodes_dir / f"{cand.replace('-', '_')}.json").exists():
        cand = f"{base_id}-{suffix}"
        suffix += 1
    return ep_num_str, cand


_VALID_SURFACES = frozenset({"paper", "dark_slate", "chalkboard", "scrapbook", "cinema"})
_VALID_CHROMES = frozenset({"editorial", "minimal", "none"})
_VALID_TRANSITIONS = frozenset({"none", "fade", "slide", "wipe", "flip"})
_VALID_MASCOT_POSITIONS = frozenset({"bottom_right", "bottom_left", "top_right"})
_VALID_MASCOT_POSES = frozenset({"point", "sweat", "sparkle", "shrug"})
_VALID_MOODS = frozenset(
    {"", "base", "explain", "excited", "sparkle", "think", "curious", "point", "sweat", "shrug"}
)

_DEFAULT_COMPONENT_STAGE: dict[str, dict[str, Any]] = {
    "TalkingHostScene": {"surface": "cinema", "chrome": "none", "transition": "fade"},
    "ChalkboardDiagramScene": {
        "surface": "chalkboard",
        "chrome": "minimal",
        "transition": "wipe",
        "mascot": {"enabled": True, "position": "bottom_right", "defaultPose": "point"},
    },
    "ScrapbookDeskScene": {
        "surface": "scrapbook",
        "chrome": "minimal",
        "transition": "slide",
        "mascot": {"enabled": True, "position": "bottom_right", "defaultPose": "point"},
    },
    "ThreeDMetricScene": {
        "surface": "dark_slate",
        "chrome": "minimal",
        "transition": "fade",
        "mascot": {"enabled": True, "position": "bottom_right", "defaultPose": "sparkle"},
    },
    "InteractiveRouterScene": {
        "surface": "dark_slate",
        "chrome": "minimal",
        "transition": "wipe",
        "mascot": {"enabled": True, "position": "bottom_right", "defaultPose": "point"},
    },
    "KineticTitleScene": {"surface": "dark_slate", "chrome": "none", "transition": "fade"},
}


def _clean_safe_rel_path(val: Any) -> str:
    if not isinstance(val, str):
        return ""
    norm_path = val.strip().replace("\\", "/")
    if not norm_path or norm_path.startswith("/") or ".." in Path(norm_path).parts:
        return ""
    return norm_path


def _clean_mascot_config(raw: Any, comp: str) -> dict[str, Any] | None:
    if comp == "TalkingHostScene":
        return None
    if raw is None:
        default_m = _DEFAULT_COMPONENT_STAGE.get(comp, {}).get("mascot")
        return dict(default_m) if isinstance(default_m, dict) else None
    if isinstance(raw, bool):
        return (
            {"enabled": True, "position": "bottom_right", "defaultPose": "point"}
            if raw
            else {"enabled": False}
        )
    if not isinstance(raw, dict):
        return None
    enabled = bool(raw.get("enabled", True))
    if not enabled:
        return {"enabled": False}
    pos = str(raw.get("position") or "bottom_right").strip()
    if pos not in _VALID_MASCOT_POSITIONS:
        pos = "bottom_right"
    pose = str(raw.get("defaultPose") or raw.get("pose") or "point").strip()
    if pose not in _VALID_MASCOT_POSES:
        pose = "point"
    cleaned: dict[str, Any] = {"enabled": True, "position": pos, "defaultPose": pose}
    if isinstance(raw.get("scale"), (int, float)) and not isinstance(raw.get("scale"), bool):
        cleaned["scale"] = max(0.5, min(1.5, float(raw["scale"])))
    if isinstance(raw.get("moodCues"), list):
        cues_out = []
        for mc in raw["moodCues"]:
            if not isinstance(mc, dict):
                continue
            p = str(mc.get("pose") or "").strip()
            if p not in _VALID_MASCOT_POSES:
                continue
            item: dict[str, Any] = {"pose": p}
            if isinstance(mc.get("frame"), (int, float)) and not isinstance(mc.get("frame"), bool):
                item["frame"] = int(mc["frame"])
            elif isinstance(mc.get("cue"), str) and mc["cue"].strip():
                item["cue"] = mc["cue"].strip()
            cues_out.append(item)
        if cues_out:
            cleaned["moodCues"] = cues_out
    return cleaned


def _fallback_component(
    name: str, scene_idx: int, total_scenes: int, props: Any = None
) -> str:
    clean = (name or "").strip()
    if clean in REGISTERED_COMPONENTS:
        return clean
    low = clean.lower()
    if any(k in low for k in ("host", "talking", "anchor")):
        return "TalkingHostScene"
    if any(k in low for k in ("chalk", "blackboard")):
        return "ChalkboardDiagramScene"
    if any(k in low for k in ("scrapbook", "desk", "archive", "timeline")):
        return "ScrapbookDeskScene"
    if any(k in low for k in ("threed", "3d", "ranking", "metric")):
        return "ThreeDMetricScene"
    if any(k in low for k in ("router", "gating", "dispatch")):
        return "InteractiveRouterScene"
    if any(k in low for k in ("kinetic", "chapter")):
        return "KineticTitleScene"
    if any(k in low for k in ("repo", "hero")):
        return "RepoHeroScene"
    if any(k in low for k in ("media", "showcase", "screenshot", "capture")):
        return "MediaShowcaseScene"
    if any(k in low for k in ("terminal", "cli", "quickstart", "shell")):
        return "TerminalDemoScene"
    if any(k in low for k in ("compare", "matrix", "versus")):
        return "CompareMatrixScene"
    if any(k in low for k in ("bar", "dist", "prob", "chart", "hist")):
        return "BarDistributionScene"
    if any(k in low for k in ("takeaway", "summary", "outro", "card", "sheet")):
        return "TakeawaySheetScene"
    if any(k in low for k in ("bug", "chat", "hook")):
        return "ChatBugScene"
    if any(k in low for k in ("title", "reveal", "intro")):
        return "TitleRevealScene"
    if any(k in low for k in ("token", "split")):
        return "TokenSplitScene"
    if isinstance(props, dict):
        if "stops" in props:
            return "ScrapbookDeskScene"
        if "experts" in props and ("scores" in props or "activeIndices" in props):
            return "InteractiveRouterScene"
        if "leftTitle" in props and "rightTitle" in props:
            return "ChalkboardDiagramScene"
        if "fullName" in props:
            return "RepoHeroScene"
        if "imageFile" in props or "calloutTitle" in props:
            return "MediaShowcaseScene"
        if "commands" in props:
            return "TerminalDemoScene"
        if "rows" in props and "leftLabel" in props:
            return "CompareMatrixScene"
    if scene_idx == 0:
        return "TitleRevealScene"
    if total_scenes >= 2 and scene_idx == total_scenes - 1:
        return "TakeawaySheetScene"
    return "AlgoStepBoardScene"


def _repair_scene_props(component: str, props: Any) -> dict[str, Any]:
    defaults = dict(REGISTERED_COMPONENTS[component]["default_props"])
    merged: dict[str, Any] = dict(props) if isinstance(props, dict) else {}
    if component == "TakeawaySheetScene":
        if "nextEpisode" in merged:
            val = str(merged.pop("nextEpisode") or "").strip()
            if (
                val
                and not _NEXT_EPISODE_TEASER_RE.search(val)
                and not str(merged.get("footerNote") or "").strip()
            ):
                merged["footerNote"] = val
        if _NEXT_EPISODE_TEASER_RE.search(str(merged.get("footerNote") or "")):
            merged["footerNote"] = ""
    if component == "TokenSplitScene":
        toks = merged.get("tokens")
        ids = merged.get("tokenIds")
        if isinstance(toks, list) and isinstance(ids, list) and len(toks) != len(ids):
            n = min(len(toks), len(ids))
            merged["tokens"] = toks[:n]
            merged["tokenIds"] = ids[:n]
    if component == "RepoHeroScene":
        if "fullName" in merged and (
            not isinstance(merged["fullName"], str) or not merged["fullName"].strip()
        ):
            merged["fullName"] = defaults["fullName"]
        for num_key in ("stars", "forks"):
            val = merged.get(num_key)
            if val is not None and (not isinstance(val, (int, float)) or isinstance(val, bool)):
                try:
                    merged[num_key] = int(str(val).replace(",", "").strip())
                except ValueError:
                    merged[num_key] = defaults[num_key]
        if "highlights" in merged and not isinstance(merged["highlights"], list):
            merged["highlights"] = list(defaults["highlights"])
    if component == "MediaShowcaseScene":
        for media_key in ("imageFile", "videoFile"):
            val = merged.get(media_key)
            if val is not None:
                if not isinstance(val, str):
                    merged[media_key] = ""
                else:
                    norm_path = val.strip().replace("\\", "/")
                    if norm_path.startswith("/") or ".." in Path(norm_path).parts:
                        merged[media_key] = ""
                    else:
                        merged[media_key] = norm_path
        if "fallbackBullets" in merged and not isinstance(merged["fallbackBullets"], list):
            merged["fallbackBullets"] = list(defaults["fallbackBullets"])
        if "focusRegion" in merged and not isinstance(merged["focusRegion"], dict):
            merged["focusRegion"] = dict(defaults["focusRegion"])
    if component == "TerminalDemoScene":
        cmds = merged.get("commands")
        if not isinstance(cmds, list) or not cmds:
            merged["commands"] = list(defaults["commands"])
        else:
            cleaned_cmds = []
            for idx, item in enumerate(cmds):
                if isinstance(item, dict) and str(item.get("cmd") or "").strip():
                    out_raw = item.get("output")
                    if isinstance(out_raw, str):
                        out_lines = [line for line in out_raw.splitlines() if line.strip()]
                    elif isinstance(out_raw, list):
                        out_lines = [str(line) for line in out_raw]
                    else:
                        out_lines = []
                    cleaned_cmds.append(
                        {
                            "cue": str(item.get("cue") or f"cmd_{idx + 1}"),
                            "prompt": str(item.get("prompt") or "$"),
                            "cmd": str(item.get("cmd")).strip(),
                            "output": out_lines,
                            "note": str(item.get("note") or "").strip(),
                        }
                    )
            merged["commands"] = cleaned_cmds or list(defaults["commands"])
    if component == "CompareMatrixScene":
        rows = merged.get("rows")
        if not isinstance(rows, list) or not rows:
            merged["rows"] = list(defaults["rows"])
        else:
            cleaned_rows = [
                row
                for row in rows
                if isinstance(row, dict) and str(row.get("dimension") or "").strip()
            ]
            merged["rows"] = cleaned_rows or list(defaults["rows"])
    if component == "TalkingHostScene":
        if "stats" in merged and not isinstance(merged["stats"], list):
            merged["stats"] = []
        elif isinstance(merged.get("stats"), list):
            merged["stats"] = [s for s in merged["stats"] if isinstance(s, dict)][:2]
        if "bullets" in merged and not isinstance(merged["bullets"], list):
            merged["bullets"] = []
        elif isinstance(merged.get("bullets"), list):
            merged["bullets"] = [str(b).strip() for b in merged["bullets"] if str(b).strip()][:4]
        if not str(merged.get("character") or "").strip():
            merged["character"] = "momo"
    if component == "ChalkboardDiagramScene":
        for art_key in ("leftArt", "rightArt"):
            if art_key in merged:
                merged[art_key] = _clean_safe_rel_path(merged.get(art_key))
        for pts_key in ("leftPoints", "rightPoints"):
            if pts_key in merged:
                raw_pts = merged.get(pts_key)
                merged[pts_key] = (
                    [str(x).strip() for x in raw_pts if str(x).strip()][:4]
                    if isinstance(raw_pts, list)
                    else []
                )
    if component == "ScrapbookDeskScene":
        raw_stops = merged.get("stops")
        if isinstance(raw_stops, list):
            cleaned_stops = []
            for idx, st in enumerate(raw_stops[:8]):
                if not isinstance(st, dict):
                    continue
                item = dict(st)
                item["id"] = str(item.get("id") or f"stop_{idx + 1}").strip()
                item["year"] = str(item.get("year") or f"#{idx + 1:02d}").strip()
                item["title"] = str(item.get("title") or "").strip() or f"节点 {idx + 1}"
                item["body"] = str(item.get("body") or "").strip()
                if "imageFile" in item:
                    item["imageFile"] = _clean_safe_rel_path(item.get("imageFile"))
                cleaned_stops.append(item)
            merged["stops"] = cleaned_stops
        elif "stops" in merged:
            merged["stops"] = list(defaults["stops"])
    if component == "ThreeDMetricScene":
        if merged.get("mode") not in (None, "paradox", "balance", "ranking"):
            merged["mode"] = "ranking" if isinstance(merged.get("bars"), list) else "paradox"
        if "bars" in merged:
            raw_bars = merged.get("bars")
            if isinstance(raw_bars, list):
                cleaned_bars = []
                for idx, bar in enumerate(raw_bars[:7]):
                    if not isinstance(bar, dict):
                        continue
                    label = str(bar.get("label") or bar.get("name") or f"项目 {idx + 1}").strip()
                    raw_val = bar.get("value", bar.get("score", bar.get("pct", 0)))
                    try:
                        val = float(raw_val)
                    except (TypeError, ValueError):
                        val = float(max(10, 90 - idx * 12))
                    item = dict(bar)
                    item["label"] = label
                    item["value"] = val
                    cleaned_bars.append(item)
                merged["bars"] = cleaned_bars
            else:
                merged.pop("bars", None)
    if component == "InteractiveRouterScene":
        if "experts" in merged:
            raw_exp = merged.get("experts")
            merged["experts"] = (
                [str(e).strip() for e in raw_exp if str(e).strip()][:8]
                if isinstance(raw_exp, list)
                else list(defaults["experts"])
            )
        if "scores" in merged:
            raw_sc = merged.get("scores")
            if isinstance(raw_sc, list):
                cleaned_sc = []
                for s in raw_sc[:8]:
                    try:
                        cleaned_sc.append(float(s))
                    except (TypeError, ValueError):
                        cleaned_sc.append(0.05)
                merged["scores"] = cleaned_sc
            else:
                merged.pop("scores", None)

    errors = validate_scene_props(component, merged)
    if not errors:
        return merged
    # Replace malformed required structural keys from registered template defaults
    if component == "AlgoStepBoardScene" and (
        not isinstance(merged.get("steps"), list) or not merged.get("steps")
    ):
        merged["steps"] = list(defaults["steps"])
    if component == "BarDistributionScene" and (
        not isinstance(merged.get("bars"), list) or not merged.get("bars")
    ):
        merged["bars"] = list(defaults["bars"])
    if component == "TakeawaySheetScene" and (
        not isinstance(merged.get("cards"), list) or not merged.get("cards")
    ):
        merged["cards"] = list(defaults["cards"])
    if validate_scene_props(component, merged):
        structural = {
            "steps",
            "bars",
            "cards",
            "codeLines",
            "tokens",
            "tokenIds",
            "commands",
            "rows",
            "highlights",
            "fallbackBullets",
            "focusRegion",
            "stops",
            "experts",
            "scores",
            "stats",
            "bullets",
        }
        return {**defaults, **{k: v for k, v in merged.items() if k not in structural}}
    return merged


def _clean_sfx(name: Any) -> str | None:
    if not name or not isinstance(name, str):
        return None
    clean = name.strip()
    return clean if clean in SUPPORTED_SFX else None


def _extract_clean_media_intent(raw_sc: dict[str, Any]) -> dict[str, Any] | None:
    raw = raw_sc.get("media_intent")
    if not isinstance(raw, dict) and isinstance(raw_sc.get("props"), dict):
        raw = raw_sc["props"].get("media_intent")
    if not isinstance(raw, dict):
        return None
    mode = str(raw.get("mode") or "search").strip().lower()
    if mode not in ("search", "arxiv_paper", "web_screenshot", "web_scroll"):
        mode = "search"
    query = str(raw.get("query") or "").strip()[:160]
    fallback_query = str(raw.get("fallback_query") or "").strip()[:160]
    prefer_kind = str(raw.get("prefer_kind") or "any").strip().lower()
    if prefer_kind not in ("image", "video", "any"):
        prefer_kind = "any"
    url = str(raw.get("url") or "").strip()[:500]
    if url and not url.lower().startswith(("http://", "https://")):
        url = ""
    if not query and not url:
        return None
    return {
        "mode": mode,
        "query": query,
        "fallback_query": fallback_query,
        "prefer_kind": prefer_kind,
        "url": url,
    }


def _format_media_inventory_prompt(media_assets: list[dict[str, Any]] | None) -> str:
    if not media_assets:
        return ""
    lines: list[str] = []
    for idx, item in enumerate(media_assets[:16], start=1):
        rel = str(item.get("studio_rel") or "").strip()
        if not rel:
            continue
        kind = str(item.get("kind") or "image")
        title = str(item.get("title") or item.get("filename") or rel).strip()
        summary = str(item.get("vision_summary") or "").strip()
        note = str(item.get("note") or "").strip()
        dur = float(item.get("duration_sec") or 0.0)
        parts = [f"[{idx}] 路径=`{rel}`", f"类型={'视频' if kind == 'video' else '图片'}"]
        if dur > 0:
            parts.append(f"时长={dur:.1f}s")
        parts.append(f"标题={title}")
        if summary:
            parts.append(f"画面内容={summary}")
        if note:
            parts.append(f"用户备注={note}")
        lines.append("  - " + " | ".join(parts))
    return "\n".join(lines)


def _ground_episode_media_script(
    script: ExplainerScript,
    media_assets: list[dict[str, Any]] | None,
    *,
    preserve_paths: set[str] | None = None,
) -> ExplainerScript:
    """Validate LLM-referenced `imageFile`/`videoFile` against real episode media & enrich metadata."""
    by_rel: dict[str, dict[str, Any]] = {}
    for item in media_assets or []:
        rel = str(item.get("studio_rel") or "").strip()
        if rel:
            by_rel[rel] = item
    allowed_paths = set(by_rel.keys()) | set(preserve_paths or set())

    data = script.model_dump()
    for sc in data["scenes"]:
        props = dict(sc.get("props") or {})
        img_rel = str(props.get("imageFile") or "").strip()
        vid_rel = str(props.get("videoFile") or "").strip()
        if img_rel and img_rel not in allowed_paths:
            props["imageFile"] = ""
            img_rel = ""
        if vid_rel and vid_rel not in allowed_paths:
            props["videoFile"] = ""
            vid_rel = ""

        bound_rel = vid_rel or img_rel
        asset = by_rel.get(bound_rel)
        if asset is not None:
            is_vid = asset.get("kind") == "video"
            if is_vid:
                props["videoFile"] = asset["studio_rel"]
                props["imageFile"] = ""
                if float(asset.get("duration_sec") or 0.0) > 0:
                    props["videoDurationSec"] = float(asset["duration_sec"])
                if not props.get("layout"):
                    props["layout"] = "full"
            else:
                props["imageFile"] = asset["studio_rel"]
                props["videoFile"] = ""
            if asset.get("source_url") and not props.get("browserUrl"):
                props["browserUrl"] = asset["source_url"]
            if (asset.get("attribution") or asset.get("license")) and not props.get("sourceLabel"):
                props["sourceLabel"] = asset.get("attribution") or asset.get("license")
            if asset.get("title") and not props.get("caption"):
                props["caption"] = asset["title"]
        if sc.get("component") == "ScrapbookDeskScene" and isinstance(props.get("stops"), list):
            for st in props["stops"]:
                if not isinstance(st, dict):
                    continue
                st_img = str(st.get("imageFile") or "").strip()
                if st_img and not st_img.startswith("characters/") and st_img not in allowed_paths:
                    st["imageFile"] = ""
        if sc.get("component") == "ChalkboardDiagramScene":
            for art_key in ("leftArt", "rightArt"):
                art_rel = str(props.get(art_key) or "").strip()
                if art_rel and not art_rel.startswith("characters/") and art_rel not in allowed_paths:
                    props[art_key] = ""
        sc["props"] = props
    return ExplainerScript.model_validate(data)


def _sanitize_script_payload(
    raw_obj: dict[str, Any],
    *,
    episode_id: str,
    episode_number: str,
    series_title: str,
    default_speaker: str,
    tts_provider: str,
    speech_rate: int,
    tts_context: str,
    bgm_enabled: bool = True,
    bgm_gain: float = 0.22,
    visual_style: str = "studio",
    studio_character: str = "momo",
    studio_mascot: bool = True,
    studio_transitions: bool = True,
    source_repo: SourceRepoMeta | dict[str, Any] | None = None,
    extracted_intents: dict[str, dict[str, Any]] | None = None,
) -> ExplainerScript:
    eff_visual_style = "classic" if str(visual_style or "").strip().lower() == "classic" else "studio"
    eff_char = (studio_character or "momo").strip() or "momo"
    eff_mascot = bool(studio_mascot) and eff_visual_style == "studio"
    eff_transitions = bool(studio_transitions) and eff_visual_style == "studio"
    title = str(raw_obj.get("title") or "").strip() or "AI 原理解说"
    pron_map_raw = raw_obj.get("pronunciation_map")
    pron_map: dict[str, str] = {}
    if isinstance(pron_map_raw, dict):
        for k, v in pron_map_raw.items():
            ks = str(k).strip()
            vs = str(v).strip()
            if ks and vs and not _contains_ipa(vs):
                pron_map[ks] = vs

    raw_scenes = raw_obj.get("scenes")
    if not isinstance(raw_scenes, list) or not raw_scenes:
        raise ValueError("生成的脚本缺少至少 1 个 scenes 分镜。")

    seen_scene_ids: set[str] = set()
    clean_scenes: list[dict[str, Any]] = []
    total_raw = len(raw_scenes)

    for s_idx, raw_sc in enumerate(raw_scenes):
        if not isinstance(raw_sc, dict):
            continue
        raw_sid = re.sub(r"[^A-Za-z0-9_-]+", "_", str(raw_sc.get("id") or f"s{s_idx + 1:02d}")).strip("_")
        sid = raw_sid or f"s{s_idx + 1:02d}"
        if sid in seen_scene_ids:
            sid = f"{sid}_{s_idx + 1}"
        seen_scene_ids.add(sid)

        comp = _fallback_component(
            str(raw_sc.get("component") or ""),
            s_idx,
            total_raw,
            props=raw_sc.get("props"),
        )
        if eff_visual_style == "classic" and comp == "TalkingHostScene":
            comp = "TitleRevealScene" if s_idx == 0 else "AlgoStepBoardScene"
        intent = _extract_clean_media_intent(raw_sc)
        if intent is not None and extracted_intents is not None:
            extracted_intents[sid] = intent
        raw_props = (
            dict(raw_sc["props"])
            if isinstance(raw_sc.get("props"), dict)
            else raw_sc.get("props")
        )
        if isinstance(raw_props, dict):
            raw_props.pop("media_intent", None)
        props = _repair_scene_props(comp, raw_props)

        raw_lines = raw_sc.get("lines")
        if not isinstance(raw_lines, list) or not raw_lines:
            raise ValueError(
                f"分镜 '{sid}' 缺少非空 lines 口播数组（每幕需包含 3-6 条 lines[].text）。"
            )

        seen_line_ids: set[str] = set()
        seen_cue_ids: set[str] = set()
        clean_lines: list[dict[str, Any]] = []

        for l_idx, raw_line in enumerate(raw_lines):
            if not isinstance(raw_line, dict):
                continue
            text = str(raw_line.get("text") or "").strip()
            if not text:
                continue
            lid_raw = re.sub(
                r"[^A-Za-z0-9_-]+", "_", str(raw_line.get("id") or f"l{s_idx + 1}_{l_idx + 1}")
            ).strip("_")
            lid = lid_raw or f"l{s_idx + 1}_{l_idx + 1}"
            if lid in seen_line_ids:
                lid = f"{lid}_{l_idx + 1}"
            seen_line_ids.add(lid)

            spoken_raw = raw_line.get("spoken")
            explicit_spoken = (
                str(spoken_raw).strip()
                if isinstance(spoken_raw, str)
                and spoken_raw.strip()
                and not _contains_ipa(spoken_raw)
                else None
            )
            resolved_spoken, _ = resolve_spoken_text(text, explicit_spoken, pron_map)
            spoken_norm = normalized(resolved_spoken)

            clean_cues: list[dict[str, Any]] = []
            search_cursor = 0
            for c_idx, raw_cue in enumerate(raw_line.get("cues") or []):
                if not isinstance(raw_cue, dict):
                    continue
                match_txt = str(raw_cue.get("match") or "").strip()
                if not match_txt:
                    continue
                needle = normalized(match_txt)
                if not needle:
                    continue
                pos = spoken_norm.find(needle, search_cursor)
                if pos < 0:
                    pos = spoken_norm.find(needle)
                if pos < 0:
                    continue
                search_cursor = pos + len(needle)

                cid_raw = re.sub(
                    r"[^A-Za-z0-9_-]+", "_", str(raw_cue.get("id") or f"cue_{s_idx + 1}_{len(seen_cue_ids) + 1}")
                ).strip("_")
                cid = cid_raw or f"cue_{c_idx + 1}"
                if cid in seen_cue_ids:
                    cid = f"{cid}_{len(seen_cue_ids) + 1}"
                seen_cue_ids.add(cid)
                clean_cues.append(
                    {
                        "id": cid,
                        "match": match_txt,
                        "sfx": _clean_sfx(raw_cue.get("sfx")),
                    }
                )

            try:
                hold = max(0.05, min(3.0, float(raw_line.get("hold") if raw_line.get("hold") is not None else 0.20)))
            except (TypeError, ValueError):
                hold = 0.20

            mood_raw = str(raw_line.get("mood") or "").strip().lower()
            clean_mood = mood_raw if mood_raw in _VALID_MOODS else ""

            clean_lines.append(
                {
                    "id": lid,
                    "text": text,
                    "spoken": explicit_spoken,
                    "direction": str(raw_line.get("direction") or "").strip(),
                    "mood": clean_mood,
                    "hold": round(hold, 2),
                    "sfx_at_start": _clean_sfx(raw_line.get("sfx_at_start")),
                    "cues": clean_cues,
                }
            )

        if not clean_lines:
            raise ValueError(
                f"分镜 '{sid}' 的 lines 数组为空或缺少有效的 text 口播内容。"
            )

        try:
            lead_in = max(0.0, min(2.0, float(raw_sc.get("lead_in") if raw_sc.get("lead_in") is not None else 0.12)))
        except (TypeError, ValueError):
            lead_in = 0.12
        try:
            tail_out = max(0.1, min(3.0, float(raw_sc.get("tail_out") if raw_sc.get("tail_out") is not None else 0.26)))
        except (TypeError, ValueError):
            tail_out = 0.26

        if eff_visual_style == "classic":
            clean_surface = None
            clean_chrome = None
            clean_transition = None
            clean_mascot = None
        else:
            stage_defaults = _DEFAULT_COMPONENT_STAGE.get(comp, {})
            raw_surface = str(raw_sc.get("surface") or "").strip().lower()
            clean_surface = (
                raw_surface if raw_surface in _VALID_SURFACES else stage_defaults.get("surface")
            )
            raw_chrome = str(raw_sc.get("chrome") or "").strip().lower()
            clean_chrome = (
                raw_chrome if raw_chrome in _VALID_CHROMES else stage_defaults.get("chrome")
            )
            raw_transition = str(raw_sc.get("transition") or "").strip().lower()
            if not eff_transitions:
                clean_transition = None
            elif raw_transition in _VALID_TRANSITIONS:
                clean_transition = raw_transition
            elif s_idx > 0 and stage_defaults.get("transition"):
                clean_transition = stage_defaults["transition"]
            else:
                clean_transition = None
            clean_mascot = (
                _clean_mascot_config(raw_sc.get("mascot"), comp) if eff_mascot else None
            )
            if isinstance(clean_mascot, dict) and clean_mascot.get("enabled"):
                clean_mascot["character"] = eff_char
            if comp == "TalkingHostScene":
                props["character"] = eff_char

        clean_scenes.append(
            {
                "id": sid,
                "component": comp,
                "chapter": str(raw_sc.get("chapter") or f"{s_idx + 1:02d} · 核心解析").strip(),
                "title": str(raw_sc.get("title") or "").strip(),
                "subtitle": str(raw_sc.get("subtitle") or "").strip(),
                "props": props,
                "lines": clean_lines,
                "surface": clean_surface,
                "chrome": clean_chrome,
                "transition": clean_transition,
                "mascot": clean_mascot,
                "transition_sfx": _clean_sfx(raw_sc.get("transition_sfx")),
                "lead_in": round(lead_in, 2),
                "tail_out": round(tail_out, 2),
            }
        )

    cover_headline = str(raw_obj.get("cover_headline") or title).strip()[:28]
    cover_highlight = str(raw_obj.get("cover_highlight") or "").strip()[:12]
    cover_badge = str(raw_obj.get("cover_badge") or f"{series_title} · EP{episode_number}").strip()[:28]

    if isinstance(source_repo, SourceRepoMeta):
        repo_meta_dict = source_repo.model_dump()
    elif isinstance(source_repo, dict):
        repo_meta_dict = SourceRepoMeta.model_validate(source_repo).model_dump()
    else:
        repo_meta_dict = None

    assembled = {
        "episode_id": episode_id,
        "series_title": str(raw_obj.get("series_title") or series_title).strip(),
        "episode_number": str(raw_obj.get("episode_number") or episode_number).strip(),
        "title": title,
        "cover_headline": cover_headline,
        "cover_highlight": cover_highlight,
        "cover_badge": cover_badge,
        "fps": 30,
        "width": 1920,
        "height": 1080,
        "tts_provider": tts_provider if tts_provider in VALID_EXPLAINER_TTS_PROVIDERS else "volc",
        "default_speaker": default_speaker,
        "speech_rate": int(speech_rate),
        "tts_context": tts_context,
        "bgm_enabled": bool(bgm_enabled),
        "bgm_gain": float(bgm_gain),
        "bgm_path": None,
        "visual_style": eff_visual_style,
        "studio_character": eff_char,
        "studio_mascot": eff_mascot,
        "studio_transitions": eff_transitions,
        "pronunciation_map": pron_map,
        "source_repo": repo_meta_dict,
        "scenes": clean_scenes,
    }
    return ExplainerScript.model_validate(assembled)


def _component_catalog_guide() -> str:
    parts: list[str] = []
    for name, info in REGISTERED_COMPONENTS.items():
        parts.append(
            f"- {name} ({info['label']}): {info['description']}\n"
            f"  默认 cues: {json.dumps(info['default_cues'], ensure_ascii=False)}\n"
            f"  props 示例: {json.dumps(info['default_props'], ensure_ascii=False)}"
        )
    return "\n".join(parts)


def _editorial_preset_guidance(editorial_preset: str, *, is_github: bool = False) -> str:
    clean = str(editorial_preset or "default").strip().lower()
    if clean == "counterintuitive":
        return (
            "\n\n【栏目专属爆款编导策略 · 反直觉科普（高点击高完播）】\n"
            "- 黄金前 5 秒铁律：严禁以「你有没有想过…」「你有没有遇到过…」「今天我们来聊聊…」「大家好…」等平淡播音腔开场！第 1 句必须直接甩出大众日常遇到的诡异体感、翻车现场或强反常识结论（如「花钱充的顶级 AI，聊到三十轮为什么突然失忆？」），先钩住好奇心。\n"
            "- 去学术词条化破案结构：禁止从枯燥论文名词或公式直接讲起；请按「反常识现象 → 人们常见错误直觉 → 底层破案真相（配对比/数据反差/流程图）→ 普通人立刻能用的 2~3 条避坑直觉」推进，让非专业观众也能一口气听爽。\n"
            "- 爆款标题与短封面：`title` 必须突出日常痛点或反常识冲突（避免论文式标题）；`cover_headline` 严格控制在 6~12 个汉字，短促有力、避免手机端折行截断。\n"
            "- 互动收尾：结尾总结直觉后，自然抛出 1 句低门槛评论区共鸣提问（如「你在用 AI 或数码产品时还遇到过哪种离谱现象？打在评论区聊聊」），严禁出现「下集/下期预告」。"
        )
    if clean == "oss_alt":
        if is_github:
            return (
                "\n\n【栏目专属爆款编导策略 · 开源平替单品拆解（高收藏高转发）】\n"
                "- 黄金前 5 秒痛点直击：第 1 幕开篇第一句先戳破它所平替的收费商业软件/高价订阅/广告弹窗痛点，再亮出本仓库的免费、开源协议与 Star 信任背书。\n"
                "- 大众实用抄作业视角：不止面向程序员，要让大学生、打工人和数码玩家都能立刻看懂「它平替了谁、能省多少钱、实操界面长什么样、装上就能用的上手方式」；第 5 幕重点用 `CompareMatrixScene` 或 `ChalkboardDiagramScene` 呈现「商业收费软件 vs 这款开源平替」在价格、隐私、广告、速度与真实局限上的客观 PK。\n"
                "- 爆款标题、短封面与互动收尾：`title` 突出「告别收费会员 / 免费开源平替 / 平替 XX 神器」；`cover_headline` 严格控制在 6~12 个汉字；第 6 幕结尾明确给出「适合谁 / 注意事项」，提醒观众「仓库地址放在简介区，建议先点赞收藏防走丢」，并自然问一句「你电脑里最想找开源平替的收费软件是哪款？打在评论区聊聊」，严禁出现「下集/下期预告」。"
            )
        return (
            "\n\n【栏目专属爆款编导策略 · 开源平替专题/合集（高收藏高转发）】\n"
            "- 黄金前 5 秒痛点直击：严禁平淡铺垫！第 1 句直接戳破商业软件高价订阅、广告弹窗、功能阉割等真实痛点，迅速甩出免费开源平替方案。\n"
            "- 大众实用抄作业结构：面向大学生、打工人与数码玩家，讲清「平替了哪款收费软件 → 核心能省什么钱/解决什么痛点 → 真实对比与底层亮点 → 上手门槛与客观局限（绝不无脑吹）」；优先用 `CompareMatrixScene` / `ChalkboardDiagramScene` 展示「收费商业版 vs 开源平替（价格/广告/隐私/跨平台/速度）」直观 PK。\n"
            "- 爆款标题、短封面与互动收尾：`title` 突出「告别收费会员 / 免费开源平替 / 宝藏神器」；`cover_headline` 严格控制在 6~12 个汉字，避免手机端折行；结尾用 `TakeawaySheetScene` 给出可直接截图的「抄作业清单」，提醒「项目名与地址放在简介区，建议点赞收藏防走丢」，并自然问一句「你电脑里最想找开源平替的收费软件是哪款？打在评论区聊聊」，严禁出现「下集/下期预告」。"
        )
    return ""


def _build_system_prompt(
    target_duration_sec: int,
    speech_rate: int = 12,
    *,
    media_assets: list[dict[str, Any]] | None = None,
    allow_auto_media: bool = False,
    visual_style: str = "studio",
    editorial_preset: str = "default",
) -> str:
    budget = _plan_duration_budget(target_duration_sec, speech_rate)
    dur_label = _format_duration_label(target_duration_sec)
    est_chars = budget["est_chars"]
    min_chars = int(est_chars * 0.92)
    max_chars = int(est_chars * 1.1)
    scene_count = budget["scene_count"]
    min_lines = budget["min_lines_per_scene"]
    max_lines = min_lines + 2
    media_inventory = _format_media_inventory_prompt(media_assets)
    media_guidance = ""
    if media_inventory:
        media_guidance += (
            "\n\n用户前置准备的可直接引用真实素材清单（请尽量把它们安排进适合的 `MediaShowcaseScene` 分镜并围绕其内容撰写口播；"
            "`imageFile` 或 `videoFile` 必须严格复制下列路径，严禁自行编造不存在的文件路径）：\n"
            + media_inventory
        )
    if allow_auto_media:
        media_guidance += (
            "\n\n智能外部素材检索能力（重要）："
            + (
                f"本片共 {scene_count} 幕，请**务必在视觉合适处安排 1~2 幕**（不要放在片尾 `TakeawaySheetScene`）使用 `MediaShowcaseScene` 配真实外部画面"
                if scene_count >= 4
                else "若题材适合真实画面，请安排 1 幕 `MediaShowcaseScene` 配外部画面"
            )
            + "（保持 `props.imageFile` 和 `props.videoFile` 为 `\"\"`，并填写 2~3 条 `props.fallbackBullets` 以防回退），"
            "同时在该分镜 JSON 对象上附加 `\"media_intent\"`：\n"
            "  - 若分镜涉及历史里程碑、经典模型或原始论文（如 Switch Transformer / GShard / Attention / RoPE / FlashAttention / ResNet 等），优先设置 `"
            '"media_intent": {"mode": "arxiv_paper", "query": "英文论文标题或核心术语", "fallback_query": "通用英文视觉词", "prefer_kind": "image"}`'
            "；\n"
            "  - 若分镜涉及芯片、GPU 集群、算力数据中心、实验室或真实设备/科学现象，设置 `"
            '"media_intent": {"mode": "search", "query": "2~4个具体英文实拍检索词", "fallback_query": "备用英文词", "prefer_kind": "image | video | any"}`'
            "；\n"
            "  - 若提示词给出了明确的公开网页链接需要展示截图或滚动录屏，设置 `"
            '"media_intent": {"mode": "web_screenshot | web_scroll", "query": "页面主题词", "url": "https://...", "prefer_kind": "any"}`'
            "。\n"
            "对于纯公式推导、权重分布图或原理对照幕，仍使用手绘图表组件，避免全片堆砌无关图片。"
        )
    intent_schema_hint = (
        '\n      "media_intent": {"mode": "arxiv_paper | search", "query": "可选，仅当使用 MediaShowcaseScene 需自动找图/论文时填写", "fallback_query": "备用英文词", "prefer_kind": "image | video | any"},'
        if allow_auto_media
        else ""
    )
    style_directive = (
        """2. 极简暖白手记风编导（经典无人物模式）：
   - 全片保持经典暖白网格纸与极简手绘图表风格，**不要使用 `TalkingHostScene`**，也无需输出 `surface` / `mascot` / `transition` 字段；
   - 优先使用 `ChatBugScene`、`TitleRevealScene`、`TokenSplitScene`、`AlgoStepBoardScene`、`BarDistributionScene`、`CompareMatrixScene`、`MediaShowcaseScene`、`TakeawaySheetScene` 完成清晰硬核推导。"""
        if str(visual_style or "").strip().lower() == "classic"
        else """2. 多画布高密度视觉切换（杜绝单调 PPT）：
   - **优先用好 6 个旗舰动态组件**：开篇第 1 幕强烈推荐使用 `TalkingHostScene`（虚拟书桌动漫主播快节奏破题 + 右侧 2 张动态数字卡，`surface: "cinema"`, `chrome: "none"`；**单幕口播尽量精炼控制在 12~20 秒 / 3~4 句内**，抛出反差痛点后迅速切入高密度动态视觉分镜，避免正脸连续独白超过 25 秒）；
   - 机制对比/新旧路线对决使用 `ChalkboardDiagramScene`（绿板粉笔闪电分屏，`surface: "chalkboard"`，直接填 `leftIcon/leftPoints` 和 `rightIcon/rightPoints`，无需填图片路径）；
   - 历史脉络/多阶段档案使用 `ScrapbookDeskScene`（2.5D 摄像机推拉摇移剪报桌，`surface: "scrapbook"`，无需填 x/y 坐标，系统自动排版）；
   - 规模反差/核心榜单指标/负载均衡对比使用 `ThreeDMetricScene`（暗黑等轴测 3D 柱阵，`surface: "dark_slate"`，通用指标请用 `mode: "ranking"` + `bars` + 可选 `sideCards`）；
   - 调度/路由/过滤机制使用 `InteractiveRouterScene`（暗黑粒子流与评分锁定，`surface: "dark_slate"`）；
   - 章节强转折使用 `KineticTitleScene`（电影级大字转场，`surface: "dark_slate"`），中段可穿插 1 幕 `TalkingHostScene` 主播回归拉回节奏，结尾用 `TakeawaySheetScene` 或 `TalkingHostScene` 收束。
   - **画布防重复**：相邻两幕尽量切换不同 `surface`（`cinema` / `chalkboard` / `dark_slate` / `scrapbook` / `paper`），并为第 2 幕起的每个分镜指定顺滑 `transition`（`"fade" | "slide" | "wipe"`）及合适 `transition_sfx`（如 `whoosh`、`chalk_draw`、`comic_pop`、`stamp_hit`、`sparkle`）。
   - **角色与情绪驱动**：在每句台词填写 `mood`（`"explain" | "excited" | "think" | "sweat" | "sparkle" | "shrug"`），用于驱动主播姿势切换与非主播分镜角落 Q 版贴纸（`mascot: {"enabled": true, "position": "bottom_right", "defaultPose": "point|sweat|sparkle|shrug"}`）的实时互动！"""
    )
    return f"""你是顶级「AI / 计算机原理 / 技术史」科普动画导演（对标 B 站百万播硬核科普视觉节奏），负责把用户的主题提示词编排成一套【{"经典暖白手记风" if str(visual_style or "").strip().lower() == "classic" else "多画布动态演播室"} · 1080p】Audio-First 分镜剧本 JSON（仅输出严格 JSON 对象，不要任何多余解释）。

美学与视觉编导准则：
1. 主攻 B 站：开篇前 5 秒必须抛出反直觉现象/痛点提问抓人（Hook），中段按演进脉络结合具体年份、代表事件、数字与直观视觉隐喻把机制讲深讲透，结尾凝练 2~3 条工程直觉独立收束全片。严禁在台词、标题或总结卡片中出现「下集预告 / 下一集 / 下期我们讲...」等预告语，每集必须完整独立收尾。
{style_directive}
3. 时长与字数预算（重要）：目标成片约 {dur_label}（{target_duration_sec} 秒）。全片所有分镜 `lines[].text` 的总字数必须达到 {min_chars}~{max_chars} 字！请规划 {scene_count} 个分镜，每幕安排 {min_lines}~{max_lines} 句口播，每句 20~42 字、干脆有停顿感（hold 0.18~0.32s）。切忌偷懒只写几句短话导致视频不到目标时长！同时注意：尽量不要在口播或标题中硬写「今天用 X 分钟 / X 秒带你…」；如果确实提到视频时长，必须严格与本次目标时长「{dur_label}」一致，绝不可写成其他时长。
4. 发音保真：展示字幕 text 里可以自然保留 `9.11`、`3.14`、`105.3%`；严禁在 `pronunciation_map` 或 `spoken` 中输出任何国际音标（IPA，如 `vaɪb`、`ˈkoʊdɪŋ`）！常见英文专有名词（如 `Vibe Coding`、`Copilot`、`Cursor`、`Agent`、`Claude`、`ChatGPT` 等）请直接保留在原句中交由双语 TTS 引擎自然朗读，仅需为易错缩写或特殊数字填简单读法（如 `"GPT-3": "G P T 三"`、`"BPE": "B P E"`）。
5. 节点精确对齐：每条 cue 的 `match` 必须是该句实际读音文字中连续出现的子串！若无把握命中可少放节点。
6. 组件 Props 贴合主题：使用 `ChatBugScene` 时，请同时填写贴合本集主题的 `codeFooterLeft`、`codeFooterRight`、`chatBadge`，非纠错对比时将 `q1Tag`、`q2Tag` 留空 `""` 并设 `q2Strike: false`；使用 `TakeawaySheetScene` 时，可用 `footerNote` 填写一句收束金句，严禁输出 `nextEpisode` 字段或任何「下集/下期预告」内容。{media_guidance}{_editorial_preset_guidance(editorial_preset, is_github=False)}

可用的视觉组件（`component` 必须严格使用以下 {len(REGISTERED_COMPONENTS)} 个之一，可多幕复用）与 Props 格式：
{_component_catalog_guide()}

可用手绘/黑板/动漫拟音音效（`transition_sfx`, `sfx_at_start`, `cue.sfx`）：
{", ".join(sorted(SUPPORTED_SFX))}

输出 JSON 顶层结构：
{{
  "title": "B站吸引点击的剧集主标题",
  "cover_headline": "16字以内的封面超大主标题",
  "cover_highlight": "cover_headline 中要加琥珀色荧光笔底纹的2-5个核心词",
  "cover_badge": "封面副标签（如 动画拆解 MoE 架构）",
  "pronunciation_map": {{"GPT-3": "G P T 三"}},
  "scenes": [
    {{
      "id": "s01_hook",
      "component": "TalkingHostScene | ChalkboardDiagramScene | ScrapbookDeskScene | ThreeDMetricScene | InteractiveRouterScene | KineticTitleScene | AlgoStepBoardScene | ...",
      "chapter": "01 · 章节名",
      "title": "分镜抬头标题",
      "subtitle": "一句话副标题",
      "surface": "cinema | chalkboard | dark_slate | scrapbook | paper",
      "chrome": "none | minimal | editorial",
      "transition": "none | fade | slide | wipe",
      "mascot": {{"enabled": true, "position": "bottom_right", "defaultPose": "point"}},
      "transition_sfx": "whoosh 或 null",
      "lead_in": 0.12,
      "tail_out": 0.26,{intent_schema_hint}
      "props": {{ ... 严格符合对应组件字段并贴合本集主题 ... }},
      "lines": [
        {{
          "id": "l1",
          "text": "展示与字幕文案",
          "spoken": null,
          "mood": "explain | excited | think | sweat | sparkle | shrug",
          "hold": 0.22,
          "cues": [
            {{"id": "与组件匹配的节点ID", "match": "本句text中出现的触发词", "sfx": "wood_tick"}}
          ]
        }}
      ]
    }}
  ]
}}"""


def _run_generation_loop(
    messages: list[dict[str, str]],
    *,
    invoke_llm: Callable[[list[dict[str, str]]], tuple[str, str]],
    episode_id: str,
    episode_number: str,
    series_title: str,
    target_duration_sec: int,
    speech_rate: int,
    default_speaker: str,
    tts_provider: str,
    tts_context: str,
    visual_style: str = "studio",
    studio_character: str = "momo",
    studio_mascot: bool = True,
    studio_transitions: bool = True,
    editorial_preset: str = "default",
    source_repo: SourceRepoMeta | None = None,
    post_sanitize_fn: Callable[[ExplainerScript], ExplainerScript] | None = None,
    media_intents_out: dict[str, dict[str, Any]] | None = None,
) -> tuple[ExplainerScript, dict[str, Any]]:
    budget = _plan_duration_budget(target_duration_sec, speech_rate)
    dur_label = _format_duration_label(target_duration_sec)
    last_err: Exception | None = None
    best_valid: (
        tuple[ExplainerScript, dict[str, Any], tuple[bool, bool, float], dict[str, dict[str, Any]]] | None
    ) = None
    min_acceptable_sec = max(20.0, float(target_duration_sec) * 0.75)

    for attempt in range(3):
        raw_reply, _model = invoke_llm(messages)
        feedback_msg: str | None = None
        attempt_intents: dict[str, dict[str, Any]] = {}
        try:
            obj = _extract_json_object(raw_reply)
            script = _sanitize_script_payload(
                obj,
                episode_id=episode_id,
                episode_number=episode_number,
                series_title=series_title,
                default_speaker=default_speaker,
                tts_provider=tts_provider,
                speech_rate=speech_rate,
                tts_context=tts_context,
                visual_style=visual_style,
                studio_character=studio_character,
                studio_mascot=studio_mascot,
                studio_transitions=studio_transitions,
                source_repo=source_repo,
                extracted_intents=attempt_intents,
            )
            if post_sanitize_fn is not None:
                script = post_sanitize_fn(script)
            report = check_script(script)
            if report["ok"]:
                est_sec = estimate_script_duration_sec(script)
                narrative_issues = _check_narrative_constraints(
                    script,
                    target_duration_sec=target_duration_sec,
                    editorial_preset=editorial_preset,
                )
                score = (not narrative_issues, est_sec >= min_acceptable_sec, est_sec)
                if best_valid is None or score > best_valid[2]:
                    best_valid = (script, report, score, attempt_intents)
                if est_sec >= min_acceptable_sec and not narrative_issues:
                    if media_intents_out is not None:
                        media_intents_out.clear()
                        media_intents_out.update(attempt_intents)
                    return script, report
                feedback_parts: list[str] = []
                if est_sec < min_acceptable_sec:
                    actual_chars = sum(len(line.text) for sc in script.scenes for line in sc.lines)
                    feedback_parts.append(
                        f"你生成的剧本预估仅约 {est_sec:.0f} 秒（共 {len(script.scenes)} 幕 / {actual_chars} 字），"
                        f"明显低于目标时长 {target_duration_sec} 秒（{dur_label}，期望约 {budget['est_chars']} 字、{budget['scene_count']} 幕）。"
                        f"请大幅扩写背景演进、关键节点细节、案例对比与技术原理，扩充至约 {budget['scene_count']} 幕、"
                        f"{int(budget['est_chars'] * 0.92)}~{int(budget['est_chars'] * 1.1)} 字"
                    )
                if narrative_issues:
                    feedback_parts.append(
                        "另外发现以下叙事约束问题，必须一并修正：\n- "
                        + "\n- ".join(narrative_issues)
                    )
                feedback_msg = (
                    "；".join(feedback_parts)
                    + "。请保持每句 cues.match 精准匹配，仅输出完整严格 JSON。"
                )
            else:
                last_err = ValueError("；".join(report["errors"]))
                feedback_msg = (
                    f"上一次输出未通过静态校验：{last_err}。"
                    "请修正后重新输出完整严格的 JSON（确保组件名、props 和 cues.match 全部匹配，且字数满足目标时长）。"
                )
        except Exception as exc:
            last_err = exc
            feedback_msg = (
                f"上一次输出未通过静态校验：{last_err}。"
                "请修正后重新输出完整严格的 JSON（确保组件名、props 和 cues.match 全部匹配）。"
            )
        if attempt < 2 and feedback_msg:
            messages.append({"role": "assistant", "content": raw_reply})
            messages.append({"role": "user", "content": feedback_msg})

    if best_valid is not None:
        if media_intents_out is not None:
            media_intents_out.clear()
            media_intents_out.update(best_valid[3])
        cleaned = _strip_trailing_next_episode_lines(best_valid[0])
        if cleaned is not best_valid[0]:
            return cleaned, check_script(cleaned)
        return best_valid[0], best_valid[1]
    raise RuntimeError(f"提示词生成脚本失败：{last_err}")


def generate_script_from_prompt(
    prompt: str,
    *,
    episode_id: str | None = None,
    episode_number: str = "02",
    series_title: str = "AI 黑盒手记",
    editorial_preset: str | None = None,
    target_duration_sec: int = 60,
    speaker: str | None = None,
    tts_provider: str = "volc",
    speech_rate: int = 12,
    tts_context: str | None = None,
    visual_style: str = "studio",
    studio_character: str = "momo",
    studio_mascot: bool = True,
    studio_transitions: bool = True,
    media_assets: list[dict[str, Any]] | None = None,
    allow_auto_media: bool = False,
    media_intents_out: dict[str, dict[str, Any]] | None = None,
    llm_fn: LlmJsonFn | None = None,
) -> tuple[ExplainerScript, dict[str, Any]]:
    """Generate a validated, check-passing `ExplainerScript` directly from a user prompt."""
    clean_prompt = (prompt or "").strip()
    if len(clean_prompt) < 2:
        raise ValueError("请输入至少 2 个字符的视频提示词。")

    load_dotenv(ROOT / ".env", override=False)
    eff_provider = tts_provider if tts_provider in VALID_EXPLAINER_TTS_PROVIDERS else "volc"
    eff_speaker = (speaker or "").strip() or (
        "Vivian"
        if eff_provider == "mlx"
        else default_speaker_for_provider(eff_provider, language="zh")
    )
    eff_ctx = DEFAULT_TTS_CONTEXT if tts_context is None else tts_context
    ep_id = episode_id or _slugify_episode_id(clean_prompt, episode_number)
    budget = _plan_duration_budget(target_duration_sec, speech_rate)
    dur_label = _format_duration_label(target_duration_sec)
    eff_preset = (
        editorial_preset
        if editorial_preset in VALID_EDITORIAL_PRESETS
        else resolve_editorial_preset(series_title=series_title)
    )

    def _invoke_llm(msgs: list[dict[str, str]]) -> tuple[str, str]:
        if llm_fn is not None:
            return llm_fn(msgs, max_tokens=budget["max_tokens"])
        return llm_client.complete_json(
            msgs, max_tokens=budget["max_tokens"], timeout=180.0
        )

    messages: list[dict[str, str]] = [
        {
            "role": "system",
            "content": _build_system_prompt(
                target_duration_sec,
                speech_rate,
                media_assets=media_assets,
                allow_auto_media=allow_auto_media,
                visual_style=visual_style,
                editorial_preset=eff_preset,
            ),
        },
        {
            "role": "user",
            "content": (
                f"系列名：{series_title}（第 {episode_number} 期）\n"
                f"用户需求提示词：{clean_prompt}\n"
                f"请严格按 {budget['scene_count']} 幕、总字数约 {budget['est_chars']} 字"
                f"（目标成片约 {dur_label} / {target_duration_sec} 秒）输出完整严格 JSON。"
                "不要出现与目标时长不符的时长说法，结尾不要写下集预告。"
            ),
        },
    ]

    return _run_generation_loop(
        messages,
        invoke_llm=_invoke_llm,
        episode_id=ep_id,
        episode_number=episode_number,
        series_title=series_title,
        target_duration_sec=target_duration_sec,
        speech_rate=speech_rate,
        default_speaker=eff_speaker,
        tts_provider=eff_provider,
        tts_context=eff_ctx,
        visual_style=visual_style,
        studio_character=studio_character,
        studio_mascot=studio_mascot,
        studio_transitions=studio_transitions,
        editorial_preset=eff_preset,
        post_sanitize_fn=(
            lambda sc: _ground_episode_media_script(sc, media_assets)
            if media_assets is not None
            else sc
        ),
        media_intents_out=media_intents_out,
    )


def _github_component_catalog_guide() -> str:
    preferred_order = (
        "RepoHeroScene",
        "MediaShowcaseScene",
        "TalkingHostScene",
        "ChalkboardDiagramScene",
        "InteractiveRouterScene",
        "ThreeDMetricScene",
        "ScrapbookDeskScene",
        "AlgoStepBoardScene",
        "TerminalDemoScene",
        "CompareMatrixScene",
        "BarDistributionScene",
        "TakeawaySheetScene",
    )
    parts: list[str] = []
    for name in preferred_order:
        info = REGISTERED_COMPONENTS[name]
        parts.append(
            f"- {name} ({info['label']}): {info['description']}\n"
            f"  默认 cues: {json.dumps(info['default_cues'], ensure_ascii=False)}\n"
            f"  props 示例: {json.dumps(info['default_props'], ensure_ascii=False)}"
        )
    return "\n".join(parts)


def _build_github_system_prompt(
    target_duration_sec: int,
    speech_rate: int,
    available_media: list[dict[str, str]],
    *,
    editorial_preset: str = "default",
) -> str:
    budget = _plan_duration_budget(target_duration_sec, speech_rate)
    dur_label = _format_duration_label(target_duration_sec)
    est_chars = budget["est_chars"]
    min_chars = int(est_chars * 0.92)
    max_chars = int(est_chars * 1.1)
    if available_media:
        media_lines = "\n".join(
            f"  - imageFile: \"{item['remotion_path']}\"（{item['kind']}：{item.get('caption', '')}）"
            for item in available_media
            if item.get("remotion_path")
        )
        media_rule = (
            "可用本地实拍图片（MediaShowcaseScene.props.imageFile 只能从以下路径严格选择，禁止自行编造路径）：\n"
            + media_lines
        )
    else:
        media_rule = (
            "本次未采集到本地图片，MediaShowcaseScene.props.imageFile 请留空字符串 \"\"，"
            "并务必填写清晰的 fallbackBullets（3 条真实项目亮点）用于暖白规格卡展示。"
        )

    return f"""你是顶级「GitHub 开源项目深度拆解」不露脸科技视频导演，负责根据一份已核验的仓库事实档案（repo_dossier JSON）编排成一套【暖白手记风 · 1080p】Audio-First 分镜剧本 JSON（仅输出严格 JSON 对象，不要任何多余解释）。

事实忠实性铁律（严禁幻觉）：
1. 只能陈述 `repo_dossier` 中明确存在的仓库事实（full_name、stars、forks、language、license、latest_release、tree 目录结构、manifest 依赖、readme_commands 安装命令、readme_excerpt 功能说明）。绝对不要编造 Star 数、虚构目录名或瞎编安装命令！
2. 安装与上手命令必须来自 `readme_commands` 或 `readme_excerpt` 中的真实命令，不可臆造不存在的 CLI 参数。
3. 竞品对比与工程局限必须客观诚实：既讲清楚为什么它受欢迎，也要明确指出它的前置条件、学习成本或真实局限（不可无脑吹捧）。

3 分钟栏目标准 6 幕节奏与字数预算（目标 {dur_label} / {target_duration_sec} 秒，总字数 {min_chars}~{max_chars} 字）：
- 第 1 幕 `RepoHeroScene`（`01 · 痛点引入与项目亮相`，约 20s）：前 5 秒先抛出真实开发痛点，再亮出仓库名片、`stars`、`forks`、`language`、`license` 与核心定位。
- 第 2 幕 `MediaShowcaseScene`（`02 · 真实效果速览`，约 30s）：展示真实项目界面/效果截图或规格亮点，讲清“它到底能做出什么效果”。
- 第 3 幕 `AlgoStepBoardScene` 或 `InteractiveRouterScene`（`03 · 核心架构拆解`，约 40s）：结合 `tree` 与 `manifest` 拆解 3~4 步核心工作流/调度数据流，讲透底层为什么快或好用。
- 第 4 幕 `TerminalDemoScene`（`04 · 30 秒极速上手`，约 30s）：用 `readme_commands` 的真实安装与启动命令做终端演示（为命令 cue 配 `type_clack` 键盘拟音）。
- 第 5 幕 `CompareMatrixScene` 或 `ChalkboardDiagramScene`（`05 · 竞品对比与真实边界`，约 30s）：对比传统方案/常见替代品，并点出真实局限与踩坑提示（使用 `ChalkboardDiagramScene` 时填 `leftIcon/leftPoints` 与 `rightIcon/rightPoints` 呈现绿板粉笔对决）。
- 第 6 幕 `TakeawaySheetScene` 或 `TalkingHostScene`（`06 · 适不适合你`，约 30s）：讲清「适合谁 / 核心亮点 / 上手前提」，口播结尾提醒「仓库地址放在视频简介区，感兴趣可以点开 Star 收藏」，严禁输出任何「下集预告 / 下期再见」字样！
注意：可为第 2 幕起配置平滑 `transition`（`"fade" | "slide" | "wipe"`）、`surface`（`paper | dark_slate | chalkboard | scrapbook | cinema`）、`mascot`（角落 Q 版角色贴纸）与台词 `mood`，让开源拆解节奏更有层次。每幕建议安排 4~6 句口播，每句 18~42 字，停顿 `hold` 取 `0.18~0.30`。若口播提及视频时长，必须严格与「{dur_label}」一致。

发音保真与节点对齐规则：
- 严禁在 `pronunciation_map` 或 `spoken` 中输出任何 IPA 国际音标！英文项目名与常用开发术语（如 `GitHub`、`Docker`、`CLI`、`API`、`FastAPI`、`TypeScript`、`Rust`）直接保留在原句由双语 TTS 朗读，仅在 `pronunciation_map` 中为易读错缩写或版本号提供自然中文/字母读法（如 `"README": "read me"`、`"CLI": "C L I"`）。
- 每条 cue 的 `match` 必须是该句实际读音中连续出现的子串！{_editorial_preset_guidance(editorial_preset, is_github=True)}

{media_rule}

可用的视觉组件与 Props 格式：
{_github_component_catalog_guide()}

可用手绘/纸笔/终端音效（`transition_sfx`, `sfx_at_start`, `cue.sfx`）：
{", ".join(sorted(SUPPORTED_SFX))}

输出 JSON 顶层结构（严格保持以下字段名，每幕必须包含 component、chapter、title、props 和 4~6 条 lines，严禁把 component/chapter/lines 改名）：
{{
  "title": "B站吸引程序员点击的标题（含项目名与核心价值）",
  "cover_headline": "16字以内的封面主标题（突出痛点或项目卖点）",
  "cover_highlight": "cover_headline 中要加琥珀色荧光笔底纹的2-5个核心词",
  "cover_badge": "封面副标签（如 3分钟拆解 owner/repo）",
  "pronunciation_map": {{"CLI": "C L I"}},
  "scenes": [
    {{
      "id": "s01_hero",
      "component": "RepoHeroScene | MediaShowcaseScene | AlgoStepBoardScene | TerminalDemoScene | CompareMatrixScene | TakeawaySheetScene",
      "chapter": "01 · 痛点引入与项目亮相",
      "title": "分镜抬头标题",
      "subtitle": "一句话副标题",
      "transition_sfx": "page_turn 或 null",
      "lead_in": 0.12,
      "tail_out": 0.26,
      "props": {{ "... 严格符合对应组件字段并贴合本仓库事实 ..." }},
      "lines": [
        {{
          "id": "l1_1",
          "text": "18到42字的口播展示与字幕文案",
          "spoken": null,
          "hold": 0.22,
          "cues": [
            {{"id": "与组件匹配的节点ID", "match": "本句text中出现的触发词", "sfx": "wood_tick"}}
          ]
        }}
      ]
    }}
  ]
}}"""


def _ground_github_script(
    script: ExplainerScript,
    dossier: dict[str, Any],
) -> ExplainerScript:
    """Enforce authoritative repo metadata and verified local media paths on a generated script."""
    repo_meta = dossier_to_source_repo_meta(dossier)
    repo = dossier.get("repo") or {}
    media_assets = [m for m in (dossier.get("media_assets") or []) if isinstance(m, dict)]
    allowed_paths = [
        str(m.get("remotion_path") or "").strip()
        for m in media_assets
        if str(m.get("remotion_path") or "").strip()
    ]
    preferred_media = next(
        (
            str(m.get("remotion_path") or "").strip()
            for m in media_assets
            if m.get("kind") == "readme_image" and str(m.get("remotion_path") or "").strip()
        ),
        allowed_paths[0] if allowed_paths else "",
    )

    data = script.model_dump()
    data["source_repo"] = repo_meta.model_dump()
    stars_display = format_star_count(repo_meta.stars)
    langs_top = repo.get("languages_top") or []
    lang_ratio = (
        f"{langs_top[0]['pct']}%"
        if isinstance(langs_top, list) and langs_top and isinstance(langs_top[0], dict)
        else ""
    )

    for sc in data["scenes"]:
        comp = sc.get("component")
        props = dict(sc.get("props") or {})
        if comp == "RepoHeroScene":
            props["fullName"] = repo_meta.full_name
            props["stars"] = repo_meta.stars
            props["forks"] = repo_meta.forks
            if repo_meta.language:
                props["language"] = repo_meta.language
            if lang_ratio and not props.get("languageRatio"):
                props["languageRatio"] = lang_ratio
            if repo_meta.license:
                props["license"] = repo_meta.license
            if repo_meta.latest_release:
                props["latestRelease"] = repo_meta.latest_release
            if not str(props.get("hookBadge") or "").strip():
                props["hookBadge"] = f"GITHUB ★ {stars_display}"
        elif comp == "MediaShowcaseScene":
            chosen = str(props.get("imageFile") or "").strip()
            if chosen not in allowed_paths:
                props["imageFile"] = preferred_media
            if not str(props.get("browserUrl") or "").strip():
                props["browserUrl"] = repo_meta.url
        if sc.get("component") == "ScrapbookDeskScene" and isinstance(props.get("stops"), list):
            for st in props["stops"]:
                if not isinstance(st, dict):
                    continue
                st_img = str(st.get("imageFile") or "").strip()
                if st_img and not st_img.startswith("characters/") and st_img not in allowed_paths:
                    st["imageFile"] = ""
        if sc.get("component") == "ChalkboardDiagramScene":
            for art_key in ("leftArt", "rightArt"):
                art_rel = str(props.get(art_key) or "").strip()
                if art_rel and not art_rel.startswith("characters/") and art_rel not in allowed_paths:
                    props[art_key] = ""
        sc["props"] = props

    return ExplainerScript.model_validate(data)


def generate_github_repo_script(
    dossier: dict[str, Any],
    *,
    extra_instruction: str = "",
    episode_id: str | None = None,
    episode_number: str = "01",
    series_title: str = DEFAULT_GITHUB_SERIES_TITLE,
    editorial_preset: str | None = None,
    target_duration_sec: int = DEFAULT_GITHUB_DURATION_SEC,
    speaker: str | None = None,
    tts_provider: str = "volc",
    speech_rate: int = 12,
    tts_context: str | None = None,
    visual_style: str = "studio",
    studio_character: str = "momo",
    studio_mascot: bool = True,
    studio_transitions: bool = True,
    llm_fn: LlmJsonFn | None = None,
) -> tuple[ExplainerScript, dict[str, Any]]:
    """Generate a fact-grounded 3-minute GitHub explainer script from a repository dossier."""
    repo = dossier.get("repo") or {}
    full_name = str(repo.get("full_name") or "").strip()
    if not full_name:
        raise ValueError("repo_dossier 缺少有效的 repo.full_name。")

    load_dotenv(ROOT / ".env", override=False)
    eff_provider = tts_provider if tts_provider in VALID_EXPLAINER_TTS_PROVIDERS else "volc"
    eff_speaker = (speaker or "").strip() or (
        "Vivian"
        if eff_provider == "mlx"
        else default_speaker_for_provider(eff_provider, language="zh")
    )
    eff_ctx = DEFAULT_TTS_CONTEXT if tts_context is None else tts_context
    ep_id = episode_id or _slugify_episode_id(full_name, episode_number, id_prefix="gh")
    budget = _plan_duration_budget(target_duration_sec, speech_rate)
    dur_label = _format_duration_label(target_duration_sec)
    eff_preset = (
        editorial_preset
        if editorial_preset in VALID_EDITORIAL_PRESETS
        else resolve_editorial_preset(series_title=series_title)
    )
    media_assets = [m for m in (dossier.get("media_assets") or []) if isinstance(m, dict)]

    def _invoke_llm(msgs: list[dict[str, str]]) -> tuple[str, str]:
        if llm_fn is not None:
            return llm_fn(msgs, max_tokens=budget["max_tokens"])
        return llm_client.complete_json(
            msgs, max_tokens=budget["max_tokens"], timeout=180.0
        )

    repo_meta = dossier_to_source_repo_meta(dossier)
    dossier_for_llm = {
        "repo": repo,
        "tree": dossier.get("tree") or [],
        "manifest": dossier.get("manifest"),
        "readme_headings": dossier.get("readme_headings") or [],
        "readme_commands": dossier.get("readme_commands") or [],
        "readme_excerpt": dossier.get("readme_excerpt") or "",
        "media_assets": [
            {
                "kind": m.get("kind"),
                "caption": m.get("caption"),
                "imageFile": m.get("remotion_path"),
            }
            for m in media_assets
        ],
    }

    extra_line = (
        f"\n用户补充侧重点：{extra_instruction.strip()}"
        if extra_instruction and extra_instruction.strip()
        else ""
    )
    messages: list[dict[str, str]] = [
        {
            "role": "system",
            "content": _build_github_system_prompt(
                target_duration_sec,
                speech_rate,
                media_assets,
                editorial_preset=eff_preset,
            ),
        },
        {
            "role": "user",
            "content": (
                f"系列名：{series_title}（第 {episode_number} 期）\n"
                f"目标 GitHub 仓库：{full_name}（{repo_meta.url}）\n"
                f"请严格按 6 幕结构、总字数约 {budget['est_chars']} 字"
                f"（目标成片约 {dur_label} / {target_duration_sec} 秒）输出完整严格 JSON。{extra_line}\n\n"
                f"以下为已核验的仓库事实档案（repo_dossier）：\n"
                f"{json.dumps(dossier_for_llm, ensure_ascii=False, indent=2)}"
            ),
        },
    ]

    return _run_generation_loop(
        messages,
        invoke_llm=_invoke_llm,
        episode_id=ep_id,
        episode_number=episode_number,
        series_title=series_title,
        target_duration_sec=target_duration_sec,
        speech_rate=speech_rate,
        default_speaker=eff_speaker,
        tts_provider=eff_provider,
        tts_context=eff_ctx,
        visual_style=visual_style,
        studio_character=studio_character,
        studio_mascot=studio_mascot,
        studio_transitions=studio_transitions,
        editorial_preset=eff_preset,
        source_repo=repo_meta,
        post_sanitize_fn=lambda sc: _ground_github_script(sc, dossier),
    )


def revise_script_with_prompt(
    script: ExplainerScript,
    instruction: str,
    *,
    target_duration_sec: int | None = None,
    media_assets: list[dict[str, Any]] | None = None,
    allow_auto_media: bool = False,
    media_intents_out: dict[str, dict[str, Any]] | None = None,
    llm_fn: LlmJsonFn | None = None,
) -> tuple[ExplainerScript, dict[str, Any]]:
    """Revise an existing `ExplainerScript` according to natural-language instructions."""
    clean_inst = (instruction or "").strip()
    if len(clean_inst) < 2:
        raise ValueError("请输入修改指令。")

    load_dotenv(ROOT / ".env", override=False)
    eff_tokens = max(4096, min(16384, int((target_duration_sec or 180) * 45)))
    preserve_paths: set[str] = set()
    for sc in script.scenes:
        for k in ("imageFile", "videoFile", "leftArt", "rightArt"):
            v = str(sc.props.get(k) or "").strip()
            if v:
                preserve_paths.add(v)
        for st in sc.props.get("stops") or []:
            if isinstance(st, dict):
                v = str(st.get("imageFile") or "").strip()
                if v:
                    preserve_paths.add(v)

    def _invoke_llm(msgs: list[dict[str, str]]) -> tuple[str, str]:
        if llm_fn is not None:
            return llm_fn(msgs, max_tokens=eff_tokens)
        return llm_client.complete_json(msgs, max_tokens=eff_tokens, timeout=180.0)

    dur_label = _format_duration_label(target_duration_sec) if target_duration_sec else ""
    dur_hint = (
        f"并尽量把总节奏调整至约 {dur_label}（{target_duration_sec} 秒）；如文本提及视频时长，必须与 {dur_label} 一致，不要误写成其他时长。"
        if target_duration_sec
        else "未提及改动的部分请保留高质量衔接。"
    )
    media_inventory = _format_media_inventory_prompt(media_assets)
    media_extra = ""
    if media_inventory:
        media_extra += (
            "\n\n本集可用真实素材清单（改写或新增 `MediaShowcaseScene` 时只能填写以下路径，不可编造路径）：\n"
            + media_inventory
        )
    if allow_auto_media:
        media_extra += (
            "\n\n若修改指令涉及新增真实画面/截图/视频演示，可将对应分镜设为 `MediaShowcaseScene` 并附带 `media_intent` "
            "（`{\"mode\": \"search|arxiv_paper|web_screenshot|web_scroll\", \"query\": \"...\", \"prefer_kind\": \"image|video|any\", \"url\": \"\"}`）。"
        )
    sys_msg = (
        "你是硬核科技科普动画剧本主笔。请根据修改指令改写下方已有剧本 JSON，"
        "严格保留相同的 JSON 结构（含 surface / chrome / transition / mascot / lines[].mood 等视觉编导字段；"
        "已注册视觉组件，可按需多幕复用："
        + ", ".join(REGISTERED_COMPONENTS.keys())
        + "；严禁输出 IPA 国际音标；确保每条 cue.match 准确出现在对应台词中；"
        "独立完结收尾，严禁在台词或 TakeawaySheetScene 中输出 nextEpisode 或「下集预告 / 下一集 / 下期…」）。"
        "仅输出修改后的完整严格 JSON。"
    )
    user_msg = (
        f"修改指令：{clean_inst}\n{dur_hint}{media_extra}\n\n"
        f"当前剧本 JSON：\n{json.dumps(script.model_dump(), ensure_ascii=False, indent=2)}"
    )
    messages: list[dict[str, str]] = [
        {"role": "system", "content": sys_msg},
        {"role": "user", "content": user_msg},
    ]

    last_err: Exception | None = None
    best_valid: tuple[ExplainerScript, dict[str, Any], tuple[bool], dict[str, dict[str, Any]]] | None = None
    for attempt in range(3):
        raw_reply, _ = _invoke_llm(messages)
        feedback_msg: str | None = None
        attempt_intents: dict[str, dict[str, Any]] = {}
        try:
            obj = _extract_json_object(raw_reply)
            updated = _sanitize_script_payload(
                obj,
                episode_id=script.episode_id,
                episode_number=script.episode_number,
                series_title=script.series_title,
                default_speaker=script.default_speaker,
                tts_provider=script.tts_provider,
                speech_rate=script.speech_rate,
                tts_context=script.tts_context,
                bgm_enabled=script.bgm_enabled,
                bgm_gain=script.bgm_gain,
                visual_style=script.visual_style,
                studio_character=script.studio_character,
                studio_mascot=script.studio_mascot,
                studio_transitions=script.studio_transitions,
                source_repo=script.source_repo,
                extracted_intents=attempt_intents,
            )
            if media_assets is not None:
                updated = _ground_episode_media_script(
                    updated, media_assets, preserve_paths=preserve_paths
                )
            report = check_script(updated)
            if report["ok"]:
                narrative_issues = _check_narrative_constraints(
                    updated, target_duration_sec=target_duration_sec
                )
                score = (not narrative_issues,)
                if best_valid is None or score > best_valid[2]:
                    best_valid = (updated, report, score, attempt_intents)
                if not narrative_issues:
                    if media_intents_out is not None:
                        media_intents_out.clear()
                        media_intents_out.update(attempt_intents)
                    return updated, report
                last_err = ValueError("；".join(narrative_issues))
                feedback_msg = (
                    "发现以下叙事约束问题，请修复并仅输出完整严格 JSON：\n- "
                    + "\n- ".join(narrative_issues)
                )
            else:
                last_err = ValueError("；".join(report["errors"]))
                feedback_msg = f"校验失败：{last_err}。请修复并仅输出完整严格 JSON。"
        except Exception as exc:
            last_err = exc
            feedback_msg = f"校验失败：{last_err}。请修复并仅输出完整严格 JSON。"
        if attempt < 2 and feedback_msg:
            messages.append({"role": "assistant", "content": raw_reply})
            messages.append({"role": "user", "content": feedback_msg})

    if best_valid is not None:
        if media_intents_out is not None:
            media_intents_out.clear()
            media_intents_out.update(best_valid[3])
        cleaned = _strip_trailing_next_episode_lines(best_valid[0])
        if cleaned is not best_valid[0]:
            return cleaned, check_script(cleaned)
        return best_valid[0], best_valid[1]
    raise RuntimeError(f"提示词改写脚本失败：{last_err}")
