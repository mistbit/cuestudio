import {
  Activity,
  Command,
  Cpu,
  Film,
  Keyboard,
  Layers,
  Moon,
  Pencil,
  Plus,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import {
  formatExplainerJobBadge,
  getExplainerJobPercent,
  isExplainerJobLive,
} from "../../lib/explainer";
import { cn, dateLabel } from "../../lib/format";
import {
  formatNewsTaskBadge,
  getNewsTaskPercent,
  shortDateBadge,
  shortEditionSuffix,
} from "../../lib/news";
import { BrandLogo } from "../ui/BrandLogo";

export function Sidebar() {
  const {
    theme,
    toggleTheme,
    workspace,
    view,
    navigateToView,
    switchWorkspace,
    channels,
    channelActive,
    currentChannel,
    activeChannel,
    library,
    newsSidebarItems,
    pendingNewsTaskId,
    selectPendingNewsTask,
    deleteNewsEdition,
    deleteNewsTask,
    edition,
    tasks,
    switchChannel,
    openNewsChannelModal,
    setEditionDrawerOpen,
    explainerSeries,
    activeExplainerSeries,
    explainerSeriesItems,
    explainerSidebarItems,
    explainerCurrentId,
    explainerJobs,
    switchExplainerSeries,
    openExplainerSeriesModal,
    selectExplainerEpisode,
    deleteExplainerEpisode,
    dismissExplainerJob,
    triggerExplainerPrompt,
    envHealthy,
    setLogsOpen,
    setShortcutsOpen,
    setCommandPaletteOpen,
    mobileSidebarOpen,
    setMobileSidebarOpen,
    batchActiveCounts,
    notice,
  } = useStudio();

  const isGlobalView = view === "environment" || view === "tasks" || view === "batch";
  const activeNewsTaskCount = tasks.filter(
    (t) => t.state === "running" || t.state === "queued",
  ).length;
  const activeExplainerJobCount = explainerJobs.filter(isExplainerJobLive).length;
  const totalActiveTasks = activeNewsTaskCount + activeExplainerJobCount;
  const hasActiveNewsTask = activeNewsTaskCount > 0;
  const hasActiveExplainerJob = activeExplainerJobCount > 0;

  const newsDateCounts = new Map<string, number>();
  for (const it of newsSidebarItems) {
    if (it.date) newsDateCounts.set(it.date, (newsDateCounts.get(it.date) || 0) + 1);
  }

  const handleAction = (fn: () => Promise<unknown>) => {
    void fn()
      .then((res) => {
        if (res !== false) setMobileSidebarOpen(false);
      })
      .catch((e) => {
        if (e instanceof Error) notice(e.message);
      });
  };

  return (
    <>
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/35 backdrop-blur-[4px] lg:hidden"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}

      <aside
        aria-label="主导航"
        className={cn(
          "apple-glass fixed inset-y-0 left-0 z-40 flex w-[236px] shrink-0 flex-col border-r border-[var(--edge)] select-none transition-transform duration-200 lg:static lg:h-full lg:translate-x-0 lg:transition-none",
          mobileSidebarOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full",
        )}
      >
        {/* Brand Header */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--edge)] px-3.5">
          <a
            href="#/"
            onClick={(e) => {
              e.preventDefault();
              handleAction(() => switchWorkspace("news"));
            }}
            className="flex min-w-0 items-center gap-2.5 text-[var(--ink)] no-underline"
          >
            <BrandLogo size={34} />
            <div className="flex min-w-0 flex-col">
              <strong className="truncate text-[14px] leading-tight font-bold tracking-[-0.02em]">
                CueStudio
              </strong>
              <span className="truncate text-[11px] leading-tight font-medium text-[var(--muted)]">
                AI 视频制片工作室
              </span>
            </div>
          </a>
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="关闭导航栏"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Dual Workspace Switcher */}
        <div className="shrink-0 px-3 pt-2.5 pb-1">
          <div
            role="tablist"
            aria-label="切换制片工坊"
            className="grid w-full grid-cols-2 gap-0.5 rounded-[11px] bg-[var(--seg-track)] p-[3px]"
          >
            <button
              id="ws-news-btn"
              type="button"
              role="tab"
              aria-selected={workspace === "news"}
              onClick={() => handleAction(() => switchWorkspace("news"))}
              className={cn(
                "flex h-[30px] items-center justify-center gap-1.5 rounded-[8px] px-2 text-[12.5px] whitespace-nowrap transition",
                workspace === "news"
                  ? "bg-[var(--seg-active)] font-semibold text-[var(--ink)] shadow-[var(--seg-shadow)]"
                  : "font-medium text-[var(--muted)] hover:text-[var(--ink)]",
              )}
            >
              <Film className="h-3.5 w-3.5 shrink-0" />
              <span>资讯简报</span>
              {workspace !== "news" && hasActiveNewsTask && (
                <span
                  className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]"
                  aria-label="后台制作中"
                />
              )}
            </button>

            <button
              id="ws-explainer-btn"
              type="button"
              role="tab"
              aria-selected={workspace === "explainer"}
              onClick={() => handleAction(() => switchWorkspace("explainer"))}
              className={cn(
                "flex h-[30px] items-center justify-center gap-1.5 rounded-[8px] px-2 text-[12.5px] whitespace-nowrap transition",
                workspace === "explainer"
                  ? "bg-[var(--seg-active)] font-semibold text-[var(--ink)] shadow-[var(--seg-shadow)]"
                  : "font-medium text-[var(--muted)] hover:text-[var(--ink)]",
              )}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>科普动画</span>
              {workspace !== "explainer" && hasActiveExplainerJob && (
                <span
                  className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]"
                  aria-label="后台制作中"
                />
              )}
              {explainerSidebarItems.length > 0 && (
                <span
                  className={cn(
                    "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1.5 text-[10.5px] leading-none font-semibold",
                    workspace === "explainer"
                      ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                      : "bg-[var(--surface-hover)] text-[var(--muted)]",
                  )}
                >
                  {explainerSidebarItems.length}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Dynamic Scope Navigation (Symmetric Matrix + Works List for Both Workspaces) */}
        <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 py-3">
          {workspace === "news" ? (
            <div id="sidebar-news-pane" className="flex flex-col gap-4">
              {/* Top Section: Channel Matrix (symmetric with Explainer Series Matrix) */}
              {channels.length > 0 && (
                <div>
                  <div className="flex items-center justify-between gap-2 px-3 pb-1.5">
                    <span className="text-[11px] font-semibold tracking-[0.04em] text-[var(--muted)] uppercase">
                      频道矩阵
                    </span>
                    <button
                      type="button"
                      onClick={() => openNewsChannelModal(null)}
                      className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
                    >
                      <Plus className="h-3 w-3" />
                      <span>新建</span>
                    </button>
                  </div>
                  <div className="flex flex-col gap-0.5" role="group" aria-label="频道切换">
                    {channels.map((ch) => {
                      const isCurrent = ch.id === currentChannel;
                      const busy = channelActive[ch.id] || 0;
                      return (
                        <div key={ch.id} className="group relative flex items-center">
                          <button
                            type="button"
                            aria-pressed={isCurrent && !isGlobalView}
                            onClick={() => handleAction(() => switchChannel(ch.id))}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-[7px] text-left text-[13px] transition",
                              isCurrent && !isGlobalView
                                ? "bg-[var(--surface)] font-semibold text-[var(--ink)] shadow-[0_1px_3px_rgba(0,0,0,0.08),0_0_0_1px_var(--edge)] dark:bg-white/11"
                                : isCurrent && isGlobalView
                                  ? "bg-black/[0.045] font-medium text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--edge)] dark:bg-white/[0.06]"
                                  : "font-medium text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full ring-2 ring-black/5 dark:ring-white/10"
                                style={{ background: ch.accent || "#007aff" }}
                              />
                              <span className="truncate">{ch.label}</span>
                            </span>
                            <span className="flex shrink-0 items-center gap-1 group-hover:pr-5">
                              {busy > 0 && (
                                <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[11px] leading-none font-semibold text-white">
                                  {busy}
                                </span>
                              )}
                            </span>
                          </button>

                          <button
                            type="button"
                            title={`管理频道「${ch.label}」`}
                            aria-label={`管理频道「${ch.label}」`}
                            onClick={(e) => {
                              e.stopPropagation();
                              openNewsChannelModal(ch);
                            }}
                            className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md text-[var(--muted)] opacity-0 transition group-hover:opacity-100 focus:opacity-100 hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Bottom Section: Active Channel Editions List (symmetric with Explainer Episodes) */}
              <div>
                <div className="flex items-center justify-between gap-2 px-3 pb-1.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 text-[11px] font-semibold tracking-[0.04em] text-[var(--muted)] uppercase">
                      当前频道
                    </span>
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: activeChannel.accent || "#007aff" }}
                    />
                    <span className="truncate text-[11px] font-semibold text-[var(--muted)]">
                      {activeChannel.label}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEditionDrawerOpen(true);
                      setMobileSidebarOpen(false);
                    }}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
                  >
                    <Plus className="h-3 w-3" />
                    <span>新期</span>
                  </button>
                </div>

                <div
                  className="flex flex-col gap-1"
                  role="list"
                  aria-label={`${activeChannel.label} 期号列表`}
                >
                  {newsSidebarItems.length === 0 ? (
                    <div className="mx-1 rounded-[10px] border border-dashed border-[var(--edge-strong)] p-3 text-center text-[12px] leading-relaxed text-[var(--muted)]">
                      该频道暂无期号，点击右上角「+ 新期」按日期拉取稿件或一键制片
                    </div>
                  ) : (
                    <>
                      {newsSidebarItems.slice(0, 14).map((item) => {
                        const activeTask = item.active_task;
                        const failedTask = item.failed_task;
                        const isRunning = Boolean(activeTask);
                        const canDismiss = Boolean(!activeTask && failedTask && item.is_pending);
                        const pendingTaskId = activeTask?.id || failedTask?.id || null;
                        const isCurrent = item.is_pending
                          ? Boolean(pendingTaskId && pendingTaskId === pendingNewsTaskId)
                          : !pendingNewsTaskId && item.edition_id === edition?.id;
                        const pct = activeTask ? getNewsTaskPercent(activeTask) : null;

                        return (
                          <div
                            key={item.key}
                            role="listitem"
                            className={cn("group relative", item.is_pending && "apple-fade")}
                          >
                            <button
                              type="button"
                              aria-current={isCurrent && !isGlobalView ? "true" : undefined}
                              onClick={() =>
                                handleAction(async () => {
                                  if (item.is_pending && pendingTaskId) {
                                    await selectPendingNewsTask(pendingTaskId);
                                  } else if (item.edition_id) {
                                    await switchWorkspace("news", {
                                      editionId: item.edition_id,
                                    });
                                  }
                                })
                              }
                              className={cn(
                                "relative flex w-full flex-col gap-1 overflow-hidden rounded-[10px] px-2.5 py-2 text-left transition",
                                isCurrent && !isGlobalView
                                  ? "bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_3px_rgba(0,0,0,0.08),0_0_0_1px_var(--edge)] dark:bg-white/11"
                                  : isCurrent && isGlobalView
                                    ? "bg-black/[0.045] text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--edge)] dark:bg-white/[0.06]"
                                    : "text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                                item.is_pending &&
                                  isRunning &&
                                  "ring-1 ring-[var(--accent)]/35",
                                item.is_pending &&
                                  failedTask &&
                                  !isRunning &&
                                  "ring-1 ring-[var(--red)]/35",
                              )}
                            >
                              <div
                                className={cn(
                                  "flex items-center justify-between gap-1.5",
                                  canDismiss
                                    ? "pr-5"
                                    : !item.is_pending &&
                                      !isRunning &&
                                      "group-hover:pr-6 group-focus-within:pr-6",
                                )}
                              >
                                <span
                                  className={cn(
                                    "font-[var(--mono)] text-[10.5px] font-bold tabular-nums",
                                    isRunning || (isCurrent && !isGlobalView)
                                      ? "text-[var(--accent-text)]"
                                      : "text-[var(--muted)]",
                                  )}
                                >
                                  {shortDateBadge(item.date)}
                                  {!item.is_pending &&
                                  (newsDateCounts.get(item.date) || 0) > 1 &&
                                  shortEditionSuffix(item.edition_id)
                                    ? ` · ${shortEditionSuffix(item.edition_id)}`
                                    : ""}
                                </span>

                                {activeTask ? (
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)] ring-2 ring-[var(--accent)]/25" />
                                    <span className="truncate text-[10px] font-semibold text-[var(--accent-text)] tabular-nums">
                                      {formatNewsTaskBadge(activeTask)}
                                    </span>
                                  </div>
                                ) : failedTask ? (
                                  <div className="flex items-center gap-1">
                                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--red)]" />
                                    <span className="text-[10px] font-semibold text-[var(--red)]">
                                      失败
                                    </span>
                                  </div>
                                ) : (
                                  <span
                                    className={cn(
                                      "h-1.5 w-1.5 rounded-full",
                                      isCurrent ? "bg-[var(--green-dot)]" : "bg-[var(--tertiary)]",
                                    )}
                                  />
                                )}
                              </div>

                              <span
                                className={cn(
                                  "truncate text-[12.5px] leading-snug",
                                  isCurrent ? "font-semibold" : "font-medium",
                                )}
                              >
                                {item.date ? dateLabel(item.date) : "新一期资讯"}
                              </span>

                              {activeTask && (
                                <div
                                  aria-hidden="true"
                                  className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[var(--accent)]/15"
                                >
                                  {pct !== null ? (
                                    <div
                                      className="h-full bg-[var(--accent)] transition-all duration-500"
                                      style={{ width: `${pct}%` }}
                                    />
                                  ) : (
                                    <div className="cue-indeterminate h-full rounded-full bg-[var(--accent)]" />
                                  )}
                                </div>
                              )}
                            </button>

                            {canDismiss && failedTask && (
                              <button
                                type="button"
                                title="删除失败任务"
                                aria-label={`删除失败任务 ${item.date}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void deleteNewsTask(failedTask.id);
                                }}
                                className="absolute top-1.5 right-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            )}

                            {!item.is_pending &&
                              !isRunning &&
                              !(canDismiss && failedTask) &&
                              item.edition_id && (
                                <button
                                  type="button"
                                  title="删除期号"
                                  aria-label={`删除期号 ${item.date || item.edition_id}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void deleteNewsEdition(item.edition_id!, {
                                      date: item.date,
                                    });
                                  }}
                                  className="absolute top-1.5 right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md bg-[var(--surface)]/90 text-[var(--muted)] opacity-0 shadow-xs transition group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                          </div>
                        );
                      })}

                      {library.length > 14 && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditionDrawerOpen(true);
                            setMobileSidebarOpen(false);
                          }}
                          className="mt-1 rounded-[8px] px-2.5 py-1.5 text-center text-[11.5px] font-medium text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                        >
                          查看全部 {library.length} 期归档…
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div id="sidebar-explainer-pane" className="flex flex-col gap-4">
              {/* Top Section: Series Matrix */}
              <div>
                <div className="flex items-center justify-between gap-2 px-3 pb-1.5">
                  <span className="text-[11px] font-semibold tracking-[0.04em] text-[var(--muted)] uppercase">
                    栏目矩阵
                  </span>
                  <button
                    type="button"
                    onClick={() => openExplainerSeriesModal(null)}
                    className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
                  >
                    <Plus className="h-3 w-3" />
                    <span>新建</span>
                  </button>
                </div>

                <div className="flex flex-col gap-0.5" role="group" aria-label="栏目切换">
                  {explainerSeries.map((series) => {
                    const isCurrent = series.id === activeExplainerSeries.id;
                    const busyCount = explainerSidebarItems.filter(
                      (i) =>
                        (i.series_title || "").trim() === series.title.trim() &&
                        Boolean(i.active_job),
                    ).length;
                    const epCount = explainerSidebarItems.filter(
                      (i) => (i.series_title || "").trim() === series.title.trim(),
                    ).length;

                    return (
                      <div key={series.id} className="group relative flex items-center">
                        <button
                          type="button"
                          aria-pressed={isCurrent && !isGlobalView}
                          onClick={() => handleAction(() => switchExplainerSeries(series.id))}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-[7px] text-left text-[13px] transition",
                            isCurrent && !isGlobalView
                              ? "bg-[var(--surface)] font-semibold text-[var(--ink)] shadow-[0_1px_3px_rgba(0,0,0,0.08),0_0_0_1px_var(--edge)] dark:bg-white/11"
                              : isCurrent && isGlobalView
                                ? "bg-black/[0.045] font-medium text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--edge)] dark:bg-white/[0.06]"
                                : "font-medium text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full ring-2 ring-black/5 dark:ring-white/10"
                              style={{ background: series.accent || "#007aff" }}
                            />
                            <span className="truncate">{series.title}</span>
                            {series.editorial_preset === "counterintuitive" && (
                              <span className="shrink-0 rounded bg-[#ff3b30]/12 px-1 py-0.2 text-[9.5px] font-semibold text-[#ff3b30]">
                                破案
                              </span>
                            )}
                            {series.editorial_preset === "oss_alt" && (
                              <span className="shrink-0 rounded bg-[#34c759]/14 px-1 py-0.2 text-[9.5px] font-semibold text-[#1f9d45] dark:text-[#4ade80]">
                                平替
                              </span>
                            )}
                          </span>

                          <span className="flex shrink-0 items-center gap-1 group-hover:pr-5">
                            {busyCount > 0 ? (
                              <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--accent)] px-1.5 text-[11px] leading-none font-semibold text-white">
                                {busyCount}
                              </span>
                            ) : (
                              <span className="font-[var(--mono)] text-[11px] text-[var(--muted)] tabular-nums">
                                {epCount}
                              </span>
                            )}
                          </span>
                        </button>

                        <button
                          type="button"
                          title={`编辑栏目「${series.title}」`}
                          aria-label={`编辑栏目「${series.title}」`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openExplainerSeriesModal(series);
                          }}
                          className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md text-[var(--muted)] opacity-0 transition group-hover:opacity-100 focus:opacity-100 hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Bottom Section: Active Series Episodes */}
              <div>
                <div className="flex items-center justify-between gap-2 px-3 pb-1.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 text-[11px] font-semibold tracking-[0.04em] text-[var(--muted)] uppercase">
                      当前栏目
                    </span>
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: activeExplainerSeries.accent || "#007aff" }}
                    />
                    <span className="truncate text-[11px] font-semibold text-[var(--muted)]">
                      {activeExplainerSeries.title}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      handleAction(async () => {
                        if (view !== "explainer") await switchWorkspace("explainer");
                        triggerExplainerPrompt({ mode: "new", text: "" });
                        setMobileSidebarOpen(false);
                      })
                    }
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
                  >
                    <Plus className="h-3 w-3" />
                    <span>新建</span>
                  </button>
                </div>

                <div
                  className="flex flex-col gap-1"
                  role="list"
                  aria-label={`${activeExplainerSeries.title} 剧集列表`}
                >
                  {explainerSeriesItems.length === 0 ? (
                    <div className="mx-1 rounded-[10px] border border-dashed border-[var(--edge-strong)] p-3 text-center text-[12px] leading-relaxed text-[var(--muted)]">
                      {activeExplainerSeries.kind === "github_repo"
                        ? "该栏目暂无剧集，在下方粘贴 GitHub 仓库链接即可生成"
                        : activeExplainerSeries.editorial_preset === "oss_alt"
                          ? "该栏目暂无剧集，可粘贴 GitHub 项目或输入平替主题生成"
                          : activeExplainerSeries.editorial_preset === "counterintuitive"
                            ? "该栏目暂无剧集，在下方输入反常识痛点即可生成破案科普"
                            : "该栏目暂无剧集，点击右上角「+ 新建」或使用 AI 导演生成"}
                    </div>
                  ) : (
                    explainerSeriesItems.map((item) => {
                      const isCurrent = item.episode_id === explainerCurrentId;
                      const activeJob = item.active_job;
                      const failedJob = item.failed_job;
                      const isRunning = Boolean(activeJob);
                      const canDismiss = Boolean(!activeJob && failedJob && item.is_pending);
                      const pct = activeJob ? getExplainerJobPercent(activeJob) : null;

                      return (
                        <div
                          key={item.episode_id}
                          role="listitem"
                          className={cn("group relative", item.is_pending && "apple-fade")}
                        >
                          <button
                            type="button"
                            aria-current={isCurrent && !isGlobalView ? "true" : undefined}
                            onClick={() =>
                              handleAction(async () => {
                                if (view !== "explainer") {
                                  await switchWorkspace("explainer", {
                                    episodeId: item.episode_id,
                                  });
                                } else {
                                  await selectExplainerEpisode(item.episode_id);
                                }
                                setMobileSidebarOpen(false);
                              })
                            }
                            className={cn(
                              "relative flex w-full flex-col gap-1 overflow-hidden rounded-[10px] px-2.5 py-2 text-left transition",
                              isCurrent && !isGlobalView
                                ? "bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_3px_rgba(0,0,0,0.08),0_0_0_1px_var(--edge)] dark:bg-white/11"
                                : isCurrent && isGlobalView
                                  ? "bg-black/[0.045] text-[var(--ink)] shadow-[inset_0_0_0_1px_var(--edge)] dark:bg-white/[0.06]"
                                  : "text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                              item.is_pending &&
                                isRunning &&
                                "ring-1 ring-[var(--accent)]/35",
                              item.is_pending &&
                                failedJob &&
                                !isRunning &&
                                "ring-1 ring-[var(--red)]/35",
                            )}
                          >
                            <div
                              className={cn(
                                "flex items-center justify-between gap-1.5",
                                canDismiss
                                  ? "pr-5"
                                  : !item.is_pending &&
                                    !isRunning &&
                                    "group-hover:pr-6 group-focus-within:pr-6",
                              )}
                            >
                              <span
                                className={cn(
                                  "font-[var(--mono)] text-[10.5px] font-bold",
                                  isRunning || (isCurrent && !isGlobalView)
                                    ? "text-[var(--accent-text)]"
                                    : "text-[var(--muted)]",
                                )}
                              >
                                EP{item.episode_number || "--"}
                              </span>

                              {activeJob ? (
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)] ring-2 ring-[var(--accent)]/25" />
                                  <span className="truncate text-[10px] font-semibold text-[var(--accent-text)] tabular-nums">
                                    {formatExplainerJobBadge(activeJob)}
                                  </span>
                                </div>
                              ) : failedJob ? (
                                <div className="flex items-center gap-1">
                                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--red)]" />
                                  <span className="text-[10px] font-semibold text-[var(--red)]">
                                    失败
                                  </span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 font-[var(--mono)] text-[10.5px] text-[var(--muted)]">
                                  {item.duration_sec != null && (
                                    <span>{item.duration_sec}s</span>
                                  )}
                                  <span
                                    className={cn(
                                      "h-1.5 w-1.5 rounded-full",
                                      item.has_video
                                        ? "bg-[var(--green-dot)]"
                                        : "bg-[var(--tertiary)]",
                                    )}
                                  />
                                </div>
                              )}
                            </div>

                            <span
                              className={cn(
                                "line-clamp-2 text-[12.5px] leading-snug break-words",
                                isCurrent ? "font-semibold" : "font-medium",
                                item.is_pending &&
                                  !item.active_job?.title &&
                                  !item.failed_job?.title &&
                                  "text-[var(--ink-2)]",
                              )}
                            >
                              {item.title}
                            </span>

                            {activeJob && (
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-[var(--accent)]/15"
                              >
                                {pct !== null ? (
                                  <div
                                    className="h-full bg-[var(--accent)] transition-all duration-500"
                                    style={{ width: `${pct}%` }}
                                  />
                                ) : (
                                  <div className="cue-indeterminate h-full rounded-full bg-[var(--accent)]" />
                                )}
                              </div>
                            )}
                          </button>

                          {canDismiss && failedJob && (
                            <button
                              type="button"
                              title="移除失败任务"
                              aria-label={`移除失败任务 EP${item.episode_number}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                dismissExplainerJob(failedJob.job_id);
                              }}
                              className="absolute top-1.5 right-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}

                          {!item.is_pending && !isRunning && !(canDismiss && failedJob) && (
                            <button
                              type="button"
                              title="删除剧集"
                              aria-label={`删除剧集 EP${item.episode_number}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void deleteExplainerEpisode(item.episode_id, {
                                  title: item.title,
                                  episodeNumber: item.episode_number,
                                });
                              }}
                              className="absolute top-1.5 right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md bg-[var(--surface)]/90 text-[var(--muted)] opacity-0 shadow-xs transition group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Global System Pinned Bottom (Batch Studio + Unified Task Center + Settings & Environment) */}
          <div className="mt-auto space-y-0.5 border-t border-[var(--edge)] pt-3">
            <div className="px-3 pb-1.5 text-[11px] font-semibold tracking-[0.04em] text-[var(--muted)] uppercase">
              全局系统
            </div>

            <button
              id="batch-tab"
              type="button"
              aria-current={view === "batch" ? "page" : undefined}
              onClick={() => handleAction(() => navigateToView("batch"))}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-[7px] text-left text-[13px] transition",
                view === "batch"
                  ? "bg-[var(--accent)] font-semibold text-white shadow-[0_1px_3px_rgba(0,0,0,0.14)]"
                  : "font-medium text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
              )}
            >
              <span className="flex items-center gap-2.5">
                <Layers
                  className={cn(
                    "h-4 w-4 shrink-0",
                    view === "batch" ? "text-white" : "text-[var(--bili)]",
                  )}
                />
                <span>批量工作台</span>
              </span>
              {batchActiveCounts.total > 0 && (
                <span
                  className={cn(
                    "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[11px] leading-none font-semibold",
                    view === "batch"
                      ? "bg-white/22 text-white"
                      : batchActiveCounts.paused > 0 &&
                          batchActiveCounts.running === 0
                        ? "bg-[var(--amber)] text-white"
                        : "bg-[var(--bili)] text-white",
                  )}
                >
                  {batchActiveCounts.total}
                </span>
              )}
            </button>

            <button
              id="tasks-tab"
              type="button"
              aria-current={view === "tasks" ? "page" : undefined}
              onClick={() => handleAction(() => navigateToView("tasks"))}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-[7px] text-left text-[13px] transition",
                view === "tasks"
                  ? "bg-[var(--accent)] font-semibold text-white shadow-[0_1px_3px_rgba(0,0,0,0.14)]"
                  : "font-medium text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
              )}
            >
              <span className="flex items-center gap-2.5">
                <Activity
                  className={cn(
                    "h-4 w-4 shrink-0",
                    view === "tasks" ? "text-white" : "text-[#ff9500]",
                  )}
                />
                <span>任务中心</span>
              </span>
              {totalActiveTasks > 0 && (
                <span
                  className={cn(
                    "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[11px] leading-none font-semibold",
                    view === "tasks"
                      ? "bg-white/22 text-white"
                      : "bg-[var(--accent)] text-white",
                  )}
                >
                  {totalActiveTasks}
                </span>
              )}
            </button>

            <button
              id="env-tab"
              type="button"
              aria-current={view === "environment" ? "page" : undefined}
              onClick={() => handleAction(() => navigateToView("environment"))}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-[9px] px-3 py-[7px] text-left text-[13px] transition",
                view === "environment"
                  ? "bg-[var(--accent)] font-semibold text-white shadow-[0_1px_3px_rgba(0,0,0,0.14)]"
                  : "font-medium text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
              )}
            >
              <span className="flex items-center gap-2.5">
                <Cpu
                  className={cn(
                    "h-4 w-4 shrink-0",
                    view === "environment" ? "text-white" : "text-[var(--muted)]",
                  )}
                />
                <span>设置与环境</span>
              </span>
              <span
                className={cn(
                  "h-[7px] w-[7px] rounded-full",
                  view === "environment"
                    ? envHealthy
                      ? "bg-white"
                      : "bg-[var(--amber-dot)] ring-2 ring-white/75"
                    : envHealthy
                      ? "bg-[var(--green-dot)] ring-[3px] ring-[var(--green-dot)]/20"
                      : "bg-[var(--amber-dot)] ring-[3px] ring-[var(--amber-dot)]/20",
                )}
                aria-hidden="true"
              />
            </button>
          </div>
        </nav>

        {/* Slim Utility Footer */}
        <div className="flex shrink-0 items-center justify-between border-t border-[var(--edge)] bg-white/40 px-3 py-2 dark:bg-white/[0.02]">
          <div className="flex items-center gap-1">
            <button
              id="theme-toggle"
              type="button"
              onClick={toggleTheme}
              title={theme === "dark" ? "切换浅色模式" : "切换深色模式"}
              aria-label="切换深浅色模式"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
            >
              {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setLogsOpen(true)}
              title="查看后台工作日志"
              aria-label="查看后台工作日志"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
            >
              <Terminal className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              title="键盘快捷键 (?)"
              aria-label="键盘快捷键"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
            >
              <Keyboard className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title="快捷指令面板 (⌘K)"
            aria-label="快捷指令面板"
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <Command className="h-3 w-3" />
            <span className="font-[var(--mono)]">K</span>
          </button>
        </div>
      </aside>
    </>
  );
}
