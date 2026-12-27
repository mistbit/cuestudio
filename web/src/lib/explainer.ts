import type { ExplainerEpisodeSummary, ExplainerJob } from "./types";

export const EXPLAINER_STAGE_NAMES: Record<string, string> = {
  queued: "任务排队中",
  starting: "初始化任务",
  github_ingest: "采集 GitHub 仓库与截图",
  media_enrich: "分析前置素材画面与备注",
  media_cast: "智能检索与视觉挑片",
  ai_plan: "大模型编排剧本",
  llm: "大模型编排剧本",
  check: "脚本预检",
  tts: "合成配音与时间轴",
  align: "强制对齐与立体声混音",
  mix: "立体声母带与 BGM 混音",
  render_scenes: "渲染分镜动画帧",
  render_scene_preview: "渲染单分镜预览",
  remotion_bundle: "打包 Remotion 工程",
  remotion_render: "渲染分镜动画帧",
  mux_audio: "封装成片与生成封面",
  verify_frames: "校验导出视频帧",
  cover: "生成 16:9 封面静帧",
  audition_tts: "生成音色试听对比",
  bili_upload: "上传视频到 B 站",
  bili_submit: "提交稿件信息",
  done: "已完成",
  failed: "执行失败",
  cancelled: "已取消",
};

export const EXPLAINER_STAGE_SHORT: Record<string, string> = {
  queued: "排队中",
  starting: "准备中",
  github_ingest: "采编仓库",
  media_enrich: "识图分析",
  media_cast: "智能选片",
  ai_plan: "编排剧本",
  llm: "编排剧本",
  check: "脚本预检",
  tts: "语音合成",
  align: "对齐混音",
  mix: "对齐混音",
  render_scenes: "渲染画面",
  render_scene_preview: "预览渲染",
  remotion_bundle: "打包工程",
  remotion_render: "渲染画面",
  mux_audio: "封装成片",
  verify_frames: "校验帧",
  cover: "生成封面",
  audition_tts: "生成试听",
  bili_upload: "B 站投稿",
  bili_submit: "提交稿件",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

export const EXPLAINER_POST_SCRIPT_STAGES = new Set<string>([
  "check",
  "tts",
  "align",
  "mix",
  "render_scenes",
  "render_scene_preview",
  "remotion_bundle",
  "remotion_render",
  "mux_audio",
  "verify_frames",
  "cover",
  "done",
]);

export function isExplainerJobLive(job?: ExplainerJob | null): boolean {
  return Boolean(job && (job.state === "running" || job.state === "queued"));
}

export function isExplainerScriptReady(job?: ExplainerJob | null): boolean {
  if (!job) return false;
  if (typeof job.script_ready === "boolean") return job.script_ready;
  if (job.kind !== "ai_generate") return true;
  const stage = job.progress?.stage || "";
  return EXPLAINER_POST_SCRIPT_STAGES.has(stage);
}

export function extractEpisodeNumber(
  episodeId: string,
  explicitNumber?: string | null,
): string {
  const clean = (explicitNumber || "").trim();
  if (clean) return clean;
  const match = /^ep(\d+)/i.exec((episodeId || "").trim());
  return match ? match[1] : "--";
}

export function formatExplainerJobBadge(job: ExplainerJob): string {
  if (job.state === "cancelled") return "已取消";
  if (job.state === "failed") return "失败";
  if (job.state === "queued") return "排队中";
  if (job.state === "done") return "已完成";

  const stage = job.progress?.stage || "starting";
  const cur = job.progress?.current || 0;
  const tot = job.progress?.total || 0;

  if (stage === "github_ingest") return "采编仓库";
  if (stage === "media_enrich") return "识图分析";
  if (stage === "media_cast") return "智能选片";
  if (stage === "tts") return "合成配音";
  if (stage === "align" || stage === "mix") return "对齐混音";
  if (
    stage === "render_scenes" ||
    stage === "render_scene_preview" ||
    stage === "remotion_render"
  ) {
    if (tot > 1 && cur > 0) return `渲染 ${cur}/${tot}`;
    return stage === "render_scene_preview" ? "预览渲染" : "渲染画面";
  }
  if (stage === "bili_upload") {
    return tot === 100 && cur >= 0 ? `投稿 ${cur}%` : "投稿中";
  }
  return EXPLAINER_STAGE_SHORT[stage] || "执行中";
}

export function formatExplainerTopbarLabel(job: ExplainerJob): string {
  if (job.state === "cancelled") return "科普任务已取消";
  if (job.state === "failed") return "科普任务异常";
  if (job.state === "queued") return "科普排队中";
  const stage = job.progress?.stage || "";
  const cur = job.progress?.current || 0;
  const tot = job.progress?.total || 0;
  const base = EXPLAINER_STAGE_SHORT[stage] || "科普任务中";
  if (stage === "bili_upload") return `${base} ${cur}%`;
  if (tot > 1 && cur > 0) return `${base} (${cur}/${tot})`;
  return base;
}

export function getExplainerJobPercent(job: ExplainerJob): number | null {
  if (job.state === "done") return 100;
  if (job.state === "failed" || job.state === "cancelled") return null;

  const stage = job.progress?.stage || "starting";
  const cur = job.progress?.current || 0;
  const tot = job.progress?.total || 1;

  if (stage === "bili_upload") {
    return Math.max(4, Math.min(99, cur));
  }
  if (stage === "audition_tts") {
    return null;
  }

  if (job.kind === "ai_generate" && job.auto_build === false) {
    if (stage === "media_enrich") return 20;
    if (stage === "github_ingest") return 35;
    if (stage === "queued" || stage === "starting" || stage === "ai_plan" || stage === "llm") {
      return null;
    }
    if (stage === "media_cast") return 72;
    return 92;
  }

  if (job.kind === "ai_generate") {
    switch (stage) {
      case "queued":
      case "starting":
        return 5;
      case "github_ingest":
      case "media_enrich":
        return 8;
      case "ai_plan":
      case "llm":
        return 14;
      case "media_cast":
        return 20;
      case "check":
        return 24;
      case "tts":
        return 34;
      case "align":
      case "mix":
        return 50;
      case "render_scenes":
      case "render_scene_preview":
      case "remotion_bundle":
      case "remotion_render": {
        const ratio = tot > 0 ? Math.max(0, Math.min(1, cur / tot)) : 0;
        return Math.round(54 + ratio * 38);
      }
      case "mux_audio":
      case "verify_frames":
      case "cover":
        return 96;
      default:
        return 10;
    }
  }

  // build / other staged jobs
  switch (stage) {
    case "queued":
    case "starting":
      return 5;
    case "tts":
      return 22;
    case "align":
    case "mix":
      return 42;
    case "render_scenes":
    case "render_scene_preview":
    case "remotion_bundle":
    case "remotion_render": {
      const ratio = tot > 0 ? Math.max(0, Math.min(1, cur / tot)) : 0;
      return Math.round(46 + ratio * 46);
    }
    case "mux_audio":
    case "verify_frames":
    case "cover":
      return 96;
    default:
      return null;
  }
}

export interface ExplainerSidebarItem {
  episode_id: string;
  episode_number: string;
  series_title: string;
  title: string;
  duration_sec: number | null;
  has_video: boolean;
  is_pending: boolean;
  episode: ExplainerEpisodeSummary | null;
  active_job: ExplainerJob | null;
  failed_job: ExplainerJob | null;
}

export function getLatestExplainerJobsByEpisode(
  jobs: ExplainerJob[],
): Map<string, ExplainerJob> {
  const latestByEp = new Map<string, ExplainerJob>();
  for (const job of jobs) {
    if (!job.episode_id) continue;
    const existing = latestByEp.get(job.episode_id);
    if (!existing || (isExplainerJobLive(job) && !isExplainerJobLive(existing))) {
      latestByEp.set(job.episode_id, job);
    }
  }
  return latestByEp;
}

export function getActiveExplainerJob(
  jobs: ExplainerJob[],
  currentEpisodeId: string,
  dismissedJobIds: Set<string>,
): ExplainerJob | null {
  const latestByEp = getLatestExplainerJobsByEpisode(jobs);
  const currentLatest = currentEpisodeId ? latestByEp.get(currentEpisodeId) || null : null;
  if (currentLatest && isExplainerJobLive(currentLatest)) return currentLatest;

  for (const job of latestByEp.values()) {
    if (isExplainerJobLive(job)) return job;
  }

  if (
    currentLatest &&
    currentLatest.state === "failed" &&
    !dismissedJobIds.has(currentLatest.job_id)
  ) {
    return currentLatest;
  }

  for (const job of latestByEp.values()) {
    if (job.state === "failed" && !dismissedJobIds.has(job.job_id)) {
      return job;
    }
  }

  return null;
}

export function buildExplainerSidebarItems(
  episodes: ExplainerEpisodeSummary[],
  jobs: ExplainerJob[],
  dismissedJobIds: Set<string>,
): ExplainerSidebarItem[] {
  const latestByEp = getLatestExplainerJobsByEpisode(jobs);
  const liveByEp = new Map<string, ExplainerJob>();
  const failedByEp = new Map<string, ExplainerJob>();

  for (const [eid, job] of latestByEp.entries()) {
    if (isExplainerJobLive(job)) {
      liveByEp.set(eid, job);
    } else if (job.state === "failed" && !dismissedJobIds.has(job.job_id)) {
      failedByEp.set(eid, job);
    }
  }

  const persistedIds = new Set<string>();
  const items: ExplainerSidebarItem[] = episodes.map((ep) => {
    persistedIds.add(ep.episode_id);
    const activeJob = liveByEp.get(ep.episode_id) || null;
    const failedJob = activeJob ? null : failedByEp.get(ep.episode_id) || null;
    return {
      episode_id: ep.episode_id,
      episode_number: extractEpisodeNumber(ep.episode_id, ep.episode_number),
      series_title: ep.series_title || "科普系列",
      title: ep.title || ep.episode_id,
      duration_sec: ep.duration_sec,
      has_video: Boolean(ep.assets?.has_video),
      is_pending: false,
      episode: ep,
      active_job: activeJob,
      failed_job: failedJob,
    };
  });

  const pendingJobs: ExplainerJob[] = [];
  const seenPendingIds = new Set<string>();
  for (const job of jobs) {
    const eid = job.episode_id;
    if (!eid || persistedIds.has(eid) || seenPendingIds.has(eid)) continue;
    const relevant = liveByEp.get(eid) || failedByEp.get(eid);
    if (!relevant) continue;
    seenPendingIds.add(eid);
    pendingJobs.push(relevant);
  }

  pendingJobs.sort((a, b) => {
    const numA = parseInt(extractEpisodeNumber(a.episode_id, a.episode_number), 10);
    const numB = parseInt(extractEpisodeNumber(b.episode_id, b.episode_number), 10);
    if (!Number.isNaN(numA) && !Number.isNaN(numB) && numA !== numB) {
      return numA - numB;
    }
    return (a.created_at || "").localeCompare(b.created_at || "");
  });

  for (const job of pendingJobs) {
    const isLive = isExplainerJobLive(job);
    items.push({
      episode_id: job.episode_id,
      episode_number: extractEpisodeNumber(job.episode_id, job.episode_number),
      series_title: (job.series_title || "").trim() || "AI 黑盒手记",
      title: (job.title || "").trim() || (job.prompt || "").trim() || job.episode_id,
      duration_sec: job.duration_sec ?? null,
      has_video: false,
      is_pending: true,
      episode: null,
      active_job: isLive ? job : null,
      failed_job: !isLive && job.state === "failed" ? job : null,
    });
  }

  return items;
}

export function filterSidebarItemsBySeries(
  items: ExplainerSidebarItem[],
  seriesTitle: string,
): ExplainerSidebarItem[] {
  const target = (seriesTitle || "").trim();
  if (!target) return items;
  return items.filter((item) => (item.series_title || "").trim() === target);
}

export function groupSidebarItemsBySeries(
  items: ExplainerSidebarItem[],
): Array<{ series: string; items: ExplainerSidebarItem[] }> {
  const groups: Array<{ series: string; items: ExplainerSidebarItem[] }> = [];
  const bySeries = new Map<string, ExplainerSidebarItem[]>();
  for (const item of items) {
    const series = item.series_title || "科普系列";
    let bucket = bySeries.get(series);
    if (!bucket) {
      bucket = [];
      bySeries.set(series, bucket);
      groups.push({ series, items: bucket });
    }
    bucket.push(item);
  }
  return groups;
}
