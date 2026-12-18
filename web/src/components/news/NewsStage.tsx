import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FileEdit,
  Film,
  Image as ImageIcon,
  Maximize2,
  Play,
  RefreshCw,
  Upload,
  X,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { newsApi } from "../../lib/api";
import { cn, copyToClipboard, formatPadTwo, formatSeconds, spaced } from "../../lib/format";
import {
  getNewsTaskPercent,
  isNewsTaskLive,
  NEWS_KIND_LABELS,
  NEWS_STEP_LABELS,
  resolveTaskEditionId,
} from "../../lib/news";
import type {
  BilibiliPublishReceipt,
  TargetId,
  TargetProfile,
  TaskItem,
  YouTubePublishReceipt,
} from "../../lib/types";
import { Button, Card, StatusPill, Subcard } from "../ui/Primitives";

function safeFileName(title: string, fallback: string): string {
  const cleaned = (title || "")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback || "新闻";
}

function getTaskProgress(task: TaskItem): { label: string; pct: number | null } {
  const entries = Object.entries(task.steps || {});
  const pct = getNewsTaskPercent(task);
  if (!entries.length) {
    return {
      label: NEWS_KIND_LABELS[task.kind] || task.kind,
      pct,
    };
  }
  const running = entries.find(([, s]) => s.state === "running");
  if (running) {
    const [key, step] = running;
    const base = NEWS_STEP_LABELS[key] || key;
    return {
      label: step.detail ? `${base} · ${step.detail}` : base,
      pct,
    };
  }
  return {
    label: NEWS_KIND_LABELS[task.kind] || task.kind,
    pct,
  };
}

export function NewsStage({
  onSwitchToEdit,
}: {
  onSwitchToEdit?: () => void;
}) {
  const {
    currentChannel,
    activeChannel,
    targets,
    edition,
    newsSidebarItems,
    selectPendingNewsTask,
    dismissNewsTask,
    switchWorkspace,
    selectedTarget,
    setSelectedTarget,
    tasks,
    hasUnsavedLang,
    setBiliNewsDrawerOpen,
    setYoutubeDrawerOpen,
    setLightbox,
    navigateToView,
    launchNewsJob,
    notice,
  } = useStudio();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [activeChapterIdx, setActiveChapterIdx] = useState(0);
  const [mediaMode, setMediaMode] = useState<"video" | "cover">("video");
  const [showJobLogs, setShowJobLogs] = useState(false);
  const [inlineLogs, setInlineLogs] = useState("");

  const profile: TargetProfile | undefined = useMemo(
    () => targets.find((t) => t.id === selectedTarget) || targets[0],
    [selectedTarget, targets],
  );
  const delivery = profile ? edition?.deliveries?.[profile.id] : undefined;
  const film = delivery?.film || null;
  const pack = delivery?.publish || null;
  const compact = Boolean(profile?.story_limit);

  useEffect(() => {
    setMediaMode("video");
    setActiveChapterIdx(0);
  }, [edition?.id, selectedTarget]);

  const targetStatus = useCallback(
    (p: TargetProfile) => {
      const item = edition?.deliveries?.[p.id];
      const matches = (t: TaskItem) => {
        if (["publish_bilibili", "publish_youtube"].includes(t.kind)) return false;
        const id = t.edition || (t.result?.edition as string | undefined);
        const dayMatch = id ? id === edition?.id : t.day === edition?.date;
        return dayMatch && (t.target === p.id || t.targets?.includes(p.id));
      };
      const task =
        tasks.find((t) => (t.state === "queued" || t.state === "running") && matches(t)) ||
        tasks.find(matches);
      const step = task?.steps?.[p.id];
      if (
        task &&
        (task.state === "queued" || task.state === "running") &&
        step?.state !== "done" &&
        step?.state !== "failed"
      ) {
        const running = task.state === "running" && (!step || step.state === "running");
        return { text: running ? "制作中" : "排队中", tone: "working" as const, busy: true };
      }
      if (step?.state === "failed" || (!step && task?.state === "failed")) {
        return { text: "失败", tone: "error" as const, busy: false };
      }
      if (item?.film) {
        if (item.film.current && !hasUnsavedLang(p.lang)) {
          if (
            p.id === "bilibili" &&
            item.published &&
            (!item.film.version ||
              (item.published as BilibiliPublishReceipt).render_version === item.film.version)
          ) {
            return { text: "已投 B 站", tone: "ready" as const, busy: false };
          }
          return { text: "就绪", tone: "ready" as const, busy: false };
        }
        return { text: "旧版", tone: "dirty" as const, busy: false };
      }
      return { text: "待制", tone: "neutral" as const, busy: false };
    },
    [edition?.date, edition?.deliveries, edition?.id, hasUnsavedLang, tasks],
  );

  // Live / undismissed failed task matching current edition (from newsSidebarItems)
  const currentSidebarItem = useMemo(
    () =>
      edition
        ? newsSidebarItems.find((i) => !i.is_pending && i.edition_id === edition.id) || null
        : null,
    [edition, newsSidebarItems],
  );
  const currentLiveTask = currentSidebarItem?.active_task || currentSidebarItem?.failed_task || null;

  const otherLiveTask = useMemo(
    () =>
      tasks.find((t) => {
        if (!isNewsTaskLive(t)) return false;
        if (!edition) return true;
        const eid = resolveTaskEditionId(t);
        if (eid) return eid !== edition.id;
        // Pending prepare/daily without edition is always a distinct new edition
        return t.kind === "prepare" || t.kind === "daily" || t.day !== edition.date;
      }) || null,
    [edition, tasks],
  );

  const liveTaskId = currentLiveTask?.id ?? null;
  const liveTaskActive =
    currentLiveTask?.state === "running" || currentLiveTask?.state === "queued";

  useEffect(() => {
    if (!showJobLogs || !liveTaskId) return;
    let cancelled = false;
    let inFlight = false;
    const pull = async () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const res = await newsApi<{ logs: string }>("tasks/logs?lines=36", currentChannel);
        if (!cancelled) setInlineLogs(res.logs || "暂无工作日志");
      } catch {
        if (!cancelled) setInlineLogs("读取工作日志失败");
      } finally {
        inFlight = false;
      }
    };
    void pull();
    if (!liveTaskActive) return;
    const timer = window.setInterval(() => void pull(), 2200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [currentChannel, liveTaskActive, liveTaskId, showJobLogs]);

  const staleTargets = useMemo(() => {
    if (!edition) return [];
    return targets.filter((t) => {
      const d = edition.deliveries?.[t.id];
      return Boolean(d?.film && (!d.film.current || hasUnsavedLang(t.lang)) && !targetStatus(t).busy);
    });
  }, [edition, hasUnsavedLang, targetStatus, targets]);

  const handleRerenderTarget = async () => {
    if (!edition || !profile) return;
    try {
      await launchNewsJob({
        kind: "render",
        edition: edition.id,
        target: profile.id,
      });
      notice(`已开始制作 ${profile.label} 成片`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "启动渲染失败");
    }
  };

  const handleRerenderStale = async () => {
    if (!edition || !staleTargets.length) return;
    try {
      await launchNewsJob({
        kind: "daily",
        day: edition.date,
        edition: edition.id,
        targets: staleTargets.map((t) => t.id),
      });
      notice(`已启动重制 ${staleTargets.length} 个过期版本`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "启动批量重制失败");
    }
  };

  if (!edition) return null;

  const p = profile || targets[0];
  const curStatus = p
    ? targetStatus(p)
    : { text: "待制", tone: "neutral" as const, busy: false };
  const activeTitle = pack?.selected || pack?.titles?.[0]?.title || "";
  const fileBase = `${edition.date}-${p?.id || "film"}${
    activeTitle ? "-" + safeFileName(activeTitle, activeChannel.label) : ""
  }`;
  const chapters = film?.chapters || [];
  const biliReceipt =
    p?.id === "bilibili" ? (delivery?.published as BilibiliPublishReceipt | null) : null;
  const ytReceipt =
    p?.id === "youtube" ? (delivery?.published as YouTubePublishReceipt | null) : null;

  const biliUploading = Boolean(
    p?.id === "bilibili" &&
      tasks.some(
        (t) =>
          (t.state === "queued" || t.state === "running") &&
          t.kind === "publish_bilibili" &&
          t.edition === edition.id,
      ),
  );
  const ytUploading = Boolean(
    p?.id === "youtube" &&
      tasks.some(
        (t) =>
          (t.state === "queued" || t.state === "running") &&
          t.kind === "publish_youtube" &&
          t.edition === edition.id,
      ),
  );

  const activeJobMeta = currentLiveTask ? getTaskProgress(currentLiveTask) : null;
  const isJobLive =
    currentLiveTask?.state === "running" || currentLiveTask?.state === "queued";

  const copyChapters = async () => {
    if (!chapters.length) return;
    const text = chapters
      .map(
        (c) =>
          `${formatSeconds(c.start)} ${p?.lang === "en" ? c.title : spaced(c.title)}`,
      )
      .join("\n");
    await copyToClipboard(text);
    notice("已复制章节时间戳");
  };

  return (
    <aside className="min-w-0 space-y-3 lg:sticky lg:top-5">
      {/* Compact banner for live jobs on other editions */}
      {otherLiveTask && (
        <Subcard className="flex items-center justify-between gap-2 border-[var(--accent)]/25 bg-[var(--accent-soft)]/50 px-3 py-2 text-[12px]">
          <div className="flex min-w-0 items-center gap-2">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" />
            <span className="truncate font-medium text-[var(--ink)]">
              后台执行中 · {otherLiveTask.day || otherLiveTask.edition || activeChannel.label} ·{" "}
              {NEWS_KIND_LABELS[otherLiveTask.kind] || otherLiveTask.kind}
            </span>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const targetEid = resolveTaskEditionId(otherLiveTask);
              const isPendingNew =
                !targetEid && (otherLiveTask.kind === "prepare" || otherLiveTask.kind === "daily");
              if (isPendingNew) {
                void selectPendingNewsTask(otherLiveTask.id);
              } else if (targetEid) {
                void switchWorkspace("news", { editionId: targetEid });
              } else {
                void navigateToView("tasks", {
                  taskId: otherLiveTask.id,
                  tasksScope: "news",
                });
              }
            }}
            className="h-6 shrink-0 px-2 text-[11.5px] font-semibold text-[var(--accent-text)]"
          >
            查看 →
          </Button>
        </Subcard>
      )}

      {/* Active / Failed Task Card for Current Edition (mirrors ExplainerStage) */}
      {currentLiveTask && activeJobMeta && (
        <Card className="space-y-2 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-bold text-[var(--ink)]">
                {NEWS_KIND_LABELS[currentLiveTask.kind] || currentLiveTask.kind}
              </div>
              <div className="truncate text-[11.5px] text-[var(--muted)]">
                {activeJobMeta.label}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <StatusPill tone={currentLiveTask.state === "failed" ? "error" : "working"}>
                {currentLiveTask.state === "failed"
                  ? "失败"
                  : currentLiveTask.state === "queued"
                    ? "排队中"
                    : "运行中"}
              </StatusPill>
              <Button size="sm" variant="ghost" onClick={() => setShowJobLogs((v) => !v)}>
                日志
                <ChevronDown className={cn("h-3.5 w-3.5", showJobLogs && "rotate-180")} />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void navigateToView("tasks", {
                    taskId: currentLiveTask.id,
                    tasksScope: "news",
                  })
                }
                className="text-[var(--accent-text)]"
              >
                详情
              </Button>
              {currentLiveTask.state === "failed" && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="关闭失败提示"
                  title="关闭失败提示"
                  onClick={() => dismissNewsTask(currentLiveTask.id)}
                  className="px-1.5"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>
          {isJobLive && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-sub)]">
              {activeJobMeta.pct !== null ? (
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: `${activeJobMeta.pct}%` }}
                />
              ) : (
                <div className="cue-indeterminate h-full rounded-full bg-[var(--accent)]" />
              )}
            </div>
          )}
          {currentLiveTask.error && (
            <p className="text-[12px] text-[var(--red)]">{currentLiveTask.error}</p>
          )}
          {showJobLogs && (
            <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--log-bg)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--log-ink)]">
              {inlineLogs || "加载日志中…"}
            </pre>
          )}
        </Card>
      )}

      {/* Stale targets alert strip */}
      {staleTargets.length > 0 && (
        <Subcard className="flex flex-wrap items-center justify-between gap-2 border-[var(--amber)]/35 bg-[var(--amber-soft)] px-3.5 py-2 text-[12px]">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--ink)]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--amber)]" />
            <span className="truncate">
              稿件或视听已更新，{staleTargets.map((t) => t.label).join("、")}为旧版
            </span>
          </div>
          <Button size="sm" variant="primary" pill onClick={() => void handleRerenderStale()}>
            <RefreshCw className="h-3 w-3" />
            重制过期版
          </Button>
        </Subcard>
      )}

      {/* Hero Stage Preview Card (mirrors ExplainerStage layout) */}
      <Card className="space-y-3 p-4">
        {/* Platform Selector Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="选择平台成片">
            {targets.map((t) => {
              const st = targetStatus(t);
              const selected = p?.id === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setSelectedTarget(t.id as TargetId)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition",
                    selected
                      ? "bg-[var(--accent)] text-white"
                      : "bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)]",
                  )}
                >
                  <span>{t.label}</span>
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      selected
                        ? "bg-white/90"
                        : st.tone === "ready"
                          ? "bg-[var(--green-dot)]"
                          : st.tone === "working"
                            ? "animate-pulse bg-[var(--accent)]"
                            : st.tone === "dirty"
                              ? "bg-[var(--amber-dot)]"
                              : st.tone === "error"
                                ? "bg-[var(--red)]"
                                : "bg-[var(--tertiary)]",
                    )}
                  />
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            {film?.cover_url && (
              <button
                type="button"
                onClick={() => setMediaMode((m) => (m === "cover" ? "video" : "cover"))}
                className={cn(
                  "rounded-full px-2 py-0.5 text-[11px] font-semibold transition",
                  mediaMode === "cover"
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                )}
              >
                {mediaMode === "cover" ? "返回视频" : "封面"}
              </button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={curStatus.busy}
              onClick={() => void handleRerenderTarget()}
              title={film ? `重新制作 ${p?.label}` : `制作 ${p?.label}`}
              className="h-6 px-2 text-[11.5px]"
            >
              <RefreshCw className="h-3 w-3" />
              {film ? "重制" : "制作"}
            </Button>
          </div>
        </div>

        {/* Meta strip */}
        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
          <span className="font-mono tabular-nums">
            {p ? `${p.dimensions.join("×")} · ${p.aspect}` : ""}
            {film ? ` · ${formatSeconds(film.seconds)}` : ""}
            {compact ? ` · 精选前 ${p?.story_limit || 3} 条` : ""}
          </span>
          <StatusPill tone={curStatus.tone} className="px-2 py-0 text-[10.5px]">
            {curStatus.text}
          </StatusPill>
        </div>

        {/* Video / Cover Surface */}
        {mediaMode === "cover" && film?.cover_url ? (
          <button
            type="button"
            onClick={() =>
              setLightbox({
                url: film.cover_url!,
                title: `${p?.label} 成片封面预览`,
              })
            }
            className="group relative block aspect-video w-full overflow-hidden rounded-[12px] border border-[var(--edge)] bg-black"
          >
            <img
              src={film.cover_url}
              alt="资讯成片封面"
              className="h-full w-full object-contain"
            />
            <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-semibold text-white opacity-0 transition group-hover:opacity-100">
              <Maximize2 className="h-3 w-3" />
              放大
            </span>
          </button>
        ) : film ? (
          <div
            className={cn(
              "overflow-hidden rounded-[12px] bg-black shadow-sm",
              p?.aspect === "9:16"
                ? "mx-auto aspect-[9/16] max-h-[460px] w-full max-w-[260px]"
                : "aspect-video w-full",
            )}
          >
            <video
              ref={videoRef}
              key={film.url}
              src={film.url}
              controls
              playsInline
              className="h-full w-full bg-black object-contain"
              onTimeUpdate={() => {
                const t = videoRef.current?.currentTime ?? 0;
                const idx = chapters.findIndex(
                  (ch, i) =>
                    t >= ch.start - 0.15 &&
                    (i === chapters.length - 1 || t < chapters[i + 1].start - 0.15),
                );
                if (idx >= 0 && idx !== activeChapterIdx) setActiveChapterIdx(idx);
              }}
            >
              {film.srt_url && (
                <track
                  kind="subtitles"
                  src={film.srt_url}
                  srcLang={p?.lang === "en" ? "en" : "zh"}
                  label="字幕"
                  default
                />
              )}
            </video>
          </div>
        ) : (
          <div className="flex aspect-video flex-col items-center justify-center gap-3 rounded-[12px] border border-dashed border-[var(--edge-strong)] bg-[var(--surface-sub)]/70 px-6 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)]">
              {curStatus.busy ? <Film className="h-4 w-4 animate-pulse" /> : <Play className="h-4 w-4" />}
            </div>
            <div className="space-y-1">
              <div className="text-[13.5px] font-bold text-[var(--ink)]">
                {curStatus.busy ? `正在制作 ${p?.label} 成片…` : `${p?.label} 成片尚未制作`}
              </div>
              <div className="text-[12px] text-[var(--muted)]">
                核对左侧口播稿后，即可合成配音、证据画面与成片
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                size="sm"
                variant="primary"
                pill
                disabled={curStatus.busy}
                onClick={() => void handleRerenderTarget()}
              >
                <Play className="h-3.5 w-3.5" />
                制作 {p?.label} 成片
              </Button>
              {onSwitchToEdit && (
                <Button size="sm" variant="secondary" pill onClick={onSwitchToEdit}>
                  <FileEdit className="h-3.5 w-3.5" />
                  审阅稿件
                </Button>
              )}
            </div>
          </div>
        )}

        {/* Interactive Chapter Scrubber (mirrors ExplainerStage) */}
        {chapters.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
              <span>章节时间轴（{chapters.length}）</span>
              <span>点击空降</span>
            </div>
            <div className="grid max-h-[168px] gap-1 overflow-y-auto pr-0.5 sm:grid-cols-2">
              {chapters.map((ch, idx) => {
                const active = idx === activeChapterIdx;
                return (
                  <button
                    key={`${ch.title}-${ch.start}`}
                    type="button"
                    onClick={() => {
                      setMediaMode("video");
                      if (videoRef.current) {
                        videoRef.current.currentTime = ch.start;
                        void videoRef.current.play().catch(() => {});
                      }
                      setActiveChapterIdx(idx);
                    }}
                    className={cn(
                      "min-w-0 rounded-[8px] border px-2 py-1.5 text-left transition",
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                        : "border-[var(--edge)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:border-[var(--accent)] hover:bg-[var(--surface-hover)]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-1 font-mono text-[10px] font-semibold text-[var(--muted)] tabular-nums">
                      <span>{formatPadTwo(idx + 1)}</span>
                      <span>{formatSeconds(ch.start)}</span>
                    </div>
                    <div className="truncate text-[11px] font-medium">
                      {p?.lang === "en" ? ch.title : spaced(ch.title)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Compact Export Strip (mirrors ExplainerStage) */}
        {film && (
          <div className="flex flex-wrap items-center gap-1.5">
            <a
              href={film.url}
              download={`${fileBase}.mp4`}
              className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--surface-sub)] px-3 text-[11.5px] font-semibold text-[var(--ink)] ring-1 ring-[var(--edge-strong)] hover:bg-[var(--surface-hover)]"
            >
              <Download className="h-3 w-3" />
              下载 MP4
            </a>
            {film.cover_url && (
              <>
                <a
                  href={film.cover_url}
                  download={`${fileBase}-cover.jpg`}
                  className="rounded-full px-2 py-1 text-[11.5px] font-medium text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                >
                  封面 JPG
                </a>
                <button
                  type="button"
                  onClick={() =>
                    setLightbox({
                      url: film.cover_url!,
                      title: `${p?.label} 成片封面预览`,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11.5px] font-medium text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                >
                  <ImageIcon className="h-3 w-3" />
                  放大
                </button>
              </>
            )}
            {film.srt_url && (
              <a
                href={film.srt_url}
                download={`${fileBase}.srt`}
                className="rounded-full px-2 py-1 text-[11.5px] font-medium text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                字幕 SRT
              </a>
            )}
            {chapters.length > 0 && (
              <button
                type="button"
                onClick={() => void copyChapters()}
                className="ml-auto inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11.5px] font-medium text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
              >
                <Copy className="h-3 w-3" />
                复制章节
              </button>
            )}
          </div>
        )}

        {/* Quiet Single-Line Direct Publish Status & Action (mirrors ExplainerStage footer) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--edge)] pt-2.5 text-[11.5px]">
          <div className="flex min-w-0 items-center gap-2 text-[var(--muted)]">
            {p?.id === "bilibili" ? (
              biliReceipt ? (
                <>
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--green-dot)]" />
                  <span className="truncate">已投 B 站</span>
                  {biliReceipt.url ? (
                    <a
                      href={biliReceipt.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 font-mono font-semibold text-[var(--accent-text)] hover:underline"
                    >
                      {biliReceipt.bvid || "查看稿件"}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="font-mono">{biliReceipt.bvid}</span>
                  )}
                </>
              ) : (
                <span className="truncate">支持自动附带封面与章节时间轴直传 B 站</span>
              )
            ) : p?.id === "youtube" ? (
              ytReceipt ? (
                <>
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--green-dot)]" />
                  <span className="truncate">已私密上传</span>
                  {ytReceipt.url && (
                    <a
                      href={ytReceipt.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 font-semibold text-[var(--accent-text)] hover:underline"
                    >
                      YouTube Studio
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </>
              ) : (
                <span className="truncate">先以私密视频上传至 YouTube Studio 核验</span>
              )
            ) : (
              <span className="truncate">
                抖音竖屏快讯 · {activeChannel.douyin_tags || "#科技资讯"}
              </span>
            )}
          </div>

          {p?.id === "bilibili" && (
            <Button
              size="sm"
              variant="bili"
              pill
              disabled={!film || curStatus.busy || biliUploading}
              onClick={() => setBiliNewsDrawerOpen(true)}
            >
              <Upload className="h-3 w-3" />
              {biliUploading ? "投稿中…" : "投稿 B 站"}
            </Button>
          )}
          {p?.id === "youtube" && (
            <Button
              size="sm"
              variant="primary"
              pill
              disabled={
                !film ||
                !film.current ||
                hasUnsavedLang("en") ||
                curStatus.busy ||
                ytUploading
              }
              onClick={() => setYoutubeDrawerOpen(true)}
            >
              <Upload className="h-3 w-3" />
              {ytUploading ? "上传中…" : "上传 YouTube"}
            </Button>
          )}
          {compact && (
            <Button
              size="sm"
              variant="secondary"
              pill
              onClick={async () => {
                const text = [
                  activeTitle || `${activeChannel.label} · ${edition.date}`,
                  activeChannel.douyin_tags || "#科技资讯",
                ]
                  .filter(Boolean)
                  .join("\n");
                await copyToClipboard(text);
                notice("已复制抖音发布标题与话题");
              }}
            >
              <Copy className="h-3 w-3" />
              复制文案
            </Button>
          )}
        </div>
      </Card>
    </aside>
  );
}
