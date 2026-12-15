"""Pydantic schemas for Audio-First explainer scripts and synchronized timelines."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

REGISTERED_COMPONENTS: dict[str, dict[str, Any]] = {
    "ChatBugScene": {
        "label": "对比翻车现场",
        "description": "左代码卡片 + 右对话气泡双栏布局，适合开篇展现 AI 能力或工作流对比。",
        "default_cues": ["code_done", "bug_r", "show_num", "bug_num"],
        "default_props": {
            "codeTitle": "quicksort.py",
            "codeLines": [
                "def solve(items):",
                "    return sorted(items)",
            ],
            "codeBadge": "3.1s · 全部通过",
            "codeFooterLeft": "run solve.py",
            "codeFooterRight": "✓ ready",
            "chatTitle": "LLM 对话现场",
            "chatBadge": "现场对比",
            "q1Prompt": "输入一个看似简单的问题",
            "q1AnswerPrefix": "模型回答",
            "q1AnswerWrong": "核心结论",
            "q1Tag": "",
            "q2Prompt": "再问一个边界问题",
            "q2Answer": "对比答案",
            "q2Tag": "",
            "q2Strike": False,
        },
    },
    "TitleRevealScene": {
        "label": "标题揭秘 + 字母高亮",
        "description": "先拆解词汇/字母高亮，再切出全屏手记封面大标题。",
        "default_cues": ["highlight_letters", "never_seen", "open_cover"],
        "default_props": {
            "word": "strawberry",
            "targetLetter": "r",
            "tokens": ["str", "aw", "berry"],
            "tokenIds": [496, 675, 15717],
            "marginNote": "核心机制提示",
            "coverEyebrow": "AI 黑盒手记",
            "coverTitle": "本集核心问题？",
            "coverHighlight": "核心",
            "coverSubtitle": "直觉与底层原理的对照",
        },
    },
    "TokenSplitScene": {
        "label": "切块编码透视",
        "description": "展示文本如何被切成积木块与整数 ID，并对比数字切块错觉。",
        "default_cues": [
            "slice_word",
            "show_chunks",
            "flip_ids",
            "enter_nn",
            "show_decimal",
            "compare_eleven",
            "stamp_tokenizer",
        ],
        "default_props": {
            "word": "strawberry",
            "encoding": "cl100k_base",
            "tokens": ["str", "aw", "berry"],
            "tokenIds": [496, 675, 15717],
            "leftDecimal": {"text": "9.11", "parts": ["9", ".", "11"]},
            "rightDecimal": {"text": "9.9", "parts": ["9", ".", "9"]},
            "decimalNote": "切块差异示例",
            "stampText": "TOKENIZER · 分词器",
        },
    },
    "AlgoStepBoardScene": {
        "label": "算法分步流程图",
        "description": "按语音节拍依次激活 2-5 个处理步骤，带输入/输出状态卡与底部原理批注。",
        "default_cues": ["step_1", "step_2", "step_3"],
        "default_props": {
            "badge": "PIPELINE · 推导流程",
            "inputSample": "原始输入",
            "outputSample": "结构化输出",
            "note": "每一步按语音关键词高亮聚焦。",
            "steps": [
                {"cue": "step_1", "tag": "STEP 01", "title": "步骤一：输入预处理", "detail": "清洗与切分原始文本"},
                {"cue": "step_2", "tag": "STEP 02", "title": "步骤二：查表与映射", "detail": "将离散符号转换为索引"},
                {"cue": "step_3", "tag": "STEP 03", "title": "步骤三：神经网络输出", "detail": "基于向量预测下一分布"},
            ],
        },
    },
    "BarDistributionScene": {
        "label": "概率柱状分布图",
        "description": "对比候选 Token 概率、频率或消融实验指标柱状图，支持峰值荧光标注。",
        "default_cues": ["dist_show", "dist_peak"],
        "default_props": {
            "badge": "DISTRIBUTION · 权重分布",
            "prompt": "模型在当前上下文最可能输出哪个候选？",
            "callout": "头部候选集中了绝大多数概率质量",
            "formula": "P(y | x) = softmax(logits / T)",
            "bars": [
                {"label": "候选 A", "value": 64, "tag": "TOP-1", "tone": "blue", "highlight": True},
                {"label": "候选 B", "value": 23, "tag": "次优", "tone": "green"},
                {"label": "候选 C", "value": 9, "tag": "长尾", "tone": "amber"},
                {"label": "其他", "value": 4, "tag": "噪声", "tone": "ink"},
            ],
        },
    },
    "TakeawaySheetScene": {
        "label": "片尾工程师总结卡",
        "description": "2-4 张工程结论卡片逐张点亮，用于收束全集重点与核心金句（独立完结，不要写下集预告）。",
        "default_cues": ["takeaway_1", "takeaway_2", "takeaway_outro"],
        "default_props": {
            "headline": "带走这三条工程直觉",
            "stampText": "FIELD NOTES · 完",
            "footerNote": "理解底层机制，才能真正用好工具。",
            "cards": [
                {"cue": "takeaway_1", "badge": "01", "title": "看到问题现象", "body": "先观察输入表示是否已经丢失了底层结构。", "highlight": True},
                {"cue": "takeaway_2", "badge": "02", "title": "定位真实瓶颈", "body": "区分到底是算法推理失败，还是编码表切分偏差。"},
                {"cue": "takeaway_outro", "badge": "03", "title": "建立工程应对", "body": "遇到计数与精度敏感任务时，显式拆解或调用外部工具。"},
            ],
        },
    },
    "RepoHeroScene": {
        "label": "开源项目名片亮相",
        "description": "展示 GitHub 仓库 owner/repo、Star/Fork 数据、一句话定位与核心亮点标签。",
        "default_cues": ["show_repo", "count_stars", "show_tags", "stamp_verdict"],
        "default_props": {
            "fullName": "owner/repo",
            "tagline": "一句话讲清楚这个项目解决什么核心问题",
            "language": "Python",
            "languageRatio": "82%",
            "license": "MIT",
            "stars": 12400,
            "forks": 980,
            "latestRelease": "v1.0.0",
            "highlights": ["本地优先", "零配置上手", "高吞吐架构"],
            "hookBadge": "GITHUB 开源拆解",
            "verdictStamp": "3 分钟看懂",
        },
    },
    "MediaShowcaseScene": {
        "label": "真机界面与截图展示",
        "description": "浏览器外框展示真实网页截图、平滑滚动录屏视频或开源高清图库素材，支持焦点缩放、全屏/分栏排版与来源标注。",
        "default_cues": ["show_media", "focus_detail", "callout_note"],
        "default_props": {
            "badge": "LIVE CAPTURE · 真实界面",
            "imageFile": "",
            "videoFile": "",
            "browserUrl": "https://github.com/owner/repo",
            "caption": "仓库真实运行效果与界面总览",
            "sourceLabel": "",
            "layout": "split",
            "kenBurns": True,
            "trimStartSec": 0,
            "trimEndSec": 0,
            "videoDurationSec": 0,
            "calloutTitle": "核心交互亮点",
            "calloutBody": "开箱即用的本地界面与清晰数据流，显著降低首次使用门槛。",
            "focusRegion": {"x": 50, "y": 42, "scale": 1.16},
            "fallbackBullets": [
                "模块化仓库结构，核心逻辑与配置完全解耦",
                "提供开箱即用的 CLI 与可视化工作台入口",
                "内建完整测试与持续集成工作流",
            ],
        },
    },
    "TerminalDemoScene": {
        "label": "终端实操与快速上手",
        "description": "暗黑终端逐条敲入安装与运行命令，并配合右侧手记要点卡片演示真实输出结果。",
        "default_cues": ["cmd_1", "cmd_2", "cmd_3", "demo_done"],
        "default_props": {
            "badge": "QUICK START · 30 秒上手",
            "shellTitle": "zsh · ~/workspace",
            "commands": [
                {
                    "cue": "cmd_1",
                    "prompt": "$",
                    "cmd": "git clone https://github.com/owner/repo.git",
                    "output": ["Cloning into 'repo'... done."],
                    "note": "拉取项目源码到本地工作区",
                },
                {
                    "cue": "cmd_2",
                    "prompt": "$",
                    "cmd": "cd repo && uv sync",
                    "output": ["Resolved dependencies in 1.4s"],
                    "note": "一键安装隔离依赖环境",
                },
                {
                    "cue": "cmd_3",
                    "prompt": "$",
                    "cmd": "./run --demo",
                    "output": ["✓ Ready at http://127.0.0.1:8000"],
                    "note": "启动本地演示验证效果",
                },
            ],
            "sideTitle": "极速上手三步曲",
            "sidePoints": [
                "依赖全部隔离在本地目录，不污染系统环境",
                "支持离线或轻量配置直接跑通基础演示",
            ],
            "stampText": "30s RUNNABLE",
        },
    },
    "CompareMatrixScene": {
        "label": "竞品对比与真实局限",
        "description": "两列横向对比矩阵与诚实的工程局限提示框，帮助观众判断项目适用边界。",
        "default_cues": ["row_1", "row_2", "row_3", "caveat_show"],
        "default_props": {
            "badge": "COMPARE · 选型对比",
            "leftLabel": "本项目方案",
            "rightLabel": "传统方案",
            "rows": [
                {
                    "cue": "row_1",
                    "dimension": "部署复杂度",
                    "left": "单命令本地启动",
                    "right": "多服务手工拼接",
                    "winner": "left",
                },
                {
                    "cue": "row_2",
                    "dimension": "可定制性",
                    "left": "源码透明可二次开发",
                    "right": "黑盒托管受限多",
                    "winner": "left",
                },
                {
                    "cue": "row_3",
                    "dimension": "生态成熟度",
                    "left": "社区快速迭代中",
                    "right": "长期存量插件丰富",
                    "winner": "right",
                },
            ],
            "caveatTitle": "真实局限与注意事项",
            "caveatPoints": [
                "高速迭代期配置项可能随版本调整，升级前建议核对更新日志",
                "复杂生产场景仍需结合自身鉴权与监控体系做二次集成",
            ],
        },
    },
}


def validate_scene_props(component: str, props: dict[str, Any]) -> list[str]:
    """Validate visual component registration and per-component props structure."""
    errors: list[str] = []
    if component not in REGISTERED_COMPONENTS:
        errors.append(
            f"未知视觉组件 '{component}'，已注册组件：{', '.join(REGISTERED_COMPONENTS)}"
        )
        return errors
    if not isinstance(props, dict):
        return [f"组件 '{component}' 的 props 必须是 JSON 对象。"]

    if component == "ChatBugScene":
        code_lines = props.get("codeLines")
        if code_lines is not None and (
            not isinstance(code_lines, list)
            or not all(isinstance(line, str) for line in code_lines)
        ):
            errors.append("ChatBugScene.props.codeLines 必须是字符串数组。")
    elif component in ("TitleRevealScene", "TokenSplitScene"):
        tokens = props.get("tokens")
        token_ids = props.get("tokenIds")
        if tokens is not None and (
            not isinstance(tokens, list) or not all(isinstance(t, str) for t in tokens)
        ):
            errors.append(f"{component}.props.tokens 必须是字符串数组。")
        if token_ids is not None and (
            not isinstance(token_ids, list)
            or not all(isinstance(i, (int, float)) for i in token_ids)
        ):
            errors.append(f"{component}.props.tokenIds 必须是数字数组。")
        if (
            isinstance(tokens, list)
            and isinstance(token_ids, list)
            and len(tokens) != len(token_ids)
        ):
            errors.append(
                f"{component}.props.tokens ({len(tokens)}) 与 tokenIds ({len(token_ids)}) 长度不一致。"
            )
        if component == "TokenSplitScene":
            for side in ("leftDecimal", "rightDecimal"):
                dec = props.get(side)
                if dec is not None and (
                    not isinstance(dec, dict)
                    or not isinstance(dec.get("text"), str)
                    or not isinstance(dec.get("parts"), list)
                ):
                    errors.append(
                        f"TokenSplitScene.props.{side} 必须包含 text 字符串与 parts 数组。"
                    )
    elif component == "AlgoStepBoardScene":
        steps = props.get("steps")
        if not isinstance(steps, list) or not steps:
            errors.append("AlgoStepBoardScene.props.steps 必须是非空对象数组。")
        else:
            for idx, step in enumerate(steps):
                if not isinstance(step, dict) or not str(step.get("title") or "").strip():
                    errors.append(
                        f"AlgoStepBoardScene.props.steps[{idx}] 缺少非空 title 字段。"
                    )
    elif component == "BarDistributionScene":
        bars = props.get("bars")
        if not isinstance(bars, list) or not bars:
            errors.append("BarDistributionScene.props.bars 必须是非空对象数组。")
        else:
            for idx, bar in enumerate(bars):
                if not isinstance(bar, dict) or not str(bar.get("label") or "").strip():
                    errors.append(
                        f"BarDistributionScene.props.bars[{idx}] 缺少非空 label 字段。"
                    )
                    continue
                val = bar.get("value", bar.get("pct"))
                if not isinstance(val, (int, float)) or isinstance(val, bool):
                    errors.append(
                        f"BarDistributionScene.props.bars[{idx}] 需要数值型的 value 或 pct。"
                    )
    elif component == "TakeawaySheetScene":
        cards = props.get("cards")
        if not isinstance(cards, list) or not cards:
            errors.append("TakeawaySheetScene.props.cards 必须是非空对象数组。")
        else:
            for idx, card in enumerate(cards):
                if not isinstance(card, dict) or not str(card.get("title") or "").strip():
                    errors.append(
                        f"TakeawaySheetScene.props.cards[{idx}] 缺少非空 title 字段。"
                    )
    elif component == "RepoHeroScene":
        full_name = props.get("fullName")
        if full_name is not None and (not isinstance(full_name, str) or not full_name.strip()):
            errors.append("RepoHeroScene.props.fullName 必须是非空字符串。")
        for num_key in ("stars", "forks"):
            val = props.get(num_key)
            if val is not None and (not isinstance(val, (int, float)) or isinstance(val, bool)):
                errors.append(f"RepoHeroScene.props.{num_key} 必须是数字。")
        highlights = props.get("highlights")
        if highlights is not None and (
            not isinstance(highlights, list) or not all(isinstance(h, str) for h in highlights)
        ):
            errors.append("RepoHeroScene.props.highlights 必须是字符串数组。")
    elif component == "MediaShowcaseScene":
        for media_key in ("imageFile", "videoFile"):
            media_val = props.get(media_key)
            if media_val is not None:
                if not isinstance(media_val, str):
                    errors.append(f"MediaShowcaseScene.props.{media_key} 必须是字符串。")
                else:
                    norm_path = media_val.strip().replace("\\", "/")
                    if norm_path.startswith("/") or ".." in Path(norm_path).parts:
                        errors.append(
                            f"MediaShowcaseScene.props.{media_key} 不能包含越界或绝对路径。"
                        )
        layout = props.get("layout")
        if layout is not None and layout not in ("split", "full"):
            errors.append("MediaShowcaseScene.props.layout 必须是 'split' 或 'full'。")
        for num_key in ("trimStartSec", "trimEndSec", "videoDurationSec"):
            num_val = props.get(num_key)
            if num_val is not None:
                if (
                    not isinstance(num_val, (int, float))
                    or isinstance(num_val, bool)
                    or num_val < 0
                ):
                    errors.append(f"MediaShowcaseScene.props.{num_key} 必须是非负数字。")
        bullets = props.get("fallbackBullets")
        if bullets is not None and (
            not isinstance(bullets, list) or not all(isinstance(b, str) for b in bullets)
        ):
            errors.append("MediaShowcaseScene.props.fallbackBullets 必须是字符串数组。")
        focus_region = props.get("focusRegion")
        if focus_region is not None and not isinstance(focus_region, dict):
            errors.append("MediaShowcaseScene.props.focusRegion 必须是对象。")
    elif component == "TerminalDemoScene":
        commands = props.get("commands")
        if not isinstance(commands, list) or not commands:
            errors.append("TerminalDemoScene.props.commands 必须是非空对象数组。")
        else:
            for idx, item in enumerate(commands):
                if not isinstance(item, dict) or not str(item.get("cmd") or "").strip():
                    errors.append(
                        f"TerminalDemoScene.props.commands[{idx}] 缺少非空 cmd 字段。"
                    )
    elif component == "CompareMatrixScene":
        rows = props.get("rows")
        if not isinstance(rows, list) or not rows:
            errors.append("CompareMatrixScene.props.rows 必须是非空对象数组。")
        else:
            for idx, row in enumerate(rows):
                if not isinstance(row, dict) or not str(row.get("dimension") or "").strip():
                    errors.append(
                        f"CompareMatrixScene.props.rows[{idx}] 缺少非空 dimension 字段。"
                    )
    return errors


class CueSpec(BaseModel):
    """A visual/audio cue triggered when a keyword or phrase is spoken."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str = Field(min_length=1)
    match: str = Field(min_length=1)
    sfx: str | None = None


class LineSpec(BaseModel):
    """Single narrated sentence with optional spoken pronunciation override and cues."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str = Field(min_length=1)
    text: str = Field(min_length=1)
    spoken: str | None = None
    direction: str = ""
    hold: float = Field(default=0.20, ge=0.0, le=5.0)
    sfx_at_start: str | None = None
    cues: list[CueSpec] = Field(default_factory=list)


class SceneSpec(BaseModel):
    """One visual scene driven sequentially by its narration lines."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str = Field(min_length=1)
    component: str = Field(min_length=1)
    chapter: str = Field(min_length=1)
    title: str = ""
    subtitle: str = ""
    props: dict[str, Any] = Field(default_factory=dict)
    lines: list[LineSpec] = Field(default_factory=list)
    transition_sfx: str | None = None
    lead_in: float = Field(default=0.12, ge=0.0, le=3.0)
    tail_out: float = Field(default=0.28, ge=0.0, le=5.0)

    @model_validator(mode="after")
    def _validate_lines(self) -> SceneSpec:
        if not self.lines:
            raise ValueError(f"Scene '{self.id}' must contain at least one line.")
        line_ids = [line.id for line in self.lines]
        if len(set(line_ids)) != len(line_ids):
            raise ValueError(f"Scene '{self.id}' contains duplicate line IDs.")
        cue_ids = [cue.id for line in self.lines for cue in line.cues]
        if len(set(cue_ids)) != len(cue_ids):
            raise ValueError(f"Scene '{self.id}' contains duplicate cue IDs.")
        return self


class SourceRepoMeta(BaseModel):
    """Verified GitHub repository metadata attached to GitHub explainer episodes."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    url: str = Field(min_length=1)
    full_name: str = Field(min_length=1)
    description: str = ""
    stars: int = Field(default=0, ge=0)
    forks: int = Field(default=0, ge=0)
    language: str = ""
    license: str = ""
    homepage: str = ""
    latest_release: str = ""
    topics: list[str] = Field(default_factory=list)
    captured_at: str = ""


class ExplainerScript(BaseModel):
    """Root episode specification for the warm-white editorial explainer pipeline."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    episode_id: str = Field(min_length=1)
    series_title: str = Field(default="AI 黑盒手记", min_length=1)
    episode_number: str = Field(default="01", min_length=1)
    title: str = Field(min_length=1)
    cover_headline: str = ""
    cover_highlight: str = ""
    cover_badge: str = ""
    fps: int = Field(default=30, ge=15, le=60)
    width: int = Field(default=1920, ge=640, le=3840)
    height: int = Field(default=1080, ge=480, le=2160)
    tts_provider: Literal["volc", "mlx"] = "volc"
    default_speaker: str = Field(default="zh_female_tianmeixiaoyuan_uranus_bigtts", min_length=1)
    speech_rate: int = Field(default=12, ge=-50, le=100)
    tts_context: str = ""
    bgm_enabled: bool = True
    bgm_gain: float = Field(default=0.22, ge=0.0, le=0.60)
    bgm_path: str | None = None
    pronunciation_map: dict[str, str] = Field(default_factory=dict)
    source_repo: SourceRepoMeta | None = None
    scenes: list[SceneSpec] = Field(min_length=1)

    @model_validator(mode="after")
    def _validate_scenes(self) -> ExplainerScript:
        scene_ids = [scene.id for scene in self.scenes]
        if len(set(scene_ids)) != len(scene_ids):
            raise ValueError("ExplainerScript contains duplicate scene IDs.")
        return self


def load_script(path: Path | str) -> ExplainerScript:
    """Load and validate an explainer script JSON file."""
    src = Path(path)
    return ExplainerScript.model_validate_json(src.read_text(encoding="utf-8"))
