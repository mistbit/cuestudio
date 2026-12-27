import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Film,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Sparkles,
  StopCircle,
  Trash2,
  XCircle,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi, newsApi } from "../../lib/api";
import {
  EXPLAINER_STAGE_NAMES,
  extractEpisodeNumber,
  getExplainerJobPercent,
  isExplainerJobLive,
} from "../../lib/explainer";
import { cn, formatLiveElapsed } from "../../lib/format";
import { NEWS_KIND_LABELS, NEWS_STEP_LABELS } from "../../lib/news";
import type { ExplainerJob, TargetId, TaskItem, TasksScope } from "../../lib/types";
import {
  Button,
  Card,
  SegmentedControl,
  StatusPill,
  Subcard,
} from "../ui/Primitives";

const EXP_KIND_LABELS: Record<string, string> = {
  ai_generate: "AI 导演策划与制片",
  audition: "多音色试听对比",
  build: "科普动画渲染构建",
  bilibili_publish: "B 站直传投稿",
};

const STATE_LABELS: Record<string, string> = {
  pending: "待执行",
  queued: "排队中",
  running: "进行中",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

type TaskFilter = "all" | "active" | "done" | "error";

type UnifiedTaskEntry =
  | {
      uid: string;
      source: "news";
      state: string;
      createdAt: string;
      sortMs: number;
      title: string;
      subtitle: string;
      news: TaskItem;
    }
  | {
      uid: string;
      source: "explainer";
      state: string;
      createdAt: string;
      sortMs: number;
      title: string;
      subtitle: string;
      explainer: ExplainerJob;
    };

function isLiveState(state: string): boolean {
  return state === "queued" || state === "running";
}

function formatClock(iso?: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function stepTone(state: string): "neutral" | "working" | "ready" | "error" | "dirty" {
  if (state === "done") return "ready";
  if (state === "running" || state === "queued") return "working";
  if (state === "failed") return "error";
  if (state === "cancelled") return "dirty";
  return "neutral";
}

function deriveExplainerSteps(job: ExplainerJob) {
  const stage = job.progress?.stage || "starting";
  const isDone = job.state === "done";
  const isFailed = job.state === "failed";

  if (job.kind === "bilibili_publish") {
    const raw = [
      { id: "check", label: "校验成片与 B 站登录态", done: isDone || stage === "upload" },
      { id: "upload", label: "上传视频、封面与提交稿件", done: isDone },
    ];
    let failedAssigned = false;
    return raw.map((s) => {
      if (s.done) return { ...s, state: "done" };
      if (isFailed && !failedAssigned) {
        failedAssigned = true;
        return { ...s, state: "failed" };
      }
      return { ...s, state: isExplainerJobLive(job) ? "running" : "pending" };
    });
  }

  if (job.kind === "audition") {
    return [
      {
        id: "audition",
        label: "批量合成多音色对比试听",
        state: isDone ? "done" : isFailed ? "failed" : "running",
      },
    ];
  }

  const pastPlan =
    job.kind === "build" ||
    Boolean(job.script_ready) ||
    [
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
    ].includes(stage);
  const pastTts =
    Boolean(job.timeline_ready) ||
    [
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
    ].includes(stage);
  const pastAlign = [
    "render_scenes",
    "render_scene_preview",
    "remotion_bundle",
    "remotion_render",
    "mux_audio",
    "verify_frames",
    "cover",
    "done",
  ].includes(stage);

  const steps: { id: string; label: string; done: boolean; active: boolean }[] = [];
  if (job.kind === "ai_generate") {
    steps.push({
      id: "plan",
      label: "AI 编排分镜剧本",
      done: pastPlan || isDone,
      active: !pastPlan && !isDone,
    });
  }
  if (job.kind === "build" || job.auto_build !== false) {
    steps.push(
      {
        id: "tts",
        label: "合成口播配音",
        done: pastTts || isDone,
        active: pastPlan && !pastTts && stage === "tts",
      },
      {
        id: "align",
        label: "词级对齐与混音",
        done: pastAlign || isDone,
        active: pastTts && !pastAlign && (stage === "align" || stage === "mix"),
      },
      {
        id: "render",
        label: "Remotion 渲染与封装",
        done: isDone,
        active: pastAlign && !isDone,
      },
    );
  }

  let failedAssigned = false;
  return steps.map((s) => {
    if (s.done) return { id: s.id, label: s.label, state: "done" };
    if (isFailed) {
      if (!failedAssigned) {
        failedAssigned = true;
        return { id: s.id, label: s.label, state: "failed" };
      }
      return { id: s.id, label: s.label, state: "pending" };
    }
    return { id: s.id, label: s.label, state: s.active ? "running" : "pending" };
  });
}

export function TasksCenterView() {
  const {
    currentChannel,
    activeChannel,
    tasks,
    targets,
    explainerJobs,
    tasksScope,
    setTasksScope,
    selectedTaskId,
    setSelectedTaskId,
    selectedExplainerJobId,
    setSelectedExplainerJobId,
    syncNewsTasks,
    syncExplainerJobs,
    deleteNewsTask,
    cancelExplainerJob,
    deleteExplainerJob,
    setSelectedTarget,
    switchLang,
    reloadEdition,
    switchWorkspace,
    trackExplainerJob,
    setLogsOpen,
    setSelectedStoryIdx,
    confirm,
    notice,
  } = useStudio();

  const [filter, setFilter] = useState<TaskFilter>("all");
  const [inlineLogsOpen, setInlineLogsOpen] = useState(false);
  const [inlineLogs, setInlineLogs] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [selectedUid, setSelectedUid] = useState<string | null>(null);

  const targetMap = useMemo(
    () => new Map(targets.map((t) => [t.id, t.label])),
    [targets],
  );

  const newsTaskTitle = useCallback(
    (task: TaskItem) => {
      if (task.kind === "publish_youtube") {
        const t = (task as unknown as { publish?: { snippet?: { title?: string } } }).publish
          ?.snippet?.title;
        return "上传到 YouTube" + (t ? `：${t.slice(0, 22)}` : "");
      }
      if (task.kind === "publish_bilibili") {
        const t = (task as unknown as { publish?: { title?: string } }).publish?.title;
        return "投稿到 B 站" + (t ? `：${t.slice(0, 22)}` : "");
      }
      const ids = task.targets || (task.target ? [task.target] : []);
      const base = NEWS_KIND_LABELS[task.kind] || task.kind;
      if (ids.length) {
        return `${base}：${ids.map((id) => targetMap.get(id) || id).join("、")}`;
      }
      return task.lang === "en" ? `${base}（英文）` : base;
    },
    [targetMap],
  );

  const allEntries = useMemo<UnifiedTaskEntry[]>(() => {
    const list: UnifiedTaskEntry[] = [];
    for (const t of tasks) {
      const ts = Date.parse(t.created || t.started || "") || 0;
      list.push({
        uid: `news:${t.id}`,
        source: "news",
        state: t.state,
        createdAt: t.created,
        sortMs: ts,
        title: newsTaskTitle(t),
        subtitle: `${activeChannel.label} · ${t.day || t.edition || "-"}`,
        news: t,
      });
    }
    for (const j of explainerJobs) {
      const ts = Date.parse(j.created_at || j.started_at || "") || 0;
      const epNum = extractEpisodeNumber(j.episode_id, j.episode_number);
      list.push({
        uid: `explainer:${j.job_id}`,
        source: "explainer",
        state: j.state,
        createdAt: j.created_at || j.started_at || "",
        sortMs: ts,
        title: `${EXP_KIND_LABELS[j.kind] || j.kind} · EP${epNum}`,
        subtitle: `${j.series_title || "科普工坊"} · ${j.title || j.episode_id}`,
        explainer: j,
      });
    }
    list.sort((a, b) => b.sortMs - a.sortMs);
    return list;
  }, [activeChannel.label, explainerJobs, newsTaskTitle, tasks]);

  // Sync external focus props into selectedUid
  useEffect(() => {
    if (selectedExplainerJobId) {
      setSelectedUid(`explainer:${selectedExplainerJobId}`);
    } else if (selectedTaskId) {
      setSelectedUid(`news:${selectedTaskId}`);
    }
  }, [selectedExplainerJobId, selectedTaskId]);

  const scopedEntries = useMemo(
    () =>
      allEntries.filter((e) =>
        tasksScope === "all" ? true : e.source === tasksScope,
      ),
    [allEntries, tasksScope],
  );

  const activeCount = useMemo(
    () => scopedEntries.filter((e) => isLiveState(e.state)).length,
    [scopedEntries],
  );
  const doneCount = useMemo(
    () => scopedEntries.filter((e) => e.state === "done").length,
    [scopedEntries],
  );
  const errCount = useMemo(
    () =>
      scopedEntries.filter((e) => e.state === "failed" || e.state === "cancelled").length,
    [scopedEntries],
  );

  const filteredEntries = useMemo(
    () =>
      scopedEntries.filter((e) => {
        if (filter === "active") return isLiveState(e.state);
        if (filter === "done") return e.state === "done";
        if (filter === "error") return e.state === "failed" || e.state === "cancelled";
        return true;
      }),
    [filter, scopedEntries],
  );

  const activeEntry = useMemo(
    () =>
      filteredEntries.find((e) => e.uid === selectedUid) || filteredEntries[0] || null,
    [filteredEntries, selectedUid],
  );

  const loadInlineLogs = useCallback(async () => {
    try {
      const res = await newsApi<{ logs: string }>("tasks/logs?lines=60", currentChannel);
      setInlineLogs(res.logs || "暂无工作日志");
    } catch {
      setInlineLogs("读取工作日志失败");
    }
  }, [currentChannel]);

  const activeEntryId = activeEntry?.uid ?? null;
  const activeEntrySource = activeEntry?.source ?? null;
  const activeEntryLive = activeEntry ? isLiveState(activeEntry.state) : false;

  useEffect(() => {
    if (!inlineLogsOpen || activeEntrySource !== "news" || !activeEntryId) return;
    void loadInlineLogs();
    if (!activeEntryLive) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void loadInlineLogs();
    }, 2000);
    return () => window.clearInterval(id);
  }, [activeEntryId, activeEntryLive, activeEntrySource, inlineLogsOpen, loadInlineLogs]);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([syncNewsTasks(), syncExplainerJobs()]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleCancelNews = async (task: TaskItem) => {
    if (task.state === "running") {
      const ok = await confirm({
        title: "确认中止任务？",
        description: "将向后台任务 Worker 发送中止信号，已生成的部分配音或渲染缓存仍会保留。",
        confirmLabel: "中止任务",
        destructive: true,
      });
      if (!ok) return;
    }
    try {
      await newsApi(`tasks/${task.id}/cancel`, currentChannel, { method: "POST" });
      await syncNewsTasks();
      notice("已发送中止指令");
    } catch (err) {
      notice(err instanceof Error ? err.message : "中止失败");
    }
  };

  const handleRetryNews = async (task: TaskItem) => {
    try {
      const next = await newsApi<TaskItem>(`tasks/${task.id}/retry`, currentChannel, {
        method: "POST",
      });
      await syncNewsTasks();
      setSelectedTaskId(next.id);
      setSelectedExplainerJobId(null);
      setSelectedUid(`news:${next.id}`);
      notice("已重新入队执行");
    } catch (err) {
      notice(err instanceof Error ? err.message : "重试失败");
    }
  };

  const handleRebuildExplainer = async (job: ExplainerJob) => {
    try {
      const next = await explainerApi<ExplainerJob>(
        `episodes/${encodeURIComponent(job.episode_id)}/build`,
        { method: "POST", body: { force: false, skip_render: false, verify_frames: true } },
      );
      trackExplainerJob(next);
      setSelectedExplainerJobId(next.job_id);
      setSelectedUid(`explainer:${next.job_id}`);
      notice(`已重新启动 ${job.episode_id} 渲染构建`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "重试科普构建失败");
    }
  };

  return (
    <div className="space-y-4">
      {/* Scope Switcher + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl<TasksScope>
          value={tasksScope}
          onChange={setTasksScope}
          ariaLabel="筛选任务来源工坊"
          options={[
            { value: "all", label: `全部工坊 (${allEntries.length})` },
            {
              value: "news",
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <Film className="h-3.5 w-3.5" />
                  <span>资讯简报 ({tasks.length})</span>
                </span>
              ),
            },
            {
              value: "explainer",
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>科普动画 ({explainerJobs.length})</span>
                </span>
              ),
            },
          ]}
        />

        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" pill onClick={() => setLogsOpen(true)}>
            <ScrollText className="h-3.5 w-3.5" />
            全局 Worker 日志
          </Button>
          <Button size="sm" variant="secondary" pill onClick={() => void handleManualRefresh()}>
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
            刷新队列
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          {
            id: "all" as const,
            label: "全部任务",
            count: scopedEntries.length,
            tone: "text-[var(--ink)]",
          },
          {
            id: "active" as const,
            label: "进行中 / 排队",
            count: activeCount,
            tone: "text-[var(--accent-text)]",
          },
          {
            id: "done" as const,
            label: "已完成",
            count: doneCount,
            tone: "text-[var(--green)]",
          },
          {
            id: "error" as const,
            label: "失败 / 取消",
            count: errCount,
            tone: "text-[var(--red)]",
          },
        ].map((kpi) => {
          const active = filter === kpi.id;
          return (
            <button
              key={kpi.id}
              type="button"
              onClick={() => setFilter(kpi.id)}
              className={cn(
                "apple-card px-4 py-3 text-left transition",
                active
                  ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
                  : "hover:bg-[var(--surface-hover)]",
              )}
            >
              <div className="text-[11.5px] font-semibold text-[var(--muted)]">{kpi.label}</div>
              <div
                className={cn(
                  "mt-1 text-[24px] font-bold tracking-tight tabular-nums",
                  kpi.tone,
                )}
              >
                {kpi.count}
              </div>
            </button>
          );
        })}
      </div>

      {/* Master-Detail Task Panel */}
      <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)] lg:items-start">
        <Card className="max-h-[680px] divide-y divide-[var(--edge)] overflow-y-auto">
          {!filteredEntries.length ? (
            <div className="p-8 text-center text-[13px] text-[var(--muted)]">
              当前筛选下没有任务记录
            </div>
          ) : (
            filteredEntries.map((entry) => {
              const selected = activeEntry?.uid === entry.uid;
              return (
                <button
                  key={entry.uid}
                  type="button"
                  onClick={() => {
                    setSelectedUid(entry.uid);
                    if (entry.source === "news") {
                      setSelectedTaskId(entry.news.id);
                      setSelectedExplainerJobId(null);
                    } else {
                      setSelectedExplainerJobId(entry.explainer.job_id);
                    }
                  }}
                  className={cn(
                    "flex w-full flex-col gap-1.5 px-4 py-3 text-left transition",
                    selected ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface-hover)]",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-bold",
                          entry.source === "news"
                            ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                            : "bg-[var(--indigo-soft)] text-[var(--indigo)]",
                        )}
                      >
                        {entry.source === "news" ? "资讯" : "科普"}
                      </span>
                      <span className="truncate text-[13px] font-semibold text-[var(--ink)]">
                        {entry.title}
                      </span>
                    </div>
                    <StatusPill tone={stepTone(entry.state)}>
                      {STATE_LABELS[entry.state] || entry.state}
                    </StatusPill>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--muted)] tabular-nums">
                    <span className="truncate">{entry.subtitle}</span>
                    <span className="shrink-0">
                      {entry.source === "news" && entry.news.state === "running" && entry.news.started
                        ? formatLiveElapsed(entry.news.started)
                        : formatClock(entry.createdAt)}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </Card>

        {/* Right Detail Panel */}
        {activeEntry?.source === "news" ? (
          (() => {
            const activeTask = activeEntry.news;
            const result = activeTask.result || null;
            const resultDeliveries =
              result && typeof result.deliveries === "object" && result.deliveries
                ? Object.keys(result.deliveries as Record<string, unknown>)
                : [];
            const previewTargets = [...resultDeliveries];
            if (result?.film && previewTargets.length === 0) {
              previewTargets.push(
                (result.target as string) || (result.lang === "en" ? "youtube" : "bilibili"),
              );
            }
            const failures =
              result && typeof result.failures === "object" && result.failures
                ? (result.failures as Record<string, string>)
                : {};

            return (
              <Card className="space-y-4 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--edge)] pb-3.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusPill tone="working">资讯简报</StatusPill>
                      <h3 className="text-[16px] font-bold text-[var(--ink)]">
                        {activeEntry.title}
                      </h3>
                      <StatusPill tone={stepTone(activeTask.state)}>
                        {STATE_LABELS[activeTask.state] || activeTask.state}
                      </StatusPill>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11.5px] text-[var(--muted)] tabular-nums">
                      {activeTask.day && <span>日期 {activeTask.day}</span>}
                      {activeTask.edition && <span>期号 {activeTask.edition}</span>}
                      <span>创建 {formatClock(activeTask.created)}</span>
                      {activeTask.finished && <span>结束 {formatClock(activeTask.finished)}</span>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isLiveState(activeTask.state) && (
                      <Button
                        size="sm"
                        variant="danger"
                        pill
                        onClick={() => void handleCancelNews(activeTask)}
                      >
                        <StopCircle className="h-3.5 w-3.5" />
                        {activeTask.state === "queued" ? "取消排队" : "中止任务"}
                      </Button>
                    )}
                    {(activeTask.state === "failed" || activeTask.state === "cancelled") &&
                      NEWS_KIND_LABELS[activeTask.kind] && (
                        <Button
                          size="sm"
                          variant="primary"
                          pill
                          onClick={() => void handleRetryNews(activeTask)}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {Object.keys(failures).length ? "重试失败版本" : "重试任务"}
                        </Button>
                      )}
                    {!isLiveState(activeTask.state) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        pill
                        onClick={() =>
                          void deleteNewsTask(activeTask.id, {
                            confirm: true,
                            label: activeEntry.title,
                          })
                        }
                        className="text-[var(--muted)] hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除记录
                      </Button>
                    )}
                  </div>
                </div>

                {/* Steps Timeline */}
                <div className="space-y-2">
                  <div className="text-[12px] font-semibold text-[var(--muted)]">流水线阶段进度</div>
                  <div className="space-y-2">
                    {Object.entries(activeTask.steps || {}).map(([key, step]) => {
                      const pct =
                        step.total && step.total > 0
                          ? Math.min(
                              100,
                              Math.max(0, Math.round(((step.done || 0) / step.total) * 100)),
                            )
                          : null;
                      return (
                        <Subcard key={key} className="p-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              {step.state === "done" ? (
                                <CheckCircle2 className="h-4 w-4 text-[var(--green)]" />
                              ) : step.state === "running" ? (
                                <Activity className="h-4 w-4 animate-pulse text-[var(--accent-text)]" />
                              ) : step.state === "failed" ? (
                                <XCircle className="h-4 w-4 text-[var(--red)]" />
                              ) : (
                                <Clock className="h-4 w-4 text-[var(--muted)]" />
                              )}
                              <span className="text-[13px] font-semibold text-[var(--ink)]">
                                {targetMap.get(key as TargetId) || NEWS_STEP_LABELS[key] || key}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              {step.total && step.total > 0 ? (
                                <span className="font-mono text-[11.5px] text-[var(--muted)] tabular-nums">
                                  {step.done || 0} / {step.total}
                                </span>
                              ) : null}
                              <StatusPill tone={stepTone(step.state)}>
                                {STATE_LABELS[step.state] || step.state}
                              </StatusPill>
                            </div>
                          </div>
                          {pct !== null && (
                            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--edge)]">
                              <div
                                className="h-full rounded-full bg-[var(--accent)] transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          )}
                          {step.detail && (
                            <p className="mt-1.5 text-[12px] text-[var(--muted)]">{step.detail}</p>
                          )}
                          {step.error && (
                            <p className="mt-1.5 text-[12px] text-[var(--red)]">{step.error}</p>
                          )}
                        </Subcard>
                      );
                    })}
                  </div>
                </div>

                {activeTask.error && (
                  <Subcard className="border-[var(--red)]/35 bg-[var(--red-soft)] p-3.5">
                    <div className="flex items-start gap-2 text-[13px] font-semibold text-[var(--red)]">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{activeTask.error}</span>
                    </div>
                    {activeTask.error_detail && (
                      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-[var(--ink-2)]">
                        {activeTask.error_detail}
                      </pre>
                    )}
                  </Subcard>
                )}

                {Object.entries(failures).map(([key, msg]) => (
                  <div
                    key={key}
                    className="rounded-[10px] border border-[var(--red)]/30 bg-[var(--red-soft)] px-3 py-2 text-[12px] text-[var(--red)]"
                  >
                    {targetMap.get(key as TargetId) || NEWS_STEP_LABELS[key] || key}：{msg}
                  </div>
                ))}

                {result && (
                  <div className="flex flex-wrap items-center gap-2">
                    {activeTask.kind === "publish_bilibili" && typeof result.url === "string" && (
                      <a
                        href={result.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--bili)] px-3.5 text-[12px] font-semibold text-white"
                      >
                        打开 B 站稿件 ({String(result.bvid || "查看")})
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    {activeTask.kind === "publish_youtube" && typeof result.url === "string" && (
                      <a
                        href={result.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 text-[12px] font-semibold text-white"
                      >
                        打开 YouTube Studio
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    {previewTargets.map((key) => (
                      <Button
                        key={key}
                        size="sm"
                        variant="primary"
                        pill
                        onClick={async () => {
                          setSelectedTarget(key as TargetId);
                          await switchWorkspace("news", {
                            editionId:
                              typeof result.edition === "string" ? result.edition : undefined,
                            newsSubtab: "publish",
                          });
                        }}
                      >
                        查看 {targetMap.get(key as TargetId) || key} 成片
                      </Button>
                    ))}
                    {typeof result.edition === "string" && (
                      <Button
                        size="sm"
                        variant="secondary"
                        pill
                        onClick={async () => {
                          if (result.lang === "en" || result.lang === "zh") {
                            await switchLang(result.lang);
                          }
                          await reloadEdition(result.edition as string, false);
                          if (typeof result.story === "string") setSelectedStoryIdx(0);
                          await switchWorkspace("news", {
                            editionId: result.edition as string,
                            newsSubtab: "edit",
                          });
                        }}
                      >
                        前往本期工作台
                      </Button>
                    )}
                    {typeof result.audio === "string" && (
                      <audio controls src={result.audio} className="h-8" />
                    )}
                  </div>
                )}

                {/* Collapsible Inline Worker Log */}
                <div className="rounded-[12px] border border-[var(--edge)]">
                  <button
                    type="button"
                    onClick={() => setInlineLogsOpen((v) => !v)}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-[12.5px] font-semibold text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                  >
                    <span>后台 Worker 实时日志（已脱敏）</span>
                    <StatusPill tone="neutral">
                      {inlineLogsOpen ? "点击收起" : "点击展开"}
                    </StatusPill>
                  </button>
                  {inlineLogsOpen && (
                    <div className="border-t border-[var(--edge)] p-3">
                      <div className="mb-2 flex justify-end">
                        <Button size="sm" variant="ghost" onClick={() => void loadInlineLogs()}>
                          <RefreshCw className="h-3.5 w-3.5" />
                          刷新日志
                        </Button>
                      </div>
                      <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--log-bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--log-ink)]">
                        {inlineLogs || "加载中…"}
                      </pre>
                    </div>
                  )}
                </div>
              </Card>
            );
          })()
        ) : activeEntry?.source === "explainer" ? (
          (() => {
            const job = activeEntry.explainer;
            const stageName =
              EXPLAINER_STAGE_NAMES[job.progress?.stage || job.state] || job.state;
            const pct = getExplainerJobPercent(job);
            const steps = deriveExplainerSteps(job);

            return (
              <Card className="space-y-4 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--edge)] pb-3.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusPill tone="indigo">科普动画</StatusPill>
                      <h3 className="text-[16px] font-bold text-[var(--ink)]">
                        {activeEntry.title}
                      </h3>
                      <StatusPill tone={stepTone(job.state)}>
                        {STATE_LABELS[job.state] || job.state}
                      </StatusPill>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11.5px] text-[var(--muted)] tabular-nums">
                      <span>剧集 {job.episode_id}</span>
                      <span>阶段 {stageName}</span>
                      {job.created_at && <span>创建 {formatClock(job.created_at)}</span>}
                      {job.finished_at && <span>结束 {formatClock(job.finished_at)}</span>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      pill
                      onClick={() =>
                        void switchWorkspace("explainer", { episodeId: job.episode_id })
                      }
                    >
                      前往剧集工作台
                    </Button>
                    {isExplainerJobLive(job) ? (
                      <Button
                        size="sm"
                        variant="danger"
                        pill
                        onClick={() => void cancelExplainerJob(job.job_id)}
                      >
                        <StopCircle className="h-3.5 w-3.5" />
                        取消任务
                      </Button>
                    ) : (
                      <>
                        {(job.state === "failed" || job.state === "cancelled") &&
                          job.kind === "build" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              pill
                              onClick={() => void handleRebuildExplainer(job)}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              重试构建
                            </Button>
                          )}
                        <Button
                          size="sm"
                          variant="ghost"
                          pill
                          onClick={() => void deleteExplainerJob(job.job_id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          删除记录
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                {isExplainerJobLive(job) && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
                      <span>当前阶段：{stageName}</span>
                      {pct !== null && <span className="font-mono tabular-nums">{pct}%</span>}
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[var(--edge)]">
                      {pct !== null ? (
                        <div
                          className="h-full rounded-full bg-[var(--accent)] transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      ) : (
                        <div className="cue-indeterminate h-full rounded-full bg-[var(--accent)]" />
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-[12px] font-semibold text-[var(--muted)]">流水线阶段进度</div>
                  <div className="space-y-2">
                    {steps.map((s) => (
                      <Subcard key={s.id} className="flex items-center justify-between gap-2 p-3">
                        <div className="flex items-center gap-2">
                          {s.state === "done" ? (
                            <CheckCircle2 className="h-4 w-4 text-[var(--green)]" />
                          ) : s.state === "running" ? (
                            <Activity className="h-4 w-4 animate-pulse text-[var(--accent-text)]" />
                          ) : s.state === "failed" ? (
                            <XCircle className="h-4 w-4 text-[var(--red)]" />
                          ) : (
                            <Clock className="h-4 w-4 text-[var(--muted)]" />
                          )}
                          <span className="text-[13px] font-semibold text-[var(--ink)]">
                            {s.label}
                          </span>
                        </div>
                        <StatusPill tone={stepTone(s.state)}>
                          {STATE_LABELS[s.state] || s.state}
                        </StatusPill>
                      </Subcard>
                    ))}
                  </div>
                </div>

                {job.error && (
                  <Subcard className="border-[var(--red)]/35 bg-[var(--red-soft)] p-3.5">
                    <div className="flex items-start gap-2 text-[13px] font-semibold text-[var(--red)]">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{job.error}</span>
                    </div>
                  </Subcard>
                )}

                <div className="space-y-2">
                  <div className="text-[12px] font-semibold text-[var(--muted)]">
                    任务执行日志（{job.logs?.length || 0} 行）
                  </div>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--log-bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--log-ink)]">
                    {(job.logs || []).join("\n") || "暂无执行日志"}
                  </pre>
                </div>
              </Card>
            );
          })()
        ) : (
          <Card className="p-10 text-center text-[13px] text-[var(--muted)]">
            请在左侧选择一条任务查看流水线阶段与实时日志。
          </Card>
        )}
      </div>
    </div>
  );
}
