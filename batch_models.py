"""Pydantic models, defaults, and built-in presets for CueStudio Batch Studio."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, field_validator

SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")

BatchTaskType = Literal[
    "news_prepare",
    "news_produce",
    "news_publish",
    "leaderboard_fetch",
    "leaderboard_produce",
    "explainer_generate",
    "explainer_build",
    "explainer_publish",
]

BatchPlatformId = Literal["bilibili", "youtube", "douyin"]
BilibiliPublishMode = Literal["public", "only_self", "scheduled"]
DayMode = Literal["today", "yesterday", "fixed"]
FailurePolicy = Literal["continue_on_error", "pause_on_error", "stop_on_error"]

BatchRunState = Literal[
    "queued",
    "running",
    "paused",
    "done",
    "partial_failed",
    "failed",
    "cancelled",
]

BatchItemState = Literal[
    "pending",
    "queued",
    "running",
    "paused",
    "done",
    "failed",
    "skipped",
    "cancelled",
]

TASK_TYPE_LABELS: dict[str, str] = {
    "news_prepare": "资讯备稿",
    "news_produce": "资讯制片与发布",
    "news_publish": "资讯已有成片补发",
    "leaderboard_fetch": "大模型榜单抓取",
    "leaderboard_produce": "大模型周榜出片与发布",
    "explainer_generate": "科普 / GitHub 策划制片",
    "explainer_build": "科普已有剧集渲染",
    "explainer_publish": "科普成片投稿 B 站",
}

STEP_LABELS: dict[str, str] = {
    "fetch_leaderboards": "抓取 6 源 10 榜周度快照",
    "prepare": "采编取证与撰稿",
    "prepare_and_render": "采编配音与成片渲染",
    "plan_script": "AI 导演编剧与配图",
    "tts_and_align": "语音合成与词级对齐",
    "render_video": "Remotion 增量渲染成片",
    "titles_zh": "生成中文发布标题与简介",
    "titles_en": "生成英文发布标题与简介",
    "publish_bilibili": "直传投稿 B 站",
    "publish_youtube": "上传至 YouTube",
    "export_douyin": "归集抖音竖屏交付包",
}


def shanghai_now() -> datetime:
    return datetime.now(SHANGHAI_TZ)


def shanghai_now_iso() -> str:
    return shanghai_now().isoformat(timespec="seconds")


def resolve_day_string(
    day_mode: DayMode = "today",
    fixed_day: str | None = None,
    *,
    now: datetime | None = None,
) -> str:
    ref = now or shanghai_now()
    if day_mode == "fixed" and fixed_day:
        # Validate ISO date format.
        return date.fromisoformat(fixed_day.strip()).isoformat()
    if day_mode == "yesterday":
        return (ref.date() - timedelta(days=1)).isoformat()
    return ref.date().isoformat()


class BilibiliBatchPolicy(BaseModel):
    """Default Bilibili publish behavior across a batch plan.

    Defaults to direct public publishing as requested, while preserving optional
    only_self and staggered scheduled modes.
    """

    model_config = ConfigDict(extra="ignore")

    publish_mode: BilibiliPublishMode = "public"
    tid: int | None = Field(default=None, ge=1)
    tid_v2: int | None = Field(default=None, ge=1)
    copyright: Literal[1, 2] | None = None
    source: str = Field(default="", max_length=200)
    section_id: int | None = Field(default=None, ge=1)
    include_chapters: bool | None = None
    no_reprint: bool | None = None
    desc_mode: Literal["long", "short"] | None = None
    dynamic: str = Field(default="", max_length=233)
    submit: Literal["web", "app", "b-cut-android"] | None = None
    line: str | None = None
    limit: int | None = Field(default=None, ge=1, le=8)
    extra_fields: str = Field(default="", max_length=1000)
    force: bool = False
    # Staggered scheduling (used when publish_mode == "scheduled")
    stagger_start: str = Field(
        default="",
        max_length=40,
        description="首条定时发布时间，支持 ISO 时间(YYYY-MM-DD HH:MM)或相对偏移(+5h)，留空默认 +5h 取整点",
    )
    stagger_interval_minutes: int = Field(default=240, ge=30, le=10080)
    # Cooldown delay between consecutive Bilibili uploads to avoid platform throttling
    cooldown_sec: int = Field(default=20, ge=0, le=600)

    @field_validator("source", "dynamic", "stagger_start", "extra_fields", mode="before")
    @classmethod
    def _clean_str(cls, v: Any) -> str:
        return str(v or "").strip()


class PublishPolicy(BaseModel):
    """Batch-level publishing policies across supported platforms."""

    model_config = ConfigDict(extra="ignore")

    bilibili: BilibiliBatchPolicy = Field(default_factory=BilibiliBatchPolicy)
    auto_generate_titles: bool = True
    export_douyin_bundle: bool = True


class RuntimePolicy(BaseModel):
    """Execution policy for batch runs (strictly serial by default)."""

    model_config = ConfigDict(extra="ignore")

    execution_mode: Literal["serial"] = "serial"
    failure_policy: FailurePolicy = "continue_on_error"
    task_timeout_sec: int = Field(default=2400, ge=60, le=14400)


class BatchItemTemplate(BaseModel):
    """A single heterogeneous task entry inside a BatchPlan or ad-hoc run."""

    model_config = ConfigDict(extra="ignore")

    id: str = Field(default_factory=lambda: f"it_{uuid.uuid4().hex[:8]}")
    enabled: bool = True
    task_type: BatchTaskType
    label: str = Field(default="", max_length=120)

    # News & leaderboard options
    channel: str = Field(default="ai", max_length=48)
    day_mode: DayMode = "today"
    fixed_day: str | None = None
    lang: Literal["zh", "en", "both"] = "zh"
    targets: list[BatchPlatformId] = Field(default_factory=lambda: ["bilibili"])
    reuse_existing_edition: bool = True
    edition_ref: str = Field(default="latest", max_length=64)
    fetch_first: bool = True
    refresh_titles: bool = False

    # Explainer options
    prompt: str = Field(default="", max_length=2000)
    repo_url: str | None = Field(default=None, max_length=500)
    series_id: str | None = Field(default=None, max_length=64)
    series_title: str | None = Field(default=None, max_length=64)
    editorial_preset: Literal["default", "counterintuitive", "oss_alt"] | None = None
    episode_id: str | None = Field(default=None, max_length=64)
    target_duration_sec: int = Field(default=180, ge=20, le=600)
    speaker: str | None = Field(default=None, max_length=120)
    tts_provider: Literal["volc", "mlx", "edge", "openai", "http"] | None = None
    auto_source_media: bool = True
    capture_screenshot: bool = True
    auto_build: bool = True
    force_render: bool = False
    verify_frames: bool = True
    visual_style: Literal["studio", "classic"] | None = None
    studio_character: str | None = Field(default=None, max_length=64)

    # Publishing options (per item)
    publish_targets: list[BatchPlatformId] = Field(default_factory=lambda: ["bilibili"])
    bilibili_overrides: dict[str, Any] = Field(default_factory=dict)

    @field_validator("label", "channel", "edition_ref", "prompt", mode="before")
    @classmethod
    def _strip_text(cls, v: Any) -> str:
        return str(v or "").strip()

    @field_validator("targets", "publish_targets", mode="before")
    @classmethod
    def _dedup_platforms(cls, v: Any) -> list[str]:
        if v is None:
            return []
        if isinstance(v, str):
            v = [v]
        out: list[str] = []
        for item in v:
            s = str(item or "").strip().lower()
            if s in ("bilibili", "youtube", "douyin") and s not in out:
                out.append(s)
        return out

    def display_title(self, channel_labels: dict[str, str] | None = None) -> str:
        if self.label:
            return self.label
        ch_map = channel_labels or {}
        ch_name = ch_map.get(self.channel, self.channel)
        if self.task_type == "news_prepare":
            return f"{ch_name} · 备稿"
        if self.task_type == "news_produce":
            pub_tag = " + B站发布" if "bilibili" in self.publish_targets else ""
            return f"{ch_name} · 制片{pub_tag}"
        if self.task_type == "news_publish":
            ref = "最新期" if self.edition_ref == "latest" else self.edition_ref
            return f"{ch_name} ({ref}) · 补发"
        if self.task_type == "leaderboard_fetch":
            return "大模型周榜 · 数据抓取"
        if self.task_type == "leaderboard_produce":
            pub_tag = " + B站发布" if "bilibili" in self.publish_targets else ""
            return f"大模型周榜 · 数据动画{pub_tag}"
        if self.task_type == "explainer_generate":
            topic = (self.repo_url or self.prompt or "科普动画").strip()
            short = topic if len(topic) <= 28 else topic[:27] + "…"
            return f"科普策划 · {short}"
        if self.task_type == "explainer_build":
            return f"科普渲染 · {self.episode_id or '未选剧集'}"
        if self.task_type == "explainer_publish":
            return f"科普投稿 B 站 · {self.episode_id or '未选剧集'}"
        return TASK_TYPE_LABELS.get(self.task_type, self.task_type)


class BatchPlanCreate(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=240)
    pinned: bool = False
    items: list[BatchItemTemplate] = Field(min_length=1, max_length=50)
    publish_policy: PublishPolicy = Field(default_factory=PublishPolicy)
    runtime_policy: RuntimePolicy = Field(default_factory=RuntimePolicy)

    @field_validator("name", "description", mode="before")
    @classmethod
    def _clean(cls, v: Any) -> str:
        return str(v or "").strip()


class BatchPlanUpdate(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=240)
    pinned: bool | None = None
    items: list[BatchItemTemplate] | None = Field(default=None, min_length=1, max_length=50)
    publish_policy: PublishPolicy | None = None
    runtime_policy: RuntimePolicy | None = None


class BatchPlan(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    name: str
    description: str = ""
    pinned: bool = False
    builtin_template_id: str | None = None
    items: list[BatchItemTemplate] = Field(default_factory=list)
    publish_policy: PublishPolicy = Field(default_factory=PublishPolicy)
    runtime_policy: RuntimePolicy = Field(default_factory=RuntimePolicy)
    created_at: str
    updated_at: str
    last_run_id: str | None = None
    last_run_state: str | None = None
    last_run_at: str | None = None


class BatchPreflightRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    plan_id: str | None = None
    name: str | None = Field(default=None, max_length=80)
    items: list[BatchItemTemplate] | None = None
    publish_policy: PublishPolicy | None = None
    runtime_policy: RuntimePolicy | None = None
    day_override: str | None = Field(default=None, max_length=16)


class BatchRunCreateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    plan_id: str | None = None
    name: str | None = Field(default=None, max_length=80)
    items: list[BatchItemTemplate] | None = None
    publish_policy: PublishPolicy | None = None
    runtime_policy: RuntimePolicy | None = None
    day_override: str | None = Field(default=None, max_length=16)


class BatchRetryRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    item_ids: list[str] | None = None


def plan_steps_for_item(
    item: BatchItemTemplate,
    publish_policy: PublishPolicy,
) -> list[dict[str, Any]]:
    """Expand a BatchItemTemplate into its ordered dependency step list."""
    step_ids: list[str] = []
    pub_targets = list(item.publish_targets or [])
    render_targets = list(item.targets or ["bilibili"])

    if item.task_type == "news_prepare":
        step_ids = ["prepare"]
    elif item.task_type == "news_produce":
        step_ids = ["prepare_and_render"]
        if "bilibili" in pub_targets:
            if publish_policy.auto_generate_titles or item.refresh_titles:
                step_ids.append("titles_zh")
            step_ids.append("publish_bilibili")
        if "youtube" in pub_targets:
            step_ids.append("titles_en")
            step_ids.append("publish_youtube")
        if "douyin" in render_targets and publish_policy.export_douyin_bundle:
            step_ids.append("export_douyin")
    elif item.task_type == "news_publish":
        if "bilibili" in pub_targets:
            if publish_policy.auto_generate_titles or item.refresh_titles:
                step_ids.append("titles_zh")
            step_ids.append("publish_bilibili")
        if "youtube" in pub_targets:
            step_ids.append("titles_en")
            step_ids.append("publish_youtube")
        if "douyin" in pub_targets:
            step_ids.append("export_douyin")
    elif item.task_type == "leaderboard_fetch":
        step_ids = ["fetch_leaderboards"]
    elif item.task_type == "leaderboard_produce":
        if item.fetch_first:
            step_ids.append("fetch_leaderboards")
        step_ids.append("prepare_and_render")
        if "bilibili" in pub_targets:
            if publish_policy.auto_generate_titles or item.refresh_titles:
                step_ids.append("titles_zh")
            step_ids.append("publish_bilibili")
        if "douyin" in render_targets and publish_policy.export_douyin_bundle:
            step_ids.append("export_douyin")
    elif item.task_type == "explainer_generate":
        step_ids = ["plan_script"]
        if item.auto_build:
            step_ids.extend(["tts_and_align", "render_video"])
            if "bilibili" in pub_targets:
                step_ids.append("publish_bilibili")
    elif item.task_type == "explainer_build":
        step_ids = ["tts_and_align", "render_video"]
        if "bilibili" in pub_targets:
            step_ids.append("publish_bilibili")
    elif item.task_type == "explainer_publish":
        step_ids = ["publish_bilibili"]

    return [
        {
            "id": sid,
            "label": STEP_LABELS.get(sid, sid),
            "state": "pending",
            "started_at": None,
            "finished_at": None,
            "detail": "",
            "error": "",
        }
        for sid in step_ids
    ]


def builtin_plan_templates() -> list[dict[str, Any]]:
    """Curated starter batch presets tailored for Bilibili direct publishing."""
    return [
        {
            "id": "tpl_daily_bili_multi",
            "name": "每日多频道资讯 · B 站直发",
            "description": "依次自动采编渲染 AI 快讯、硬核科技与开发者频道今日期号，完成后直接公开发布到 B 站。",
            "pinned": True,
            "publish_policy": PublishPolicy(
                bilibili=BilibiliBatchPolicy(publish_mode="public", cooldown_sec=20)
            ).model_dump(),
            "runtime_policy": RuntimePolicy(
                execution_mode="serial", failure_policy="continue_on_error"
            ).model_dump(),
            "items": [
                BatchItemTemplate(
                    id="tpl_ai",
                    task_type="news_produce",
                    label="AI 快讯 · 今日出片并发布 B 站",
                    channel="ai",
                    day_mode="today",
                    targets=["bilibili"],
                    publish_targets=["bilibili"],
                ).model_dump(),
                BatchItemTemplate(
                    id="tpl_hardtech",
                    task_type="news_produce",
                    label="硬核科技 · 今日出片并发布 B 站",
                    channel="hardtech",
                    day_mode="today",
                    targets=["bilibili"],
                    publish_targets=["bilibili"],
                ).model_dump(),
                BatchItemTemplate(
                    id="tpl_dev",
                    task_type="news_produce",
                    label="开发者 · 今日出片并发布 B 站",
                    channel="dev",
                    day_mode="today",
                    targets=["bilibili"],
                    publish_targets=["bilibili"],
                ).model_dump(),
            ],
        },
        {
            "id": "tpl_daily_prepare_only",
            "name": "早间多频道统一备稿（先审后发）",
            "description": "串行抓取并撰写 AI、硬核科技、开发者与汽车频道今日中文口播稿，供人工审阅后再出片。",
            "pinned": False,
            "publish_policy": PublishPolicy().model_dump(),
            "runtime_policy": RuntimePolicy().model_dump(),
            "items": [
                BatchItemTemplate(
                    id="tpl_prep_ai",
                    task_type="news_prepare",
                    label="AI 快讯 · 备稿",
                    channel="ai",
                    day_mode="today",
                    lang="zh",
                    targets=["bilibili"],
                    publish_targets=[],
                ).model_dump(),
                BatchItemTemplate(
                    id="tpl_prep_hardtech",
                    task_type="news_prepare",
                    label="硬核科技 · 备稿",
                    channel="hardtech",
                    day_mode="today",
                    lang="zh",
                    targets=["bilibili"],
                    publish_targets=[],
                ).model_dump(),
                BatchItemTemplate(
                    id="tpl_prep_dev",
                    task_type="news_prepare",
                    label="开发者 · 备稿",
                    channel="dev",
                    day_mode="today",
                    lang="zh",
                    targets=["bilibili"],
                    publish_targets=[],
                ).model_dump(),
                BatchItemTemplate(
                    id="tpl_prep_auto",
                    task_type="news_prepare",
                    label="汽车 · 备稿",
                    channel="auto",
                    day_mode="today",
                    lang="zh",
                    targets=["bilibili"],
                    publish_targets=[],
                ).model_dump(),
            ],
        },
        {
            "id": "tpl_weekly_leaderboard_bili",
            "name": "每周大模型榜单特辑 · 抓榜出片发 B 站",
            "description": "自动抓取 6 源 10 榜周度快照，生成暗黑赛博数据动画并直接投稿至 B 站。",
            "pinned": False,
            "publish_policy": PublishPolicy(
                bilibili=BilibiliBatchPolicy(publish_mode="public", cooldown_sec=20)
            ).model_dump(),
            "runtime_policy": RuntimePolicy().model_dump(),
            "items": [
                BatchItemTemplate(
                    id="tpl_lb_prod",
                    task_type="leaderboard_produce",
                    label="大模型周榜 · 抓榜制片并发布 B 站",
                    channel="leaderboards",
                    day_mode="today",
                    fetch_first=True,
                    targets=["bilibili"],
                    publish_targets=["bilibili"],
                ).model_dump(),
            ],
        },
        {
            "id": "tpl_mixed_news_and_explainer",
            "name": "资讯 + 科普混合日更包（B 站直发）",
            "description": "先完成 AI 快讯今日成片并发布 B 站，再根据预设提示词生成一期深度科普动画并自动投稿 B 站。",
            "pinned": False,
            "publish_policy": PublishPolicy(
                bilibili=BilibiliBatchPolicy(publish_mode="public", cooldown_sec=25)
            ).model_dump(),
            "runtime_policy": RuntimePolicy().model_dump(),
            "items": [
                BatchItemTemplate(
                    id="tpl_mix_news",
                    task_type="news_produce",
                    label="AI 快讯 · 今日出片发 B 站",
                    channel="ai",
                    day_mode="today",
                    targets=["bilibili"],
                    publish_targets=["bilibili"],
                ).model_dump(),
                BatchItemTemplate(
                    id="tpl_mix_exp",
                    task_type="explainer_generate",
                    label="科普动画 · 自动策划渲染发 B 站",
                    prompt="为什么大模型的上下文窗口越长，推理延迟和显存占用会飙升？讲透 KV Cache 的核心机制",
                    series_id="ai-blackbox",
                    target_duration_sec=180,
                    auto_source_media=True,
                    auto_build=True,
                    publish_targets=["bilibili"],
                ).model_dump(),
            ],
        },
        {
            "id": "tpl_bili_growth_explainers",
            "name": "B 站破圈双连 · 反直觉科普 + 开源平替",
            "description": "面向泛科技大众受众的高点击组合：先出一期反直觉破案科普，再出一期开源平替省钱神器拆解。",
            "pinned": False,
            "publish_policy": PublishPolicy(
                bilibili=BilibiliBatchPolicy(publish_mode="only_self", cooldown_sec=25)
            ).model_dump(),
            "runtime_policy": RuntimePolicy().model_dump(),
            "items": [
                BatchItemTemplate(
                    id="tpl_growth_ci",
                    task_type="explainer_generate",
                    label="反直觉科普 · 为什么 AI 越聊越傻",
                    prompt="为什么 AI 越聊越傻？从日常长对话翻车现象切入，拆解上下文腐烂与注意力稀释，最后给出 3 条实用避坑直觉",
                    series_id="counterintuitive-lab",
                    target_duration_sec=180,
                    auto_source_media=True,
                    auto_build=False,
                    publish_targets=[],
                ).model_dump(),
                BatchItemTemplate(
                    id="tpl_growth_oss",
                    task_type="explainer_generate",
                    label="开源平替 · 告别收费 PDF 与传文件会员",
                    prompt="告别高价 PDF 会员与局域网传文件限速！盘点 3 款真正免费无广告的 GitHub 开源平替神器与抄作业对比",
                    series_id="oss-alternatives",
                    target_duration_sec=180,
                    auto_source_media=True,
                    auto_build=False,
                    publish_targets=[],
                ).model_dump(),
            ],
        },
    ]
