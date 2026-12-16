import type { EditionSummary, TaskItem } from "./types";

export const NEWS_KIND_LABELS: Record<string, string> = {
  daily: "制作平台成片",
  prepare: "拉取并编撰稿件",
  translate: "补写英文口播稿",
  render: "合成视频成片",
  voice: "单条重新配音",
  voice_all: "全期批量配音",
  publish_bilibili: "投稿到 B 站",
  publish_youtube: "上传到 YouTube",
};

export const NEWS_STEP_LABELS: Record<string, string> = {
  collect: "采集日报信源",
  write: "撰写口播稿",
  evidence: "抓取原文证据截图",
  voice: "生成口播配音",
  render: "合成画面与字幕",
  verify: "校验成片质量",
  titles: "生成发布标题与简介",
  check: "校验凭据与素材",
  upload: "上传视频并提交",
  finalize: "处理附加素材与记录",
};

export const NEWS_STEP_SHORT: Record<string, string> = {
  collect: "采集中",
  write: "写稿中",
  evidence: "截图中",
  voice: "配音中",
  render: "渲染中",
  verify: "校验中",
  titles: "拟题中",
  check: "校验中",
  upload: "上传中",
  finalize: "收尾中",
};

export const NEWS_KIND_SHORT: Record<string, string> = {
  daily: "一键制片",
  prepare: "拉取编撰",
  translate: "翻译英文",
  voice: "配音中",
  voice_all: "批量配音",
  render: "合成成片",
  publish_bilibili: "投稿 B 站",
  publish_youtube: "上传 YT",
};

export interface NewsSidebarItem {
  key: string;
  edition_id: string | null;
  date: string;
  is_pending: boolean;
  edition: EditionSummary | null;
  active_task: TaskItem | null;
  failed_task: TaskItem | null;
}

export function isNewsTaskLive(task?: TaskItem | null): boolean {
  return Boolean(task && (task.state === "running" || task.state === "queued"));
}

export function shortDateBadge(iso?: string | null): string {
  const m = String(iso || "").match(/^\d{4}-(\d{2}-\d{2})/);
  return m ? m[1] : iso || "--";
}

export function shortEditionSuffix(editionId?: string | null): string {
  const raw = String(editionId || "");
  const parts = raw.split("_");
  if (parts.length < 2) return "";
  return parts[parts.length - 1].slice(0, 4);
}

export function formatNewsTaskBadge(task: TaskItem): string {
  if (task.state === "failed") return "失败";
  if (task.state === "cancelled") return "已取消";
  if (task.state === "queued") return "排队中";
  if (task.state === "done") return "已完成";

  const entries = Object.entries(task.steps || {});
  const running = entries.find(([, s]) => s.state === "running");
  if (running) {
    const [key, step] = running;
    const short = NEWS_STEP_SHORT[key] || NEWS_STEP_LABELS[key] || key;
    if (step.total && step.total > 1 && (step.done || 0) > 0) {
      return `${short} ${step.done}/${step.total}`;
    }
    return short;
  }
  return NEWS_KIND_SHORT[task.kind] || task.kind;
}

export function getNewsTaskPercent(task: TaskItem): number | null {
  if (task.state === "done") return 100;
  if (task.state === "failed" || task.state === "cancelled") return null;
  const entries = Object.values(task.steps || {});
  if (!entries.length) return null;
  const doneCount = entries.filter((s) => s.state === "done").length;
  const running = entries.find((s) => s.state === "running");
  const extra =
    running && running.total && running.total > 0
      ? Math.min(1, Math.max(0, (running.done || 0) / running.total))
      : 0;
  return Math.min(98, Math.max(5, Math.round(((doneCount + extra) / entries.length) * 100)));
}

export function resolveTaskEditionId(task: TaskItem): string {
  if (task.edition) return task.edition;
  if (task.result && typeof task.result.edition === "string") return task.result.edition;
  return "";
}

export function buildNewsSidebarItems(
  library: EditionSummary[],
  tasks: TaskItem[],
  dismissedTaskIds: Set<string>,
): NewsSidebarItem[] {
  const persistedIds = new Set(library.map((e) => e.id));

  // Map latest live / failed tasks that explicitly target a persisted edition
  const activeByEdition = new Map<string, TaskItem>();
  const failedByEdition = new Map<string, TaskItem>();

  for (const task of tasks) {
    const eid = resolveTaskEditionId(task);
    if (!eid || !persistedIds.has(eid)) continue;
    if (isNewsTaskLive(task)) {
      if (!activeByEdition.has(eid)) activeByEdition.set(eid, task);
    } else if (task.state === "failed" && !dismissedTaskIds.has(task.id)) {
      if (!failedByEdition.has(eid)) failedByEdition.set(eid, task);
    }
  }

  // Synthesize pending virtual items for newly created editions not yet persisted on disk
  const pendingItems: NewsSidebarItem[] = [];
  for (const task of tasks) {
    const eid = resolveTaskEditionId(task);
    if (eid && persistedIds.has(eid)) continue;
    if (task.kind !== "prepare" && task.kind !== "daily") continue;

    const live = isNewsTaskLive(task);
    const failed = !live && task.state === "failed" && !dismissedTaskIds.has(task.id);
    if (!live && !failed) continue;

    pendingItems.push({
      key: `pending:${task.id}`,
      edition_id: null,
      date: task.day || "",
      is_pending: true,
      edition: null,
      active_task: live ? task : null,
      failed_task: failed ? task : null,
    });
  }

  const persistedItems: NewsSidebarItem[] = library.map((ed) => {
    const active = activeByEdition.get(ed.id) || null;
    const failed = active ? null : failedByEdition.get(ed.id) || null;
    return {
      key: ed.id,
      edition_id: ed.id,
      date: ed.date,
      is_pending: false,
      edition: ed,
      active_task: active,
      failed_task: failed,
    };
  });

  return [...pendingItems, ...persistedItems];
}
