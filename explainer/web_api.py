"""FastAPI router and background job runner for the Explainer Studio Web UI."""

from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import uuid
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from explainer.alignment import (
    align_and_assemble,
    check_script,
    format_bilibili_chapters,
)
from explainer.bilibili import (
    BilibiliPublishConfig,
    BilibiliPublishError,
    BilibiliUploadRequest,
    bilibili_status,
    build_explainer_bilibili_payload,
    load_publish_history,
    preflight_explainer_bilibili_upload,
    publish_explainer_to_bilibili,
    save_bilibili_config,
)
from explainer.github_ingest import (
    extract_github_repo_from_text,
    fetch_github_dossier,
    parse_github_repo_url,
)
from explainer.localize import (
    DEFAULT_EN_SERIES_TITLE,
    DEFAULT_EN_VOLC_SPEAKER,
    translate_episode_to_english,
)
from explainer.media_assets import (
    capture_web_media,
    delete_episode_media,
    extract_web_videos,
    ingest_remote_media,
    ingest_uploaded_media,
    ingest_video_clip,
    list_episode_media,
    load_episode_casting,
    media_provider_status,
    save_episode_casting,
    search_external_media,
    update_episode_media_meta,
    yt_dlp_available,
)
from explainer.media_director import (
    apply_casting_candidate,
    auto_cast_episode_media,
    cast_media_for_scene,
    enrich_episode_media_summaries,
    plan_fallback_media_intents,
    upgrade_scene_to_media_showcase,
)
from explainer.planner import (
    DEFAULT_GITHUB_SERIES_TITLE,
    generate_github_repo_script,
    generate_script_from_prompt,
    llm_status,
    next_episode_slot,
    revise_script_with_prompt,
)
from explainer.providers import (
    EDGE_SPEAKER_CATALOG,
    HTTP_SPEAKER_CATALOG,
    MLX_SPEAKER_CATALOG,
    OPENAI_SPEAKER_CATALOG,
    VOLC_SPEAKER_CATALOG,
    generate_voice_auditions,
    is_edge_tts_available,
    is_volc_configured,
    synthesize_script_lines,
)
from explainer.render import list_studio_characters, render_episode_incremental
from explainer.schema import (
    REGISTERED_COMPONENTS,
    VALID_EXPLAINER_TTS_PROVIDERS,
    ExplainerScript,
    ExplainerTTSProvider,
    load_script,
)
from explainer.series import (
    EditorialPreset,
    create_series,
    delete_series,
    find_series,
    load_series_catalog,
    resolve_editorial_preset,
    update_series,
)
from explainer.sfx import SUPPORTED_SFX
from explainer.topics import (
    TopicStrategy,
    fetch_hot_signals,
    load_cached_topic_recommendation,
    recommend_topics,
)
from explainer.youtube import (
    YouTubePublishError,
    build_explainer_youtube_payload,
    load_explainer_youtube_history,
    preflight_explainer_youtube_upload,
    publish_explainer_to_youtube,
    youtube_status,
)
from media_utils import JobCancelledError, bind_job_cancellation

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EPISODES_DIR = ROOT / "explainer" / "episodes"
DEFAULT_EXPLAINER_OUTPUT_DIR = ROOT / "output" / "explainer"
TZ = ZoneInfo("Asia/Shanghai")

EPISODE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

DEFAULT_TTS_CONTEXT = (
    "请用标准大陆普通话、年轻清亮、干脆利落的硬核科技科普解说女声来讲述，语调自然克制不拖腔。"
)

SFX_LABELS: dict[str, str] = {
    "page_turn": "翻页转场",
    "pencil_circle": "手绘红圈",
    "highlighter": "荧光笔高亮",
    "wood_tick": "木质节点敲击",
    "snip": "剪刀切词",
    "muted_thud": "低沉定格",
    "chime": "清脆提示音",
    "whoosh": "卡片掠过",
    "type_clack": "键盘清脆敲击",
    "chalk_draw": "粉笔板书",
    "comic_pop": "Q版弹出",
    "shatter": "过载碎裂",
    "stamp_hit": "重磅盖章",
    "sparkle": "高光闪烁",
    "alarm_blip": "警报提示",
}


def _now_iso() -> str:
    return datetime.now(TZ).isoformat(timespec="seconds")


def _validate_episode_id(episode_id: str) -> str:
    clean = (episode_id or "").strip()
    if not EPISODE_ID_RE.fullmatch(clean):
        raise HTTPException(
            400,
            "episode_id 必须以字母或数字开头，仅允许字母、数字、点、下划线和连字符（1~64 位）。",
        )
    return clean


def _find_episode_file(episodes_dir: Path, episode_id: str) -> Path | None:
    if not episodes_dir.is_dir():
        return None
    for path in sorted(episodes_dir.glob("*.json")):
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if str(raw.get("episode_id") or "") == episode_id:
                return path
        except Exception:
            continue
    return None


def _media_url(episode_id: str, rel_path: str, file_path: Path) -> str:
    try:
        mtime_ns = file_path.stat().st_mtime_ns
    except OSError:
        mtime_ns = 0
    return f"/media/explainer/{episode_id}/{rel_path}?t={mtime_ns}"


def _collect_episode_assets(ep_out: Path, episode_id: str) -> dict[str, Any]:
    assets: dict[str, Any] = {
        "has_timeline": False,
        "has_video": False,
        "video_size_mb": None,
        "has_cover": False,
        "has_master_audio": False,
        "has_srt": False,
        "cache_count": 0,
        "media_count": 0,
        "video_url": None,
        "cover_url": None,
        "master_audio_url": None,
        "srt_url": None,
        "timeline_url": None,
        "auditions": [],
        "previews": [],
        "preview_frames": [],
    }
    if not ep_out.is_dir():
        return assets

    tl_path = ep_out / "timeline.json"
    if tl_path.is_file():
        assets["has_timeline"] = True
        assets["timeline_url"] = _media_url(episode_id, "timeline.json", tl_path)

    video_path = ep_out / f"{episode_id}.mp4"
    if video_path.is_file():
        assets["has_video"] = True
        assets["video_size_mb"] = round(video_path.stat().st_size / (1024 * 1024), 2)
        assets["video_url"] = _media_url(episode_id, f"{episode_id}.mp4", video_path)

    cover_path = ep_out / "cover.jpg"
    if cover_path.is_file():
        assets["has_cover"] = True
        assets["cover_url"] = _media_url(episode_id, "cover.jpg", cover_path)

    audio_path = ep_out / "master_audio.wav"
    if audio_path.is_file():
        assets["has_master_audio"] = True
        assets["master_audio_url"] = _media_url(episode_id, "master_audio.wav", audio_path)

    srt_path = ep_out / "captions.srt"
    if srt_path.is_file():
        assets["has_srt"] = True
        assets["srt_url"] = _media_url(episode_id, "captions.srt", srt_path)

    cache_dir = ep_out / ".scene_cache"
    if cache_dir.is_dir():
        assets["cache_count"] = sum(1 for p in cache_dir.glob("*.mp4") if p.is_file())

    aud_dir = ep_out / "auditions"
    if aud_dir.is_dir():
        aud_items: list[dict[str, Any]] = []
        for wav in sorted(aud_dir.glob("*.wav")):
            aud_items.append(
                {
                    "filename": wav.name,
                    "is_bgm_mix": wav.stem.endswith("_bgm"),
                    "url": _media_url(episode_id, f"auditions/{wav.name}", wav),
                }
            )
        assets["auditions"] = aud_items

    preview_items: list[dict[str, Any]] = []
    for mp4 in sorted(ep_out.glob("preview_*.mp4")):
        sid = mp4.stem[len("preview_") :]
        preview_items.append(
            {
                "scene_id": sid,
                "filename": mp4.name,
                "url": _media_url(episode_id, mp4.name, mp4),
            }
        )
    assets["previews"] = preview_items

    frames_dir = ep_out / "preview_frames"
    if frames_dir.is_dir():
        assets["preview_frames"] = [
            {
                "filename": png.name,
                "url": _media_url(episode_id, f"preview_frames/{png.name}", png),
            }
            for png in sorted(frames_dir.glob("*.png"))
        ]

    bili_history = load_publish_history(ep_out)
    assets["bilibili_history"] = bili_history
    assets["latest_bilibili"] = bili_history[0] if bili_history else None
    return assets


_SCRIPT_CACHE_LOCK = threading.Lock()
_SCRIPT_PARSE_CACHE: dict[str, tuple[int, int, ExplainerScript]] = {}
_TIMELINE_DUR_CACHE: dict[str, tuple[int, int, float | None]] = {}


def _load_script_cached(path: Path) -> ExplainerScript:
    st = path.stat()
    key = str(path)
    with _SCRIPT_CACHE_LOCK:
        hit = _SCRIPT_PARSE_CACHE.get(key)
        if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
            return hit[2]
    script = load_script(path)
    with _SCRIPT_CACHE_LOCK:
        if len(_SCRIPT_PARSE_CACHE) > 256:
            _SCRIPT_PARSE_CACHE.clear()
        _SCRIPT_PARSE_CACHE[key] = (st.st_mtime_ns, st.st_size, script)
    return script


def _load_timeline_duration_cached(tl_path: Path) -> float | None:
    try:
        st = tl_path.stat()
    except OSError:
        return None
    key = str(tl_path)
    with _SCRIPT_CACHE_LOCK:
        hit = _TIMELINE_DUR_CACHE.get(key)
        if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
            return hit[2]
    try:
        tl = json.loads(tl_path.read_text(encoding="utf-8"))
        dur = float(tl.get("duration_sec")) if tl.get("duration_sec") is not None else None
    except Exception:
        dur = None
    with _SCRIPT_CACHE_LOCK:
        if len(_TIMELINE_DUR_CACHE) > 256:
            _TIMELINE_DUR_CACHE.clear()
        _TIMELINE_DUR_CACHE[key] = (st.st_mtime_ns, st.st_size, dur)
    return dur


def _resolve_default_explainer_provider(explicit: str | None = None) -> ExplainerTTSProvider:
    if explicit and explicit in VALID_EXPLAINER_TTS_PROVIDERS:
        return explicit  # type: ignore[return-value]
    if is_volc_configured():
        return "volc"
    env_prov = os.getenv("STUDIO_TTS_PROVIDER", "").strip().lower()
    if env_prov in ("edge", "openai", "http"):
        return env_prov  # type: ignore[return-value]
    return "volc"


def _build_episode_summary(
    script_path: Path, script: ExplainerScript, output_dir: Path
) -> dict[str, Any]:
    ep_out = output_dir / script.episode_id
    assets = _collect_episode_assets(ep_out, script.episode_id)
    duration_sec: float | None = (
        _load_timeline_duration_cached(ep_out / "timeline.json")
        if assets["has_timeline"]
        else None
    )

    assets["media_count"] = len(
        list_episode_media(script.episode_id, output_root=output_dir)
    )
    mtime_iso = datetime.fromtimestamp(script_path.stat().st_mtime, tz=TZ).isoformat(
        timespec="seconds"
    )
    return {
        "episode_id": script.episode_id,
        "file_name": script_path.name,
        "series_title": script.series_title,
        "episode_number": script.episode_number,
        "title": script.title,
        "tts_provider": script.tts_provider,
        "default_speaker": script.default_speaker,
        "speech_rate": script.speech_rate,
        "scenes_count": len(script.scenes),
        "lines_count": sum(len(s.lines) for s in script.scenes),
        "duration_sec": duration_sec,
        "updated_at": mtime_iso,
        "source_repo": script.source_repo.model_dump() if script.source_repo else None,
        "assets": assets,
    }


def _atomic_write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        tmp_file = Path(tmp) / path.name
        tmp_file.write_text(text, encoding="utf-8")
        tmp_file.replace(path)


class MediaImportRequest(BaseModel):
    download_url: str = Field(min_length=1, max_length=2048)
    kind: Literal["auto", "image", "video"] = "auto"
    source: str = Field(default="external", max_length=40)
    title: str = Field(default="", max_length=160)
    attribution: str = Field(default="", max_length=200)
    page_url: str = Field(default="", max_length=2048)
    license_name: str = Field(default="", max_length=80)
    trim_start_sec: float = Field(default=0.0, ge=0.0, le=3600.0)
    trim_end_sec: float = Field(default=0.0, ge=0.0, le=3600.0)


class WebVideoExtractRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)


class VideoClipRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)
    start_sec: float = Field(default=0.0, ge=0.0, le=7200.0)
    end_sec: float = Field(default=8.0, ge=0.0, le=7200.0)
    title: str = Field(default="", max_length=160)
    attribution: str = Field(default="", max_length=200)


class MediaCaptureRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)
    mode: Literal["screenshot", "scroll_video"] = "screenshot"
    scroll_sec: float = Field(default=5.0, ge=2.0, le=10.0)
    selector: str = Field(default="", max_length=240)
    title: str = Field(default="", max_length=160)


class CreateEpisodeRequest(BaseModel):
    episode_id: str = Field(min_length=1, max_length=64)
    episode_number: str = Field(default="02", min_length=1, max_length=12)
    series_title: str = Field(default="AI 黑盒手记", min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=160)


class AuditionRequest(BaseModel):
    speakers: list[str] | None = None
    provider: str | None = None
    speech_rate: int | None = Field(default=None, ge=-50, le=100)
    tts_context: str | None = None
    with_bgm: bool = True


class BuildRequest(BaseModel):
    scenes: list[str] | None = None
    force: bool = False
    skip_render: bool = False
    verify_frames: bool = True
    provider: str | None = None
    speaker: str | None = None
    speech_rate: int | None = Field(default=None, ge=-50, le=100)
    tts_context: str | None = None


class GenerateEpisodeRequest(BaseModel):
    prompt: str = Field(default="", max_length=2000)
    mode: Literal["new", "revise"] = "new"
    episode_id: str | None = None
    repo_url: str | None = None
    series_id: str | None = None
    series_title: str | None = Field(default=None, max_length=64)
    editorial_preset: EditorialPreset | None = None
    target_duration_sec: int = Field(default=60, ge=20, le=600)
    speaker: str | None = None
    tts_provider: ExplainerTTSProvider | None = None
    capture_screenshot: bool = True
    auto_source_media: bool = True
    overwrite_draft: bool = False
    auto_build: bool = True
    visual_style: Literal["studio", "classic"] | None = None
    studio_character: str | None = Field(default=None, max_length=64)
    studio_mascot: bool | None = None
    studio_transitions: bool | None = None


class UpdateMediaMetaRequest(BaseModel):
    title: str | None = Field(default=None, max_length=120)
    note: str | None = Field(default=None, max_length=300)


class ApplyCandidateRequest(BaseModel):
    scene_id: str = Field(min_length=1, max_length=64)
    candidate_index: int = Field(ge=0, le=20)


class RecastSceneMediaRequest(BaseModel):
    query: str = Field(default="", max_length=200)
    prefer_kind: Literal["any", "image", "video"] = "any"
    mode: Literal["search", "arxiv_paper", "web_screenshot", "web_scroll"] = "search"
    url: str = Field(default="", max_length=2048)


class AutoCastEpisodeRequest(BaseModel):
    max_scenes: int = Field(default=2, ge=1, le=4)


class CreateSeriesRequest(BaseModel):
    id: str | None = None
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


class UpdateSeriesRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=64)
    kind: Literal["general", "github_repo"] | None = None
    editorial_preset: EditorialPreset | None = None
    accent: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    description: str | None = Field(default=None, max_length=240)
    default_duration_sec: int | None = Field(default=None, ge=20, le=600)
    default_speaker: str | None = Field(default=None, max_length=120)
    default_visual_style: Literal["studio", "classic"] | None = None
    default_studio_character: str | None = Field(default=None, min_length=1, max_length=64)
    default_studio_mascot: bool | None = None
    default_studio_transitions: bool | None = None


class RecommendTopicsRequest(BaseModel):
    series_id: str | None = Field(default=None, max_length=64)
    focus: str = Field(default="", max_length=200)
    strategy: TopicStrategy = "balanced"
    count: int = Field(default=6, ge=3, le=8)
    exclude_titles: list[str] = Field(default_factory=list)
    force_refresh: bool = False


def _default_starter_script(req: CreateEpisodeRequest) -> dict[str, Any]:
    return {
        "episode_id": req.episode_id.strip(),
        "series_title": req.series_title.strip(),
        "episode_number": req.episode_number.strip(),
        "title": req.title.strip(),
        "cover_headline": req.title.strip(),
        "cover_highlight": req.title.strip()[:4],
        "cover_badge": f"{req.series_title.strip()} · EP{req.episode_number.strip()}",
        "fps": 30,
        "width": 1920,
        "height": 1080,
        "tts_provider": "volc",
        "default_speaker": "zh_female_tianmeixiaoyuan_uranus_bigtts",
        "speech_rate": 12,
        "tts_context": DEFAULT_TTS_CONTEXT,
        "bgm_enabled": True,
        "bgm_gain": 0.22,
        "pronunciation_map": {},
        "scenes": [
            {
                "id": "s01_hook",
                "component": "TitleRevealScene",
                "chapter": "01 · 核心问题",
                "title": "先抛出反常识现象",
                "subtitle": "从日常现象引出底层机制",
                "transition_sfx": None,
                "lead_in": 0.12,
                "tail_out": 0.24,
                "props": dict(REGISTERED_COMPONENTS["TitleRevealScene"]["default_props"]),
                "lines": [
                    {
                        "id": "l1",
                        "text": "今天我们一起，彻底拆解这个问题背后的核心原理。",
                        "direction": "",
                        "hold": 0.22,
                        "cues": [
                            {"id": "highlight_letters", "match": "拆解", "sfx": "wood_tick"},
                            {"id": "open_cover", "match": "核心原理", "sfx": "chime"},
                        ],
                    }
                ],
            },
            {
                "id": "s02_steps",
                "component": "AlgoStepBoardScene",
                "chapter": "02 · 机制拆解",
                "title": "三步看懂底层执行流",
                "subtitle": "输入 -> 映射 -> 输出",
                "transition_sfx": "page_turn",
                "lead_in": 0.12,
                "tail_out": 0.24,
                "props": dict(REGISTERED_COMPONENTS["AlgoStepBoardScene"]["default_props"]),
                "lines": [
                    {
                        "id": "l2",
                        "text": "第一步先把原始输入切成结构单元，第二步完成查表映射，第三步交给网络做推理。",
                        "direction": "",
                        "hold": 0.22,
                        "cues": [
                            {"id": "step_1", "match": "第一步", "sfx": "wood_tick"},
                            {"id": "step_2", "match": "第二步", "sfx": "pencil_circle"},
                            {"id": "step_3", "match": "第三步", "sfx": "chime"},
                        ],
                    }
                ],
            },
            {
                "id": "s03_takeaway",
                "component": "TakeawaySheetScene",
                "chapter": "03 · 工程小结",
                "title": "三条关键直觉",
                "subtitle": "理解边界才能用好工具",
                "transition_sfx": "whoosh",
                "lead_in": 0.12,
                "tail_out": 0.36,
                "props": dict(REGISTERED_COMPONENTS["TakeawaySheetScene"]["default_props"]),
                "lines": [
                    {
                        "id": "l3",
                        "text": "记住这三条直觉，下次遇到大模型边界问题，你就能一眼看出症结所在。",
                        "direction": "",
                        "hold": 0.26,
                        "cues": [
                            {"id": "takeaway_1", "match": "三条直觉", "sfx": "wood_tick"},
                            {"id": "takeaway_2", "match": "边界问题", "sfx": "highlighter"},
                            {"id": "takeaway_outro", "match": "症结所在", "sfx": "chime"},
                        ],
                    }
                ],
            },
        ],
    }


class ExplainerJobManager:
    """SQLite-backed background job runner for explainer builds, auditions, and AI plans."""

    _CORE_KEYS = frozenset(
        {
            "job_id",
            "episode_id",
            "kind",
            "state",
            "progress",
            "logs",
            "result",
            "error",
            "created_at",
            "updated_at",
            "finished_at",
        }
    )

    def __init__(self, *, max_jobs: int = 40, db_path: Path | None = None) -> None:
        self._lock = threading.RLock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._order: list[str] = []
        self._max_jobs = max_jobs
        self._db_path = db_path.resolve() if db_path is not None else None
        self._cancel_events: dict[str, threading.Event] = {}
        self._active_procs: dict[str, set[subprocess.Popen[Any]]] = {}
        self._last_db_flush: dict[str, float] = {}
        self._seq = 0
        self._change_seq = 0
        if self._db_path is not None:
            self._init_db()

    def _init_db(self) -> None:
        assert self._db_path is not None
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self._db_path, timeout=15)) as db, db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=NORMAL")
            db.execute(
                "CREATE TABLE IF NOT EXISTS explainer_jobs ("
                "job_id TEXT PRIMARY KEY, "
                "seq INTEGER NOT NULL, "
                "document TEXT NOT NULL)"
            )
            rows = db.execute(
                "SELECT job_id, seq, document FROM explainer_jobs ORDER BY seq ASC"
            ).fetchall()
            now_str = _now_iso()
            for jid, seq, doc_str in rows[-self._max_jobs :]:
                try:
                    job = json.loads(doc_str)
                except Exception:
                    continue
                if not isinstance(job, dict):
                    continue
                self._seq = max(self._seq, int(seq or 0))
                if job.get("state") in ("queued", "running"):
                    job["state"] = "failed"
                    job["error"] = "服务重启导致后台任务中断，请点击重试继续构建。"
                    job["progress"] = {"stage": "failed", "current": 0, "total": 1}
                    job["finished_at"] = now_str
                    job["updated_at"] = now_str
                    logs = job.setdefault("logs", [])
                    if isinstance(logs, list):
                        logs.append(f"[{now_str}] [WARN] 服务重启，中断未完成任务")
                    db.execute(
                        "UPDATE explainer_jobs SET document=? WHERE job_id=?",
                        (json.dumps(job, ensure_ascii=False), jid),
                    )
                self._jobs[jid] = job
                self._order.append(jid)

    def _persist_locked(self, job_id: str, *, force: bool = True) -> None:
        self._change_seq += 1
        if self._db_path is None:
            return
        job = self._jobs.get(job_id)
        if job is None:
            return
        now_mono = time.monotonic()
        if not force and (now_mono - self._last_db_flush.get(job_id, 0.0)) < 0.45:
            return
        self._last_db_flush[job_id] = now_mono
        seq = int(job.get("_seq") or 0)
        if seq <= 0:
            self._seq += 1
            seq = self._seq
            job["_seq"] = seq
        snap = {k: v for k, v in job.items() if k != "_seq"}
        try:
            with closing(sqlite3.connect(self._db_path, timeout=15)) as db, db:
                db.execute(
                    "INSERT INTO explainer_jobs(job_id, seq, document) VALUES (?, ?, ?) "
                    "ON CONFLICT(job_id) DO UPDATE SET document=excluded.document",
                    (job_id, seq, json.dumps(snap, ensure_ascii=False)),
                )
        except sqlite3.Error:
            pass

    def _delete_from_db_locked(self, job_id: str) -> None:
        self._change_seq += 1
        self._last_db_flush.pop(job_id, None)
        if self._db_path is None:
            return
        try:
            with closing(sqlite3.connect(self._db_path, timeout=15)) as db, db:
                db.execute("DELETE FROM explainer_jobs WHERE job_id=?", (job_id,))
        except sqlite3.Error:
            pass

    def change_seq(self) -> int:
        with self._lock:
            return self._change_seq

    @staticmethod
    def _snapshot(job: dict[str, Any]) -> dict[str, Any]:
        snap = {k: v for k, v in job.items() if k != "_seq"}
        if isinstance(job.get("progress"), dict):
            snap["progress"] = dict(job["progress"])
        if isinstance(job.get("logs"), list):
            snap["logs"] = list(job["logs"])
        return snap

    def slot_lock(self) -> threading.RLock:
        return self._lock

    def active_episode_slots(
        self, *, series_title: str | None = None
    ) -> tuple[set[str], set[int]]:
        target_series = series_title.strip() if series_title and series_title.strip() else None
        with self._lock:
            ids: set[str] = set()
            nums: set[int] = set()
            for j in self._jobs.values():
                if j.get("state") not in ("queued", "running"):
                    continue
                eid = str(j.get("episode_id") or "").strip()
                if eid:
                    ids.add(eid)
                if target_series is not None:
                    job_series = str(j.get("series_title") or "").strip()
                    if job_series != target_series:
                        continue
                ep_num = str(j.get("episode_number") or "").strip()
                m = re.search(r"\d+", ep_num) if ep_num else re.match(r"^(?:ep|gh)(\d+)", eid, re.I)
                if m:
                    nums.add(int(m.group(0)))
            return ids, nums

    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                self._snapshot(self._jobs[jid])
                for jid in reversed(self._order)
                if jid in self._jobs
            ]

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return self._snapshot(job) if job is not None else None

    def has_active_job(self, episode_id: str) -> bool:
        with self._lock:
            return any(
                j["episode_id"] == episode_id and j["state"] in ("queued", "running")
                for j in self._jobs.values()
            )

    def cancel_job(self, job_id: str) -> dict[str, Any]:
        procs_to_stop: list[subprocess.Popen[Any]] = []
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise HTTPException(404, f"找不到任务 '{job_id}'")
            if job.get("state") not in ("queued", "running"):
                return self._snapshot(job)
            evt = self._cancel_events.get(job_id)
            if evt is not None:
                evt.set()
            procs_to_stop = list(self._active_procs.get(job_id) or ())
            now_str = _now_iso()
            job["state"] = "cancelled"
            job["error"] = "已手动取消"
            job["progress"] = {"stage": "cancelled", "current": 0, "total": 1}
            job["finished_at"] = now_str
            job["updated_at"] = now_str
            job["logs"].append(f"[{now_str}] 任务已由用户手动取消")
            self._persist_locked(job_id, force=True)
            snap = self._snapshot(job)

        for proc in procs_to_stop:
            try:
                if proc.poll() is None:
                    proc.terminate()
            except OSError:
                pass
        return snap

    def delete_job(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise HTTPException(404, f"找不到任务 '{job_id}'")
            if job.get("state") in ("queued", "running"):
                raise HTTPException(409, "任务仍在执行中，请先取消任务后再删除。")
            self._jobs.pop(job_id, None)
            self._cancel_events.pop(job_id, None)
            self._active_procs.pop(job_id, None)
            self._order = [jid for jid in self._order if jid != job_id]
            self._delete_from_db_locked(job_id)
            return {"deleted": job_id}

    def submit(
        self,
        episode_id: str,
        kind: str,
        fn: Any,
        *,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        cancel_evt = threading.Event()
        with self._lock:
            if self.has_active_job(episode_id):
                raise HTTPException(
                    409, f"剧集 '{episode_id}' 已有进行中的后台任务，请等待其完成。"
                )
            job_id = f"exp_{uuid.uuid4().hex[:10]}"
            self._seq += 1
            now_str = _now_iso()
            job: dict[str, Any] = {
                "_seq": self._seq,
                "job_id": job_id,
                "episode_id": episode_id,
                "kind": kind,
                "state": "running",
                "progress": {"stage": "starting", "current": 0, "total": 1},
                "logs": [f"[{now_str}] 启动 {kind} 任务：{episode_id}"],
                "result": None,
                "error": None,
                "created_at": now_str,
                "updated_at": now_str,
                "finished_at": None,
            }
            if meta:
                for key, val in meta.items():
                    if key not in self._CORE_KEYS and key != "_seq":
                        job[key] = val
            self._jobs[job_id] = job
            self._cancel_events[job_id] = cancel_evt
            self._active_procs[job_id] = set()
            self._order.append(job_id)
            while len(self._order) > self._max_jobs:
                oldest = self._order.pop(0)
                self._jobs.pop(oldest, None)
                self._cancel_events.pop(oldest, None)
                self._active_procs.pop(oldest, None)
                self._delete_from_db_locked(oldest)
            self._persist_locked(job_id, force=True)
            initial_snap = self._snapshot(job)

        def _register_proc(proc: subprocess.Popen[Any]) -> None:
            if cancel_evt.is_set():
                try:
                    proc.terminate()
                except OSError:
                    pass
                raise JobCancelledError("任务已手动取消")
            with self._lock:
                bucket = self._active_procs.get(job_id)
                if bucket is not None:
                    bucket.add(proc)

        def _unregister_proc(proc: subprocess.Popen[Any]) -> None:
            with self._lock:
                bucket = self._active_procs.get(job_id)
                if bucket is not None:
                    bucket.discard(proc)

        def append_log(msg: str) -> None:
            if cancel_evt.is_set():
                raise JobCancelledError("任务已手动取消")
            with self._lock:
                target = self._jobs.get(job_id)
                if not target or target.get("state") == "cancelled":
                    return
                lines = target["logs"]
                lines.append(msg)
                if len(lines) > 300:
                    del lines[: len(lines) - 300]
                target["updated_at"] = _now_iso()
                self._persist_locked(job_id, force=False)

        def set_progress(prog: dict[str, Any]) -> None:
            if cancel_evt.is_set():
                raise JobCancelledError("任务已手动取消")
            with self._lock:
                target = self._jobs.get(job_id)
                if not target or target.get("state") == "cancelled":
                    return
                prev_stage = (target.get("progress") or {}).get("stage")
                next_prog = dict(prog)
                target["progress"] = next_prog
                target["updated_at"] = _now_iso()
                self._persist_locked(
                    job_id, force=bool(next_prog.get("stage") != prev_stage)
                )

        def update_meta(patch: dict[str, Any]) -> None:
            if cancel_evt.is_set():
                raise JobCancelledError("任务已手动取消")
            with self._lock:
                target = self._jobs.get(job_id)
                if not target or target.get("state") == "cancelled":
                    return
                for key, val in patch.items():
                    if key not in self._CORE_KEYS and key != "_seq":
                        target[key] = val
                target["updated_at"] = _now_iso()
                self._persist_locked(job_id, force=True)

        def _runner() -> None:
            try:
                with bind_job_cancellation(cancel_evt, _register_proc, _unregister_proc):
                    result = fn(append_log, set_progress, update_meta)
                with self._lock:
                    target = self._jobs.get(job_id)
                    if target and target.get("state") != "cancelled" and not cancel_evt.is_set():
                        now_done = _now_iso()
                        target["state"] = "done"
                        target["result"] = result
                        target["progress"] = {"stage": "done", "current": 1, "total": 1}
                        target["logs"].append(f"[{now_done}] 任务完成")
                        target["finished_at"] = now_done
                        target["updated_at"] = now_done
                        self._persist_locked(job_id, force=True)
            except JobCancelledError:
                with self._lock:
                    target = self._jobs.get(job_id)
                    if target and target.get("state") != "cancelled":
                        now_c = _now_iso()
                        target["state"] = "cancelled"
                        target["error"] = "已手动取消"
                        target["progress"] = {"stage": "cancelled", "current": 0, "total": 1}
                        target["finished_at"] = now_c
                        target["updated_at"] = now_c
                        target["logs"].append(f"[{now_c}] 任务已取消")
                        self._persist_locked(job_id, force=True)
            except Exception as exc:
                with self._lock:
                    target = self._jobs.get(job_id)
                    if target and target.get("state") != "cancelled" and not cancel_evt.is_set():
                        now_f = _now_iso()
                        target["state"] = "failed"
                        target["error"] = str(exc)
                        target["progress"] = {"stage": "failed", "current": 0, "total": 1}
                        target["logs"].append(f"[{now_f}] [ERROR] {exc}")
                        target["finished_at"] = now_f
                        target["updated_at"] = now_f
                        self._persist_locked(job_id, force=True)
            finally:
                with self._lock:
                    self._cancel_events.pop(job_id, None)
                    self._active_procs.pop(job_id, None)

        t = threading.Thread(target=_runner, daemon=True, name=f"explainer-{job_id}")
        t.start()
        return initial_snap


def build_explainer_router(
    *,
    episodes_dir: Path | None = None,
    output_dir: Path | None = None,
    job_manager: ExplainerJobManager | None = None,
) -> APIRouter:
    """Create the FastAPI APIRouter for the 科普动画工坊 studio endpoints."""
    ep_dir = (episodes_dir or DEFAULT_EPISODES_DIR).resolve()
    out_dir = (output_dir or DEFAULT_EXPLAINER_OUTPUT_DIR).resolve()
    jobs = job_manager or ExplainerJobManager(db_path=out_dir / ".jobs.sqlite3")
    router = APIRouter()
    router.explainer_jobs = jobs  # type: ignore[attr-defined]

    @router.get("/api/explainer/meta")
    def explainer_meta() -> dict[str, Any]:
        return {
            "components": REGISTERED_COMPONENTS,
            "sfx_list": [
                {"id": sfx, "label": SFX_LABELS.get(sfx, sfx)}
                for sfx in sorted(SUPPORTED_SFX)
            ],
            "volc_speakers": VOLC_SPEAKER_CATALOG,
            "mlx_speakers": MLX_SPEAKER_CATALOG,
            "edge_speakers": EDGE_SPEAKER_CATALOG,
            "openai_speakers": OPENAI_SPEAKER_CATALOG,
            "http_speakers": HTTP_SPEAKER_CATALOG,
            "studio_characters": list_studio_characters(),
            "volc_configured": is_volc_configured(),
            "edge_available": is_edge_tts_available(),
            "default_tts_provider": _resolve_default_explainer_provider(),
            "default_tts_context": DEFAULT_TTS_CONTEXT,
            "llm": llm_status(),
            "media_providers": media_provider_status(),
            "yt_dlp_available": yt_dlp_available(),
        }

    def _scan_episode_summaries() -> list[dict[str, Any]]:
        ep_dir.mkdir(parents=True, exist_ok=True)
        items: list[dict[str, Any]] = []
        for path in sorted(ep_dir.glob("*.json")):
            try:
                script = _load_script_cached(path)
                items.append(_build_episode_summary(path, script, out_dir))
            except Exception:
                continue
        return items

    def _serialize_series_list(
        episodes_list: list[dict[str, Any]] | None = None,
        jobs_list: list[dict[str, Any]] | None = None,
    ) -> list[dict[str, Any]]:
        eps = episodes_list if episodes_list is not None else _scan_episode_summaries()
        jbs = jobs_list if jobs_list is not None else jobs.list_jobs()
        ep_counts: dict[str, int] = {}
        for ep in eps:
            st = str(ep.get("series_title") or "").strip()
            if st:
                ep_counts[st] = ep_counts.get(st, 0) + 1
        active_counts: dict[str, int] = {}
        for j in jbs:
            if j.get("state") in ("queued", "running"):
                st = str(j.get("series_title") or "").strip()
                if st:
                    active_counts[st] = active_counts.get(st, 0) + 1
        catalog = load_series_catalog(ep_dir, out_dir)
        out: list[dict[str, Any]] = []
        for s in catalog:
            st = s.title.strip()
            out.append(
                {
                    **s.model_dump(),
                    "episodes_count": ep_counts.get(st, 0),
                    "active_jobs_count": active_counts.get(st, 0),
                }
            )
        return out

    @router.get("/api/explainer/series")
    def list_series() -> dict[str, Any]:
        return {"series": _serialize_series_list()}

    @router.post("/api/explainer/series", status_code=201)
    def create_explainer_series(body: CreateSeriesRequest) -> dict[str, Any]:
        try:
            created = create_series(ep_dir, out_dir, body.model_dump())
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        all_series = _serialize_series_list()
        enriched = next((s for s in all_series if s["id"] == created.id), created.model_dump())
        return {"series": enriched, "all_series": all_series}

    @router.put("/api/explainer/series/{series_id}")
    def update_explainer_series(series_id: str, body: UpdateSeriesRequest) -> dict[str, Any]:
        try:
            updated, updated_eps = update_series(
                ep_dir, out_dir, series_id, body.model_dump(exclude_none=True)
            )
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        all_series = _serialize_series_list()
        enriched = next((s for s in all_series if s["id"] == updated.id), updated.model_dump())
        return {
            "series": enriched,
            "updated_episodes": updated_eps,
            "all_series": all_series,
        }

    @router.delete("/api/explainer/series/{series_id}")
    def delete_explainer_series(series_id: str) -> dict[str, Any]:
        active_titles = {
            str(j.get("series_title") or "").strip()
            for j in jobs.list_jobs()
            if j.get("state") in ("queued", "running") and str(j.get("series_title") or "").strip()
        }
        try:
            delete_series(
                ep_dir, out_dir, series_id, active_series_titles=active_titles
            )
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        return {"deleted": series_id, "all_series": _serialize_series_list()}

    @router.get("/api/explainer/episodes")
    def list_episodes() -> dict[str, Any]:
        items = _scan_episode_summaries()
        recent_jobs = jobs.list_jobs()[:12]
        return {
            "episodes": items,
            "jobs": recent_jobs,
            "series": _serialize_series_list(items, recent_jobs),
        }

    @router.post("/api/explainer/episodes", status_code=201)
    def create_episode(body: CreateEpisodeRequest) -> dict[str, Any]:
        eid = _validate_episode_id(body.episode_id)
        if _find_episode_file(ep_dir, eid) is not None:
            raise HTTPException(409, f"剧集 ID '{eid}' 已存在。")
        safe_slug = eid.replace("-", "_")
        dest = ep_dir / f"{safe_slug}.json"
        if dest.exists():
            raise HTTPException(409, f"脚本文件 '{dest.name}' 已存在。")

        raw_script = _default_starter_script(body)
        script = ExplainerScript.model_validate(raw_script)
        _atomic_write_json(dest, script.model_dump())
        return {
            "episode": _build_episode_summary(dest, script, out_dir),
            "script": script.model_dump(),
            "check": check_script(script),
        }

    @router.get("/api/explainer/topics/signals")
    async def get_topic_signals(
        series_id: str | None = Query(default=None, max_length=64),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        target_series = None
        if series_id and series_id.strip():
            catalog = load_series_catalog(ep_dir, out_dir)
            target_series = find_series(catalog, series_id=series_id)
            if target_series is None:
                raise HTTPException(404, f"找不到栏目 '{series_id}'。")
        return await run_in_threadpool(
            fetch_hot_signals, target_series, force_refresh=refresh
        )

    @router.get("/api/explainer/topics/cached")
    def get_cached_topics(
        series_id: str | None = None,
        strategy: TopicStrategy = "balanced",
    ) -> dict[str, Any]:
        target_series = None
        if series_id and series_id.strip():
            catalog = load_series_catalog(ep_dir, out_dir)
            target_series = find_series(catalog, series_id=series_id)
            if target_series is None:
                raise HTTPException(404, f"找不到栏目 '{series_id}'。")
        cached = load_cached_topic_recommendation(
            episodes_dir=ep_dir,
            series=target_series,
            strategy=strategy,
        )
        return {"cached": cached}

    @router.post("/api/explainer/topics/recommend")
    async def recommend_explainer_topics(body: RecommendTopicsRequest) -> dict[str, Any]:
        if not llm_status()["ready"]:
            raise HTTPException(
                422,
                "尚未配置文稿大模型 API Key，请先到左侧「设置与环境 → 文稿大模型」或 .env 中配置。",
            )
        target_series = None
        if body.series_id and body.series_id.strip():
            catalog = load_series_catalog(ep_dir, out_dir)
            target_series = find_series(catalog, series_id=body.series_id)
            if target_series is None:
                raise HTTPException(404, f"找不到栏目 '{body.series_id}'。")
        try:
            return await run_in_threadpool(
                recommend_topics,
                episodes_dir=ep_dir,
                series=target_series,
                focus=body.focus,
                strategy=body.strategy,
                count=body.count,
                exclude_titles=body.exclude_titles,
                force_refresh=body.force_refresh,
            )
        except ValueError as exc:
            raise HTTPException(502, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, f"AI 选题分析失败：{exc}") from exc

    @router.post("/api/explainer/generate")
    def generate_episode_by_prompt(body: GenerateEpisodeRequest) -> dict[str, Any]:
        if not llm_status()["ready"]:
            raise HTTPException(
                422,
                "尚未配置文稿大模型 API Key，请先到左侧「环境与维护 → 文稿大模型」或 .env 中配置。",
            )
        ep_dir.mkdir(parents=True, exist_ok=True)
        gh_repo: tuple[str, str] | None = None
        extra_instruction = body.prompt.strip()

        target_series = None
        if body.mode == "new":
            if body.series_id and body.series_id.strip():
                catalog = load_series_catalog(ep_dir, out_dir)
                target_series = find_series(catalog, series_id=body.series_id)
                if target_series is None:
                    raise HTTPException(404, f"找不到栏目 '{body.series_id}'。")

            if body.repo_url and body.repo_url.strip():
                gh_repo = parse_github_repo_url(body.repo_url)
                if gh_repo is None:
                    raise HTTPException(
                        422,
                        "无法识别有效的 GitHub 仓库链接（示例：https://github.com/owner/repo）。",
                    )
            else:
                detected = extract_github_repo_from_text(body.prompt)
                if detected is not None:
                    gh_repo = (detected[0], detected[1])
                    extra_instruction = detected[2]

            if target_series is not None and target_series.kind == "github_repo" and gh_repo is None:
                raise HTTPException(
                    422,
                    f"「{target_series.title}」为 GitHub 开源拆解栏目，请粘贴有效的 GitHub 仓库链接。",
                )
            if gh_repo is None and len(body.prompt.strip()) < 2:
                raise HTTPException(422, "请输入至少 2 个字符的视频提示词或 GitHub 仓库链接。")
        elif len(body.prompt.strip()) < 2:
            raise HTTPException(422, "请输入至少 2 个字符的修改指令。")

        with jobs.slot_lock():
            if body.mode == "revise":
                if not body.episode_id:
                    raise HTTPException(422, "改写模式必须指定 target episode_id。")
                target_id, script_path, existing_script = _load_or_404(body.episode_id)
                ep_num = existing_script.episode_number
                eff_series = existing_script.series_title
            else:
                existing_script = None
                req_series = (
                    target_series.title
                    if target_series is not None
                    else (body.series_title or "").strip()
                )
                if gh_repo is not None:
                    eff_series = req_series or DEFAULT_GITHUB_SERIES_TITLE
                    reserved_ids, reserved_numbers = jobs.active_episode_slots(
                        series_title=eff_series
                    )
                    auto_num, auto_id = next_episode_slot(
                        ep_dir,
                        f"{gh_repo[0]} {gh_repo[1]}",
                        series_title=eff_series,
                        id_prefix="gh",
                        reserved_ids=reserved_ids,
                        reserved_numbers=reserved_numbers,
                    )
                else:
                    eff_series = req_series or "AI 黑盒手记"
                    scoped_series = None if eff_series == "AI 黑盒手记" else eff_series
                    reserved_ids, reserved_numbers = jobs.active_episode_slots(
                        series_title=scoped_series
                    )
                    auto_num, auto_id = next_episode_slot(
                        ep_dir,
                        body.prompt,
                        series_title=scoped_series,
                        reserved_ids=reserved_ids,
                        reserved_numbers=reserved_numbers,
                    )
                ep_num = auto_num
                if body.overwrite_draft and body.episode_id and body.episode_id.strip():
                    req_id = _validate_episode_id(body.episode_id)
                    existing_draft_file = _find_episode_file(ep_dir, req_id)
                    if existing_draft_file is not None:
                        target_id, script_path, draft_script = _load_or_404(req_id)
                        ep_num = draft_script.episode_number
                        if not req_series:
                            eff_series = draft_script.series_title
                    else:
                        target_id = req_id
                        script_path = ep_dir / f"{target_id.replace('-', '_')}.json"
                else:
                    target_id = (
                        _validate_episode_id(body.episode_id)
                        if body.episode_id and body.episode_id.strip()
                        else auto_id
                    )
                    if _find_episode_file(ep_dir, target_id) is not None:
                        raise HTTPException(409, f"剧集 ID '{target_id}' 已存在。")
                    script_path = ep_dir / f"{target_id.replace('-', '_')}.json"

            display_prompt = body.prompt.strip() or (
                f"https://github.com/{gh_repo[0]}/{gh_repo[1]}" if gh_repo else ""
            )
            job_meta = {
                "mode": body.mode,
                "episode_number": ep_num,
                "series_title": eff_series,
                "title": (
                    existing_script.title
                    if existing_script
                    else (f"{gh_repo[0]}/{gh_repo[1]}" if gh_repo else "")
                ),
                "prompt": display_prompt,
                "target_duration_sec": body.target_duration_sec,
                "auto_build": body.auto_build,
                "script_ready": body.mode == "revise",
                "timeline_ready": False,
            }

            def _work(log_fn: Any, set_progress: Any, update_meta: Any) -> dict[str, Any]:
                ep_out = out_dir / target_id
                pre_media = list_episode_media(target_id, output_root=out_dir) if gh_repo is None else []
                total_steps = (
                    (5 if body.auto_build else 2)
                    if gh_repo is not None
                    else (
                        1
                        + (1 if pre_media else 0)
                        + (1 if body.auto_source_media else 0)
                        + (3 if body.auto_build else 0)
                    )
                )
                step_cursor = 1

                if body.mode == "revise":
                    assert existing_script is not None
                    if pre_media:
                        set_progress({"stage": "media_enrich", "current": step_cursor, "total": total_steps})
                        log_fn(f"[素材] 分析 {len(pre_media)} 份已有素材画面与用途...")
                        pre_media = enrich_episode_media_summaries(
                            target_id, output_root=out_dir, log_fn=log_fn
                        )
                        step_cursor += 1
                    set_progress({"stage": "ai_plan", "current": step_cursor, "total": total_steps})
                    log_fn(f"[AI] 根据提示词改写剧本 ({target_id})...")
                    planned_intents: dict[str, dict[str, Any]] = {}
                    script, report = revise_script_with_prompt(
                        existing_script,
                        body.prompt,
                        target_duration_sec=body.target_duration_sec,
                        media_assets=pre_media,
                        allow_auto_media=body.auto_source_media,
                        media_intents_out=planned_intents,
                    )
                    if body.auto_source_media:
                        has_prebound = any(
                            str((sc.props or {}).get("imageFile") or "").strip()
                            or str((sc.props or {}).get("videoFile") or "").strip()
                            for sc in script.scenes
                        )
                        if not planned_intents and not has_prebound:
                            planned_intents = plan_fallback_media_intents(
                                script, max_scenes=2, log_fn=log_fn
                            )
                        if planned_intents:
                            step_cursor += 1
                            set_progress({"stage": "media_cast", "current": step_cursor, "total": total_steps})
                            log_fn(f"[AI] 为 {len(planned_intents)} 个视觉分镜检索并挑选外部素材...")
                            script, _ = auto_cast_episode_media(
                                target_id,
                                script,
                                planned_intents,
                                output_root=out_dir,
                                log_fn=log_fn,
                            )
                            report = check_script(script)
                            has_any_media = any(
                                str((sc.props or {}).get("imageFile") or "").strip()
                                or str((sc.props or {}).get("videoFile") or "").strip()
                                for sc in script.scenes
                            )
                            if not has_any_media:
                                log_fn("  [素材] 未找到高契合度外部素材，保留原生手绘动画分镜")
                        elif not has_prebound:
                            log_fn("  [素材] 当前题材未识别出需配图的外部实拍分镜，保留原生动画")
                elif gh_repo is not None:
                    gh_owner, gh_repo_name = gh_repo
                    set_progress(
                        {"stage": "github_ingest", "current": step_cursor, "total": total_steps}
                    )
                    log_fn(f"[GitHub] 采集仓库事实档案与截图：{gh_owner}/{gh_repo_name}...")
                    dossier = fetch_github_dossier(
                        gh_owner,
                        gh_repo_name,
                        media_dir=ep_out / "media",
                        episode_id=target_id,
                        capture_screenshot=body.capture_screenshot,
                        log_fn=log_fn,
                    )
                    step_cursor += 1
                    set_progress(
                        {"stage": "ai_plan", "current": step_cursor, "total": total_steps}
                    )
                    log_fn(
                        f"[AI] 编排《{eff_series}》分镜与口播 ({target_id}, 目标 {body.target_duration_sec}s)..."
                    )
                    eff_vstyle = body.visual_style or (
                        target_series.default_visual_style if target_series else "studio"
                    )
                    eff_char = (body.studio_character or (
                        target_series.default_studio_character if target_series else "momo"
                    ) or "momo").strip()
                    eff_mascot = (
                        body.studio_mascot
                        if body.studio_mascot is not None
                        else (target_series.default_studio_mascot if target_series else True)
                    )
                    eff_trans = (
                        body.studio_transitions
                        if body.studio_transitions is not None
                        else (target_series.default_studio_transitions if target_series else True)
                    )
                    eff_preset = (
                        body.editorial_preset
                        if body.editorial_preset is not None
                        else resolve_editorial_preset(
                            target_series, series_title=eff_series
                        )
                    )
                    script, report = generate_github_repo_script(
                        dossier,
                        extra_instruction=extra_instruction,
                        episode_id=target_id,
                        episode_number=ep_num,
                        series_title=eff_series,
                        editorial_preset=eff_preset,
                        target_duration_sec=body.target_duration_sec,
                        speaker=body.speaker,
                        tts_provider=_resolve_default_explainer_provider(body.tts_provider),
                        visual_style=eff_vstyle,
                        studio_character=eff_char,
                        studio_mascot=eff_mascot,
                        studio_transitions=eff_trans,
                    )
                else:
                    if pre_media:
                        set_progress({"stage": "media_enrich", "current": step_cursor, "total": total_steps})
                        log_fn(f"[素材] 分析 {len(pre_media)} 份前置素材内容并生成视觉摘要...")
                        pre_media = enrich_episode_media_summaries(
                            target_id, output_root=out_dir, log_fn=log_fn
                        )
                        step_cursor += 1
                    set_progress(
                        {"stage": "ai_plan", "current": step_cursor, "total": total_steps}
                    )
                    log_fn(
                        f"[AI] 根据提示词编排分镜与口播 ({target_id}, 目标 {body.target_duration_sec}s)..."
                    )
                    planned_intents = {}
                    eff_vstyle = body.visual_style or (
                        target_series.default_visual_style if target_series else "studio"
                    )
                    eff_char = (body.studio_character or (
                        target_series.default_studio_character if target_series else "momo"
                    ) or "momo").strip()
                    eff_mascot = (
                        body.studio_mascot
                        if body.studio_mascot is not None
                        else (target_series.default_studio_mascot if target_series else True)
                    )
                    eff_trans = (
                        body.studio_transitions
                        if body.studio_transitions is not None
                        else (target_series.default_studio_transitions if target_series else True)
                    )
                    eff_preset = (
                        body.editorial_preset
                        if body.editorial_preset is not None
                        else resolve_editorial_preset(
                            target_series, series_title=eff_series
                        )
                    )
                    script, report = generate_script_from_prompt(
                        body.prompt,
                        episode_id=target_id,
                        episode_number=ep_num,
                        series_title=eff_series,
                        editorial_preset=eff_preset,
                        target_duration_sec=body.target_duration_sec,
                        speaker=body.speaker,
                        tts_provider=_resolve_default_explainer_provider(body.tts_provider),
                        visual_style=eff_vstyle,
                        studio_character=eff_char,
                        studio_mascot=eff_mascot,
                        studio_transitions=eff_trans,
                        media_assets=pre_media,
                        allow_auto_media=body.auto_source_media,
                        media_intents_out=planned_intents,
                    )
                    if body.auto_source_media:
                        has_prebound = any(
                            str((sc.props or {}).get("imageFile") or "").strip()
                            or str((sc.props or {}).get("videoFile") or "").strip()
                            for sc in script.scenes
                        )
                        if not planned_intents and not has_prebound:
                            planned_intents = plan_fallback_media_intents(
                                script, max_scenes=2, log_fn=log_fn
                            )
                        if planned_intents:
                            step_cursor += 1
                            set_progress({"stage": "media_cast", "current": step_cursor, "total": total_steps})
                            log_fn(f"[AI] 为 {len(planned_intents)} 个视觉分镜检索并挑选外部素材...")
                            script, _ = auto_cast_episode_media(
                                target_id,
                                script,
                                planned_intents,
                                output_root=out_dir,
                                log_fn=log_fn,
                            )
                            report = check_script(script)
                            has_any_media = any(
                                str((sc.props or {}).get("imageFile") or "").strip()
                                or str((sc.props or {}).get("videoFile") or "").strip()
                                for sc in script.scenes
                            )
                            if not has_any_media:
                                log_fn("  [素材] 未找到高契合度外部素材，保留原生手绘动画分镜")
                        elif not has_prebound:
                            log_fn("  [素材] 当前题材未识别出需配图的外部实拍分镜，保留原生动画")
                _atomic_write_json(script_path, script.model_dump())
                update_meta(
                    {
                        "title": script.title,
                        "episode_number": script.episode_number,
                        "series_title": script.series_title,
                        "source_repo": (
                            script.source_repo.model_dump() if script.source_repo else None
                        ),
                        "script_ready": True,
                        "scenes_count": len(script.scenes),
                        "lines_count": sum(len(s.lines) for s in script.scenes),
                    }
                )
                log_fn(
                    f"  已保存剧本：{len(script.scenes)} 分镜 / {sum(len(s.lines) for s in script.scenes)} 句"
                )

                render_res: dict[str, Any] | None = None
                if body.auto_build:
                    ep_out.mkdir(parents=True, exist_ok=True)
                    step_cursor += 1
                    set_progress({"stage": "tts", "current": step_cursor, "total": total_steps})
                    log_fn("[1/4] 合成口播语音...")
                    wav_paths, eff_provider, eff_speaker = synthesize_script_lines(script)
                    log_fn(
                        f"  后端={eff_provider} | 音色={eff_speaker} | 句数={len(wav_paths)}"
                    )

                    step_cursor += 1
                    set_progress({"stage": "align", "current": step_cursor, "total": total_steps})
                    log_fn("[2/4] 词级对齐与立体声混音...")
                    timeline, timeline_path, master_wav = align_and_assemble(
                        script, wav_paths, ep_out, eff_speaker
                    )
                    update_meta(
                        {
                            "duration_sec": timeline.get("duration_sec"),
                            "timeline_ready": True,
                        }
                    )
                    log_fn(
                        f"  时间轴完成：{timeline['duration_sec']}s ({timeline['total_frames']} 帧)"
                    )

                    step_cursor += 1
                    set_progress(
                        {"stage": "render_scenes", "current": step_cursor, "total": total_steps}
                    )
                    log_fn("[3/4] Remotion 增量渲染成片...")
                    render_res = render_episode_incremental(
                        timeline,
                        timeline_path,
                        master_wav,
                        ep_out,
                        verify_frames=True,
                        on_progress=set_progress,
                        on_log=log_fn,
                    )

                return {
                    "mode": "full" if body.auto_build else "script_only",
                    "episode_id": target_id,
                    "script": script.model_dump(),
                    "check": report,
                    "render": render_res,
                    "assets": _collect_episode_assets(ep_out, target_id),
                }

            return jobs.submit(target_id, "ai_generate", _work, meta=job_meta)

    def _load_or_404(episode_id: str) -> tuple[str, Path, ExplainerScript]:
        clean = _validate_episode_id(episode_id)
        script_path = _find_episode_file(ep_dir, clean)
        if script_path is None:
            raise HTTPException(404, f"找不到剧集 '{clean}'")
        script = load_script(script_path)
        return clean, script_path, script

    @router.get("/api/explainer/episodes/{episode_id}")
    def get_episode(episode_id: str) -> dict[str, Any]:
        clean, script_path, script = _load_or_404(episode_id)
        ep_out = out_dir / clean
        timeline: dict[str, Any] | None = None
        chapters_text = ""
        tl_path = ep_out / "timeline.json"
        if tl_path.is_file():
            try:
                timeline = json.loads(tl_path.read_text(encoding="utf-8"))
                chapters_text = format_bilibili_chapters(timeline)
            except Exception:
                timeline = None

        srt_text = ""
        srt_path = ep_out / "captions.srt"
        if srt_path.is_file():
            srt_text = srt_path.read_text(encoding="utf-8")

        return {
            "episode": _build_episode_summary(script_path, script, out_dir),
            "script": script.model_dump(),
            "check": check_script(script),
            "timeline": timeline,
            "chapters_text": chapters_text,
            "srt_text": srt_text,
            "media_casting": load_episode_casting(clean, output_root=out_dir),
        }

    @router.put("/api/explainer/episodes/{episode_id}")
    def update_episode(episode_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        clean, script_path, _ = _load_or_404(episode_id)
        merged = dict(payload)
        merged["episode_id"] = clean
        try:
            script = ExplainerScript.model_validate(merged)
        except ValidationError as exc:
            raise HTTPException(422, detail=exc.errors()) from exc

        _atomic_write_json(script_path, script.model_dump())
        return {
            "episode": _build_episode_summary(script_path, script, out_dir),
            "script": script.model_dump(),
            "check": check_script(script),
            "media_casting": load_episode_casting(clean, output_root=out_dir),
        }

    @router.delete("/api/explainer/episodes/{episode_id}")
    def delete_episode(episode_id: str) -> dict[str, Any]:
        clean, script_path, _ = _load_or_404(episode_id)
        if jobs.has_active_job(clean):
            raise HTTPException(
                409,
                f"剧集 '{clean}' 正在执行后台任务，请等待任务完成后再删除。",
            )
        resolved_script = script_path.resolve()
        if not resolved_script.is_relative_to(ep_dir):
            raise HTTPException(400, "非法剧本路径。")
        resolved_script.unlink(missing_ok=True)

        ep_out = (out_dir / clean).resolve()
        if ep_out.is_dir() and ep_out.is_relative_to(out_dir):
            shutil.rmtree(ep_out, ignore_errors=True)

        if out_dir == DEFAULT_EXPLAINER_OUTPUT_DIR.resolve():
            studio_media_root = (ROOT / "explainer_studio" / "public" / "episode_media").resolve()
            studio_ep_media = (studio_media_root / clean).resolve()
            if (
                studio_ep_media.is_dir()
                and studio_ep_media.is_relative_to(studio_media_root)
            ):
                shutil.rmtree(studio_ep_media, ignore_errors=True)

        episodes_list = _scan_episode_summaries()
        return {
            "deleted": clean,
            "episodes": episodes_list,
            "series": _serialize_series_list(episodes_list),
        }

    @router.get("/api/explainer/media/providers")
    def get_media_providers() -> dict[str, Any]:
        return {
            "providers": media_provider_status(),
            "yt_dlp_available": yt_dlp_available(),
        }

    @router.post("/api/explainer/media/extract-videos")
    def extract_page_videos(body: WebVideoExtractRequest) -> dict[str, Any]:
        try:
            return extract_web_videos(body.url)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except (httpx.HTTPError, RuntimeError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(502, f"页面内嵌视频提取失败：{exc}") from exc

    @router.get("/api/explainer/media/search")
    def search_media(
        q: str = Query(default=""),
        kind: Literal["all", "image", "video"] = Query(default="all"),
        sources: str = Query(default=""),
        limit: int = Query(default=12, ge=1, le=24),
    ) -> dict[str, Any]:
        source_list = [s.strip() for s in sources.split(",") if s.strip()]
        try:
            return search_external_media(
                q,
                kind=kind,
                sources=source_list or None,
                limit=limit,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @router.get("/api/explainer/episodes/{episode_id}/media")
    def list_episode_assets(episode_id: str) -> dict[str, Any]:
        clean, _, _ = _load_or_404(episode_id)
        return {
            "episode_id": clean,
            "items": list_episode_media(clean, output_root=out_dir),
            "providers": media_provider_status(),
        }

    @router.post("/api/explainer/episodes/{episode_id}/media/import", status_code=201)
    def import_remote_episode_asset(
        episode_id: str,
        body: MediaImportRequest,
    ) -> dict[str, Any]:
        clean, _, _ = _load_or_404(episode_id)
        try:
            item = ingest_remote_media(
                clean,
                body.download_url,
                kind=body.kind,
                source=body.source,
                title=body.title,
                attribution=body.attribution,
                page_url=body.page_url,
                license_name=body.license_name,
                trim_start_sec=body.trim_start_sec,
                trim_end_sec=body.trim_end_sec,
                output_root=out_dir,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"远程素材下载失败：{exc}") from exc
        return {
            "item": item,
            "items": list_episode_media(clean, output_root=out_dir),
        }

    @router.post("/api/explainer/episodes/{episode_id}/media/clip", status_code=201)
    def clip_remote_episode_video(
        episode_id: str,
        body: VideoClipRequest,
    ) -> dict[str, Any]:
        clean, _, _ = _load_or_404(episode_id)
        try:
            item = ingest_video_clip(
                clean,
                body.url,
                start_sec=body.start_sec,
                end_sec=body.end_sec,
                title=body.title,
                attribution=body.attribution,
                output_root=out_dir,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except (httpx.HTTPError, RuntimeError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(502, f"视频片段截取失败：{exc}") from exc
        return {
            "item": item,
            "items": list_episode_media(clean, output_root=out_dir),
        }

    @router.post("/api/explainer/episodes/{episode_id}/media/capture", status_code=201)
    def capture_web_episode_asset(
        episode_id: str,
        body: MediaCaptureRequest,
    ) -> dict[str, Any]:
        clean, _, _ = _load_or_404(episode_id)
        try:
            item = capture_web_media(
                clean,
                body.url,
                mode=body.mode,
                scroll_sec=body.scroll_sec,
                selector=body.selector,
                title=body.title,
                output_root=out_dir,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except (RuntimeError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(502, f"网页采集失败：{exc}") from exc
        return {
            "item": item,
            "items": list_episode_media(clean, output_root=out_dir),
        }

    @router.post("/api/explainer/episodes/{episode_id}/media/upload", status_code=201)
    async def upload_episode_asset(
        episode_id: str,
        request: Request,
        filename: str = Query(default="upload.png"),
        title: str = Query(default=""),
        attribution: str = Query(default=""),
    ) -> dict[str, Any]:
        clean, _, _ = _load_or_404(episode_id)
        raw = await request.body()
        try:
            item = await run_in_threadpool(
                ingest_uploaded_media,
                clean,
                filename,
                raw,
                title=title,
                attribution=attribution,
                output_root=out_dir,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {
            "item": item,
            "items": list_episode_media(clean, output_root=out_dir),
        }

    @router.delete("/api/explainer/episodes/{episode_id}/media/{asset_id}")
    def delete_episode_asset(episode_id: str, asset_id: str) -> dict[str, Any]:
        clean, _, _ = _load_or_404(episode_id)
        try:
            removed = delete_episode_media(clean, asset_id, output_root=out_dir)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        if not removed:
            raise HTTPException(404, f"找不到素材 '{asset_id}'。")
        return {
            "ok": True,
            "items": list_episode_media(clean, output_root=out_dir),
        }

    @router.patch("/api/explainer/episodes/{episode_id}/media/{asset_id}")
    def patch_episode_asset_meta(
        episode_id: str,
        asset_id: str,
        body: UpdateMediaMetaRequest,
    ) -> dict[str, Any]:
        clean, _, _ = _load_or_404(episode_id)
        try:
            updated = update_episode_media_meta(
                clean,
                asset_id,
                title=body.title,
                note=body.note,
                output_root=out_dir,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        if updated is None:
            raise HTTPException(404, f"找不到素材 '{asset_id}'。")
        return {
            "item": updated,
            "items": list_episode_media(clean, output_root=out_dir),
        }

    @router.post("/api/explainer/episodes/{episode_id}/media/apply-candidate")
    def apply_episode_casting_candidate(
        episode_id: str,
        body: ApplyCandidateRequest,
    ) -> dict[str, Any]:
        clean, script_path, script = _load_or_404(episode_id)
        try:
            updated_script, casting = apply_casting_candidate(
                clean,
                script,
                body.scene_id,
                body.candidate_index,
                output_root=out_dir,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"下载备选素材失败：{exc}") from exc
        _atomic_write_json(script_path, updated_script.model_dump())
        return {
            "episode": _build_episode_summary(script_path, updated_script, out_dir),
            "script": updated_script.model_dump(),
            "check": check_script(updated_script),
            "media_casting": casting,
        }

    @router.post("/api/explainer/episodes/{episode_id}/scenes/{scene_id}/recast-media")
    def recast_scene_media(
        episode_id: str,
        scene_id: str,
        body: RecastSceneMediaRequest,
    ) -> dict[str, Any]:
        clean, script_path, script = _load_or_404(episode_id)
        target_sc = next((sc for sc in script.scenes if sc.id == scene_id), None)
        if target_sc is None:
            raise HTTPException(404, f"找不到分镜 '{scene_id}'。")

        casting = load_episode_casting(clean, output_root=out_dir)
        prev_query = str((casting.get(scene_id) or {}).get("query") or "")
        eff_query = body.query.strip() or prev_query or target_sc.title or script.title
        try:
            patch, entry = cast_media_for_scene(
                clean,
                target_sc,
                {
                    "mode": body.mode,
                    "query": eff_query,
                    "prefer_kind": body.prefer_kind,
                    "url": body.url.strip(),
                },
                output_root=out_dir,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except (httpx.HTTPError, RuntimeError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(502, f"重搜素材失败：{exc}") from exc

        updated_script = script
        matched = bool(patch and entry)
        if matched and entry is not None:
            casting[scene_id] = entry
            save_episode_casting(clean, casting, output_root=out_dir)
            new_scenes = []
            for sc in script.scenes:
                if sc.id == scene_id:
                    new_scenes.append(upgrade_scene_to_media_showcase(sc, patch))
                else:
                    new_scenes.append(sc)
            updated_script = script.model_copy(update={"scenes": new_scenes})
            _atomic_write_json(script_path, updated_script.model_dump())

        return {
            "episode": _build_episode_summary(script_path, updated_script, out_dir),
            "script": updated_script.model_dump(),
            "check": check_script(updated_script),
            "media_casting": casting,
            "matched": matched,
            "reason": str((entry or {}).get("reason") or ""),
        }

    @router.post("/api/explainer/episodes/{episode_id}/media/auto-cast")
    def auto_cast_episode_route(
        episode_id: str,
        body: AutoCastEpisodeRequest,
    ) -> dict[str, Any]:
        clean, script_path, script = _load_or_404(episode_id)
        before_bound = {
            sc.id: (
                str((sc.props or {}).get("imageFile") or "").strip(),
                str((sc.props or {}).get("videoFile") or "").strip(),
            )
            for sc in script.scenes
        }
        try:
            intents = plan_fallback_media_intents(script, max_scenes=body.max_scenes)
            updated_script, casting = auto_cast_episode_media(
                clean,
                script,
                intents,
                output_root=out_dir,
                max_scenes=body.max_scenes,
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except (httpx.HTTPError, RuntimeError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(502, f"智能配素材失败：{exc}") from exc

        matched_scenes = [
            sc.id
            for sc in updated_script.scenes
            if (
                str((sc.props or {}).get("imageFile") or "").strip(),
                str((sc.props or {}).get("videoFile") or "").strip(),
            )
            != before_bound.get(sc.id)
            and bool(
                str((sc.props or {}).get("imageFile") or "").strip()
                or str((sc.props or {}).get("videoFile") or "").strip()
            )
        ]
        if matched_scenes:
            _atomic_write_json(script_path, updated_script.model_dump())

        return {
            "episode": _build_episode_summary(script_path, updated_script, out_dir),
            "script": updated_script.model_dump(),
            "check": check_script(updated_script),
            "media_casting": casting,
            "matched_count": len(matched_scenes),
            "matched_scenes": matched_scenes,
        }

    @router.post("/api/explainer/episodes/{episode_id}/check")
    def check_episode(
        episode_id: str, payload: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        clean, _, saved_script = _load_or_404(episode_id)
        if payload and "script" in payload and isinstance(payload["script"], dict):
            draft = dict(payload["script"])
            draft["episode_id"] = clean
            try:
                script = ExplainerScript.model_validate(draft)
            except ValidationError as exc:
                raise HTTPException(422, detail=exc.errors()) from exc
        else:
            script = saved_script
        return check_script(script)

    @router.post("/api/explainer/episodes/{episode_id}/audition")
    def start_audition(
        episode_id: str, body: AuditionRequest | None = None
    ) -> dict[str, Any]:
        clean, script_path, script = _load_or_404(episode_id)
        req = body or AuditionRequest()

        def _work(log_fn: Any, set_progress: Any, update_meta: Any) -> dict[str, Any]:
            del update_meta
            fresh_script = load_script(script_path)
            ep_out = out_dir / clean
            aud_dir = ep_out / "auditions"
            set_progress({"stage": "audition_tts", "current": 0, "total": 1})
            log_fn(f"开始生成试听音色 ({req.speakers or '默认音色列表'})...")
            results = generate_voice_auditions(
                fresh_script,
                aud_dir,
                speakers=req.speakers,
                provider=req.provider,
                speech_rate=req.speech_rate,
                tts_context=req.tts_context,
                with_bgm=req.with_bgm,
            )
            items = []
            for row in results:
                wav_p = Path(row["path"])
                mix_p = Path(row["mix_path"]) if row.get("mix_path") else None
                log_fn(
                    f"  试听完成：{row['speaker']} ({row['duration_sec']}s, {row['chars_per_sec']} 字/秒)"
                )
                items.append(
                    {
                        **row,
                        "url": _media_url(clean, f"auditions/{wav_p.name}", wav_p),
                        "mix_url": (
                            _media_url(clean, f"auditions/{mix_p.name}", mix_p)
                            if mix_p and mix_p.is_file()
                            else None
                        ),
                    }
                )
            return {"auditions": items}

        return jobs.submit(
            clean,
            "audition",
            _work,
            meta={
                "episode_number": script.episode_number,
                "series_title": script.series_title,
                "title": script.title,
                "script_ready": True,
            },
        )

    @router.post("/api/explainer/episodes/{episode_id}/build")
    def start_build(
        episode_id: str, body: BuildRequest | None = None
    ) -> dict[str, Any]:
        clean, script_path, script = _load_or_404(episode_id)
        report = check_script(script)
        if not report["ok"]:
            raise HTTPException(
                422,
                detail={"message": "脚本预检未通过", "errors": report["errors"]},
            )
        req = body or BuildRequest()

        def _work(log_fn: Any, set_progress: Any, update_meta: Any) -> dict[str, Any]:
            fresh_script = load_script(script_path)
            ep_out = out_dir / clean
            ep_out.mkdir(parents=True, exist_ok=True)

            set_progress({"stage": "tts", "current": 1, "total": 4})
            log_fn("[1/4] 合成口播语音...")
            wav_paths, eff_provider, eff_speaker = synthesize_script_lines(
                fresh_script,
                provider=req.provider,
                speaker=req.speaker,
                speech_rate=req.speech_rate,
                tts_context=req.tts_context,
            )
            log_fn(f"  后端={eff_provider} | 音色={eff_speaker} | 句数={len(wav_paths)}")

            set_progress({"stage": "align", "current": 2, "total": 4})
            log_fn("[2/4] 强制时间对齐与立体声混音...")
            timeline, timeline_path, master_wav = align_and_assemble(
                fresh_script, wav_paths, ep_out, eff_speaker
            )
            update_meta(
                {
                    "duration_sec": timeline.get("duration_sec"),
                    "timeline_ready": True,
                }
            )
            log_fn(
                f"  时间轴完成：{timeline['duration_sec']}s ({timeline['total_frames']} 帧)"
            )

            if req.skip_render:
                return {
                    "mode": "audio_only",
                    "duration_sec": timeline["duration_sec"],
                    "chapters_text": format_bilibili_chapters(timeline),
                    "assets": _collect_episode_assets(ep_out, clean),
                }

            only_scenes = (
                {s.strip() for s in req.scenes if s.strip()} if req.scenes else None
            )
            set_progress({"stage": "render_scenes", "current": 3, "total": 4})
            log_fn(
                f"[3/4] Remotion {'单分镜预览' if only_scenes else '增量渲染与封面缓存'}..."
            )
            render_res = render_episode_incremental(
                timeline,
                timeline_path,
                master_wav,
                ep_out,
                only_scenes=only_scenes,
                force=req.force,
                verify_frames=req.verify_frames,
                on_progress=set_progress,
                on_log=log_fn,
            )
            render_res["assets"] = _collect_episode_assets(ep_out, clean)
            return render_res

        return jobs.submit(
            clean,
            "build",
            _work,
            meta={
                "episode_number": script.episode_number,
                "series_title": script.series_title,
                "title": script.title,
                "script_ready": True,
            },
        )

    @router.get("/api/explainer/episodes/{episode_id}/bilibili/preview")
    def bilibili_preview(episode_id: str) -> dict[str, Any]:
        clean, _, script = _load_or_404(episode_id)
        ep_out = out_dir / clean
        status = bilibili_status(out_dir, channel="explainer")
        history = load_publish_history(ep_out)
        preview: dict[str, Any] | None = None
        missing_reason = ""
        try:
            preview = build_explainer_bilibili_payload(script, ep_out, out_dir)
        except BilibiliPublishError as exc:
            missing_reason = str(exc)
        return {
            "status": status,
            "ready_to_publish": bool(status.get("ready") and preview is not None),
            "missing_reason": missing_reason,
            "preview": preview,
            "history": history,
        }

    @router.put("/api/explainer/bilibili/config")
    def update_bilibili_config(body: BilibiliPublishConfig) -> dict[str, Any]:
        saved = save_bilibili_config(out_dir, body)
        return {
            "config": saved.model_dump(),
            "status": bilibili_status(out_dir, channel="explainer"),
        }

    @router.post("/api/explainer/episodes/{episode_id}/bilibili/publish")
    def start_bilibili_publish(
        episode_id: str, body: BilibiliUploadRequest | None = None
    ) -> dict[str, Any]:
        clean, script_path, script = _load_or_404(episode_id)
        ep_out = out_dir / clean
        req = body or BilibiliUploadRequest()
        try:
            preflight_explainer_bilibili_upload(script, ep_out, out_dir, req=req)
        except BilibiliPublishError as exc:
            raise HTTPException(422, str(exc)) from exc

        if req.dry_run:
            try:
                return publish_explainer_to_bilibili(script, ep_out, out_dir, req=req)
            except BilibiliPublishError as exc:
                raise HTTPException(422, str(exc)) from exc

        def _work(log_fn: Any, set_progress: Any, update_meta: Any) -> dict[str, Any]:
            del update_meta
            fresh_script = load_script(script_path)
            res = publish_explainer_to_bilibili(
                fresh_script,
                ep_out,
                out_dir,
                req=req,
                on_log=log_fn,
                on_progress=set_progress,
            )
            res["assets"] = _collect_episode_assets(ep_out, clean)
            return res

        return jobs.submit(
            clean,
            "bilibili_publish",
            _work,
            meta={
                "episode_number": script.episode_number,
                "series_title": script.series_title,
                "title": script.title,
                "script_ready": True,
            },
        )

    @router.post("/api/explainer/episodes/{episode_id}/translate-en")
    def start_translate_english(episode_id: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        clean, _, script = _load_or_404(episode_id)
        req = body or {}
        target_id = str(req.get("episode_id") or f"{clean}-en").strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,80}", target_id):
            raise HTTPException(422, "目标剧集 ID 仅支持字母、数字、连字符和下划线。")
        series_title = str(req.get("series_title") or DEFAULT_EN_SERIES_TITLE).strip()
        speaker = str(req.get("speaker") or DEFAULT_EN_VOLC_SPEAKER).strip()
        speech_rate = int(req.get("speech_rate") if req.get("speech_rate") is not None else 0)

        def _work(log_fn: Any, set_progress: Any, update_meta: Any) -> dict[str, Any]:
            set_progress(0.1, "正在启动英文版改编…")
            en_script = translate_episode_to_english(
                script,
                episode_id=target_id,
                series_title=series_title,
                speaker=speaker,
                speech_rate=speech_rate,
                on_log=log_fn,
            )
            report = check_script(en_script)
            if not report["ok"]:
                raise ValueError("英文剧本预检未通过：" + "; ".join(report["errors"]))
            dest = ep_dir / f"{target_id.replace('-', '_')}.json"
            dest.write_text(
                json.dumps(en_script.model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            set_progress(1.0, "英文剧本生成完成")
            update_meta({"episode_id": target_id, "title": en_script.title, "script_ready": True})
            return {"episode_id": target_id, "path": str(dest), "title": en_script.title}

        return jobs.submit(
            target_id,
            "translate_en",
            _work,
            meta={
                "episode_number": script.episode_number,
                "series_title": series_title,
                "title": f"[EN] {script.title}",
                "script_ready": False,
            },
        )

    @router.get("/api/explainer/episodes/{episode_id}/youtube/preview")
    def youtube_preview_explainer(episode_id: str) -> dict[str, Any]:
        clean, _, script = _load_or_404(episode_id)
        ep_out = out_dir / clean
        status = youtube_status()
        history = load_explainer_youtube_history(ep_out)
        preview: dict[str, Any] | None = None
        missing_reason = ""
        try:
            preview = build_explainer_youtube_payload(script, ep_out)
        except YouTubePublishError as exc:
            missing_reason = str(exc)
        return {
            "status": status,
            "ready_to_publish": bool(
                status.get("configured") and status.get("connected") and preview is not None
            ),
            "missing_reason": missing_reason,
            "preview": preview,
            "history": history,
        }

    @router.post("/api/explainer/episodes/{episode_id}/youtube/publish")
    def start_youtube_publish_explainer(
        episode_id: str, body: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        clean, script_path, script = _load_or_404(episode_id)
        ep_out = out_dir / clean
        req = body or {}
        title = str(req["title"]).strip() if req.get("title") is not None else None
        description = str(req["description"]) if req.get("description") is not None else None
        privacy_status = str(req.get("privacy_status") or "private").strip().lower()
        if privacy_status not in ("private", "unlisted", "public"):
            raise HTTPException(422, "privacy_status 仅支持 private / unlisted / public")
        raw_tags = req.get("tags")
        tags = (
            [str(t).strip() for t in raw_tags if str(t).strip()]
            if isinstance(raw_tags, list)
            else None
        )
        try:
            preflight_explainer_youtube_upload(
                script, ep_out, title=title, description=description, tags=tags
            )
        except YouTubePublishError as exc:
            raise HTTPException(422, str(exc)) from exc

        def _work(log_fn: Any, set_progress: Any, update_meta: Any) -> dict[str, Any]:
            del update_meta
            fresh_script = load_script(script_path)
            res = publish_explainer_to_youtube(
                fresh_script,
                ep_out,
                title=title,
                description=description,
                tags=tags,
                privacy_status=privacy_status,
                on_log=log_fn,
                on_progress=set_progress,
            )
            res["assets"] = _collect_episode_assets(ep_out, clean)
            return res

        return jobs.submit(
            clean,
            "youtube_publish",
            _work,
            meta={
                "episode_number": script.episode_number,
                "series_title": script.series_title,
                "title": script.title,
                "script_ready": True,
            },
        )

    @router.get("/api/explainer/jobs")
    def list_jobs() -> dict[str, Any]:
        return {"jobs": jobs.list_jobs()}

    @router.get("/api/explainer/jobs/{job_id}")
    def get_job(job_id: str) -> dict[str, Any]:
        job = jobs.get_job(job_id)
        if job is None:
            raise HTTPException(404, f"找不到任务 '{job_id}'")
        return job

    @router.post("/api/explainer/jobs/{job_id}/cancel")
    def cancel_explainer_job(job_id: str) -> dict[str, Any]:
        return jobs.cancel_job(job_id)

    @router.delete("/api/explainer/jobs/{job_id}")
    def delete_explainer_job(job_id: str) -> dict[str, Any]:
        res = jobs.delete_job(job_id)
        return {**res, "jobs": jobs.list_jobs()}

    @router.get("/media/explainer/{episode_id}/{asset_path:path}")
    def get_explainer_media(episode_id: str, asset_path: str) -> FileResponse:
        clean = _validate_episode_id(episode_id)
        if not asset_path or "\\" in asset_path:
            raise HTTPException(403, "非法媒体路径")
        parts = Path(asset_path).parts
        if any(p in ("", ".", "..") or p.startswith(".") for p in parts):
            raise HTTPException(403, "非法媒体路径")

        base = (out_dir / clean).resolve()
        target = (base / asset_path).resolve()
        if not target.is_relative_to(base):
            raise HTTPException(403, "禁止越界访问路径")
        if not target.is_file():
            raise HTTPException(404, "媒体文件不存在")

        ext_types = {
            ".srt": "text/plain; charset=utf-8",
            ".wav": "audio/wav",
            ".mp4": "video/mp4",
            ".webm": "video/webm",
            ".mov": "video/quicktime",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
            ".gif": "image/gif",
            ".json": "application/json; charset=utf-8",
        }
        media_type = ext_types.get(target.suffix.lower()) or mimetypes.guess_type(str(target))[0]
        return FileResponse(target, media_type=media_type or "application/octet-stream")

    return router
