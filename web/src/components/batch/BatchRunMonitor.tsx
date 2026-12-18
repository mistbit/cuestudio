import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Film,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  ScrollText,
  SkipForward,
  StopCircle,
  Trash2,
  XCircle,
} from "lucide-react";
import { batchApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type { BatchRun, BatchRunItem, BatchStepItem } from "../../lib/types";
import { Button, Card, StatusPill, Subcard } from "../ui/Primitives";
import {
  BATCH_ITEM_STATE_LABELS,
  BATCH_RUN_STATE_LABELS,
  BATCH_TASK_TYPE_LABELS,
  BILI_MODE_LABELS,
  batchStateTone,
  formatDurationBetween,
  formatShortTimestamp,
  isBatchRunLive,
} from "./batchHelpers";

function StepIcon({ state }: { state: string }) {
  if (state === "done") return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--green)]" />;
  if (state === "running") {
    return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />;
  }
  if (state === "failed") return <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--red)]" />;
  if (state === "skipped" || state === "cancelled") {
    return <SkipForward className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />;
  }
  return <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--tertiary)]" />;
}

export function BatchRunMonitor({
  run,
  busyAction,
  onPause,
  onResume,
  onCancel,
  onDelete,
  onRetryFailed,
  onSkipItem,
  onOpenNewsEdition,
  onOpenExplainerEpisode,
}: {
  run: BatchRun;
  busyAction: string | null;
  onPause: (runId: string) => Promise<void>;
  onResume: (runId: string) => Promise<void>;
  onCancel: (runId: string) => Promise<void>;
  onDelete?: (run: BatchRun) => Promise<void>;
  onRetryFailed: (runId: string, itemIds?: string[]) => Promise<void>;
  onSkipItem: (runId: string, itemId: string) => Promise<void>;
  onOpenNewsEdition: (channel: string, editionId: string) => void;
  onOpenExplainerEpisode: (episodeId: string) => void;
}) {
  const [logsOpen, setLogsOpen] = useState(false);
  const [logsText, setLogsText] = useState("");
  const live = isBatchRunLive(run.state);

  const loadLogs = useCallback(async () => {
    try {
      const res = await batchApi<{ logs: string }>(`runs/${run.id}/logs?lines=200`);
      setLogsText(res.logs || "暂无批次执行日志");
    } catch {
      setLogsText("读取批次日志失败");
    }
  }, [run.id]);

  useEffect(() => {
    if (!logsOpen) return;
    void loadLogs();
    if (!live) return;
    const id = window.setInterval(() => {
      void loadLogs();
    }, 2000);
    return () => window.clearInterval(id);
  }, [live, loadLogs, logsOpen]);

  const canPause = run.state === "running" || run.state === "queued";
  const canResume = run.state === "paused";
  const canCancel = live;
  const hasRetryable = run.items.some(
    (it) => it.state === "failed" || it.state === "cancelled",
  );

  const renderStepRow = (st: BatchStepItem) => (
    <div
      key={st.id}
      className={cn(
        "flex min-w-0 flex-col gap-0.5 overflow-hidden rounded-[9px] border px-2.5 py-1.5 text-[12px]",
        st.state === "running"
          ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]"
          : st.state === "failed"
            ? "border-[var(--red)]/35 bg-[var(--red-soft)]"
            : "border-[var(--edge)] bg-[var(--surface-sub)]",
      )}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <StepIcon state={st.state} />
          <span className="min-w-0 flex-1 truncate font-medium text-[var(--ink)]">
            {st.label}
          </span>
        </div>
        {!st.detail && (st.state === "done" || st.state === "running") && (
          <span className="shrink-0 text-[11px] text-[var(--muted)]">
            {st.state === "done" ? "完成" : "进行中…"}
          </span>
        )}
      </div>
      {st.detail && (
        <div
          title={st.detail}
          className={cn(
            "truncate pl-[22px] text-[11px] leading-snug",
            st.state === "running"
              ? "font-medium text-[var(--accent-text)]"
              : "text-[var(--muted)]",
          )}
        >
          {st.detail}
        </div>
      )}
    </div>
  );

  const renderItemOutputs = (it: BatchRunItem) => {
    const out = it.outputs || {};
    const bili = out.published?.bilibili;
    const yt = out.published?.youtube;
    const douyin = out.douyin_export;
    const hasAny = Boolean(
      bili || yt || douyin || out.edition_id || out.episode_id,
    );
    if (!hasAny) return null;

    return (
      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--edge)] pt-2.5">
        {bili && (
          <a
            href={
              bili.url ||
              (bili.bvid ? `https://www.bilibili.com/video/${bili.bvid}` : undefined)
            }
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bili-soft)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--bili)] hover:opacity-90"
          >
            <span>
              B 站 {bili.skipped_duplicate ? "已跳过重复" : "已发布"}
              {bili.bvid ? ` · ${bili.bvid}` : ""}
            </span>
            {(bili.url || bili.bvid) && <ExternalLink className="h-3 w-3" />}
          </a>
        )}
        {yt && (
          <a
            href={yt.studio_url || yt.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--indigo-soft)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--indigo)] hover:opacity-90"
          >
            <span>YouTube {yt.video_id || "已上传"}</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
        {out.edition_id && out.channel && (
          <button
            type="button"
            onClick={() => onOpenNewsEdition(String(out.channel), String(out.edition_id))}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--edge-strong)] bg-[var(--surface)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <Film className="h-3 w-3" />
            <span>打开期号 {out.edition_id}</span>
          </button>
        )}
        {out.episode_id && (
          <button
            type="button"
            onClick={() => onOpenExplainerEpisode(String(out.episode_id))}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--edge-strong)] bg-[var(--surface)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            <Film className="h-3 w-3" />
            <span>查看科普剧集 {out.episode_id}</span>
          </button>
        )}
        {douyin?.item_dir && (
          <span
            title={douyin.item_dir}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-2.5 py-1 text-[11px] font-medium text-[var(--muted)]"
          >
            <FolderOpen className="h-3 w-3" />
            <span>抖音交付包已归集</span>
          </span>
        )}
      </div>
    );
  };

  return (
    <Card className="overflow-hidden">
      {/* Header & Global Controls */}
      <div className="space-y-3 border-b border-[var(--edge)] bg-[var(--surface-elevated)] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-[16px] font-bold tracking-[-0.018em] text-[var(--ink)]">
                {run.name}
              </h3>
              <StatusPill tone={batchStateTone(run.state)}>
                {BATCH_RUN_STATE_LABELS[run.state] || run.state}
              </StatusPill>
              <StatusPill tone="neutral">
                B站 ·{" "}
                {BILI_MODE_LABELS[run.publish_policy?.bilibili?.publish_mode || "public"]}
              </StatusPill>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--muted)]">
              <span>{run.status_note}</span>
              <span className="font-[var(--mono)]">
                创建于 {formatShortTimestamp(run.created_at)}
              </span>
              {run.started_at && (
                <span className="font-[var(--mono)]">
                  耗时 {formatDurationBetween(run.started_at, run.finished_at)}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {canPause && (
              <Button
                size="sm"
                variant="secondary"
                pill
                disabled={busyAction !== null}
                onClick={() => void onPause(run.id)}
              >
                <Pause className="h-3.5 w-3.5" />
                <span>{busyAction === "pause" ? "暂停中…" : "暂停"}</span>
              </Button>
            )}
            {canResume && (
              <Button
                size="sm"
                variant="primary"
                pill
                disabled={busyAction !== null}
                onClick={() => void onResume(run.id)}
              >
                <Play className="h-3.5 w-3.5" />
                <span>{busyAction === "resume" ? "恢复中…" : "继续执行"}</span>
              </Button>
            )}
            {hasRetryable && (
              <Button
                size="sm"
                variant="mono"
                pill
                disabled={busyAction !== null}
                onClick={() => void onRetryFailed(run.id)}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>仅重试失败项</span>
              </Button>
            )}
            {canCancel && (
              <Button
                size="sm"
                variant="danger"
                pill
                disabled={busyAction !== null}
                onClick={() => void onCancel(run.id)}
              >
                <StopCircle className="h-3.5 w-3.5" />
                <span>中止整批</span>
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              pill
              onClick={() => setLogsOpen((v) => !v)}
            >
              <ScrollText className="h-3.5 w-3.5" />
              <span>{logsOpen ? "收起日志" : "执行日志"}</span>
            </Button>
            {!live && onDelete && (
              <Button
                size="sm"
                variant="ghost"
                pill
                disabled={busyAction !== null}
                onClick={() => void onDelete(run)}
                className="text-[var(--muted)] hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{busyAction === "delete" ? "删除中…" : "删除记录"}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Smooth Step-Level Progress Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[12px]">
            <div className="flex flex-wrap items-center gap-3 font-medium text-[var(--ink-2)]">
              <span>
                任务进度 <strong className="font-[var(--mono)]">{run.summary.done}/{run.summary.total}</strong>
              </span>
              {run.summary.published_bilibili > 0 && (
                <span className="text-[var(--bili)]">
                  B 站已发 <strong>{run.summary.published_bilibili}</strong>
                </span>
              )}
              {run.summary.failed > 0 && (
                <span className="text-[var(--red)]">
                  失败 <strong>{run.summary.failed}</strong>
                </span>
              )}
              {run.summary.skipped > 0 && (
                <span className="text-[var(--muted)]">
                  跳过 {run.summary.skipped}
                </span>
              )}
            </div>
            <span className="font-[var(--mono)] font-bold text-[var(--ink)]">
              {run.summary.percent}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-sub)]">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-500",
                run.state === "failed"
                  ? "bg-[var(--red)]"
                  : run.state === "paused" || run.state === "partial_failed"
                    ? "bg-[var(--amber)]"
                    : run.state === "done"
                      ? "bg-[var(--green)]"
                      : "bg-[var(--accent)]",
              )}
              style={{ width: `${run.summary.percent}%` }}
            />
          </div>
        </div>
      </div>

      {/* Optional Live Log Drawer */}
      {logsOpen && (
        <div className="border-b border-[var(--edge)] bg-[#11141a] p-3.5 text-[#d7dee8]">
          <div className="mb-2 flex items-center justify-between text-[11.5px] text-[#8d99ae]">
            <span className="font-[var(--mono)]">batch/runs/{run.id}.log</span>
            <button
              type="button"
              onClick={() => void loadLogs()}
              className="rounded px-2 py-0.5 hover:bg-white/10 hover:text-white"
            >
              刷新日志
            </button>
          </div>
          <pre className="max-h-[220px] overflow-auto font-[var(--mono)] text-[11.5px] leading-relaxed whitespace-pre-wrap break-words">
            {logsText || "暂无输出…"}
          </pre>
        </div>
      )}

      {/* Serial Items List */}
      <div className="space-y-3 p-4 sm:p-5">
        {run.items.map((it) => {
          const canSkip =
            it.state === "pending" ||
            it.state === "queued" ||
            it.state === "paused" ||
            it.state === "failed";
          const canRetrySingle =
            it.state === "failed" ||
            it.state === "cancelled" ||
            it.state === "skipped";
          return (
            <Subcard
              key={it.id}
              className={cn(
                "p-3.5 transition",
                it.state === "running" && "border-[var(--accent)]/50 ring-1 ring-[var(--accent)]/15",
                it.state === "failed" && "border-[var(--red)]/35",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-[var(--mono)] text-[11.5px] font-bold text-[var(--muted)]">
                      #{it.seq}
                    </span>
                    <span className="text-[13.5px] font-bold text-[var(--ink)]">
                      {it.label}
                    </span>
                    <StatusPill tone={batchStateTone(it.state)}>
                      {BATCH_ITEM_STATE_LABELS[it.state] || it.state}
                    </StatusPill>
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                    {BATCH_TASK_TYPE_LABELS[it.task_type] || it.task_type}
                    {it.resolved_day ? ` · 目标日期 ${it.resolved_day}` : ""}
                    {it.started_at
                      ? ` · 耗时 ${formatDurationBetween(it.started_at, it.finished_at)}`
                      : ""}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {canRetrySingle && (
                    <Button
                      size="sm"
                      variant="secondary"
                      pill
                      disabled={busyAction !== null}
                      onClick={() => void onRetryFailed(run.id, [it.id])}
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>重试</span>
                    </Button>
                  )}
                  {canSkip && (
                    <Button
                      size="sm"
                      variant="ghost"
                      pill
                      disabled={busyAction !== null}
                      onClick={() => void onSkipItem(run.id, it.id)}
                    >
                      <SkipForward className="h-3 w-3" />
                      <span>跳过</span>
                    </Button>
                  )}
                </div>
              </div>

              {it.error && (
                <div className="mt-2.5 flex items-start gap-2 rounded-[9px] border border-[var(--red)]/30 bg-[var(--red-soft)] px-3 py-2 text-[12px] text-[var(--red)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="min-w-0 flex-1 break-words">
                    <div className="font-semibold">{it.error}</div>
                    {it.error_detail && it.error_detail !== it.error && (
                      <div className="mt-0.5 font-[var(--mono)] text-[11px] opacity-85">
                        {it.error_detail}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {it.steps.length > 0 && (
                <div className="mt-2.5 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {it.steps.map(renderStepRow)}
                </div>
              )}

              {renderItemOutputs(it)}
            </Subcard>
          );
        })}
      </div>
    </Card>
  );
}
