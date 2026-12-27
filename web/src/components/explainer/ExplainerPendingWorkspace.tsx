import { useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ExternalLink,
  Film,
  Loader2,
  RotateCcw,
  Sparkles,
  StopCircle,
  Trash2,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import {
  EXPLAINER_STAGE_NAMES,
  type ExplainerSidebarItem,
  formatExplainerJobBadge,
  getExplainerJobPercent,
  isExplainerJobLive,
} from "../../lib/explainer";
import { cn } from "../../lib/format";
import { Button, Card, StatusPill, Subcard } from "../ui/Primitives";

function formatTargetDuration(sec?: number): string {
  if (!sec) return "";
  if (sec < 60) return `目标 ${sec} 秒`;
  const mins = sec / 60;
  return `目标 ${Number.isInteger(mins) ? mins : mins.toFixed(1)} 分钟`;
}

interface PipelineStep {
  id: string;
  label: string;
  hint: string;
  state: "done" | "active" | "pending" | "failed";
}

function derivePipelineSteps(item: ExplainerSidebarItem): PipelineStep[] {
  const job = item.active_job || item.failed_job;
  const stage = job?.progress?.stage || "starting";
  const isFailed = job?.state === "failed";
  const autoBuild = job?.auto_build !== false;

  const pastPlan =
    Boolean(job?.script_ready) ||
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
    Boolean(job?.timeline_ready) ||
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

  const inRender = [
    "render_scenes",
    "render_scene_preview",
    "remotion_bundle",
    "remotion_render",
    "mux_audio",
    "verify_frames",
    "cover",
  ].includes(stage);

  const isDone = job?.state === "done";

  const rawSteps: Array<{
    id: string;
    label: string;
    hint: string;
    done: boolean;
    active: boolean;
  }> = [
    {
      id: "plan",
      label: "1. AI 编排分镜与口播",
      hint: "规划章节结构、分镜组件与解说词",
      done: pastPlan || isDone,
      active: !pastPlan && !isDone,
    },
  ];

  if (autoBuild) {
    rawSteps.push(
      {
        id: "tts",
        label: "2. 合成口播语音",
        hint: "按句子生成高自然度配音音频",
        done: pastTts || isDone,
        active: pastPlan && !pastTts && stage === "tts",
      },
      {
        id: "align",
        label: "3. 词级对齐与立体声混音",
        hint: "对齐字幕节奏、音效节点与背景音乐",
        done: pastAlign || isDone,
        active: pastTts && !pastAlign && (stage === "align" || stage === "mix"),
      },
      {
        id: "render",
        label: "4. Remotion 渲染与封装成片",
        hint: "生成 1080p 动效视频、封面与字幕",
        done: isDone,
        active: inRender && !isDone,
      },
    );
  }

  let assignedFail = false;
  return rawSteps.map((s) => {
    if (s.done) {
      return { id: s.id, label: s.label, hint: s.hint, state: "done" };
    }
    if (isFailed) {
      if (!assignedFail) {
        assignedFail = true;
        return { id: s.id, label: s.label, hint: s.hint, state: "failed" };
      }
      return { id: s.id, label: s.label, hint: s.hint, state: "pending" };
    }
    if (s.active) {
      return { id: s.id, label: s.label, hint: s.hint, state: "active" };
    }
    return { id: s.id, label: s.label, hint: s.hint, state: "pending" };
  });
}

export function ExplainerPendingWorkspace({
  item,
}: {
  item: ExplainerSidebarItem;
}) {
  const {
    explainerCurrentId,
    explainerSeriesItems,
    selectExplainerEpisode,
    triggerExplainerPrompt,
    dismissExplainerJob,
    cancelExplainerJob,
    navigateToView,
  } = useStudio();

  const [showJobLogs, setShowJobLogs] = useState(true);

  const job = item.active_job || item.failed_job;
  const isLive = isExplainerJobLive(job);
  const isFailed = job?.state === "failed" || job?.state === "cancelled";
  const stageKey = job?.progress?.stage || job?.state || "starting";
  const stageLabel = EXPLAINER_STAGE_NAMES[stageKey] || "后台执行中";
  const pct = job ? getExplainerJobPercent(job) : null;
  const steps = derivePipelineSteps(item);
  const durLabel = formatTargetDuration(job?.target_duration_sec);
  const modeLabel = job?.auto_build === false ? "仅生成剧本" : "自动渲染成片";

  return (
    <div className="space-y-4">
      {/* Matching Single-Row Episode Header */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
          <select
            value={explainerCurrentId}
            onChange={(e) => void selectExplainerEpisode(e.target.value)}
            aria-label="选择科普剧集"
            className="apple-input h-9 w-full truncate py-1.5 text-[12.5px] font-semibold lg:hidden"
          >
            {explainerSeriesItems.map((ep) => (
              <option key={ep.episode_id} value={ep.episode_id}>
                EP{ep.episode_number} · {ep.title}
                {ep.active_job
                  ? ` (${formatExplainerJobBadge(ep.active_job)})`
                  : ep.failed_job
                    ? " (失败)"
                    : ""}
              </option>
            ))}
          </select>

          <div className="hidden min-w-0 max-w-full items-center gap-2 lg:flex">
            <span className="shrink-0 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--accent-text)]">
              EP{item.episode_number}
            </span>
            <h2 className="min-w-0 truncate text-[17px] font-bold tracking-[-0.018em] text-[var(--ink)]">
              {item.title}
            </h2>
          </div>

          <span className="shrink-0 text-[12px] text-[var(--muted)] tabular-nums">
            {[item.series_title, durLabel, modeLabel].filter(Boolean).join(" · ")}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <StatusPill tone={isFailed ? "error" : "working"}>
            {isLive && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
            )}
            <span>
              {job?.state === "cancelled"
                ? "已取消"
                : isFailed
                  ? "任务失败"
                  : stageLabel}
            </span>
          </StatusPill>

          {isLive && job && (
            <Button
              size="sm"
              variant="danger"
              pill
              onClick={() => void cancelExplainerJob(job.job_id)}
            >
              <StopCircle className="h-3.5 w-3.5" />
              取消生成
            </Button>
          )}

          {isFailed && job && (
            <>
              <Button
                size="sm"
                variant="primary"
                pill
                onClick={() =>
                  triggerExplainerPrompt({
                    mode: "new",
                    text: job.prompt || "",
                  })
                }
              >
                <RotateCcw className="h-3.5 w-3.5" />
                重新生成
              </Button>
              <Button
                size="sm"
                variant="ghost"
                pill
                onClick={() => dismissExplainerJob(job.job_id)}
              >
                <Trash2 className="h-3.5 w-3.5" />
                移除
              </Button>
            </>
          )}
          {job && (
            <Button
              size="sm"
              variant="secondary"
              pill
              onClick={() =>
                void navigateToView("tasks", {
                  explainerJobId: job.job_id,
                  tasksScope: "explainer",
                })
              }
            >
              <ExternalLink className="h-3.5 w-3.5" />
              任务中心详情
            </Button>
          )}
        </div>
      </div>

      {/* Matching 2-Column Workspace Layout */}
      <div className="grid grid-cols-1 gap-6 pb-8 lg:grid-cols-[minmax(0,1fr)_minmax(350px,42%)] xl:grid-cols-[minmax(0,1fr)_minmax(420px,44%)] lg:items-start">
        {/* Left Column: Prompt Summary + Pipeline Stepper + Script Placeholder */}
        <div className="min-w-0 space-y-3">
          {job?.prompt && (
            <Subcard className="px-4 py-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.02em] text-[var(--muted)]">
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                <span>创作提示词</span>
              </div>
              <p className="mt-1 text-[13.5px] leading-relaxed text-[var(--ink)]">
                {job.prompt}
              </p>
            </Subcard>
          )}

          <Card className="space-y-4 p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[14.5px] font-bold text-[var(--ink)]">
                  {isFailed ? "制片流水线已中断" : "AI 导演正在策划这一集"}
                </h3>
                <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                  {isFailed
                    ? "请检查右侧日志或模型配置后重新发起创作。"
                    : "剧本编排完成后将自动载入分镜台词，届时可直接阅读与微调。"}
                </p>
              </div>
              {pct !== null && (
                <span className="font-mono text-[12px] font-bold text-[var(--accent-text)] tabular-nums">
                  {pct}%
                </span>
              )}
            </div>

            <div className="space-y-2.5">
              {steps.map((step) => (
                <div
                  key={step.id}
                  className={cn(
                    "flex items-start gap-3 rounded-[11px] border px-3.5 py-2.5 transition",
                    step.state === "active"
                      ? "border-[var(--accent)]/35 bg-[var(--accent-soft)]/55"
                      : step.state === "failed"
                        ? "border-[var(--red)]/35 bg-[var(--red-soft)]/60"
                        : "border-[var(--edge)] bg-[var(--surface-sub)]/60",
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full",
                      step.state === "done"
                        ? "bg-[var(--green-soft)] text-[var(--green)]"
                        : step.state === "active"
                          ? "bg-[var(--accent)] text-white"
                          : step.state === "failed"
                            ? "bg-[var(--red)] text-white"
                            : "bg-[var(--surface-hover)] text-[var(--muted)]",
                    )}
                  >
                    {step.state === "done" ? (
                      <Check className="h-3 w-3" />
                    ) : step.state === "active" ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : step.state === "failed" ? (
                      <AlertCircle className="h-3 w-3" />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-60" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div
                      className={cn(
                        "text-[13px] font-semibold",
                        step.state === "pending"
                          ? "text-[var(--muted)]"
                          : step.state === "failed"
                            ? "text-[var(--red)]"
                            : "text-[var(--ink)]",
                      )}
                    >
                      {step.label}
                    </div>
                    <div className="text-[11.5px] text-[var(--muted)]">{step.hint}</div>
                  </div>
                </div>
              ))}
            </div>

            {isFailed && job?.error ? (
              <div className="rounded-[11px] border border-[var(--red)]/30 bg-[var(--red-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--red)]">
                {job.error}
              </div>
            ) : (
              <div className="space-y-2.5 border-t border-[var(--edge)] pt-4">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--muted)]">
                  <span>剧本分镜预览（生成后自动填充）</span>
                  <span className="font-mono">准备中…</span>
                </div>
                <div className="space-y-2">
                  <div className="h-4 w-2/5 animate-pulse rounded-md bg-[var(--surface-sub)]" />
                  <div className="h-3.5 w-full animate-pulse rounded-md bg-[var(--surface-sub)]" />
                  <div className="h-3.5 w-4/5 animate-pulse rounded-md bg-[var(--surface-sub)]" />
                </div>
              </div>
            )}
          </Card>
        </div>

        {/* Right Column: Live Progress & Logs + 16:9 Stage Placeholder */}
        <aside className="min-w-0 space-y-3 lg:sticky lg:top-5">
          {job && (
            <Card className="space-y-2.5 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-bold text-[var(--ink)]">
                    {stageLabel}
                  </div>
                  {job.progress?.total && job.progress.total > 1 ? (
                    <div className="font-mono text-[11px] text-[var(--muted)] tabular-nums">
                      进度 {job.progress.current || 0} / {job.progress.total}
                    </div>
                  ) : null}
                </div>
                <div className="flex items-center gap-1.5">
                  <StatusPill tone={isFailed ? "error" : "working"}>
                    {isFailed ? "失败" : "运行中"}
                  </StatusPill>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowJobLogs((v) => !v)}
                  >
                    日志
                    <ChevronDown
                      className={cn("h-3.5 w-3.5", showJobLogs && "rotate-180")}
                    />
                  </Button>
                </div>
              </div>

              {isLive && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-sub)]">
                  {pct !== null ? (
                    <div
                      className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  ) : (
                    <div className="cue-indeterminate h-full rounded-full bg-[var(--accent)]" />
                  )}
                </div>
              )}

              {job.error && (
                <p className="text-[12px] text-[var(--red)]">{job.error}</p>
              )}

              {showJobLogs && job.logs && job.logs.length > 0 && (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--log-bg)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--log-ink)]">
                  {job.logs.slice(-24).join("\n")}
                </pre>
              )}
            </Card>
          )}

          <Card className="p-4">
            <div className="flex aspect-video flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--edge-strong)] bg-[var(--surface-sub)] px-6 text-center">
              <Film className="mb-2 h-8 w-8 text-[var(--muted)] opacity-60" />
              <span className="text-[13px] font-semibold text-[var(--ink-2)]">
                {isFailed
                  ? "成片生成已中断"
                  : job?.auto_build === false
                    ? "本次仅生成分镜剧本"
                    : "正在后台生成剧本并准备渲染成片"}
              </span>
              <span className="mt-1 text-[11.5px] text-[var(--muted)]">
                {isFailed
                  ? "修复问题后可点击右上角「重新生成」"
                  : "任务完成后，1080p 成片与章节时间轴将自动显示在此处"}
              </span>
            </div>
          </Card>
        </aside>
      </div>
    </div>
  );
}
