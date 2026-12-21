"""First-class series (column) registry and episode-cascading CRUD for Explainer Studio."""

from __future__ import annotations

import hashlib
import json
import re
import tempfile
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from explainer.schema import ExplainerScript, load_script

SERIES_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
EditorialPreset = Literal["default", "counterintuitive", "oss_alt"]
VALID_EDITORIAL_PRESETS: frozenset[str] = frozenset(
    {"default", "counterintuitive", "oss_alt"}
)

DEFAULT_ACCENTS = (
    "#007aff",
    "#ff9500",
    "#34c759",
    "#5856d6",
    "#ff3b30",
    "#0ea5e9",
)


class ExplainerSeries(BaseModel):
    """Configuration for an editorial Explainer Studio column/series."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,47}$")
    title: str = Field(min_length=1, max_length=64)
    kind: Literal["general", "github_repo"] = "general"
    editorial_preset: EditorialPreset = "default"
    accent: str = Field(default="#007aff", pattern=r"^#[0-9a-fA-F]{6}$")
    description: str = Field(default="", max_length=240)
    default_duration_sec: int = Field(default=180, ge=20, le=600)
    default_speaker: str = Field(default="", max_length=120)
    default_visual_style: Literal["studio", "classic"] = "studio"
    default_studio_character: str = Field(default="momo", min_length=1, max_length=64)
    default_studio_mascot: bool = True
    default_studio_transitions: bool = True
    builtin: bool = False


BUILTIN_SERIES: tuple[ExplainerSeries, ...] = (
    ExplainerSeries(
        id="ai-blackbox",
        title="AI 黑盒手记",
        kind="general",
        editorial_preset="default",
        accent="#007aff",
        description="一句话生成 3–7 分钟硬核计算机与 AI 原理动画",
        default_duration_sec=180,
        builtin=True,
    ),
    ExplainerSeries(
        id="ai-blackbox-en",
        title="AI Blackbox Notes",
        kind="general",
        editorial_preset="default",
        accent="#0ea5e9",
        description="English edition of AI Blackbox Notes for YouTube",
        default_duration_sec=180,
        default_speaker="en_female_dacey_uranus_bigtts",
        builtin=True,
    ),
    ExplainerSeries(
        id="counterintuitive-lab",
        title="反直觉科普",
        kind="general",
        editorial_preset="counterintuitive",
        accent="#ff3b30",
        description="从日常诡异体感与反常识痛点破案切入，用高密度动画讲透 AI 与科技真相",
        default_duration_sec=180,
        builtin=True,
    ),
    ExplainerSeries(
        id="oss-alternatives",
        title="开源平替",
        kind="general",
        editorial_preset="oss_alt",
        accent="#34c759",
        description="告别高价订阅与流氓软件！拆解免费开源平替神器（支持贴 GitHub 仓库或合集横评）",
        default_duration_sec=180,
        builtin=True,
    ),
    ExplainerSeries(
        id="github-3min",
        title="3分钟开源拆解",
        kind="github_repo",
        editorial_preset="default",
        accent="#ff9500",
        description="粘贴 GitHub 仓库链接，自动采编实拍生成 3 分钟开源拆解",
        default_duration_sec=180,
        builtin=True,
    ),
)

_BUILTIN_IDS = frozenset(s.id for s in BUILTIN_SERIES)


def resolve_editorial_preset(
    series: ExplainerSeries | None = None,
    *,
    series_id: str | None = None,
    series_title: str | None = None,
) -> EditorialPreset:
    """Resolve the active Bilibili editorial preset from series config, ID, or title."""
    if series is not None and series.editorial_preset != "default":
        return series.editorial_preset

    eff_id = (series.id if series is not None else (series_id or "")).strip().lower()
    if eff_id == "counterintuitive-lab":
        return "counterintuitive"
    if eff_id == "oss-alternatives":
        return "oss_alt"

    eff_title = (
        series.title if series is not None else (series_title or "")
    ).strip()
    if "反直觉" in eff_title or "反常识" in eff_title:
        return "counterintuitive"
    if "开源平替" in eff_title or ("平替" in eff_title and "开源" in eff_title):
        return "oss_alt"
    return "default"


def _registry_path(output_dir: Path) -> Path:
    return Path(output_dir) / ".series.json"


def _atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        tmp_file = Path(tmp) / path.name
        tmp_file.write_text(text, encoding="utf-8")
        tmp_file.replace(path)


def _slugify_series_id(title: str, existing_ids: set[str]) -> str:
    ascii_tokens = re.findall(r"[a-z0-9]+", title.lower())
    base = "-".join(ascii_tokens)[:32].strip("-")
    if not base:
        base = "series-" + hashlib.sha1(title.encode("utf-8")).hexdigest()[:6]
    if not SERIES_ID_RE.fullmatch(base):
        base = "series-" + hashlib.sha1(title.encode("utf-8")).hexdigest()[:6]
    cand = base
    idx = 2
    while cand in existing_ids:
        suffix = f"-{idx}"
        cand = f"{base[: 48 - len(suffix)]}{suffix}"
        idx += 1
    return cand


def _read_registry_raw(output_dir: Path) -> list[dict[str, Any]]:
    path = _registry_path(output_dir)
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            return [row for row in raw if isinstance(row, dict)]
        if isinstance(raw, dict) and isinstance(raw.get("series"), list):
            return [row for row in raw["series"] if isinstance(row, dict)]
    except Exception:
        pass
    return []


def _write_registry_raw(output_dir: Path, rows: list[ExplainerSeries]) -> None:
    payload = [s.model_dump() for s in rows]
    _atomic_write_json(_registry_path(output_dir), {"series": payload})


def _scan_episode_scripts(episodes_dir: Path) -> list[tuple[Path, ExplainerScript]]:
    results: list[tuple[Path, ExplainerScript]] = []
    if not episodes_dir.is_dir():
        return results
    for path in sorted(episodes_dir.glob("*.json")):
        try:
            results.append((path, load_script(path)))
        except Exception:
            continue
    return results


def load_series_catalog(
    episodes_dir: Path,
    output_dir: Path,
) -> list[ExplainerSeries]:
    """Load built-in series, persisted custom/overridden series, and legacy episode series."""
    saved_rows = _read_registry_raw(output_dir)
    saved_by_id: dict[str, dict[str, Any]] = {}
    custom_order: list[str] = []

    for row in saved_rows:
        sid = str(row.get("id") or "").strip()
        if not sid or not SERIES_ID_RE.fullmatch(sid):
            continue
        saved_by_id[sid] = row
        if sid not in _BUILTIN_IDS and sid not in custom_order:
            custom_order.append(sid)

    catalog: list[ExplainerSeries] = []
    seen_ids: set[str] = set()
    seen_titles: set[str] = set()

    for base in BUILTIN_SERIES:
        override = saved_by_id.get(base.id)
        if override:
            merged = {
                **base.model_dump(),
                **{k: v for k, v in override.items() if k in ExplainerSeries.model_fields},
                "id": base.id,
                "builtin": True,
            }
            try:
                item = ExplainerSeries.model_validate(merged)
            except Exception:
                item = base
        else:
            item = base
        catalog.append(item)
        seen_ids.add(item.id)
        seen_titles.add(item.title.strip())

    for sid in custom_order:
        raw = dict(saved_by_id[sid])
        raw["id"] = sid
        raw["builtin"] = False
        try:
            item = ExplainerSeries.model_validate(raw)
        except Exception:
            continue
        if item.id in seen_ids or item.title.strip() in seen_titles:
            continue
        catalog.append(item)
        seen_ids.add(item.id)
        seen_titles.add(item.title.strip())

    # Auto-discover legacy series titles from existing episode JSONs so none are orphaned
    by_title_scripts: dict[str, list[ExplainerScript]] = {}
    for _, sc in _scan_episode_scripts(episodes_dir):
        t = sc.series_title.strip()
        if t and t not in seen_titles:
            by_title_scripts.setdefault(t, []).append(sc)

    for idx, (title, scripts) in enumerate(by_title_scripts.items()):
        sid = _slugify_series_id(title, seen_ids)
        has_github = bool(scripts) and all(sc.source_repo is not None for sc in scripts)
        accent = DEFAULT_ACCENTS[(len(catalog) + idx) % len(DEFAULT_ACCENTS)]
        item = ExplainerSeries(
            id=sid,
            title=title,
            kind="github_repo" if has_github else "general",
            editorial_preset=resolve_editorial_preset(series_id=sid, series_title=title),
            accent=accent,
            description="",
            default_duration_sec=180,
            builtin=False,
        )
        catalog.append(item)
        seen_ids.add(item.id)
        seen_titles.add(title)

    return catalog


def find_series(
    catalog: list[ExplainerSeries],
    *,
    series_id: str | None = None,
    series_title: str | None = None,
) -> ExplainerSeries | None:
    if series_id:
        clean_id = series_id.strip()
        for item in catalog:
            if item.id == clean_id:
                return item
    if series_title:
        clean_title = series_title.strip()
        for item in catalog:
            if item.title.strip() == clean_title:
                return item
    return None


def _persisted_entries_from_catalog(
    output_dir: Path,
    catalog: list[ExplainerSeries],
    *,
    include_ids: set[str] | None = None,
) -> list[ExplainerSeries]:
    saved_ids = {
        str(row.get("id") or "").strip()
        for row in _read_registry_raw(output_dir)
        if str(row.get("id") or "").strip()
    }
    keep_ids = saved_ids | (include_ids or set())
    persisted: list[ExplainerSeries] = []
    for item in catalog:
        if item.id in keep_ids:
            persisted.append(item)
    return persisted


def create_series(
    episodes_dir: Path,
    output_dir: Path,
    payload: dict[str, Any],
) -> ExplainerSeries:
    """Create a new custom Explainer Studio series and persist it."""
    catalog = load_series_catalog(episodes_dir, output_dir)
    existing_ids = {s.id for s in catalog}
    existing_titles = {s.title.strip() for s in catalog}

    title = str(payload.get("title") or "").strip()
    if not title:
        raise ValueError("栏目名称不能为空。")
    if title in existing_titles:
        raise ValueError(f"栏目「{title}」已存在。")

    raw_id = str(payload.get("id") or "").strip().lower()
    if raw_id:
        if not SERIES_ID_RE.fullmatch(raw_id):
            raise ValueError("栏目 ID 仅支持小写字母、数字与连字符（1~48 位）。")
        if raw_id in existing_ids:
            raise ValueError(f"栏目 ID '{raw_id}' 已存在。")
        sid = raw_id
    else:
        sid = _slugify_series_id(title, existing_ids)

    accent = str(payload.get("accent") or "#007aff").strip()
    if not HEX_COLOR_RE.fullmatch(accent):
        accent = "#007aff"

    raw_preset = str(payload.get("editorial_preset") or "default").strip().lower()
    if raw_preset not in VALID_EDITORIAL_PRESETS:
        raise ValueError("不支持的栏目叙事预设。")
    editorial_preset: EditorialPreset = raw_preset  # type: ignore[assignment]

    raw_vstyle = str(payload.get("default_visual_style") or "studio").strip().lower()
    visual_style: Literal["studio", "classic"] = "classic" if raw_vstyle == "classic" else "studio"
    studio_character = str(payload.get("default_studio_character") or "momo").strip() or "momo"
    studio_mascot = (
        bool(payload["default_studio_mascot"])
        if payload.get("default_studio_mascot") is not None
        else (visual_style == "studio")
    )
    studio_transitions = (
        bool(payload["default_studio_transitions"])
        if payload.get("default_studio_transitions") is not None
        else (visual_style == "studio")
    )

    series = ExplainerSeries(
        id=sid,
        title=title,
        kind=payload.get("kind") or "general",
        editorial_preset=editorial_preset,
        accent=accent,
        description=str(payload.get("description") or "").strip(),
        default_duration_sec=int(payload.get("default_duration_sec") or 180),
        default_speaker=str(payload.get("default_speaker") or "").strip(),
        default_visual_style=visual_style,
        default_studio_character=studio_character,
        default_studio_mascot=studio_mascot,
        default_studio_transitions=studio_transitions,
        builtin=False,
    )
    updated_catalog = [*catalog, series]
    persisted = _persisted_entries_from_catalog(
        output_dir, updated_catalog, include_ids={series.id}
    )
    _write_registry_raw(output_dir, persisted)
    return series


def update_series(
    episodes_dir: Path,
    output_dir: Path,
    series_id: str,
    patch: dict[str, Any],
) -> tuple[ExplainerSeries, int]:
    """Update series settings; if renamed, cascade `series_title` across episode JSONs."""
    catalog = load_series_catalog(episodes_dir, output_dir)
    target = find_series(catalog, series_id=series_id)
    if target is None:
        raise KeyError(f"找不到栏目 '{series_id}'。")

    new_title = (
        str(patch["title"]).strip() if patch.get("title") is not None else target.title
    )
    if not new_title:
        raise ValueError("栏目名称不能为空。")
    if new_title != target.title and any(
        s.id != target.id and s.title.strip() == new_title for s in catalog
    ):
        raise ValueError(f"栏目名称「{new_title}」已被其他栏目使用。")

    accent = (
        str(patch["accent"]).strip() if patch.get("accent") is not None else target.accent
    )
    if not HEX_COLOR_RE.fullmatch(accent):
        raise ValueError("栏目主题色必须是 #RRGGBB 十六进制颜色。")

    if patch.get("editorial_preset") is not None:
        raw_preset = str(patch["editorial_preset"]).strip().lower()
        if raw_preset not in VALID_EDITORIAL_PRESETS:
            raise ValueError("不支持的栏目叙事预设。")
        next_preset: EditorialPreset = raw_preset  # type: ignore[assignment]
    else:
        next_preset = target.editorial_preset

    next_vstyle: Literal["studio", "classic"] = (
        "classic"
        if str(patch["default_visual_style"]).strip().lower() == "classic"
        else "studio"
    ) if patch.get("default_visual_style") is not None else target.default_visual_style

    updated = ExplainerSeries(
        id=target.id,
        title=new_title,
        kind=patch.get("kind") if patch.get("kind") is not None else target.kind,
        editorial_preset=next_preset,
        accent=accent,
        description=(
            str(patch["description"]).strip()
            if patch.get("description") is not None
            else target.description
        ),
        default_duration_sec=(
            int(patch["default_duration_sec"])
            if patch.get("default_duration_sec") is not None
            else target.default_duration_sec
        ),
        default_speaker=(
            str(patch["default_speaker"]).strip()
            if patch.get("default_speaker") is not None
            else target.default_speaker
        ),
        default_visual_style=next_vstyle,
        default_studio_character=(
            str(patch["default_studio_character"]).strip() or "momo"
            if patch.get("default_studio_character") is not None
            else target.default_studio_character
        ),
        default_studio_mascot=(
            bool(patch["default_studio_mascot"])
            if patch.get("default_studio_mascot") is not None
            else target.default_studio_mascot
        ),
        default_studio_transitions=(
            bool(patch["default_studio_transitions"])
            if patch.get("default_studio_transitions") is not None
            else target.default_studio_transitions
        ),
        builtin=target.builtin,
    )

    updated_episodes = 0
    old_title = target.title.strip()
    if new_title != old_title:
        old_prefix = f"{old_title} · "
        for path, sc in _scan_episode_scripts(episodes_dir):
            if sc.series_title.strip() != old_title:
                continue
            data = sc.model_dump()
            data["series_title"] = new_title
            badge = str(data.get("cover_badge") or "")
            if badge.startswith(old_prefix):
                data["cover_badge"] = f"{new_title} · {badge[len(old_prefix):]}"
            elif badge == old_title:
                data["cover_badge"] = new_title
            validated = ExplainerScript.model_validate(data)
            _atomic_write_json(path, validated.model_dump())
            updated_episodes += 1

    new_catalog = [updated if s.id == target.id else s for s in catalog]
    persisted = _persisted_entries_from_catalog(
        output_dir, new_catalog, include_ids={updated.id}
    )
    _write_registry_raw(output_dir, persisted)
    return updated, updated_episodes


def delete_series(
    episodes_dir: Path,
    output_dir: Path,
    series_id: str,
    *,
    active_series_titles: set[str] | None = None,
) -> None:
    """Delete an empty custom series (rejecting built-in, non-empty, or active ones)."""
    catalog = load_series_catalog(episodes_dir, output_dir)
    target = find_series(catalog, series_id=series_id)
    if target is None:
        raise KeyError(f"找不到栏目 '{series_id}'。")
    if target.builtin:
        raise ValueError("内置默认栏目不支持删除，可点击编辑修改名称或颜色。")

    ep_count = sum(
        1 for _, sc in _scan_episode_scripts(episodes_dir) if sc.series_title.strip() == target.title.strip()
    )
    if ep_count > 0:
        raise ValueError(f"栏目「{target.title}」下仍有 {ep_count} 集剧本，请先清空后再删除。")
    if active_series_titles and target.title.strip() in active_series_titles:
        raise ValueError(f"栏目「{target.title}」当前有进行中的后台任务，请稍后再试。")

    remaining_saved = [
        s for s in _persisted_entries_from_catalog(output_dir, catalog) if s.id != target.id
    ]
    _write_registry_raw(output_dir, remaining_saved)
