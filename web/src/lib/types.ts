export type ThemeMode = "light" | "dark";
export type WorkspaceId = "news" | "explainer";
export type ViewId =
  | "film"
  | "edit"
  | "tasks"
  | "batch"
  | "program"
  | "explainer"
  | "environment";
export type NewsViewId = "film" | "edit" | "program";
export type NewsSubtab = "edit" | "publish" | "program";
export type TasksScope = "all" | "news" | "explainer";
export type TargetId = "bilibili" | "youtube" | "douyin";
export type LangCode = "zh" | "en";
export type ExplainerSubtab = "outline" | "media" | "voice";
export type EnvTabId =
  | "overview"
  | "llm"
  | "tts"
  | "sources"
  | "integrations"
  | "accounts"
  | "schedule"
  | "storage"
  | "advanced";

export interface ChannelInfo {
  id: string;
  label: string;
  label_en: string;
  scope: string;
  source_label: string;
  source_kind: "hex2077" | "multi_source" | string;
  accent: string;
  douyin_tags: string;
  sections: string[];
  builtin: boolean;
}

export interface TargetProfile {
  id: TargetId;
  label: string;
  lang: LangCode;
  aspect: string;
  dimensions: [number, number];
  story_limit: number | null;
}

export interface EditionSummary {
  id: string;
  date: string;
}

export interface ChapterItem {
  title: string;
  kind: string;
  start: number;
  end: number;
  section?: string;
}

export interface FilmAsset {
  version: string;
  url: string;
  srt_url: string | null;
  cover_url: string | null;
  current: boolean;
  seconds: number;
  chapters: ChapterItem[];
}

export interface TitleOption {
  style: string;
  title: string;
  reason?: string;
}

export interface PublishPack {
  titles: TitleOption[];
  selected: string;
  description_long: string;
  description_short: string;
  summary?: string;
  tags: string[];
  content_hash?: string;
}

export interface BilibiliPublishReceipt {
  bvid?: string;
  aid?: string | number;
  url?: string;
  title?: string;
  published_at?: string;
  publish_mode?: string;
  render_version?: string;
  dtime?: number | null;
  tid?: number;
  season_added?: boolean;
  section_id?: number | null;
}

export interface YouTubeChannelInfo {
  id?: string;
  title?: string;
  handle?: string;
  thumbnail_url?: string;
}

export interface YouTubePublishReceipt {
  video_id?: string;
  url?: string;
  studio_url?: string;
  title?: string;
  visibility?: string;
  privacy_status?: string;
  uploaded_at?: string;
  thumbnail_warning?: string;
  channel_id?: string;
  channel_title?: string;
}

export interface DeliveryInfo {
  has_script: boolean;
  story_count: number;
  film: FilmAsset | null;
  publish?: PublishPack | null;
  publish_stale?: boolean;
  published?: BilibiliPublishReceipt | YouTubePublishReceipt | null;
  publish_history?: BilibiliPublishReceipt[];
  publish_error?: string;
}

export interface EvidenceItem {
  label: string;
  image: string;
  url: string;
}

export interface StoryItem {
  id: string;
  title: string;
  topic: string;
  section: string;
  text: string;
  edited: boolean;
  excluded: boolean;
  source: string;
  source_url: string;
  audio: string | null;
  evidence: EvidenceItem[];
}

export interface CoverageSourceItem {
  name?: string;
  url?: string;
  state?: "ok" | "error" | string;
  received?: number;
  selected?: number;
  error?: string;
}

export interface CoverageData {
  total: number;
  ok: number;
  failed: number;
  sources: CoverageSourceItem[];
}

export interface EditionData {
  id: string;
  channel: string;
  channel_info: ChannelInfo;
  lang: LangCode;
  available_langs: LangCode[];
  has_script: boolean;
  en_voice: string;
  date: string;
  source: string;
  coverage: CoverageData | null;
  stories: StoryItem[];
  version: string;
  film: FilmAsset | null;
  publish: PublishPack | null;
  deliveries: Record<TargetId, DeliveryInfo>;
}

export interface TaskStep {
  state: "pending" | "running" | "done" | "failed" | "cancelled" | string;
  done?: number;
  total?: number;
  detail?: string;
  error?: string;
}

export interface TaskItem {
  id: string;
  kind: string;
  state: "queued" | "running" | "done" | "failed" | "cancelled" | string;
  channel?: string;
  day?: string;
  edition?: string;
  story?: string;
  lang?: string;
  target?: TargetId;
  targets?: TargetId[];
  created: string;
  started: string | null;
  finished: string | null;
  result: Record<string, unknown> | null;
  error: string;
  error_detail?: string;
  steps: Record<string, TaskStep>;
}

export interface LibraryResponse {
  channel: string;
  default_channel: string;
  channels: ChannelInfo[];
  channel_active: Record<string, number>;
  editions: EditionSummary[];
  job: TaskItem | Record<string, never>;
  today: string;
  targets: TargetProfile[];
}

export interface StudioCharacterOption {
  id: string;
  label: string;
  description: string;
  has_host: boolean;
  has_chibi: boolean;
}

export interface ProgramSettings {
  opening: string;
  closing: string;
  opening_en: string;
  closing_en: string;
  language: LangCode;
  en_voice: "Ryan" | "Aiden" | "Serena" | "Vivian";
  page_turn: boolean;
  volume: number;
  aspect: "16:9" | "9:16";
  bgm: boolean;
  bgm_volume: number;
  speech_rate: number;
  dynamic_opening: boolean;
  section_cards: boolean;
  visual_theme: "cyber" | "paper" | "studio";
  opening_toc: boolean;
  studio_character?: string;
  studio_host_mode?: "every_3" | "bookends" | "off";
  studio_mascot?: boolean;
  studio_transitions?: boolean;
}

export interface EnvCard {
  label: string;
  ready: boolean;
  optional?: boolean;
  degraded?: boolean;
  hint: string;
  section?: EnvTabId;
}

export interface LlmPreset {
  id: string;
  label: string;
  provider: "openai" | "anthropic" | "gemini";
  base_url: string;
  default_model: string;
  key_required?: boolean;
}

export interface RuntimeSettings {
  llm_provider: "openai" | "anthropic" | "gemini";
  llm_base_url: string;
  llm_model: string;
  llm_key_configured: boolean;
  llm_is_local: boolean;
  llm_ready: boolean;
  llm_reasoning_effort: "off" | "low" | "medium" | "high";
  llm_max_tokens: number;
  llm_presets: LlmPreset[];
  magpie_base_url?: string;
  magpie_model?: string;
  magpie_key_configured?: boolean;
  magpie_reasoning_effort?: "off" | "low" | "medium" | "high";
  hf_endpoint: string;
  hf_home: string;
  hf_cache_dir: string;
  zh_tts_model: string;
  zh_tts_revision: string;
  zh_tts_revision_effective: string;
  en_tts_model: string;
  en_tts_revision: string;
  en_tts_revision_effective: string;
  aligner_model: string;
  zh_ref_audio: string;
  zh_ref_audio_effective: string;
  zh_ref_text: string;
  zh_ref_text_effective: string;
  tts_provider: "mlx" | "volc" | "openai" | "edge" | "http";
  tts_base_url: string;
  tts_base_url_effective: string;
  tts_key_configured: boolean;
  tts_is_local: boolean;
  tts_ready: boolean;
  tts_status_hint: string;
  tts_model: string;
  tts_zh_voice: string;
  tts_en_voice: string;
  tts_edge_zh_voice: string;
  tts_edge_en_voice: string;
  volc_tts_key_configured: boolean;
  volc_tts_resource_id: string;
  volc_tts_endpoint: string;
  volc_tts_endpoint_effective: string;
  tts_volc_zh_voice: string;
  tts_volc_en_voice: string;
  tts_volc_speech_rate: number;
  tts_volc_context: string;
  volc_speakers?: ExplainerSpeaker[];
  output_dir: string;
  effective_output_dir: string;
  cache_dir: string;
  effective_cache_dir: string;
  sources_config: string;
  effective_sources_config: string;
  channels_config: string;
  effective_channels_config: string;
  ffmpeg_bin: string;
  ffmpeg_bin_effective: string;
  ffprobe_bin: string;
  ffprobe_bin_effective: string;
  biliup_bin: string;
  biliup_bin_effective: string;
  biliup_cookies: string;
  biliup_cookies_effective: string;
  ui_host: string;
  ui_host_effective: string;
  ui_port: number;
  allowed_hosts: string;
  youtube_client_id: string;
  youtube_client_secret_configured: boolean;
  youtube_redirect_uri: string;
  youtube_redirect_uri_effective: string;
  video_encoder: "auto" | "videotoolbox" | "libx264";
  videotoolbox_available: boolean;
  vt_quality: number;
  capture_skip_hosts: string;
  capture_timeout_ms: number;
  worker_idle_seconds: number;
  task_timeout_seconds: number;
  http_proxy: string;
  https_proxy: string;
  no_proxy: string;
  x_provider: "auto" | "official" | "twitterapi-io";
  x_bearer_configured: boolean;
  twitterapi_io_key_configured: boolean;
  x_accounts: string;
  effective_x_accounts: string[];
  github_token_configured: boolean;
  openrouter_api_key_configured: boolean;
  artificial_analysis_api_key_configured: boolean;
  pexels_api_key_configured: boolean;
  pixabay_api_key_configured: boolean;
  restart_required: boolean;
}

export interface LocalModelRow {
  id: string;
  label: string;
  description: string;
  optional: boolean;
  repo_id: string;
  revision: string;
  required_files: string[];
  cached: boolean;
  local_path: string;
  size_bytes: number;
  size_human: string;
}

export interface ModelDownloadStatus {
  state: "idle" | "downloading" | "done" | "error" | "cancelled" | string;
  target_id: string;
  current_model: string;
  message: string;
  started_at: string;
  finished_at: string;
  completed: number;
  total: number;
  bytes_downloaded: number;
  bytes_total: number;
  bytes_downloaded_human: string;
  bytes_total_human: string;
  progress_pct: number;
}

export interface ModelsStatus {
  models: LocalModelRow[];
  download: ModelDownloadStatus;
  hf_endpoint?: string;
  hf_cache_dir?: string;
  zh_ref_audio: string;
  zh_ref_audio_exists: boolean;
  zh_ref_audio_info: {
    valid?: boolean;
    duration_sec?: number;
    sample_rate?: number;
    error?: string;
  };
  zh_ref_is_custom: boolean;
  zh_ref_text: string;
  zh_ref_text_warning: boolean;
  tts_provider: string;
}

export interface FeedItem {
  url: string;
  name: string;
  section: string;
  kind: "rss" | "spaceflight_api" | "github_repos_api" | "hn_api" | string;
  tier: "official" | "media" | string;
  require_topic: boolean;
  exclude_deals: boolean;
  enabled: boolean;
  custom: boolean;
}

export interface ChannelSourcesData {
  channel: string;
  label: string;
  builtin: boolean;
  sections: string[];
  source_kind: "hex2077" | "multi_source" | string;
  digest_url_template: string;
  target_count: number;
  config_path: string;
  feeds: FeedItem[];
}

export interface LeaderboardBoardSummary {
  id: string;
  title_zh: string;
  category: string;
  source_name: string;
  status: string;
  data_as_of: string;
  count: number;
  top_model: string;
  error?: string;
}

export interface LeaderboardsStatus {
  has_snapshot: boolean;
  store_dir: string;
  week: string | null;
  snapshot_date: string | null;
  fetched_at: string | null;
  previous_week: string | null;
  ok_count: number;
  failed_count: number;
  boards: LeaderboardBoardSummary[];
  insights: { kind: string; title_zh: string; summary_zh: string }[];
  history_count: number;
  history: { week?: string; snapshot_date?: string }[];
}

export interface ScheduleItem {
  channel: string;
  name: string;
  label: string;
  installed: boolean;
  loaded: boolean;
  hour: number | null;
  minute: number | null;
  time: string;
  mode: "prepare" | "daily";
  plist_path: string;
  log_path: string;
  cron_line: string;
  install_cmd: string;
  uninstall_cmd: string;
}

export interface ScheduleListResponse {
  platform: string;
  items: ScheduleItem[];
}

export interface DiskSummary {
  volume_free_bytes: number;
  volume_free_human: string;
  output_bytes: number;
  output_human: string;
  renders_bytes: number;
  renders_human: string;
  render_versions: number;
  audio_bytes: number;
  audio_human: string;
  audio_files: number;
  cache_bytes: number;
  cache_human: string;
  cache_dir: string;
  tmp_bytes: number;
  tmp_human: string;
  npm_cache_bytes: number;
  npm_cache_human: string;
  hf_cache_path: string;
  hf_cache_bytes: number;
  hf_cache_human: string;
  logs_bytes: number;
  logs_human: string;
  all_output_bytes: number;
  all_output_human: string;
  all_channels_human?: string;
}

export interface BilibiliPartition {
  tid: number;
  group: string;
  label: string;
}

export interface BilibiliPublishConfig {
  tid: number;
  tid_v2: number | null;
  copyright: 1 | 2;
  source: string;
  submit: "web" | "app" | "b-cut-android";
  line: string;
  limit: number;
  publish_mode: "only_self" | "scheduled" | "public";
  no_reprint: boolean;
  include_chapters: boolean;
  desc_mode: "long" | "short";
  dynamic_template: string;
  section_id: number | null;
  extra_fields: string;
}

export interface BilibiliStatus {
  ready: boolean;
  binary: {
    installed: boolean;
    runnable: boolean;
    path: string;
    version: string;
  };
  cookies: {
    exists?: boolean;
    valid_json?: boolean;
    has_session?: boolean;
    expired?: boolean;
    mid_masked?: string;
    uid_masked?: string;
    expires_at?: string | null;
    path: string;
  };
  config: BilibiliPublishConfig;
  partitions: BilibiliPartition[];
  lines: string[];
  submits: string[];
}

export interface BilibiliSeasonItem {
  section_id: number;
  season_name: string;
  section_name: string;
  label?: string;
}

export interface YouTubeStatus {
  configured: boolean;
  connected: boolean;
  message?: string;
  channel?: YouTubeChannelInfo | null;
}

export interface YouTubePreview {
  snippet: {
    title: string;
    description: string;
    tags?: string[];
  };
  preview_key: string;
  has_cover: boolean;
}

/* ===== Explainer Types ===== */

export interface ExplainerSpeaker {
  id: string;
  name: string;
  style?: string;
  tag?: string;
  resource?: string;
  note?: string;
  recommended?: boolean;
}

export interface ExplainerComponentMeta {
  label: string;
  description: string;
  default_cues: string[];
  default_props: Record<string, unknown>;
}

export type ExplainerSeriesKind = "general" | "github_repo";
export type ExplainerEditorialPreset = "default" | "counterintuitive" | "oss_alt";

export interface ExplainerSeries {
  id: string;
  title: string;
  kind: ExplainerSeriesKind;
  editorial_preset?: ExplainerEditorialPreset;
  accent: string;
  description: string;
  default_duration_sec: number;
  default_speaker: string;
  default_visual_style?: "studio" | "classic";
  default_studio_character?: string;
  default_studio_mascot?: boolean;
  default_studio_transitions?: boolean;
  builtin: boolean;
  episodes_count?: number;
  active_jobs_count?: number;
}

export interface ExplainerMediaProviderInfo {
  id: string;
  label: string;
  kind: "image" | "video" | "both" | string;
  requires_key: boolean;
  configured: boolean;
  note?: string;
}

export interface ExplainerMediaSearchItem {
  id: string;
  source: string;
  kind: "image" | "video" | string;
  title: string;
  thumb_url: string;
  download_url: string;
  page_url: string;
  author: string;
  license: string;
  attribution: string;
  width: number;
  height: number;
  duration_sec: number;
}

export interface ExplainerMediaAsset {
  id: string;
  filename: string;
  kind: "image" | "video" | string;
  source: string;
  title: string;
  attribution: string;
  source_url: string;
  license: string;
  width: number;
  height: number;
  duration_sec: number;
  size_bytes: number;
  studio_rel: string;
  url: string;
  note?: string;
  vision_summary?: string;
  created_at: string;
}

export interface ExplainerMediaCandidate {
  id: string;
  source: string;
  kind: "image" | "video" | string;
  title: string;
  thumb_url: string;
  download_url: string;
  page_url: string;
  attribution: string;
  license: string;
  width: number;
  height: number;
  duration_sec: number;
  studio_rel?: string;
}

export interface ExplainerSceneCasting {
  scene_id: string;
  mode: string;
  query: string;
  reason: string;
  selected_index: number;
  updated_at?: string;
  candidates: ExplainerMediaCandidate[];
}

export interface ExplainerExtractedVideo {
  url: string;
  poster: string;
  title: string;
  width: number;
  height: number;
  duration_sec: number;
  page_url: string;
}

export type ExplainerTtsProvider = "volc" | "mlx" | "edge" | "openai" | "http";

export interface ExplainerMeta {
  components: Record<string, ExplainerComponentMeta>;
  sfx_list: { id: string; label: string }[];
  volc_speakers: ExplainerSpeaker[];
  mlx_speakers: ExplainerSpeaker[];
  edge_speakers?: ExplainerSpeaker[];
  openai_speakers?: ExplainerSpeaker[];
  http_speakers?: ExplainerSpeaker[];
  studio_characters?: StudioCharacterOption[];
  volc_configured: boolean;
  edge_available?: boolean;
  default_tts_provider?: ExplainerTtsProvider;
  default_tts_context: string;
  llm: {
    ready: boolean;
    provider: string;
    model: string;
    is_local: boolean;
  };
  media_providers?: ExplainerMediaProviderInfo[];
  yt_dlp_available?: boolean;
}

export interface ExplainerCue {
  id: string;
  match: string;
  sfx: string | null;
}

export type ExplainerSurface =
  | "paper"
  | "dark_slate"
  | "chalkboard"
  | "scrapbook"
  | "cinema";
export type ExplainerChrome = "editorial" | "minimal" | "none";
export type ExplainerTransition = "none" | "fade" | "slide" | "wipe" | "flip";

export interface ExplainerMascotConfig {
  enabled?: boolean;
  position?: "bottom_right" | "bottom_left" | "top_right";
  defaultPose?: "point" | "sweat" | "sparkle" | "shrug";
  scale?: number;
}

export interface ExplainerLine {
  id: string;
  text: string;
  spoken: string | null;
  direction: string;
  mood?: string;
  hold: number;
  sfx_at_start: string | null;
  cues: ExplainerCue[];
}

export interface ExplainerScene {
  id: string;
  component: string;
  chapter: string;
  title: string;
  subtitle: string;
  props: Record<string, unknown>;
  lines: ExplainerLine[];
  surface?: ExplainerSurface | null;
  chrome?: ExplainerChrome | null;
  transition?: ExplainerTransition | null;
  mascot?: ExplainerMascotConfig | null;
  transition_sfx: string | null;
  lead_in: number;
  tail_out: number;
}

export interface SourceRepoMeta {
  url: string;
  full_name: string;
  description: string;
  stars: number;
  forks: number;
  language: string;
  license: string;
  homepage: string;
  latest_release: string;
  topics: string[];
  captured_at: string;
}

export interface ExplainerScript {
  episode_id: string;
  series_title: string;
  episode_number: string;
  title: string;
  cover_headline: string;
  cover_highlight: string;
  cover_badge: string;
  fps: number;
  width: number;
  height: number;
  tts_provider: ExplainerTtsProvider;
  default_speaker: string;
  speech_rate: number;
  tts_context: string;
  bgm_enabled: boolean;
  bgm_gain: number;
  bgm_path: string | null;
  visual_style?: "studio" | "classic";
  studio_character?: string;
  studio_mascot?: boolean;
  studio_transitions?: boolean;
  pronunciation_map: Record<string, string>;
  source_repo?: SourceRepoMeta | null;
  scenes: ExplainerScene[];
}

export interface ExplainerAssets {
  has_timeline: boolean;
  has_video: boolean;
  video_size_mb: number | null;
  has_cover: boolean;
  has_master_audio: boolean;
  has_srt: boolean;
  cache_count: number;
  media_count?: number;
  video_url: string | null;
  cover_url: string | null;
  master_audio_url: string | null;
  srt_url: string | null;
  timeline_url: string | null;
  auditions: { filename: string; is_bgm_mix: boolean; url: string }[];
  previews: { scene_id: string; filename: string; url: string }[];
  preview_frames: { filename: string; url: string }[];
  bilibili_history: BilibiliPublishReceipt[];
  latest_bilibili: BilibiliPublishReceipt | null;
}

export interface ExplainerEpisodeSummary {
  episode_id: string;
  file_name: string;
  series_title: string;
  episode_number: string;
  title: string;
  tts_provider: ExplainerTtsProvider;
  default_speaker: string;
  speech_rate: number;
  scenes_count: number;
  lines_count: number;
  duration_sec: number | null;
  updated_at: string;
  source_repo?: SourceRepoMeta | null;
  assets: ExplainerAssets;
}

export interface ExplainerCheckReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  scenes_checked: number;
  lines_checked: number;
  cues_checked: number;
  volc_configured: boolean;
  pronunciation_preview: {
    scene_id: string;
    line_id: string;
    text: string;
    resolved_spoken: string;
    source: "explicit" | "auto" | "same" | string;
    cues_ok: boolean;
  }[];
}

export interface ExplainerTimelineScene {
  id: string;
  start_frame: number;
  duration_frames: number;
}

export interface ExplainerTimeline {
  fps: number;
  duration_sec: number;
  total_frames: number;
  scenes: ExplainerTimelineScene[];
}

export interface ExplainerDetail {
  episode: ExplainerEpisodeSummary;
  script: ExplainerScript;
  check: ExplainerCheckReport;
  timeline: ExplainerTimeline | null;
  chapters_text: string;
  srt_text: string;
  media_casting?: Record<string, ExplainerSceneCasting>;
}

export interface ExplainerJob {
  job_id: string;
  episode_id: string;
  kind: "ai_generate" | "audition" | "build" | "bilibili_publish" | string;
  state: "queued" | "running" | "done" | "failed" | "cancelled" | string;
  mode?: "new" | "revise" | string;
  episode_number?: string;
  series_title?: string;
  title?: string;
  prompt?: string;
  target_duration_sec?: number;
  auto_build?: boolean;
  script_ready?: boolean;
  timeline_ready?: boolean;
  scenes_count?: number;
  lines_count?: number;
  duration_sec?: number | null;
  created_at?: string;
  updated_at?: string;
  started_at?: string;
  finished_at?: string;
  progress?: {
    stage?: string;
    current?: number;
    total?: number;
    scene_id?: string;
    cached?: boolean;
  };
  logs?: string[];
  error?: string;
  result?: {
    mode?: string;
    episode_id?: string;
    rendered_scenes?: string[];
    bvid?: string;
    aid?: string | number;
    auditions?: {
      speaker: string;
      duration_sec: number;
      chars_per_sec: number;
      url: string;
      mix_url?: string | null;
    }[];
    [key: string]: unknown;
  };
}

export interface ExplainerBilibiliPreviewPayload {
  episode_id: string;
  render_version: string;
  video_path: string;
  cover_path: string;
  title: string;
  desc: string;
  base_desc: string;
  chapters_text: string;
  tags: string[];
  tid: number;
  tid_v2: number | null;
  copyright: 1 | 2;
  source: string;
  publish_mode: "only_self" | "scheduled" | "public";
  dtime: number | null;
  dynamic: string;
  no_reprint: boolean;
  include_chapters: boolean;
  submit: "web" | "app" | "b-cut-android";
  line: string;
  limit: number;
  section_id: number | null;
  extra_fields: string;
  existing_receipt: BilibiliPublishReceipt | null;
  history: BilibiliPublishReceipt[];
}

export interface ExplainerBilibiliPreviewResponse {
  status: BilibiliStatus;
  ready_to_publish: boolean;
  missing_reason: string;
  preview: ExplainerBilibiliPreviewPayload | null;
  history: BilibiliPublishReceipt[];
}

// ── AI Hotspot Topic Radar Types ────────────────────────────────────────────

export type ExplainerTopicStrategy = "balanced" | "trending" | "evergreen";
export type ExplainerTopicCategory =
  | "hot_trend"
  | "viral_evergreen"
  | "contrarian"
  | "tool_pick";

export interface ExplainerHotSignal {
  id: string;
  source_id: string;
  source_name: string;
  title: string;
  url: string;
  summary: string;
  metric: string;
  heat_raw: number;
  published_at: string;
  language: "zh" | "en" | string;
  repo_full_name?: string;
  repo_stars?: number | null;
  repo_language?: string;
}

export interface ExplainerTopicSourceStat {
  id: string;
  name: string;
  count: number;
  status: "ok" | "error" | "empty" | string;
  error: string;
}

export interface ExplainerTopicSignalsResponse {
  profile: string;
  status: "live" | "partial" | "ai_only" | string;
  fetched_at: string;
  cache_hit: boolean;
  total_signals: number;
  source_stats: ExplainerTopicSourceStat[];
  signals: ExplainerHotSignal[];
}

export interface ExplainerTopicCluster {
  label: string;
  heat: "high" | "medium" | "low" | string;
  signal_count: number;
  insight: string;
}

export interface ExplainerTopicAnalysis {
  summary: string;
  clusters: ExplainerTopicCluster[];
}

export interface ExplainerTopicSourceRef {
  id: string;
  source_id: string;
  source_name: string;
  title: string;
  url: string;
  metric: string;
}

export interface ExplainerTopicItem {
  id: string;
  title: string;
  hook: string;
  category: ExplainerTopicCategory;
  viral_score: number;
  trend_score: number;
  combined_score: number;
  score_breakdown: {
    curiosity: number;
    utility: number;
    timeliness: number;
    competition_gap: number;
  };
  why_viral: string;
  trend_signal: string;
  sources: ExplainerTopicSourceRef[];
  repo_url: string;
  repo_stars?: number | null;
  repo_language?: string;
  prompt: string;
  recommended_duration_sec: number;
  tags: string[];
  already_covered: boolean;
}

export interface ExplainerTopicRecommendResponse {
  series_id: string;
  series_title: string;
  language: "zh" | "en" | string;
  strategy: ExplainerTopicStrategy;
  focus: string;
  generated_at: string;
  model: string;
  signals_status: "live" | "partial" | "ai_only" | string;
  signals_fetched_at: string;
  cache_hit: boolean;
  total_signals: number;
  source_stats: ExplainerTopicSourceStat[];
  signals: ExplainerHotSignal[];
  analysis: ExplainerTopicAnalysis;
  topics: ExplainerTopicItem[];
  existing_titles_count: number;
}

// ── Batch Studio Types ───────────────────────────────────────────────────────

export type BatchTaskType =
  | "news_prepare"
  | "news_produce"
  | "news_publish"
  | "leaderboard_fetch"
  | "leaderboard_produce"
  | "explainer_generate"
  | "explainer_build"
  | "explainer_publish";

export type BatchPlatformId = "bilibili" | "youtube" | "douyin";
export type BilibiliBatchPublishMode = "public" | "only_self" | "scheduled";
export type BatchDayMode = "today" | "yesterday" | "fixed";
export type BatchFailurePolicy =
  | "continue_on_error"
  | "pause_on_error"
  | "stop_on_error";

export type BatchRunState =
  | "queued"
  | "running"
  | "paused"
  | "done"
  | "partial_failed"
  | "failed"
  | "cancelled";

export type BatchItemState =
  | "pending"
  | "queued"
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "skipped"
  | "cancelled";

export interface BilibiliBatchPolicy {
  publish_mode: BilibiliBatchPublishMode;
  tid?: number | null;
  tid_v2?: number | null;
  copyright?: 1 | 2 | null;
  source?: string;
  section_id?: number | null;
  include_chapters?: boolean | null;
  no_reprint?: boolean | null;
  desc_mode?: "long" | "short" | null;
  dynamic?: string;
  submit?: "web" | "app" | "b-cut-android" | null;
  line?: string | null;
  limit?: number | null;
  extra_fields?: string;
  force: boolean;
  stagger_start: string;
  stagger_interval_minutes: number;
  cooldown_sec: number;
}

export interface BatchPublishPolicy {
  bilibili: BilibiliBatchPolicy;
  auto_generate_titles: boolean;
  export_douyin_bundle: boolean;
}

export interface BatchRuntimePolicy {
  execution_mode: "serial";
  failure_policy: BatchFailurePolicy;
  task_timeout_sec: number;
}

export interface BatchItemTemplate {
  id: string;
  enabled: boolean;
  task_type: BatchTaskType;
  label: string;
  channel: string;
  day_mode: BatchDayMode;
  fixed_day?: string | null;
  lang: "zh" | "en" | "both";
  targets: BatchPlatformId[];
  reuse_existing_edition: boolean;
  edition_ref: string;
  fetch_first: boolean;
  refresh_titles: boolean;
  prompt: string;
  repo_url?: string | null;
  series_id?: string | null;
  series_title?: string | null;
  editorial_preset?: ExplainerEditorialPreset | null;
  episode_id?: string | null;
  target_duration_sec: number;
  speaker?: string | null;
  tts_provider?: ExplainerTtsProvider | null;
  auto_source_media: boolean;
  capture_screenshot: boolean;
  auto_build: boolean;
  force_render: boolean;
  verify_frames: boolean;
  visual_style?: "studio" | "classic" | null;
  studio_character?: string | null;
  publish_targets: BatchPlatformId[];
  bilibili_overrides: Record<string, unknown>;
}

export interface BatchPlan {
  id: string;
  name: string;
  description: string;
  pinned: boolean;
  builtin_template_id?: string | null;
  items: BatchItemTemplate[];
  publish_policy: BatchPublishPolicy;
  runtime_policy: BatchRuntimePolicy;
  created_at: string;
  updated_at: string;
  last_run_id?: string | null;
  last_run_state?: string | null;
  last_run_at?: string | null;
}

export interface BatchStepItem {
  id: string;
  label: string;
  state: "pending" | "running" | "done" | "failed" | "skipped" | "cancelled" | string;
  started_at?: string | null;
  finished_at?: string | null;
  detail?: string;
  error?: string;
}

export interface BatchRunItem {
  id: string;
  run_id: string;
  seq: number;
  template_id?: string;
  task_type: BatchTaskType;
  label: string;
  state: BatchItemState;
  resolved_day: string;
  config: BatchItemTemplate;
  steps: BatchStepItem[];
  outputs: {
    edition_id?: string;
    channel?: string;
    day?: string;
    episode_id?: string;
    title?: string;
    video_url?: string;
    cover_url?: string;
    duration_sec?: number;
    deliveries?: Record<string, { film?: string; version?: string; target?: string }>;
    published?: {
      bilibili?: BilibiliPublishReceipt & { skipped_duplicate?: boolean };
      youtube?: YouTubePublishReceipt & { skipped_duplicate?: boolean };
    };
    douyin_export?: { bundle_dir?: string; item_dir?: string; summary_md?: string };
    [key: string]: unknown;
  };
  error: string;
  error_detail: string;
  started_at?: string | null;
  finished_at?: string | null;
  updated_at: string;
}

export interface BatchRunSummary {
  total: number;
  done: number;
  failed: number;
  running: number;
  queued: number;
  paused: number;
  skipped: number;
  cancelled: number;
  percent: number;
  done_steps: number;
  total_steps: number;
  published_bilibili: number;
  published_youtube: number;
}

export interface BatchPreflightCheck {
  label: string;
  status: "ok" | "warn" | "error";
  detail: string;
}

export interface BatchPreflightIssue {
  code: string;
  message: string;
  item_id?: string;
}

export interface BatchPreflightResolvedItem {
  id: string;
  enabled: boolean;
  task_type: BatchTaskType;
  label: string;
  resolved_day: string;
  steps: string[];
  publish_targets: BatchPlatformId[];
  bilibili_mode?: BilibiliBatchPublishMode | null;
  scheduled_time_text?: string | null;
}

export interface BatchPreflightResult {
  ok: boolean;
  enabled_count: number;
  public_publish_count: number;
  blockers: BatchPreflightIssue[];
  warnings: BatchPreflightIssue[];
  checks: BatchPreflightCheck[];
  resolved_items: BatchPreflightResolvedItem[];
}

export interface BatchRun {
  id: string;
  plan_id?: string | null;
  name: string;
  state: BatchRunState;
  pause_requested: boolean;
  active_item_id?: string | null;
  active_step_id?: string | null;
  status_note: string;
  publish_policy: BatchPublishPolicy;
  runtime_policy: BatchRuntimePolicy;
  preflight_report?: BatchPreflightResult | null;
  summary: BatchRunSummary;
  error: string;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  updated_at: string;
  items: BatchRunItem[];
}

export interface BatchActiveCounts {
  queued: number;
  running: number;
  paused: number;
  total: number;
}

export interface BatchMeta {
  task_types: {
    id: BatchTaskType;
    label: string;
    group: "news" | "leaderboard" | "explainer";
    description: string;
    supports_publish: boolean;
  }[];
  channels: {
    id: string;
    label: string;
    accent: string;
    source_label: string;
    editions_count: number;
    latest_edition: string | null;
  }[];
  explainer_series: ExplainerSeries[];
  explainer_episodes: {
    episode_id: string;
    episode_number: string;
    series_title: string;
    title: string;
    has_video: boolean;
    published_bilibili: boolean;
    latest_bvid?: string | null;
  }[];
  platforms: {
    bilibili: {
      id: "bilibili";
      label: string;
      primary: boolean;
      ready: boolean;
      biliup_installed: boolean;
      logged_in: boolean;
      message: string;
      partitions: { tid: number; group: string; label: string }[];
    };
    youtube: {
      id: "youtube";
      label: string;
      primary: boolean;
      ready: boolean;
      message: string;
    };
    douyin: {
      id: "douyin";
      label: string;
      primary: boolean;
      ready: boolean;
      message: string;
    };
  };
  builtin_templates: Omit<BatchPlan, "created_at" | "updated_at">[];
  active_counts: BatchActiveCounts;
}
