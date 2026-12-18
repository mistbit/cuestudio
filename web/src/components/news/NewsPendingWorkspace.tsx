import { useEffect, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  Loader2,
  RotateCcw,
  StopCircle,
  Trash2,
  XCircle,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { newsApi } from "../../lib/api";
import { cn, dateLabel, formatLiveElapsed } from "../../lib/format";
import {
  formatNewsTaskBadge,
  getNewsTaskPercent,
  isNewsTaskLive,
  NEWS_KIND_LABELS,
  NEWS_STEP_LABELS,
  type NewsSidebarItem,
  shortDateBadge,
} from "../../lib/news";
import type { TaskItem } from "../../lib/types";
import { Button, Card, StatusPill, Subcard } from "../ui/Primitives";

const FALLBACK_PREPARE_STEPS = ["collect", "evidence", "write"];
const FALLBACK_DAILY_STEPS = ["collect", "evidence", "write", "bilibili", "youtube", "douyin"];

export function NewsPendingWorkspace({ item }: { item: NewsSidebarItem }) {
  const {
    currentChannel,
    activeChannel,
    syncNewsTasks,
    selectPendingNewsTask,
    dismissNewsTask,
    deleteNewsTask,
    navigateToView,
    confirm,
    notice,
  } = useStudio();

  const task = item.active_task || item.failed_task;
  const [logsOpen, setLogsOpen] = useState(true);
  const [logs, setLogs] = useState("");
  const [busy, setBusy] = useState(false);

  const live = isNewsTaskLive(task);
  const isFailed = task?.state === "failed";
  const pct = task ? getNewsTaskPercent(task) : null;

  const taskId = task?.id ?? null;

  useEffect(() => {
    if (!logsOpen || !taskId) return;
    let cancelled = false;
    let inFlight = false;
    const pull = async () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const res = await newsApi<{ logs: string }>("tasks/logs?lines=50", currentChannel);
        if (!cancelled) setLogs(res.logs || "暂无工作日志");
      } catch {
        if (!cancelled) setLogs("读取工作日志失败");
      } finally {
        inFlight = false;
      }
    };
    void pull();
    if (!live) return;
    const timer = window.setInterval(() => void pull(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [currentChannel, live, logsOpen, taskId]);

  if (!task) return null;

  const stepEntries = Object.entries(task.steps || {});
  const displaySteps =
    stepEntries.length > 0
      ? stepEntries.map(([key, step]) => ({
          id: key,
          label: NEWS_STEP_LABELS[key] || key,
          state: step.state,
          done: step.done,
          total: step.total,
          detail: step.detail,
          error: step.error,
        }))
      : (task.kind === "daily" ? FALLBACK_DAILY_STEPS : FALLBACK_PREPARE_STEPS).map(
          (key, idx) => ({
            id: key,
            label: NEWS_STEP_LABELS[key] || key,
            state: isFailed ? (idx === 0 ? "failed" : "pending") : idx === 0 && live ? "running" : "pending",
            done: undefined,
            total: undefined,
            detail: undefined,
            error: undefined,
          }),
        );

  const handleCancel = async () => {
    if (busy) return;
    if (task.state === "running") {
      const ok = await confirm({
        title: "确认中止新期准备任务？",
        description: "将向后台任务 Worker 发送中止信号，您可以稍后重新拉取该日期稿件。",
        confirmLabel: "中止任务",
        destructive: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await newsApi(`tasks/${task.id}/cancel`, currentChannel, { method: "POST" });
      await syncNewsTasks();
      notice("已发送中止指令");
    } catch (err) {
      notice(err instanceof Error ? err.message : "中止任务失败");
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await newsApi<TaskItem>(`tasks/${task.id}/retry`, currentChannel, {
        method: "POST",
      });
      dismissNewsTask(task.id);
      await syncNewsTasks();
      await selectPendingNewsTask(next.id);
      notice("已重新入队拉取并编撰");
    } catch (err) {
      notice(err instanceof Error ? err.message : "重试失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[900px] space-y-4 pb-16">
      <Card className="space-y-4 p-5 sm:p-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--edge)] pb-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--ink-2)]">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: activeChannel.accent || "#007aff" }}
                />
                {activeChannel.label}
              </span>
              <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--accent-text)] tabular-nums">
                {shortDateBadge(item.date)}
              </span>
              <StatusPill tone={isFailed ? "error" : "working"}>
                {live && <Loader2 className="h-3 w-3 animate-spin" />}
                {formatNewsTaskBadge(task)}
              </StatusPill>
            </div>

            <h2 className="text-[18px] font-bold tracking-tight text-[var(--ink)]">
              {item.date ? dateLabel(item.date) : "新一期资讯"} ·{" "}
              {NEWS_KIND_LABELS[task.kind] || task.kind}
            </h2>

            <p className="text-[12.5px] text-[var(--muted)]">
              {live
                ? `后台正在抓取「${activeChannel.source_label}」并编撰口播稿，完成后将自动载入审阅台${
                    task.started ? ` · 已运行 ${formatLiveElapsed(task.started)}` : ""
                  }`
                : "任务未能顺利完成，您可以查看下方原因与日志，或直接点击重试。"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {live && (
              <Button
                size="sm"
                variant="danger"
                pill
                disabled={busy}
                onClick={() => void handleCancel()}
              >
                <StopCircle className="h-3.5 w-3.5" />
                {task.state === "queued" ? "取消排队" : "中止任务"}
              </Button>
            )}
            {isFailed && (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  pill
                  disabled={busy}
                  onClick={() => void handleRetry()}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重新拉取
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  pill
                  disabled={busy}
                  onClick={() => void deleteNewsTask(task.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除失败任务
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="secondary"
              pill
              onClick={() =>
                void navigateToView("tasks", { taskId: task.id, tasksScope: "news" })
              }
            >
              <ExternalLink className="h-3.5 w-3.5" />
              任务中心详情
            </Button>
          </div>
        </div>

        {/* Progress Bar */}
        {live && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
              <span>整体进度</span>
              {pct !== null && <span className="font-mono font-semibold tabular-nums">{pct}%</span>}
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-sub)]">
              {pct !== null ? (
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: `${pct}%` }}
                />
              ) : (
                <div className="cue-indeterminate h-full rounded-full bg-[var(--accent)]" />
              )}
            </div>
          </div>
        )}

        {/* Pipeline Steps */}
        <div className="space-y-2">
          <div className="text-[12px] font-semibold text-[var(--muted)]">流水线执行阶段</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {displaySteps.map((step) => (
              <Subcard
                key={step.id}
                className={cn(
                  "p-3 transition",
                  step.state === "running" && "border-[var(--accent)]/40 bg-[var(--accent-soft)]/45",
                  step.state === "failed" && "border-[var(--red)]/40 bg-[var(--red-soft)]/50",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {step.state === "done" ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--green)]" />
                    ) : step.state === "running" ? (
                      <Activity className="h-4 w-4 shrink-0 animate-pulse text-[var(--accent-text)]" />
                    ) : step.state === "failed" ? (
                      <XCircle className="h-4 w-4 shrink-0 text-[var(--red)]" />
                    ) : (
                      <Clock className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                    )}
                    <span className="truncate text-[13px] font-semibold text-[var(--ink)]">
                      {step.label}
                    </span>
                  </div>
                  {step.total && step.total > 0 ? (
                    <span className="shrink-0 font-mono text-[11px] text-[var(--muted)] tabular-nums">
                      {step.done || 0}/{step.total}
                    </span>
                  ) : null}
                </div>
                {step.detail && (
                  <p className="mt-1.5 text-[11.5px] leading-snug text-[var(--muted)]">
                    {step.detail}
                  </p>
                )}
                {step.error && (
                  <p className="mt-1.5 text-[11.5px] leading-snug text-[var(--red)]">
                    {step.error}
                  </p>
                )}
              </Subcard>
            ))}
          </div>
        </div>

        {/* Error Box */}
        {task.error && (
          <Subcard className="border-[var(--red)]/35 bg-[var(--red-soft)] p-3.5">
            <div className="flex items-start gap-2 text-[13px] font-semibold text-[var(--red)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{task.error}</span>
            </div>
            {task.error_detail && (
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-[var(--ink-2)]">
                {task.error_detail}
              </pre>
            )}
          </Subcard>
        )}

        {/* Collapsible Live Logs */}
        <div className="rounded-[12px] border border-[var(--edge)]">
          <button
            type="button"
            onClick={() => setLogsOpen((v) => !v)}
            className="flex w-full items-center justify-between px-3.5 py-2.5 text-[12.5px] font-semibold text-[var(--ink)] hover:bg-[var(--surface-hover)]"
          >
            <span>后台 Worker 实时日志（已脱敏）</span>
            <ChevronDown
              className={cn("h-4 w-4 text-[var(--muted)] transition", logsOpen && "rotate-180")}
            />
          </button>
          {logsOpen && (
            <div className="border-t border-[var(--edge)] p-3">
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--log-bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--log-ink)]">
                {logs || "等待 Worker 输出日志…"}
              </pre>
            </div>
          )}
        </div>

        <p className="text-center text-[11.5px] text-[var(--muted)]">
          后台执行期间您仍可在左侧自由切换审阅历史期号；本期准备完成后将自动载入稿件审阅台。
        </p>
      </Card>
    </div>
  );
}
