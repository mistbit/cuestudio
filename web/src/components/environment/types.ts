import type { EnvTabId, RuntimeSettings } from "../../lib/types";

export interface RuntimeDraft {
  llm_provider: "openai" | "anthropic" | "gemini";
  llm_base_url: string;
  llm_api_key: string;
  clear_llm_api_key: boolean;
  llm_model: string;
  llm_reasoning_effort: "off" | "low" | "medium" | "high";
  llm_max_tokens: number;

  hf_endpoint: string;
  hf_home: string;
  zh_tts_model: string;
  zh_tts_revision: string;
  en_tts_model: string;
  en_tts_revision: string;
  aligner_model: string;
  zh_ref_audio: string;
  zh_ref_text: string;

  tts_provider: "mlx" | "volc" | "openai" | "edge" | "http";
  tts_base_url: string;
  tts_api_key: string;
  clear_tts_api_key: boolean;
  tts_model: string;
  tts_zh_voice: string;
  tts_en_voice: string;
  tts_edge_zh_voice: string;
  tts_edge_en_voice: string;
  volc_tts_api_key: string;
  clear_volc_tts_api_key: boolean;
  volc_tts_resource_id: string;
  volc_tts_endpoint: string;
  tts_volc_zh_voice: string;
  tts_volc_en_voice: string;
  tts_volc_speech_rate: number;
  tts_volc_context: string;

  output_dir: string;
  cache_dir: string;
  sources_config: string;
  channels_config: string;
  ffmpeg_bin: string;
  ffprobe_bin: string;
  biliup_bin: string;
  biliup_cookies: string;
  ui_host: string;
  ui_port: number;
  allowed_hosts: string;

  youtube_client_id: string;
  youtube_client_secret: string;
  clear_youtube_client_secret: boolean;
  youtube_redirect_uri: string;

  video_encoder: "auto" | "videotoolbox" | "libx264";
  vt_quality: number;
  capture_skip_hosts: string;
  capture_timeout_ms: number;
  worker_idle_seconds: number;
  task_timeout_seconds: number;

  http_proxy: string;
  https_proxy: string;
  no_proxy: string;
  x_provider: "auto" | "official" | "twitterapi-io";
  x_bearer_token: string;
  clear_x_bearer_token: boolean;
  twitterapi_io_key: string;
  clear_twitterapi_io_key: boolean;
  x_accounts: string;
  github_token: string;
  clear_github_token: boolean;
  openrouter_api_key: string;
  clear_openrouter_api_key: boolean;
  artificial_analysis_api_key: string;
  clear_artificial_analysis_api_key: boolean;
  pexels_api_key: string;
  clear_pexels_api_key: boolean;
  pixabay_api_key: string;
  clear_pixabay_api_key: boolean;
}

export type RuntimeKey = keyof RuntimeDraft;

export const SECRET_KEYS = [
  "llm_api_key",
  "tts_api_key",
  "volc_tts_api_key",
  "youtube_client_secret",
  "x_bearer_token",
  "twitterapi_io_key",
  "github_token",
  "openrouter_api_key",
  "artificial_analysis_api_key",
  "pexels_api_key",
  "pixabay_api_key",
] as const satisfies readonly RuntimeKey[];

export const CLEAR_SECRET_KEYS = [
  "clear_llm_api_key",
  "clear_tts_api_key",
  "clear_volc_tts_api_key",
  "clear_youtube_client_secret",
  "clear_x_bearer_token",
  "clear_twitterapi_io_key",
  "clear_github_token",
  "clear_openrouter_api_key",
  "clear_artificial_analysis_api_key",
  "clear_pexels_api_key",
  "clear_pixabay_api_key",
] as const satisfies readonly RuntimeKey[];

export const RESTART_REQUIRED_KEYS = new Set<RuntimeKey>([
  "output_dir",
  "cache_dir",
  "ui_host",
  "ui_port",
  "allowed_hosts",
]);

export const SECTION_RUNTIME_KEYS: Partial<Record<EnvTabId, readonly RuntimeKey[]>> = {
  llm: [
    "llm_provider",
    "llm_base_url",
    "llm_api_key",
    "clear_llm_api_key",
    "llm_model",
    "llm_reasoning_effort",
    "llm_max_tokens",
  ],
  tts: [
    "tts_provider",
    "tts_base_url",
    "tts_api_key",
    "clear_tts_api_key",
    "tts_model",
    "tts_zh_voice",
    "tts_en_voice",
    "tts_edge_zh_voice",
    "tts_edge_en_voice",
    "volc_tts_api_key",
    "clear_volc_tts_api_key",
    "volc_tts_resource_id",
    "volc_tts_endpoint",
    "tts_volc_zh_voice",
    "tts_volc_en_voice",
    "tts_volc_speech_rate",
    "tts_volc_context",
    "hf_endpoint",
    "hf_home",
    "zh_tts_model",
    "zh_tts_revision",
    "en_tts_model",
    "en_tts_revision",
    "aligner_model",
    "zh_ref_audio",
    "zh_ref_text",
  ],
  integrations: [
    "x_provider",
    "x_bearer_token",
    "clear_x_bearer_token",
    "twitterapi_io_key",
    "clear_twitterapi_io_key",
    "x_accounts",
    "github_token",
    "clear_github_token",
    "openrouter_api_key",
    "clear_openrouter_api_key",
    "artificial_analysis_api_key",
    "clear_artificial_analysis_api_key",
    "pexels_api_key",
    "clear_pexels_api_key",
    "pixabay_api_key",
    "clear_pixabay_api_key",
  ],
  accounts: [
    "youtube_client_id",
    "youtube_client_secret",
    "clear_youtube_client_secret",
    "youtube_redirect_uri",
  ],
  storage: ["output_dir", "cache_dir"],
  advanced: [
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "video_encoder",
    "vt_quality",
    "capture_skip_hosts",
    "capture_timeout_ms",
    "worker_idle_seconds",
    "task_timeout_seconds",
    "ffmpeg_bin",
    "ffprobe_bin",
    "biliup_bin",
    "biliup_cookies",
    "sources_config",
    "channels_config",
    "ui_host",
    "ui_port",
    "allowed_hosts",
  ],
};

export const FIELD_LABELS: Record<RuntimeKey, string> = {
  llm_provider: "LLM 接口协议",
  llm_base_url: "LLM 网关地址",
  llm_api_key: "LLM API Key",
  clear_llm_api_key: "清除 LLM API Key",
  llm_model: "写稿模型名称",
  llm_reasoning_effort: "推理深度",
  llm_max_tokens: "输出上限",

  hf_endpoint: "HuggingFace 镜像",
  hf_home: "HF 缓存目录",
  zh_tts_model: "中文 TTS 模型",
  zh_tts_revision: "中文 TTS Revision",
  en_tts_model: "英文 TTS 模型",
  en_tts_revision: "英文 TTS Revision",
  aligner_model: "字幕对齐模型",
  zh_ref_audio: "克隆参考音频",
  zh_ref_text: "参考台词文本",

  tts_provider: "TTS 配音后端",
  tts_base_url: "TTS 接口地址",
  tts_api_key: "TTS API Key",
  clear_tts_api_key: "清除 TTS Key",
  tts_model: "TTS 模型",
  tts_zh_voice: "TTS 中文音色",
  tts_en_voice: "TTS 英文音色",
  tts_edge_zh_voice: "Edge 中文发音人",
  tts_edge_en_voice: "Edge 英文发音人",
  volc_tts_api_key: "豆包语音 API Key",
  clear_volc_tts_api_key: "清除豆包 API Key",
  volc_tts_resource_id: "豆包 Resource ID",
  volc_tts_endpoint: "豆包接口地址",
  tts_volc_zh_voice: "豆包中文音色",
  tts_volc_en_voice: "豆包英文音色",
  tts_volc_speech_rate: "豆包语速",
  tts_volc_context: "豆包语气指令",

  output_dir: "输出根目录",
  cache_dir: "缓存目录",
  sources_config: "信源配置路径",
  channels_config: "自定义频道配置路径",
  ffmpeg_bin: "FFmpeg 路径",
  ffprobe_bin: "FFprobe 路径",
  biliup_bin: "biliup 路径",
  biliup_cookies: "B 站 Cookies 路径",
  ui_host: "Web 监听地址",
  ui_port: "Web 监听端口",
  allowed_hosts: "允许访问域名",

  youtube_client_id: "YouTube Client ID",
  youtube_client_secret: "YouTube Client Secret",
  clear_youtube_client_secret: "清除 YouTube Secret",
  youtube_redirect_uri: "YouTube OAuth 回调地址",

  video_encoder: "视频编码器",
  vt_quality: "VideoToolbox 画质",
  capture_skip_hosts: "截图跳过域名",
  capture_timeout_ms: "截图超时",
  worker_idle_seconds: "Worker 空闲保活",
  task_timeout_seconds: "单任务超时",

  http_proxy: "HTTP 代理",
  https_proxy: "HTTPS 代理",
  no_proxy: "免代理列表",
  x_provider: "X 数据源模式",
  x_bearer_token: "X Bearer Token",
  clear_x_bearer_token: "清除 X Token",
  twitterapi_io_key: "twitterapi.io Key",
  clear_twitterapi_io_key: "清除 twitterapi.io Key",
  x_accounts: "X 跟踪账号",
  github_token: "GitHub Token",
  clear_github_token: "清除 GitHub Token",
  openrouter_api_key: "OpenRouter Key",
  clear_openrouter_api_key: "清除 OpenRouter Key",
  artificial_analysis_api_key: "Artificial Analysis Key",
  clear_artificial_analysis_api_key: "清除 AA Key",
  pexels_api_key: "Pexels API Key",
  clear_pexels_api_key: "清除 Pexels Key",
  pixabay_api_key: "Pixabay API Key",
  clear_pixabay_api_key: "清除 Pixabay Key",
};

export interface SettingsSearchItem {
  id: string;
  section: EnvTabId;
  sectionLabel: string;
  title: string;
  description: string;
  keywords: string;
}

export const SETTINGS_SEARCH_INDEX: SettingsSearchItem[] = [
  {
    id: "health",
    section: "overview",
    sectionLabel: "环境与健康",
    title: "运行依赖与环境健康检查",
    description: "查看大模型、配音、浏览器截图、FFmpeg、Remotion 及账号就绪状态",
    keywords: "health overview check ffmpeg chrome playwright remotion 就绪 依赖 体检",
  },
  {
    id: "llm-gateway",
    section: "llm",
    sectionLabel: "写稿大模型",
    title: "LLM 网关、API Key 与模型选择",
    description: "配置 OpenAI / Anthropic / Gemini / Ollama 网关预设并测试连通性",
    keywords: "llm openai anthropic claude gemini deepseek ollama api key base_url model 写稿 模型 密钥",
  },
  {
    id: "llm-advanced",
    section: "llm",
    sectionLabel: "写稿大模型",
    title: "推理深度与单次输出 Token 上限",
    description: "调整 LLM_REASONING_EFFORT 与 LLM_MAX_TOKENS 进阶生成参数",
    keywords: "reasoning effort max_tokens token 推理 深度 上限",
  },
  {
    id: "tts-backend",
    section: "tts",
    sectionLabel: "语音合成与音色",
    title: "配音合成引擎切换 (MLX / 豆包 / OpenAI / Edge)",
    description: "选择资讯简报默认语音后端，支持本地 MLX 或云端 TTS",
    keywords: "tts voice provider mlx volc openai edge http 配音 语音 引擎 后端",
  },
  {
    id: "tts-volc",
    section: "tts",
    sectionLabel: "语音合成与音色",
    title: "火山引擎豆包语音 (Seed-TTS V3)",
    description: "配置 VOLC_TTS_API_KEY、Resource ID、默认音色、语速与语气指令",
    keywords: "volc doubao seed-tts 火山 豆包 音色 语速 语气 api key",
  },
  {
    id: "tts-models",
    section: "tts",
    sectionLabel: "语音合成与音色",
    title: "本地 MLX 语音与字幕对齐模型下载",
    description: "管理 Apple Silicon 本地 Qwen3-TTS、英文主播与 Forced Aligner 权重",
    keywords: "mlx huggingface hf-mirror model download aligner qwen 下载 本地模型 权重 缓存 镜像",
  },
  {
    id: "tts-clone",
    section: "tts",
    sectionLabel: "语音合成与音色",
    title: "中文克隆音色参考音频 (Voice Clone)",
    description: "上传或试听 1-60 秒人声样本及对应参考台词文本",
    keywords: "voice clone ref audio wav serena 参考音频 克隆 音色 主播 台词",
  },
  {
    id: "channels-rss",
    section: "sources",
    sectionLabel: "频道、栏目与信源",
    title: "资讯频道、RSS / API 订阅源与周榜抓取",
    description: "管理内置及自定义频道、启用/测试订阅源、更新大模型周榜快照",
    keywords: "rss feed channel source hex2077 leaderboard 频道 信源 订阅 周榜 栏目",
  },
  {
    id: "explainer-series",
    section: "sources",
    sectionLabel: "频道、栏目与信源",
    title: "科普动画栏目矩阵管理",
    description: "新建或编辑通用科普与 GitHub 开源拆解栏目配置",
    keywords: "explainer series github 科普 动画 栏目 矩阵",
  },
  {
    id: "x-api",
    section: "integrations",
    sectionLabel: "第三方素材与 API",
    title: "X / Twitter 前沿一手动态接入",
    description: "配置 X Bearer Token、twitterapi.io Key 与跟踪的 AI 账号 Handle",
    keywords: "twitter x bearer twitterapi handle 推特 账号 动态",
  },
  {
    id: "media-apis",
    section: "integrations",
    sectionLabel: "第三方素材与 API",
    title: "GitHub、周榜与高清免版权图库 API",
    description: "配置 GITHUB_TOKEN、OpenRouter、Artificial Analysis、Pexels 与 Pixabay 密钥",
    keywords: "github openrouter artificial analysis pexels pixabay 素材 图库 视频 配额",
  },
  {
    id: "bilibili-account",
    section: "accounts",
    sectionLabel: "发布账号",
    title: "B 站投稿账号与 biliup 工具",
    description: "一键安装 biliup、手机扫码登录、续期与退出 B 站投稿凭据",
    keywords: "bilibili biliup cookies qr login 哔哩哔哩 b站 扫码 投稿 账号",
  },
  {
    id: "youtube-account",
    section: "accounts",
    sectionLabel: "发布账号",
    title: "YouTube 上传账号与 Google OAuth",
    description: "配置 Google Client ID / Secret、回调地址并一键授权连接 YouTube",
    keywords: "youtube google oauth client_id client_secret redirect 上传 油管 账号",
  },
  {
    id: "schedule-jobs",
    section: "schedule",
    sectionLabel: "定时排班",
    title: "每日无人值守定时制片 (Launchd / Cron)",
    description: "按频道设置每日备稿或全自动出片计划，支持 macOS 一键安装",
    keywords: "schedule cron launchd launchagent daily prepare 定时 排班 自动 出片",
  },
  {
    id: "disk-cleanup",
    section: "storage",
    sectionLabel: "存储与清理",
    title: "磁盘空间分析与旧缓存清理",
    description: "按频道查看渲染成片、配音缓存与模型权重占用，一键释放空间",
    keywords: "disk storage cleanup cache renders free 磁盘 存储 空间 清理 缓存",
  },
  {
    id: "storage-dirs",
    section: "storage",
    sectionLabel: "存储与清理",
    title: "输出根目录与缓存目录覆盖",
    description: "自定义 STUDIO_OUTPUT_DIR 与 STUDIO_CACHE_DIR（需重启服务）",
    keywords: "output_dir cache_dir directory path 输出目录 缓存目录 路径 重启",
  },
  {
    id: "network-proxy",
    section: "advanced",
    sectionLabel: "网络与高级运维",
    title: "HTTP / HTTPS 网络代理设置",
    description: "配置 HTTP_PROXY、HTTPS_PROXY 与 NO_PROXY 免代理规则",
    keywords: "proxy http_proxy https_proxy no_proxy clash surge 代理 网络 梯子",
  },
  {
    id: "video-encoder",
    section: "advanced",
    sectionLabel: "网络与高级运维",
    title: "视频编码器与 VideoToolbox 硬件加速",
    description: "切换 auto / videotoolbox / libx264 并微调画质参数",
    keywords: "encoder videotoolbox libx264 quality 编码器 硬件加速 画质 渲染",
  },
  {
    id: "worker-capture",
    section: "advanced",
    sectionLabel: "网络与高级运维",
    title: "截图超时、跳过域名与 Worker 任务超时",
    description: "微调截图等待毫秒数、跳过抓取域名、Worker 空闲保活与任务超时",
    keywords: "capture timeout skip_hosts worker idle task_timeout 截图 超时 保活",
  },
  {
    id: "bins-web",
    section: "advanced",
    sectionLabel: "网络与高级运维",
    title: "外部程序路径与 Web 服务监听设置",
    description: "覆盖 FFmpeg/FFprobe/biliup 路径，配置 Web 监听 Host、端口与域名白名单",
    keywords: "ffmpeg ffprobe biliup ui_host ui_port allowed_hosts 路径 端口 监听 白名单 局域网",
  },
];

export const VALID_ENV_TABS: readonly EnvTabId[] = [
  "overview",
  "llm",
  "tts",
  "sources",
  "integrations",
  "accounts",
  "schedule",
  "storage",
  "advanced",
];

export function normalizeEnvTab(raw?: string | null): EnvTabId {
  if (!raw) return "overview";
  const key = raw.trim().toLowerCase();
  if (key === "models") return "tts";
  if (key === "system") return "accounts";
  if ((VALID_ENV_TABS as readonly string[]).includes(key)) {
    return key as EnvTabId;
  }
  return "overview";
}

export function getDirtyKeys(
  draft: RuntimeDraft | null,
  baseline: RuntimeDraft | null,
  keys?: readonly RuntimeKey[],
): RuntimeKey[] {
  if (!draft || !baseline) return [];
  const list = keys ?? (Object.keys(draft) as RuntimeKey[]);
  const changed: RuntimeKey[] = [];
  for (const key of list) {
    if (draft[key] !== baseline[key]) {
      changed.push(key);
    }
  }
  return changed;
}

export function runtimeToDraft(rt: RuntimeSettings): RuntimeDraft {
  return {
    llm_provider: rt.llm_provider || "openai",
    llm_base_url: rt.llm_base_url || rt.magpie_base_url || "https://api.openai.com/v1",
    llm_api_key: "",
    clear_llm_api_key: false,
    llm_model: rt.llm_model || rt.magpie_model || "",
    llm_reasoning_effort: rt.llm_reasoning_effort || rt.magpie_reasoning_effort || "off",
    llm_max_tokens: Number(rt.llm_max_tokens ?? 4096),

    hf_endpoint: rt.hf_endpoint || "",
    hf_home: rt.hf_home || "",
    zh_tts_model: rt.zh_tts_model || "",
    zh_tts_revision: rt.zh_tts_revision || "",
    en_tts_model: rt.en_tts_model || "",
    en_tts_revision: rt.en_tts_revision || "",
    aligner_model: rt.aligner_model || "",
    zh_ref_audio: rt.zh_ref_audio || "",
    zh_ref_text: rt.zh_ref_text || "",

    tts_provider: rt.tts_provider || "mlx",
    tts_base_url: rt.tts_base_url || "",
    tts_api_key: "",
    clear_tts_api_key: false,
    tts_model: rt.tts_model || "tts-1",
    tts_zh_voice: rt.tts_zh_voice || "nova",
    tts_en_voice: rt.tts_en_voice || "alloy",
    tts_edge_zh_voice: rt.tts_edge_zh_voice || "zh-CN-XiaoxiaoNeural",
    tts_edge_en_voice: rt.tts_edge_en_voice || "en-US-AndrewNeural",
    volc_tts_api_key: "",
    clear_volc_tts_api_key: false,
    volc_tts_resource_id: rt.volc_tts_resource_id || "seed-tts-2.0",
    volc_tts_endpoint: rt.volc_tts_endpoint || "",
    tts_volc_zh_voice: rt.tts_volc_zh_voice || "zh_female_tianmeixiaoyuan_uranus_bigtts",
    tts_volc_en_voice: rt.tts_volc_en_voice || "zh_female_vv_uranus_bigtts",
    tts_volc_speech_rate: Number(rt.tts_volc_speech_rate ?? 0),
    tts_volc_context: rt.tts_volc_context || "",

    output_dir: rt.output_dir || "",
    cache_dir: rt.cache_dir || "",
    sources_config: rt.sources_config || "",
    channels_config: rt.channels_config || "",
    ffmpeg_bin: rt.ffmpeg_bin || "",
    ffprobe_bin: rt.ffprobe_bin || "",
    biliup_bin: rt.biliup_bin || "",
    biliup_cookies: rt.biliup_cookies || "",
    ui_host: rt.ui_host || "",
    ui_port: Number(rt.ui_port ?? 8740),
    allowed_hosts: rt.allowed_hosts || "",

    youtube_client_id: rt.youtube_client_id || "",
    youtube_client_secret: "",
    clear_youtube_client_secret: false,
    youtube_redirect_uri: rt.youtube_redirect_uri || "",

    video_encoder: rt.video_encoder || "auto",
    vt_quality: Number(rt.vt_quality ?? 76),
    capture_skip_hosts: rt.capture_skip_hosts || "",
    capture_timeout_ms: Number(rt.capture_timeout_ms ?? 12000),
    worker_idle_seconds: Number(rt.worker_idle_seconds ?? 240),
    task_timeout_seconds: Number(rt.task_timeout_seconds ?? 1800),

    http_proxy: rt.http_proxy || "",
    https_proxy: rt.https_proxy || "",
    no_proxy: rt.no_proxy || "",
    x_provider: rt.x_provider || "auto",
    x_bearer_token: "",
    clear_x_bearer_token: false,
    twitterapi_io_key: "",
    clear_twitterapi_io_key: false,
    x_accounts: rt.x_accounts || "",
    github_token: "",
    clear_github_token: false,
    openrouter_api_key: "",
    clear_openrouter_api_key: false,
    artificial_analysis_api_key: "",
    clear_artificial_analysis_api_key: false,
    pexels_api_key: "",
    clear_pexels_api_key: false,
    pixabay_api_key: "",
    clear_pixabay_api_key: false,
  };
}
