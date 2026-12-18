import { formatSeconds } from "../../lib/format";
import type {
  BatchFailurePolicy,
  BatchItemTemplate,
  BatchPublishPolicy,
  BatchRuntimePolicy,
  BatchTaskType,
  BilibiliBatchPublishMode,
} from "../../lib/types";
import type { PillTone } from "../ui/Primitives";

export const BATCH_TASK_TYPE_LABELS: Record<BatchTaskType, string> = {
  news_prepare: "资讯备稿",
  news_produce: "资讯制片与发布",
  news_publish: "资讯已有成片补发",
  leaderboard_fetch: "大模型榜单抓取",
  leaderboard_produce: "大模型周榜出片",
  explainer_generate: "科普 / GitHub 策划制片",
  explainer_build: "科普已有剧集渲染",
  explainer_publish: "科普成片投稿 B 站",
};

export const BILI_MODE_LABELS: Record<BilibiliBatchPublishMode, string> = {
  public: "立即公开",
  only_self: "仅自己可见",
  scheduled: "错峰定时",
};

export const FAILURE_POLICY_LABELS: Record<BatchFailurePolicy, string> = {
  continue_on_error: "单条失败继续执行其余任务",
  pause_on_error: "单条失败自动暂停队列",
  stop_on_error: "单条失败停止并跳过后续",
};

export const BATCH_RUN_STATE_LABELS: Record<string, string> = {
  queued: "排队中",
  running: "串行执行中",
  paused: "已暂停",
  done: "已完成",
  partial_failed: "部分失败",
  failed: "失败",
  cancelled: "已中止",
};

export const BATCH_ITEM_STATE_LABELS: Record<string, string> = {
  pending: "待执行",
  queued: "排队中",
  running: "执行中",
  paused: "已暂停",
  done: "已完成",
  failed: "失败",
  skipped: "已跳过",
  cancelled: "已中止",
};

export function batchStateTone(state: string): PillTone {
  if (state === "done") return "ready";
  if (state === "running" || state === "queued") return "working";
  if (state === "paused" || state === "partial_failed") return "dirty";
  if (state === "failed") return "error";
  return "neutral";
}

export function isBatchRunLive(state?: string | null): boolean {
  return state === "queued" || state === "running" || state === "paused";
}

export function defaultPublishPolicy(): BatchPublishPolicy {
  return {
    bilibili: {
      publish_mode: "public",
      tid: null,
      tid_v2: null,
      copyright: null,
      source: "",
      section_id: null,
      include_chapters: null,
      no_reprint: null,
      desc_mode: null,
      dynamic: "",
      submit: null,
      line: null,
      limit: null,
      extra_fields: "",
      force: false,
      stagger_start: "",
      stagger_interval_minutes: 240,
      cooldown_sec: 20,
    },
    auto_generate_titles: true,
    export_douyin_bundle: true,
  };
}

export function defaultRuntimePolicy(): BatchRuntimePolicy {
  return {
    execution_mode: "serial",
    failure_policy: "continue_on_error",
    task_timeout_sec: 2400,
  };
}

export function makeBatchItem(
  partial: Partial<BatchItemTemplate> & { task_type: BatchTaskType },
): BatchItemTemplate {
  const id = `it_${Math.random().toString(36).slice(2, 10)}`;
  const supportsPublish =
    partial.task_type !== "news_prepare" && partial.task_type !== "leaderboard_fetch";
  return {
    id,
    enabled: true,
    label: "",
    channel: partial.task_type.startsWith("leaderboard_") ? "leaderboards" : "ai",
    day_mode: "today",
    fixed_day: null,
    lang: "zh",
    targets: ["bilibili"],
    reuse_existing_edition: true,
    edition_ref: "latest",
    fetch_first: true,
    refresh_titles: false,
    prompt: "",
    repo_url: null,
    series_id: null,
    series_title: null,
    editorial_preset: null,
    episode_id: null,
    target_duration_sec: 180,
    speaker: null,
    tts_provider: null,
    auto_source_media: true,
    capture_screenshot: true,
    auto_build: true,
    force_render: false,
    verify_frames: true,
    visual_style: null,
    studio_character: null,
    publish_targets: supportsPublish ? ["bilibili"] : [],
    bilibili_overrides: {},
    ...partial,
  };
}

export function formatShortTimestamp(iso?: string | null): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

export function formatDurationBetween(
  startIso?: string | null,
  endIso?: string | null,
): string {
  if (!startIso) return "";
  const startMs = Date.parse(startIso);
  if (!Number.isFinite(startMs)) return "";
  const endMs = endIso ? Date.parse(endIso) : Date.now();
  if (!Number.isFinite(endMs)) return "";
  return formatSeconds(Math.max(0, Math.round((endMs - startMs) / 1000)));
}
