import { Activity, Menu, Search } from "lucide-react";
import { normalizeEnvTab } from "../environment/types";
import { useStudio } from "../../context/StudioContext";
import { formatExplainerTopbarLabel } from "../../lib/explainer";
import { cn, dateLabel } from "../../lib/format";
import { formatNewsTaskBadge } from "../../lib/news";
import type { EnvTabId } from "../../lib/types";

const ENV_TAB_TITLES: Record<EnvTabId, string> = {
  overview: "环境与健康",
  llm: "写稿大模型",
  tts: "语音合成与音色",
  sources: "频道、栏目与信源",
  integrations: "第三方素材与 API",
  accounts: "发布账号",
  schedule: "定时排班",
  storage: "存储与清理",
  advanced: "网络与高级运维",
};

export function Topbar() {
  const {
    workspace,
    view,
    envTab,
    activeChannel,
    edition,
    newsSidebarItems,
    pendingNewsTaskId,
    tasks,
    activeExplainerSeries,
    explainerScript,
    explainerSeriesItems,
    explainerCurrentId,
    explainerActiveJob,
    setCommandPaletteOpen,
    setGlobalTasksOpen,
    setMobileSidebarOpen,
    batchActiveCounts,
    navigateToView,
  } = useStudio();

  const activeExpEp = explainerSeriesItems.find(
    (e) => e.episode_id === explainerCurrentId,
  );
  const expNum = explainerScript?.episode_number || activeExpEp?.episode_number || "";

  const activePendingNews = pendingNewsTaskId
    ? newsSidebarItems.find(
        (i) =>
          i.is_pending &&
          (i.active_task?.id === pendingNewsTaskId || i.failed_task?.id === pendingNewsTaskId),
      )
    : null;

  let crumbGroup = activeChannel.label;
  let crumbPage = activePendingNews
    ? `${activePendingNews.date ? dateLabel(activePendingNews.date) : "新期"}（准备中）`
    : edition
      ? dateLabel(edition.date)
      : "期号工作区";
  if (view === "environment") {
    crumbGroup = "设置与环境";
    crumbPage = ENV_TAB_TITLES[normalizeEnvTab(envTab)] || "环境与健康";
  } else if (view === "batch") {
    crumbGroup = "全局系统";
    crumbPage = "批量工作台";
  } else if (view === "tasks") {
    crumbGroup = "全局系统";
    crumbPage = "任务中心";
  } else if (workspace === "explainer") {
    crumbGroup = activeExplainerSeries.title || "科普动画工坊";
    crumbPage = expNum ? `EP${expNum}` : "剧集工作区";
  }

  // Dynamic task status across News + Explainer
  const liveNews =
    tasks.find((t) => t.state === "running") || tasks.find((t) => t.state === "queued");
  const failedNews = !liveNews && tasks[0]?.state === "failed";
  const liveExp =
    explainerActiveJob &&
    (explainerActiveJob.state === "running" || explainerActiveJob.state === "queued")
      ? explainerActiveJob
      : null;
  const failedExp = !liveExp && explainerActiveJob?.state === "failed";

  let pillTone: "ready" | "running" | "error" = "ready";
  let pillLabel = "";
  let pillIsBatch = false;

  if (batchActiveCounts.running > 0 || batchActiveCounts.queued > 0) {
    pillTone = "running";
    pillLabel = `批量任务执行中 (${batchActiveCounts.running + batchActiveCounts.queued})`;
    pillIsBatch = true;
  } else if (batchActiveCounts.paused > 0) {
    pillTone = "running";
    pillLabel = `批量任务已暂停 (${batchActiveCounts.paused})`;
    pillIsBatch = true;
  } else if (liveExp && (view === "explainer" || !liveNews)) {
    pillTone = "running";
    pillLabel = formatExplainerTopbarLabel(liveExp);
  } else if (liveNews) {
    pillTone = "running";
    pillLabel = formatNewsTaskBadge(liveNews);
  } else if (failedExp && view === "explainer") {
    pillTone = "error";
    pillLabel = "科普任务异常";
  } else if (failedNews) {
    pillTone = "error";
    pillLabel = "资讯任务异常";
  } else if (failedExp) {
    pillTone = "error";
    pillLabel = "科普任务异常";
  }

  return (
    <header className="header-glass z-20 flex h-12 w-full min-w-0 shrink-0 items-center justify-between gap-3 border-b border-[var(--edge)] px-4 select-none lg:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
        <button
          type="button"
          onClick={() => setMobileSidebarOpen(true)}
          aria-label="打开导航栏"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] lg:hidden"
        >
          <Menu className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-[12px] text-[var(--muted)]">
          <span className="shrink-0">{crumbGroup}</span>
          <span className="text-[var(--crumb-sep)]" aria-hidden="true">
            ›
          </span>
          <strong className="min-w-0 truncate text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--ink)]">
            {crumbPage}
          </strong>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          aria-label="打开快捷指令面板"
          className="inline-flex h-[30px] items-center gap-2 rounded-full border border-[var(--edge-strong)] bg-[var(--surface)] px-2.5 text-[12px] text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] xl:w-[200px] xl:justify-between xl:px-3"
        >
          <span className="flex items-center gap-1.5">
            <Search className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">搜索 / 跳转...</span>
          </span>
          <kbd className="hidden rounded bg-[var(--surface-sub)] px-1.5 py-[1px] font-[var(--mono)] text-[10.5px] font-semibold text-[var(--muted)] xl:inline">
            ⌘K
          </kbd>
        </button>

        {pillTone === "ready" ? (
          <button
            type="button"
            id="live-status-pill"
            onClick={() => setGlobalTasksOpen(true)}
            title="后台任务队列"
            aria-label="后台任务队列"
            className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-full border border-[var(--edge-strong)] bg-[var(--surface)] text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <Activity className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button
            type="button"
            id="live-status-pill"
            onClick={() =>
              pillIsBatch ? void navigateToView("batch") : setGlobalTasksOpen(true)
            }
            title={pillIsBatch ? "前往批量工作台查看进度" : "打开全站任务中心抽屉"}
            className={cn(
              "inline-flex h-[30px] items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-semibold whitespace-nowrap transition",
              pillTone === "running"
                ? "border-[var(--accent)]/25 bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "border-[var(--red)]/25 bg-[var(--red-soft)] text-[var(--red)]",
            )}
          >
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                pillTone === "running"
                  ? "animate-pulse bg-[var(--accent)]"
                  : "bg-[var(--red)]",
              )}
            />
            <span>{pillLabel}</span>
          </button>
        )}
      </div>
    </header>
  );
}
