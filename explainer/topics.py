"""Live hotspot signal aggregation and AI-powered topic recommendation for Explainer Studio."""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from html import unescape
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote_plus, urlsplit
from xml.etree import ElementTree as ET
from zoneinfo import ZoneInfo

import httpx
from dotenv import load_dotenv
from pydantic import BaseModel, ConfigDict, Field

import llm_client
from explainer.github_ingest import parse_github_repo_url
from explainer.planner import _extract_json_object, llm_status
from explainer.series import ExplainerSeries, resolve_editorial_preset
from feeds import DEAL
from feeds import clean as clean_html
from feeds import timestamp as parse_feed_ts
from media_utils import resolve_cache_dir

ROOT = Path(__file__).resolve().parent.parent
TZ = ZoneInfo("Asia/Shanghai")

TopicStrategy = Literal["balanced", "trending", "evergreen"]
TopicCategory = Literal["hot_trend", "viral_evergreen", "contrarian", "tool_pick"]
VALID_CATEGORIES: frozenset[str] = frozenset(
    {"hot_trend", "viral_evergreen", "contrarian", "tool_pick"}
)
ALLOWED_DURATIONS: tuple[int, ...] = (45, 60, 120, 180, 240, 300, 420)

LlmJsonFn = Callable[..., tuple[str, str]]

_SIGNAL_CACHE_TTL_SEC = 600.0
_CACHE_LOCK = threading.Lock()
_SIGNAL_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}

_USER_AGENT = "Mozilla/5.0 (compatible; CueStudio/0.2; +https://github.com/mistbit/cuestudio)"

_TECH_RE = re.compile(
    r"(?<![a-z0-9])(?:AI|AGI|LLM|LLMs|GPT|ChatGPT|Claude|Gemini|Gemma|Qwen|DeepSeek|Kimi|GLM|Doubao|"
    r"OpenAI|Anthropic|Google|Apple|Meta|Nvidia|Microsoft|Mistral|Grok|Llama|Codex|Cursor|Agent|Agents|"
    r"MCP|RAG|GPU|CUDA|Rust|Python|Linux|Docker|Git|GitHub|macOS|iOS|Android|PDF|API|Web|Browser|"
    r"Model|Transformer|Token|Prompt|Context|Open[- ]Source|SaaS|CLI|Local|Offline|Privacy|Benchmark)(?![a-z0-9])|"
    r"人工智能|大模型|智能体|深度学习|推理|训练|算法|开源|平替|效率|软件|插件|工具|代码|编程|程序员|前端|后端|"
    r"芯片|显卡|算力|苹果|微软|谷歌|英伟达|华为|小米|字节|腾讯|阿里|豆包|千问|深度求索|智谱|"
    r"微信|网盘|浏览器|电脑|手机|系统|隐私|安全|缓存|压缩|画质|存储|内存|自动化|工作流|订阅|会员|免费",
    re.I,
)
_V2EX_NOISE_NODES = frozenset({"推广", "二手交易", "交易", "酷工作", "求职", "招聘", "水深火热", "宠物", "晒物"})
_V2EX_TECH_NODES = frozenset(
    {
        "程序员",
        "Python",
        "分享创造",
        "macOS",
        "iPhone",
        "Android",
        "Apple",
        "Linux",
        "开源",
        "人工智能",
        "OpenAI",
        "Claude",
        "Cursor",
        "宽带症候群",
        "硬件",
        "软件",
        "云计算",
        "问与答",
        "科技",
        "前端开发",
    }
)
_GITHUB_OSS_QUERY_TERMS = (
    "(alternative OR self-hosted OR privacy OR offline OR pdf OR transfer OR screen OR recorder OR downloader) "
    "stars:>150"
)
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_TOKEN_RE = re.compile(r"[A-Za-z0-9]{2,}|[\u4e00-\u9fff]{2,}")


class HotSignal(BaseModel):
    """One verified, timestamped public hotspot item fetched from a live source."""

    model_config = ConfigDict(extra="ignore")

    id: str
    source_id: str
    source_name: str
    title: str
    url: str
    summary: str = ""
    metric: str = ""
    heat_raw: float = 0.0
    published_at: str = ""
    language: Literal["zh", "en"] = "zh"
    repo_full_name: str = ""
    repo_stars: int | None = None
    repo_language: str = ""


class TopicScoreBreakdown(BaseModel):
    curiosity: int = Field(ge=0, le=100)
    utility: int = Field(ge=0, le=100)
    timeliness: int = Field(ge=0, le=100)
    competition_gap: int = Field(ge=0, le=100)


class TopicSourceRef(BaseModel):
    id: str
    source_id: str
    source_name: str
    title: str
    url: str
    metric: str = ""


class TopicCluster(BaseModel):
    label: str
    heat: Literal["high", "medium", "low"] = "medium"
    signal_count: int = Field(default=0, ge=0)
    insight: str = ""


class TopicAnalysis(BaseModel):
    summary: str = ""
    clusters: list[TopicCluster] = Field(default_factory=list)


class TopicRecommendation(BaseModel):
    id: str
    title: str
    hook: str
    category: TopicCategory
    viral_score: int = Field(ge=0, le=100)
    trend_score: int = Field(ge=0, le=100)
    combined_score: int = Field(ge=0, le=100)
    score_breakdown: TopicScoreBreakdown
    why_viral: str
    trend_signal: str
    sources: list[TopicSourceRef] = Field(default_factory=list)
    repo_url: str = ""
    repo_stars: int | None = None
    repo_language: str = ""
    prompt: str
    recommended_duration_sec: int = 180
    tags: list[str] = Field(default_factory=list)
    already_covered: bool = False


def _topic_snapshot_path(series_id: str, strategy: TopicStrategy) -> Path:
    safe_sid = re.sub(r"[^A-Za-z0-9_-]+", "_", (series_id or "ai-blackbox").strip()) or "ai-blackbox"
    safe_strat = strategy if strategy in ("balanced", "trending", "evergreen") else "balanced"
    cache_dir = resolve_cache_dir(ROOT) / "topic_radar"
    cache_dir.mkdir(parents=True, exist_ok=True)
    return cache_dir / f"{safe_sid}__{safe_strat}.json"


def _save_topic_snapshot(series_id: str, strategy: TopicStrategy, payload: dict[str, Any]) -> None:
    try:
        dest = _topic_snapshot_path(series_id, strategy)
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            tmp_f = Path(tmp) / dest.name
            tmp_f.write_text(
                json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            tmp_f.replace(dest)
    except OSError:
        pass


def load_cached_topic_recommendation(
    *,
    episodes_dir: Path,
    series: ExplainerSeries | None = None,
    strategy: TopicStrategy = "balanced",
) -> dict[str, Any] | None:
    """Load the latest persisted topic recommendation snapshot for `(series, strategy)` if available."""
    sid = series.id if series else "ai-blackbox"
    snap_path = _topic_snapshot_path(sid, strategy)
    if not snap_path.is_file():
        return None
    try:
        data = json.loads(snap_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("topics"), list) or not data["topics"]:
        return None

    existing_same, _, covered_repos = _collect_existing_episodes(episodes_dir, series)
    refreshed_topics: list[dict[str, Any]] = []
    for item in data["topics"]:
        if not isinstance(item, dict):
            continue
        row = dict(item)
        row["already_covered"] = _detect_already_covered(
            str(row.get("title") or ""),
            str(row.get("repo_url") or ""),
            existing_same,
            covered_repos,
        )
        refreshed_topics.append(row)
    return {
        **data,
        "cache_hit": True,
        "existing_titles_count": len(existing_same),
        "topics": refreshed_topics,
    }


def clear_hot_signals_cache() -> None:
    """Clear in-memory hotspot cache (primarily for tests)."""
    with _CACHE_LOCK:
        _SIGNAL_CACHE.clear()


def _now_iso() -> str:
    return datetime.now(TZ).isoformat(timespec="seconds")


def _safe_http_url(raw: str | None) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    try:
        parts = urlsplit(text)
    except ValueError:
        return ""
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return ""
    return text


def _short_count(num: int | float | None) -> str:
    if num is None:
        return ""
    val = float(num)
    if val >= 10000:
        return f"{val / 10000:.1f}".rstrip("0").rstrip(".") + "w"
    if val >= 1000:
        return f"{val / 1000:.1f}".rstrip("0").rstrip(".") + "k"
    return str(int(val))


def _is_english_series(series: ExplainerSeries | None) -> bool:
    if series is None:
        return False
    if series.id.lower().endswith("-en"):
        return True
    if series.default_speaker.lower().startswith("en_"):
        return True
    combined = f"{series.title} {series.description}".strip()
    if combined and not _CJK_RE.search(combined) and re.search(r"[A-Za-z]{3,}", combined):
        return True
    return False


def _series_signal_profile(series: ExplainerSeries | None) -> str:
    if series is None:
        return "general"
    if series.kind == "github_repo":
        return "github_repo"
    preset = resolve_editorial_preset(series)
    if preset == "oss_alt":
        return "oss_alt"
    if preset == "counterintuitive":
        return "counterintuitive"
    if _is_english_series(series):
        return "general_en"
    return "general"


def _source_plan_for_profile(profile: str) -> list[str]:
    if profile == "github_repo":
        return ["github_breakout", "hn_front", "juejin_hot", "bili_hotword"]
    if profile == "oss_alt":
        return ["github_oss", "github_breakout", "sspai_rss", "v2ex_hot", "bili_hotword"]
    if profile == "counterintuitive":
        return ["bili_hotword", "v2ex_hot", "juejin_hot", "ithome_rss", "hn_front", "sspai_rss"]
    if profile == "general_en":
        return ["hn_front", "hf_papers", "the_decoder", "github_breakout"]
    return ["bili_hotword", "juejin_hot", "hn_front", "hf_papers", "ithome_rss", "the_decoder", "github_breakout"]


def _source_display_name(source_id: str) -> str:
    return {
        "bili_hotword": "B站热搜",
        "juejin_hot": "掘金热榜",
        "v2ex_hot": "V2EX 热议",
        "ithome_rss": "IT之家",
        "sspai_rss": "少数派",
        "hn_front": "Hacker News",
        "github_breakout": "GitHub 飙升",
        "github_oss": "GitHub 平替",
        "hf_papers": "HF 论文",
        "the_decoder": "The Decoder",
    }.get(source_id, source_id)


def parse_bili_hotword(data: Any, *, limit: int = 12) -> list[HotSignal]:
    items = data.get("list") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    out: list[HotSignal] = []
    tech_first: list[HotSignal] = []
    other: list[HotSignal] = []
    for idx, row in enumerate(items, start=1):
        if not isinstance(row, dict):
            continue
        keyword = " ".join(str(row.get("keyword") or "").split()).strip()
        shown = " ".join(str(row.get("show_name") or keyword).split()).strip()
        if not keyword or not shown:
            continue
        url = f"https://search.bilibili.com/all?keyword={quote_plus(keyword)}"
        sig = HotSignal(
            id=f"bili_{idx}",
            source_id="bili_hotword",
            source_name="B站热搜",
            title=shown[:120],
            url=url,
            summary=f"B站站内热搜榜第 {idx} 位",
            metric=f"热搜 #{idx}",
            heat_raw=max(10.0, 100.0 - idx * 3.0),
            language="zh",
        )
        if _TECH_RE.search(shown) or _TECH_RE.search(keyword):
            tech_first.append(sig)
        else:
            other.append(sig)
    # Prioritize tech/AI B站热搜 queries; only reserve up to 2 slots for broad trending items when list is long.
    if limit >= 6 and other:
        tech_quota = max(limit - 2, 1)
        picked_tech = tech_first[:tech_quota]
        out = picked_tech + other[: limit - len(picked_tech)]
        if len(out) < limit and len(tech_first) > len(picked_tech):
            out.extend(tech_first[len(picked_tech) : len(picked_tech) + (limit - len(out))])
    else:
        out = (tech_first + other)[:limit]
    return out[:limit]


def parse_juejin_hot(data: Any, *, limit: int = 10) -> list[HotSignal]:
    rows = data.get("data") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return []
    out: list[HotSignal] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        content = row.get("content") or {}
        counter = row.get("content_counter") or {}
        if not isinstance(content, dict):
            continue
        cid = str(content.get("content_id") or "").strip()
        title = " ".join(str(content.get("title") or "").split()).strip()
        if not cid or not title or DEAL.search(title):
            continue
        brief = " ".join(str(content.get("brief") or "").split()).strip()[:180]
        views = int(counter.get("view") or 0) if isinstance(counter, dict) else 0
        hot_rank = int(counter.get("hot_rank") or 0) if isinstance(counter, dict) else 0
        metric_parts = []
        if hot_rank > 0:
            metric_parts.append(f"热度 {_short_count(hot_rank)}")
        if views > 0:
            metric_parts.append(f"{_short_count(views)} 阅读")
        out.append(
            HotSignal(
                id=f"jj_{cid[-8:]}",
                source_id="juejin_hot",
                source_name="掘金热榜",
                title=title[:140],
                url=f"https://juejin.cn/post/{cid}",
                summary=brief,
                metric=" · ".join(metric_parts) or "热门文章",
                heat_raw=float(hot_rank or views),
                language="zh",
            )
        )
        if len(out) >= limit:
            break
    return out


def parse_v2ex_hot(data: Any, *, limit: int = 8) -> list[HotSignal]:
    if not isinstance(data, list):
        return []
    preferred: list[HotSignal] = []
    fallback: list[HotSignal] = []
    for row in data:
        if not isinstance(row, dict):
            continue
        node_obj = row.get("node") or {}
        node_title = str(node_obj.get("title") or "").strip() if isinstance(node_obj, dict) else ""
        if node_title in _V2EX_NOISE_NODES:
            continue
        title = " ".join(str(row.get("title") or "").split()).strip()
        url = _safe_http_url(row.get("url"))
        replies = int(row.get("replies") or 0)
        tid = str(row.get("id") or hashlib.sha1(url.encode("utf-8")).hexdigest()[:8])
        if not title or not url or DEAL.search(title):
            continue
        raw_content = clean_html(str(row.get("content") or ""))[:180]
        sig = HotSignal(
            id=f"v2_{tid}",
            source_id="v2ex_hot",
            source_name="V2EX 热议",
            title=title[:140],
            url=url,
            summary=f"[{node_title}] {raw_content}".strip() if node_title else raw_content,
            metric=f"{replies} 回复" if replies > 0 else (node_title or "热议"),
            heat_raw=float(replies),
            language="zh",
        )
        if node_title in _V2EX_TECH_NODES or _TECH_RE.search(title):
            preferred.append(sig)
        else:
            fallback.append(sig)
    return (preferred + fallback)[:limit]


def parse_hn_front(data: Any, *, limit: int = 10) -> list[HotSignal]:
    hits = data.get("hits") if isinstance(data, dict) else None
    if not isinstance(hits, list):
        return []
    out: list[HotSignal] = []
    for row in hits:
        if not isinstance(row, dict):
            continue
        title = " ".join(str(row.get("title") or "").split()).strip()
        oid = str(row.get("objectID") or "").strip()
        if not title or not oid:
            continue
        hn_url = f"https://news.ycombinator.com/item?id={oid}"
        article_url = _safe_http_url(row.get("url")) or hn_url
        points = int(row.get("points") or 0)
        comments = int(row.get("num_comments") or 0)
        created = str(row.get("created_at") or "")
        out.append(
            HotSignal(
                id=f"hn_{oid}",
                source_id="hn_front",
                source_name="Hacker News",
                title=title[:160],
                url=hn_url if article_url == hn_url else article_url,
                summary=f"HN 首页讨论 · {points} pts / {comments} comments",
                metric=f"{points} pts · {comments} 评",
                heat_raw=float(points + comments),
                published_at=created[:19],
                language="en",
            )
        )
        if len(out) >= limit:
            break
    return out


def parse_github_repos(
    data: Any,
    *,
    source_id: str = "github_breakout",
    limit: int = 10,
) -> list[HotSignal]:
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    out: list[HotSignal] = []
    for row in items:
        if not isinstance(row, dict):
            continue
        full_name = " ".join(str(row.get("full_name") or "").split()).strip()
        url = _safe_http_url(row.get("html_url"))
        desc = " ".join(str(row.get("description") or "").split()).strip()
        stars = int(row.get("stargazers_count") or 0)
        lang = " ".join(str(row.get("language") or "").split()).strip()
        if not full_name or not url or not desc:
            continue
        parsed = parse_github_repo_url(url)
        if parsed is None:
            continue
        metric_parts = [f"★ {_short_count(stars)}"]
        if lang:
            metric_parts.append(lang)
        sig_hash = hashlib.sha1(full_name.lower().encode("utf-8")).hexdigest()[:8]
        out.append(
            HotSignal(
                id=f"gh_{sig_hash}",
                source_id=source_id,
                source_name=_source_display_name(source_id),
                title=f"{full_name}: {desc}"[:150],
                url=url,
                summary=desc[:220],
                metric=" · ".join(metric_parts),
                heat_raw=float(stars),
                published_at=str(row.get("pushed_at") or row.get("created_at") or "")[:19],
                language="en",
                repo_full_name=f"{parsed[0]}/{parsed[1]}",
                repo_stars=stars,
                repo_language=lang,
            )
        )
        if len(out) >= limit:
            break
    return out


def parse_hf_papers(data: Any, *, limit: int = 8) -> list[HotSignal]:
    if not isinstance(data, list):
        return []
    ranked: list[tuple[int, HotSignal]] = []
    for row in data:
        if not isinstance(row, dict):
            continue
        paper = row.get("paper") or {}
        if not isinstance(paper, dict):
            continue
        pid = str(paper.get("id") or "").strip()
        title = " ".join(str(paper.get("title") or row.get("title") or "").split()).strip()
        if not pid or not title:
            continue
        upvotes = int(paper.get("upvotes") or 0)
        summary = " ".join(str(paper.get("summary") or row.get("summary") or "").split()).strip()[:200]
        pub = str(row.get("publishedAt") or paper.get("publishedAt") or "")[:19]
        ranked.append(
            (
                upvotes,
                HotSignal(
                    id=f"hf_{re.sub(r'[^A-Za-z0-9]', '', pid)[:10]}",
                    source_id="hf_papers",
                    source_name="HF 论文",
                    title=title[:160],
                    url=f"https://huggingface.co/papers/{pid}",
                    summary=summary,
                    metric=f"▲ {upvotes}" if upvotes > 0 else "Daily Paper",
                    heat_raw=float(upvotes),
                    published_at=pub,
                    language="en",
                ),
            )
        )
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    return [sig for _, sig in ranked[:limit]]


def parse_rss_signals(
    content: bytes,
    *,
    source_id: str,
    source_name: str,
    language: Literal["zh", "en"],
    filter_tech: bool = False,
    limit: int = 8,
) -> list[HotSignal]:
    root = ET.fromstring(content)
    nodes = root.findall("./channel/item") + root.findall("{*}entry")
    if not nodes:
        nodes = root.findall("{*}item")
    out: list[HotSignal] = []
    seen_titles: set[str] = set()
    for node in nodes:
        title = clean_html(unescape(node.findtext("{*}title") or "")).strip()
        if not title or title.lower() in seen_titles:
            continue
        if DEAL.search(title):
            continue
        if filter_tech and not _TECH_RE.search(title):
            continue
        link = (node.findtext("link") or "").strip()
        if not link:
            for ln in node.findall("{*}link"):
                if ln.get("rel", "alternate") == "alternate" and ln.get("href"):
                    link = ln.get("href") or ""
                    break
        safe_url = _safe_http_url(link)
        if not safe_url:
            continue
        raw_desc = (
            node.findtext("description")
            or node.findtext("{*}summary")
            or node.findtext("{*}content")
            or ""
        )
        summary = clean_html(unescape(raw_desc))[:180]
        raw_ts = (
            node.findtext("pubDate")
            or node.findtext("{*}published")
            or node.findtext("{*}updated")
            or ""
        )
        dt = parse_feed_ts(raw_ts)
        pub_str = dt.astimezone(TZ).strftime("%m-%d %H:%M") if dt else ""
        seen_titles.add(title.lower())
        sid_hash = hashlib.sha1(safe_url.encode("utf-8")).hexdigest()[:8]
        out.append(
            HotSignal(
                id=f"{source_id[:2]}_{sid_hash}",
                source_id=source_id,
                source_name=source_name,
                title=title[:140],
                url=safe_url,
                summary=summary,
                metric=pub_str or "最新",
                heat_raw=dt.timestamp() if dt else 0.0,
                published_at=dt.astimezone(TZ).isoformat(timespec="seconds") if dt else "",
                language=language,
            )
        )
        if len(out) >= limit:
            break
    return out


def _fetch_one_source(source_id: str, timeout: float = 6.5) -> tuple[str, list[HotSignal], str]:
    headers = {"User-Agent": _USER_AGENT}
    if source_id.startswith("github_"):
        gh_token = os.getenv("GITHUB_TOKEN", "").strip()
        if gh_token:
            headers["Authorization"] = f"Bearer {gh_token}"
        headers["Accept"] = "application/vnd.github+json"

    try:
        with httpx.Client(timeout=timeout, follow_redirects=True, headers=headers) as client:
            if source_id == "bili_hotword":
                res = client.get("https://s.search.bilibili.com/main/hotword")
                res.raise_for_status()
                return source_id, parse_bili_hotword(res.json(), limit=10), ""
            if source_id == "juejin_hot":
                res = client.get(
                    "https://api.juejin.cn/content_api/v1/content/article_rank",
                    params={"category_id": "6809637767543259144", "type": "hot"},
                )
                res.raise_for_status()
                return source_id, parse_juejin_hot(res.json(), limit=8), ""
            if source_id == "v2ex_hot":
                res = client.get("https://www.v2ex.com/api/topics/hot.json")
                res.raise_for_status()
                return source_id, parse_v2ex_hot(res.json(), limit=8), ""
            if source_id == "hn_front":
                res = client.get(
                    "https://hn.algolia.com/api/v1/search",
                    params={"tags": "front_page", "hitsPerPage": 12},
                )
                res.raise_for_status()
                return source_id, parse_hn_front(res.json(), limit=8), ""
            if source_id == "github_breakout":
                since_day = (datetime.now(UTC) - timedelta(days=30)).strftime("%Y-%m-%d")
                res = client.get(
                    "https://api.github.com/search/repositories",
                    params={
                        "q": f"created:>{since_day} stars:>200",
                        "sort": "stars",
                        "order": "desc",
                        "per_page": 10,
                    },
                )
                res.raise_for_status()
                return source_id, parse_github_repos(res.json(), source_id="github_breakout", limit=8), ""
            if source_id == "github_oss":
                res = client.get(
                    "https://api.github.com/search/repositories",
                    params={
                        "q": _GITHUB_OSS_QUERY_TERMS,
                        "sort": "stars",
                        "order": "desc",
                        "per_page": 12,
                    },
                )
                res.raise_for_status()
                return source_id, parse_github_repos(res.json(), source_id="github_oss", limit=8), ""
            if source_id == "hf_papers":
                res = client.get("https://huggingface.co/api/daily_papers", params={"limit": 15})
                res.raise_for_status()
                return source_id, parse_hf_papers(res.json(), limit=8), ""
            if source_id == "ithome_rss":
                res = client.get("https://www.ithome.com/rss/")
                res.raise_for_status()
                return (
                    source_id,
                    parse_rss_signals(
                        res.content,
                        source_id="ithome_rss",
                        source_name="IT之家",
                        language="zh",
                        filter_tech=True,
                        limit=8,
                    ),
                    "",
                )
            if source_id == "sspai_rss":
                res = client.get("https://sspai.com/feed")
                res.raise_for_status()
                return (
                    source_id,
                    parse_rss_signals(
                        res.content,
                        source_id="sspai_rss",
                        source_name="少数派",
                        language="zh",
                        filter_tech=False,
                        limit=6,
                    ),
                    "",
                )
            if source_id == "the_decoder":
                res = client.get("https://the-decoder.com/feed/")
                res.raise_for_status()
                return (
                    source_id,
                    parse_rss_signals(
                        res.content,
                        source_id="the_decoder",
                        source_name="The Decoder",
                        language="en",
                        filter_tech=False,
                        limit=6,
                    ),
                    "",
                )
            return source_id, [], f"未知信号源: {source_id}"
    except Exception as exc:
        return source_id, [], f"{type(exc).__name__}: {str(exc)[:80]}"


def fetch_hot_signals(
    series: ExplainerSeries | None = None,
    *,
    force_refresh: bool = False,
    timeout: float = 6.5,
) -> dict[str, Any]:
    """Fetch and cache real-time hotspot signals tailored to the active series profile."""
    load_dotenv(ROOT / ".env", override=False)
    profile = _series_signal_profile(series)
    now_mono = time.monotonic()

    if not force_refresh:
        with _CACHE_LOCK:
            cached = _SIGNAL_CACHE.get(profile)
            if cached and (now_mono - cached[0]) < _SIGNAL_CACHE_TTL_SEC:
                return {**cached[1], "cache_hit": True}

    source_ids = _source_plan_for_profile(profile)
    signals: list[HotSignal] = []
    source_stats: list[dict[str, Any]] = []
    ok_count = 0

    with ThreadPoolExecutor(max_workers=min(6, len(source_ids))) as pool:
        results = list(pool.map(lambda sid: _fetch_one_source(sid, timeout=timeout), source_ids))

    # Preserve deterministic source ordering
    by_id = {sid: (rows, err) for sid, rows, err in results}
    for sid in source_ids:
        rows, err = by_id.get(sid, ([], "no result"))
        if rows:
            ok_count += 1
            signals.extend(rows)
            status = "ok"
        elif err:
            status = "error"
        else:
            status = "empty"
        source_stats.append(
            {
                "id": sid,
                "name": _source_display_name(sid),
                "count": len(rows),
                "status": status,
                "error": err,
            }
        )

    if ok_count == len(source_ids) and source_ids:
        overall_status = "live"
    elif ok_count > 0:
        overall_status = "partial"
    else:
        overall_status = "ai_only"

    payload: dict[str, Any] = {
        "profile": profile,
        "status": overall_status,
        "fetched_at": _now_iso(),
        "cache_hit": False,
        "total_signals": len(signals),
        "source_stats": source_stats,
        "signals": [s.model_dump() for s in signals],
    }

    # Cache live/partial fetches so rapid reopening feels instant; don't pin total outages long.
    if ok_count > 0:
        with _CACHE_LOCK:
            _SIGNAL_CACHE[profile] = (now_mono, payload)

    return payload


def _collect_existing_episodes(episodes_dir: Path, series: ExplainerSeries | None) -> tuple[list[str], list[str], set[str]]:
    same_series: list[str] = []
    other_series: list[str] = []
    covered_repos: set[str] = set()
    if not episodes_dir.is_dir():
        return same_series, other_series, covered_repos
    target_title = series.title.strip() if series else ""
    for path in sorted(episodes_dir.glob("*.json")):
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(raw, dict):
            continue
        title = str(raw.get("title") or "").strip()
        if not title:
            continue
        source_repo = raw.get("source_repo")
        if isinstance(source_repo, dict) and source_repo.get("full_name"):
            covered_repos.add(str(source_repo["full_name"]).strip().lower())
        ep_series = str(raw.get("series_title") or "").strip()
        if target_title and ep_series == target_title:
            same_series.append(title)
        else:
            other_series.append(title)
    return same_series, other_series[:20], covered_repos


def _tokenize_title(text: str) -> set[str]:
    tokens = {t.lower() for t in _TOKEN_RE.findall(text or "") if len(t) >= 2}
    # Split long CJK chunks into bigrams for fuzzy Chinese title overlap detection
    out: set[str] = set()
    for t in tokens:
        if _CJK_RE.search(t) and len(t) >= 4:
            for i in range(len(t) - 1):
                out.add(t[i : i + 2])
        else:
            out.add(t)
    return out


def _detect_already_covered(
    candidate_title: str,
    repo_url: str,
    existing_titles: list[str],
    covered_repos: set[str],
) -> bool:
    if repo_url:
        parsed = parse_github_repo_url(repo_url)
        if parsed and f"{parsed[0]}/{parsed[1]}".lower() in covered_repos:
            return True
    cand_norm = re.sub(r"\s+", "", candidate_title.lower())
    cand_toks = _tokenize_title(candidate_title)
    for ex in existing_titles:
        ex_norm = re.sub(r"\s+", "", ex.lower())
        if cand_norm and ex_norm and (cand_norm in ex_norm or ex_norm in cand_norm):
            return True
        ex_toks = _tokenize_title(ex)
        if len(cand_toks) >= 3 and len(ex_toks) >= 3:
            overlap = len(cand_toks & ex_toks) / max(1, min(len(cand_toks), len(ex_toks)))
            if overlap >= 0.72:
                return True
    return False


def _clamp_score(val: Any, default: int = 70) -> int:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    return max(0, min(100, int(round(num))))


def _snap_duration(val: Any, default: int = 180) -> int:
    try:
        target = int(round(float(val)))
    except (TypeError, ValueError):
        target = default
    return min(ALLOWED_DURATIONS, key=lambda d: abs(d - target))


def _format_signals_for_prompt(signals: list[dict[str, Any]], *, max_items: int = 38) -> str:
    if not signals:
        return "（当前未能抓取到实时外部热点源；请仅基于你的专业知识推荐高质量选题，并把 signal_ids 留空数组 []，切勿编造 URL 或假热搜数据。）"
    lines: list[str] = []
    for sig in signals[:max_items]:
        parts = [f"[{sig['id']}]", f"{sig['source_name']}"]
        if sig.get("metric"):
            parts.append(f"({sig['metric']})")
        parts.append(str(sig.get("title") or "").strip())
        if sig.get("repo_full_name"):
            parts.append(f"[REPO: {sig['repo_full_name']}]")
        if sig.get("summary"):
            summ = str(sig["summary"]).strip().replace("\n", " ")[:120]
            if summ and summ != sig.get("title"):
                parts.append(f"— {summ}")
        lines.append(" ".join(parts))
    return "\n".join(lines)


def _editorial_guidance(series: ExplainerSeries | None, is_en: bool) -> str:
    if series is None:
        return "硬核计算机与 AI 原理科普动画，注重反差、可视化与工程直觉。"
    if series.kind == "github_repo":
        if is_en:
            return (
                "GitHub Repo 3-Minute Deep Dive: pick trending, visually demonstrable open-source repositories "
                "with real stars/traction. MUST include `repo_url` pointing to a real GitHub repo (prefer repos from the signal list!)."
            )
        return (
            "「3分钟开源拆解」栏目：重点挑选有热度、有视觉看点、工程架构硬核的 GitHub 开源项目。"
            "优先从上方实时 GitHub 信号里选，必须给出真实的 `repo_url`（格式 https://github.com/owner/repo）供一键拆解！"
        )
    preset = resolve_editorial_preset(series)
    if preset == "counterintuitive":
        return (
            "「反直觉科普」栏目（B站爆款破案向）：从日常诡异体感、翻车现场或反常识现象切入，"
            "黄金前 5 秒直接抛矛盾结论（严禁「你有没有想过」「今天我们聊聊」），拆解底层 AI / 计算机 / 数码真相，最后给普通人 3 条避坑直觉。"
            "尽量把实时热点背后的大众痛点翻译成反直觉破案题！"
        )
    if preset == "oss_alt":
        return (
            "「开源平替」栏目（B站高收藏省钱向）：紧扣高价订阅、限速、广告弹窗、隐私焦虑等国民痛点，"
            "推荐真正免费无广告的 GitHub 开源平替神器（既可以是单品平替，必须提供真实 `repo_url`；也可以是 3~5 款平替合集，`repo_url` 留空）。"
        )
    if is_en:
        return (
            "English YouTube Explainer (`AI Blackbox Notes`): clear, curiosity-driven 3-5 minute animated explainer "
            "topics on AI systems, LLM internals, or hot research papers with high retention and evergreen search value."
        )
    return (
        f"「{series.title}」栏目：{series.description or '硬核 AI 与计算机原理科普动画'}。"
        "平衡热点技术解读与常青硬核原理，让观众既想点进来又忍不住收藏。"
    )


def _strategy_guidance(strategy: TopicStrategy, is_en: bool) -> str:
    if strategy == "trending":
        return (
            "Prioritize HOT / TIMELY signals from the live feed (at least 70% hot_trend topics tied directly to signal_ids)."
            if is_en
            else "策略「追实时热点」：至少 70% 的推荐必须紧扣上方实时热点信号（category=hot_trend 且填入对应 signal_ids），抢时间窗口吃流量。"
        )
    if strategy == "evergreen":
        return (
            "Prioritize EVERGREEN high-utility, high-save topics with durable search demand and strong contrarian hooks."
            if is_en
            else "策略「冲常青爆款」：重点推荐生命周期长、搜索需求稳、收藏率高的硬核/痛点/平替爆款选题（可适当结合热点切入）。"
        )
    return (
        "Balanced mix: combine 2-3 timely hot trends tied to signal_ids with 2-3 high-potential evergreen/contrarian viral topics."
        if is_en
        else "策略「综合推荐」：兼顾追热点与爆款常青——一半紧扣上方实时热点（标明 signal_ids），一半挖掘高点击/高完播/高收藏的反直觉或实用常青题。"
    )


def recommend_topics(
    *,
    episodes_dir: Path,
    series: ExplainerSeries | None = None,
    focus: str = "",
    strategy: TopicStrategy = "balanced",
    count: int = 6,
    exclude_titles: list[str] | None = None,
    force_refresh: bool = False,
    llm_fn: LlmJsonFn | None = None,
    signals_payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Aggregate live hotspot signals and use the configured LLM to analyze trends and recommend topics."""
    if llm_fn is None and not llm_status()["ready"]:
        raise ValueError("尚未配置文稿大模型 API Key，请先到「设置与环境 → 文稿大模型」或 .env 中配置。")

    safe_count = max(3, min(8, int(count or 6)))
    clean_focus = " ".join((focus or "").split()).strip()[:200]
    clean_exclude = [t.strip() for t in (exclude_titles or []) if str(t).strip()][:30]
    is_en = _is_english_series(series)

    sig_bundle = (
        signals_payload
        if signals_payload is not None
        else fetch_hot_signals(series, force_refresh=force_refresh)
    )
    raw_signals: list[dict[str, Any]] = list(sig_bundle.get("signals") or [])
    signals_by_id: dict[str, dict[str, Any]] = {
        str(s["id"]): s for s in raw_signals if isinstance(s, dict) and s.get("id")
    }

    existing_same, existing_other, covered_repos = _collect_existing_episodes(episodes_dir, series)
    signals_block = _format_signals_for_prompt(raw_signals)
    today_str = datetime.now(TZ).strftime("%Y-%m-%d %H:%M CST")

    existing_lines: list[str] = []
    if existing_same:
        existing_lines.append(
            "当前栏目已做过（请务必避开重复）：" + "；".join(existing_same[:20])
        )
    if existing_other:
        existing_lines.append(
            "其他栏目已有参考（避免撞题）：" + "；".join(existing_other[:15])
        )
    if clean_exclude:
        existing_lines.append(
            "本轮已展示/请换一批的新候选不要重复：" + "；".join(clean_exclude)
        )
    dedup_block = "\n".join(existing_lines) or "当前栏目尚无已制作剧集。"

    lang_rule = (
        "All text fields (`summary`, `clusters`, `title`, `hook`, `why_viral`, `trend_signal`, `prompt`, `tags`) MUST be written in crisp, natural English suitable for YouTube."
        if is_en
        else "所有文本字段（`summary`、`clusters`、`title`、`hook`、`why_viral`、`trend_signal`、`prompt`、`tags`）必须使用自然地道的简体中文，贴合 B站 科技科普观众口味（克制有信息量，拒绝低质震惊体）。"
    )

    system_prompt = (
        "你是 CueStudio（AI 视频制片工作室）的资深主编与爆款选题策划总监。\n"
        "你的任务是：先对提供的【实时热点信号】做趋势归纳与机会研判，再结合【栏目定位】推荐最值得拍的候选选题，"
        "并客观预估每个选题的爆款潜力分（viral_score）与热点时效分（trend_score）。\n"
        "硬性规则：\n"
        "1. 只能引用上方列表里真实存在的 signal_id 填入 `signal_ids`（例如 [\"bili_3\", \"hn_12345\"]）；严禁编造 URL、假星标或假热点数据！若某选题是常青需求而非实时热点，则 `signal_ids` 设为 []。\n"
        "2. 爆款潜力分请拉开区分度（例如 68~95），给出四维拆解 `curiosity`（好奇心缺口）、`utility`（收藏实用性）、`timeliness`（时效热度）、`competition_gap`（差异化蓝海度）。\n"
        "3. `prompt` 字段要写成可以直接丢给 AI 剧本导演的一句话创作指令（包含切入角度、痛点/反差、核心拆解要点），用户点选后即可开拍。\n"
        "4. `recommended_duration_sec` 只能从 [45, 60, 120, 180, 240, 300, 420] 中选择。\n"
        "5. `category` 只能从 [\"hot_trend\", \"viral_evergreen\", \"contrarian\", \"tool_pick\"] 中选择。\n"
        "6. 对于需要 GitHub 仓库的栏目，优先从信号列表里挑选带 [REPO: owner/repo] 的真实仓库填入 `repo_url`；绝对不要编造不存在的仓库地址。\n"
        f"7. {lang_rule}\n"
        "8. 仅输出合法 JSON 对象，不要附加 Markdown 解释。"
    )

    series_title = series.title if series else "AI 黑盒手记"
    focus_line = f"\n用户补充偏好：{clean_focus}" if clean_focus else ""
    user_prompt = (
        f"当前时间：{today_str}\n"
        f"目标栏目：{series_title}（kind={series.kind if series else 'general'}）\n"
        f"栏目定位：{_editorial_guidance(series, is_en)}\n"
        f"推荐策略：{_strategy_guidance(strategy, is_en)}\n"
        f"推荐数量：严格输出 {safe_count} 个选题（按综合爆款机会从高到低排序）。{focus_line}\n\n"
        f"【已有剧集与去重提示】\n{dedup_block}\n\n"
        f"【实时热点信号（共 {len(raw_signals)} 条，状态={sig_bundle.get('status')}）】\n{signals_block}\n\n"
        "请严格按以下 JSON Schema 返回：\n"
        "{\n"
        '  "analysis": {\n'
        '    "summary": "2-3句热点趋势总结与当下最值得切入的机会窗口",\n'
        '    "clusters": [\n'
        '      {"label": "热点关键词簇", "heat": "high|medium|low", "signal_count": 3, "insight": "一句话切入建议"}\n'
        "    ]\n"
        "  },\n"
        '  "topics": [\n'
        "    {\n"
        '      "title": "吸引点击且克制的视频标题",\n'
        '      "hook": "黄金前5秒开场钩子一句话",\n'
        '      "category": "hot_trend|viral_evergreen|contrarian|tool_pick",\n'
        '      "viral_score": 88,\n'
        '      "trend_score": 91,\n'
        '      "score_breakdown": {"curiosity": 90, "utility": 82, "timeliness": 92, "competition_gap": 78},\n'
        '      "why_viral": "为什么可能爆的具体分析（1-2句）",\n'
        '      "trend_signal": "关联热点说明或常青需求依据",\n'
        '      "signal_ids": ["bili_3"],\n'
        '      "repo_url": "",\n'
        '      "prompt": "可直接发给 AI 导演的完整生成指令",\n'
        '      "recommended_duration_sec": 180,\n'
        '      "tags": ["标签1", "标签2", "标签3"]\n'
        "    }\n"
        "  ]\n"
        "}"
    )

    caller = llm_fn or llm_client.complete_json
    raw_reply, model_name = caller(
        [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        max_tokens=3600,
    )
    parsed = _extract_json_object(raw_reply)

    raw_analysis = parsed.get("analysis") if isinstance(parsed.get("analysis"), dict) else {}
    clusters: list[TopicCluster] = []
    for cl in (raw_analysis.get("clusters") or [])[:5]:
        if not isinstance(cl, dict):
            continue
        label = " ".join(str(cl.get("label") or "").split()).strip()[:40]
        if not label:
            continue
        heat_raw = str(cl.get("heat") or "medium").strip().lower()
        heat: Literal["high", "medium", "low"] = (
            heat_raw if heat_raw in ("high", "medium", "low") else "medium"  # type: ignore[assignment]
        )
        try:
            sig_cnt = max(0, int(cl.get("signal_count") or 0))
        except (TypeError, ValueError):
            sig_cnt = 0
        clusters.append(
            TopicCluster(
                label=label,
                heat=heat,
                signal_count=sig_cnt,
                insight=" ".join(str(cl.get("insight") or "").split()).strip()[:120],
            )
        )
    analysis = TopicAnalysis(
        summary=" ".join(str(raw_analysis.get("summary") or "").split()).strip()[:400],
        clusters=clusters,
    )

    topics_out: list[TopicRecommendation] = []
    seen_titles: set[str] = set()
    repo_signals_by_name = {
        str(s.get("repo_full_name") or "").lower(): s
        for s in raw_signals
        if isinstance(s, dict) and s.get("repo_full_name")
    }

    for idx, item in enumerate(parsed.get("topics") or [], start=1):
        if not isinstance(item, dict):
            continue
        title = " ".join(str(item.get("title") or "").split()).strip()[:120]
        if not title or title.lower() in seen_titles:
            continue
        seen_titles.add(title.lower())

        raw_cat = str(item.get("category") or "viral_evergreen").strip().lower()
        cat: TopicCategory = (
            raw_cat if raw_cat in VALID_CATEGORIES else "viral_evergreen"  # type: ignore[assignment]
        )

        # Ground citations strictly against fetched live signals — zero hallucinated URLs.
        verified_sources: list[TopicSourceRef] = []
        seen_src_ids: set[str] = set()
        raw_sig_ids = item.get("signal_ids")
        if isinstance(raw_sig_ids, list):
            for sid in raw_sig_ids:
                key = str(sid or "").strip()
                if not key or key in seen_src_ids:
                    continue
                sig = signals_by_id.get(key)
                if not sig:
                    continue
                seen_src_ids.add(key)
                verified_sources.append(
                    TopicSourceRef(
                        id=key,
                        source_id=str(sig.get("source_id") or ""),
                        source_name=str(sig.get("source_name") or ""),
                        title=str(sig.get("title") or ""),
                        url=str(sig.get("url") or ""),
                        metric=str(sig.get("metric") or ""),
                    )
                )

        # Validate & enrich GitHub repo URL from verified signal or strict format check
        repo_url = ""
        repo_stars: int | None = None
        repo_language = ""
        cand_repo = str(item.get("repo_url") or "").strip()
        if cand_repo:
            gh = parse_github_repo_url(cand_repo)
            if gh:
                repo_full = f"{gh[0]}/{gh[1]}"
                repo_url = f"https://github.com/{repo_full}"
                matched_sig = repo_signals_by_name.get(repo_full.lower())
                if matched_sig:
                    repo_stars = matched_sig.get("repo_stars")
                    repo_language = str(matched_sig.get("repo_language") or "")
        if not repo_url:
            for src in verified_sources:
                sig = signals_by_id.get(src.id)
                if sig and sig.get("repo_full_name") and sig.get("url"):
                    repo_url = str(sig["url"])
                    repo_stars = sig.get("repo_stars")
                    repo_language = str(sig.get("repo_language") or "")
                    break

        raw_bd = item.get("score_breakdown") if isinstance(item.get("score_breakdown"), dict) else {}
        breakdown = TopicScoreBreakdown(
            curiosity=_clamp_score(raw_bd.get("curiosity"), 75),
            utility=_clamp_score(raw_bd.get("utility"), 72),
            timeliness=_clamp_score(raw_bd.get("timeliness"), 65 if not verified_sources else 80),
            competition_gap=_clamp_score(raw_bd.get("competition_gap"), 70),
        )
        viral_score = _clamp_score(item.get("viral_score"), round((breakdown.curiosity + breakdown.utility + breakdown.competition_gap) / 3))
        trend_score = _clamp_score(item.get("trend_score"), breakdown.timeliness)
        # Ground hot_trend strictly against verified fetched signals.
        if raw_signals and not verified_sources:
            if cat == "hot_trend":
                cat = "viral_evergreen"
            trend_score = min(trend_score, 68)
        combined_score = int(round(viral_score * 0.6 + trend_score * 0.4))

        raw_tags = item.get("tags")
        tags: list[str] = []
        if isinstance(raw_tags, list):
            for t in raw_tags:
                clean_tag = " ".join(str(t or "").split()).strip()[:16]
                if clean_tag and clean_tag not in tags:
                    tags.append(clean_tag)
                if len(tags) >= 3:
                    break

        prompt_text = " ".join(str(item.get("prompt") or "").split()).strip()[:800] or title
        hook_text = " ".join(str(item.get("hook") or "").split()).strip()[:220]
        why_viral = " ".join(str(item.get("why_viral") or "").split()).strip()[:300]
        trend_signal_text = " ".join(str(item.get("trend_signal") or "").split()).strip()[:220]
        if not trend_signal_text:
            trend_signal_text = (
                "关联实时热点：" + " / ".join(s.source_name for s in verified_sources[:2])
                if verified_sources
                else ("Evergreen high-demand topic" if is_en else "常青痛点与搜索需求")
            )

        already = _detect_already_covered(title, repo_url, existing_same, covered_repos)
        topic_id = f"top_{idx}_{hashlib.sha1(title.encode('utf-8')).hexdigest()[:6]}"

        topics_out.append(
            TopicRecommendation(
                id=topic_id,
                title=title,
                hook=hook_text,
                category=cat,
                viral_score=viral_score,
                trend_score=trend_score,
                combined_score=combined_score,
                score_breakdown=breakdown,
                why_viral=why_viral,
                trend_signal=trend_signal_text,
                sources=verified_sources,
                repo_url=repo_url,
                repo_stars=repo_stars,
                repo_language=repo_language,
                prompt=prompt_text,
                recommended_duration_sec=_snap_duration(
                    item.get("recommended_duration_sec"),
                    default=series.default_duration_sec if series else 180,
                ),
                tags=tags,
                already_covered=already,
            )
        )

    if not topics_out:
        raise ValueError("模型未返回有效的推荐选题，请点击重试或调整偏好关键词。")

    topics_out.sort(key=lambda t: (not t.already_covered, t.combined_score, t.viral_score), reverse=True)

    result_payload = {
        "series_id": series.id if series else "ai-blackbox",
        "series_title": series_title,
        "language": "en" if is_en else "zh",
        "strategy": strategy,
        "focus": clean_focus,
        "generated_at": _now_iso(),
        "model": model_name,
        "signals_status": sig_bundle.get("status", "ai_only"),
        "signals_fetched_at": sig_bundle.get("fetched_at", ""),
        "cache_hit": bool(sig_bundle.get("cache_hit", False)),
        "total_signals": len(raw_signals),
        "source_stats": sig_bundle.get("source_stats") or [],
        "signals": raw_signals,
        "analysis": analysis.model_dump(),
        "topics": [t.model_dump() for t in topics_out[:safe_count]],
        "existing_titles_count": len(existing_same),
    }
    if not clean_focus:
        _save_topic_snapshot(result_payload["series_id"], strategy, result_payload)
    return result_payload
