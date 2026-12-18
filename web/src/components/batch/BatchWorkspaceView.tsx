import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Copy,
  Layers,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { ApiError, batchApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type {
  BatchMeta,
  BatchPlan,
  BatchPreflightResult,
  BatchRun,
} from "../../lib/types";
import {
  Button,
  Card,
  SegmentedControl,
  StatusPill,
  Subcard,
} from "../ui/Primitives";
import { BatchBuilderDrawer, type BatchBuilderPayload } from "./BatchBuilderDrawer";
import { BatchPreflightModal } from "./BatchPreflightModal";
import { BatchRunMonitor } from "./BatchRunMonitor";
import {
  BATCH_RUN_STATE_LABELS,
  BATCH_TASK_TYPE_LABELS,
  BILI_MODE_LABELS,
  batchStateTone,
  formatShortTimestamp,
  isBatchRunLive,
} from "./batchHelpers";

type WorkspaceTab = "plans" | "runs";

export function BatchWorkspaceView() {
  const {
    switchChannel,
    switchWorkspace,
    selectExplainerEpisode,
    navigateToView,
    syncBatchOverview,
    confirm,
    notice,
  } = useStudio();

  const [tab, setTab] = useState<WorkspaceTab>("plans");
  const [meta, setMeta] = useState<BatchMeta | null>(null);
  const [plans, setPlans] = useState<BatchPlan[]>([]);
  const [runs, setRuns] = useState<BatchRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Builder drawer
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<BatchPlan | null>(null);
  const [savingPlan, setSavingPlan] = useState(false);

  // Preflight modal
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [preflightTitle, setPreflightTitle] = useState("执行前预检");
  const [preflightResult, setPreflightResult] = useState<BatchPreflightResult | null>(null);
  const [preflightLaunchAction, setPreflightLaunchAction] = useState<
    (() => Promise<void>) | null
  >(null);

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const [mRes, pRes, rRes] = await Promise.all([
          batchApi<BatchMeta>("meta"),
          batchApi<{ plans: BatchPlan[] }>("plans"),
          batchApi<{ runs: BatchRun[] }>("runs?limit=30"),
        ]);
        setMeta(mRes);
        setPlans(pRes.plans || []);
        setRuns(rRes.runs || []);
        setSelectedRunId((prev) => {
          if (prev && (rRes.runs || []).some((r) => r.id === prev)) return prev;
          return rRes.runs?.[0]?.id || null;
        });
      } catch (err) {
        if (!silent && err instanceof Error) notice(err.message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [notice],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const hasLiveRun = useMemo(
    () => runs.some((r) => isBatchRunLive(r.state)),
    [runs],
  );

  // Poll runs smoothly while a batch is active/paused or while viewing runs tab
  // (StudioContext already polls /api/batch/plans; skip duplicate syncBatchOverview & hidden tabs)
  useEffect(() => {
    if (!hasLiveRun && tab !== "runs") return;
    const ms = hasLiveRun ? 1800 : 5000;
    let inFlight = false;
    const id = window.setInterval(() => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      void batchApi<{ runs: BatchRun[] }>("runs?limit=30")
        .then((res) => {
          setRuns(res.runs || []);
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }, ms);
    return () => window.clearInterval(id);
  }, [hasLiveRun, tab]);

  const activeRunSpotlight = useMemo(
    () => runs.find((r) => r.state === "running" || r.state === "paused" || r.state === "queued") || null,
    [runs],
  );

  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) || runs[0] || null,
    [runs, selectedRunId],
  );

  const openPreflightBlockerFromError = (
    err: unknown,
    title: string,
    retryLaunch?: () => Promise<void>,
  ) => {
    if (
      err instanceof ApiError &&
      err.detail &&
      typeof err.detail === "object" &&
      "preflight" in (err.detail as Record<string, unknown>)
    ) {
      const pf = (err.detail as { preflight: BatchPreflightResult }).preflight;
      setPreflightTitle(title);
      setPreflightResult(pf);
      setPreflightLaunchAction(() => retryLaunch || null);
      setPreflightOpen(true);
      return true;
    }
    return false;
  };

  const launchPlanOneClick = async (plan: BatchPlan) => {
    setLaunchingId(plan.id);
    try {
      const res = await batchApi<{ run: BatchRun; preflight: BatchPreflightResult }>(
        "runs",
        {
          method: "POST",
          body: { plan_id: plan.id },
        },
      );
      setRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      setSelectedRunId(res.run.id);
      setTab("runs");
      await Promise.all([loadAll(true), syncBatchOverview()]);
      const pubCount = res.preflight?.public_publish_count || 0;
      notice(
        pubCount > 0
          ? `已一键启动「${plan.name}」（共 ${res.run.summary.total} 项，含 ${pubCount} 条 B 站直接公开）`
          : `已一键启动「${plan.name}」（共 ${res.run.summary.total} 项串行执行）`,
      );
    } catch (err) {
      const handled = openPreflightBlockerFromError(
        err,
        `预检未通过 · ${plan.name}`,
        () => launchPlanOneClick(plan),
      );
      if (!handled && err instanceof Error) notice(err.message);
    } finally {
      setLaunchingId(null);
    }
  };

  const handlePreflightPlan = async (plan: BatchPlan) => {
    try {
      const pf = await batchApi<BatchPreflightResult>("preflight", {
        method: "POST",
        body: { plan_id: plan.id },
      });
      setPreflightTitle(`方案预检 · ${plan.name}`);
      setPreflightResult(pf);
      setPreflightLaunchAction(() => async () => {
        setPreflightOpen(false);
        await launchPlanOneClick(plan);
      });
      setPreflightOpen(true);
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    }
  };

  const handleTogglePin = async (plan: BatchPlan) => {
    try {
      const res = await batchApi<{ plans: BatchPlan[] }>(`plans/${plan.id}`, {
        method: "PUT",
        body: { pinned: !plan.pinned },
      });
      setPlans(res.plans || []);
      await syncBatchOverview();
      notice(plan.pinned ? "已取消置顶" : "已置顶为常用一键方案");
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    }
  };

  const handleDuplicatePlan = async (plan: BatchPlan) => {
    try {
      const res = await batchApi<{ plan: BatchPlan; plans: BatchPlan[] }>(
        `plans/${plan.id}/duplicate`,
        { method: "POST" },
      );
      setPlans(res.plans || []);
      await syncBatchOverview();
      notice(`已复制方案「${res.plan.name}」`);
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    }
  };

  const handleDeletePlan = async (plan: BatchPlan) => {
    const ok = await confirm({
      title: `删除批量方案「${plan.name}」？`,
      description: "删除方案不会影响历史执行记录与已生成的视频成片。",
      confirmLabel: "删除方案",
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await batchApi<{ plans: BatchPlan[] }>(`plans/${plan.id}`, {
        method: "DELETE",
      });
      setPlans(res.plans || []);
      await syncBatchOverview();
      notice("已删除批量方案");
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    }
  };

  const savePlanPayload = async (payload: BatchBuilderPayload): Promise<BatchPlan> => {
    const body = {
      name: payload.name,
      description: payload.description,
      pinned: payload.pinned,
      items: payload.items,
      publish_policy: payload.publish_policy,
      runtime_policy: payload.runtime_policy,
    };
    if (payload.planId) {
      const res = await batchApi<{ plan: BatchPlan; plans: BatchPlan[] }>(
        `plans/${payload.planId}`,
        { method: "PUT", body },
      );
      setPlans(res.plans || []);
      await syncBatchOverview();
      return res.plan;
    }
    const res = await batchApi<{ plan: BatchPlan; plans: BatchPlan[] }>("plans", {
      method: "POST",
      body,
    });
    setPlans(res.plans || []);
    await syncBatchOverview();
    return res.plan;
  };

  const handleBuilderSave = async (payload: BatchBuilderPayload) => {
    setSavingPlan(true);
    try {
      const saved = await savePlanPayload(payload);
      setBuilderOpen(false);
      setEditingPlan(null);
      notice(`已保存批量方案「${saved.name}」`);
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    } finally {
      setSavingPlan(false);
    }
  };

  const handleBuilderSaveAndRun = async (payload: BatchBuilderPayload) => {
    setSavingPlan(true);
    try {
      const saved = await savePlanPayload(payload);
      setBuilderOpen(false);
      setEditingPlan(null);
      await launchPlanOneClick(saved);
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    } finally {
      setSavingPlan(false);
    }
  };

  const handleBuilderPreflight = async (payload: BatchBuilderPayload) => {
    try {
      const pf = await batchApi<BatchPreflightResult>("preflight", {
        method: "POST",
        body: {
          name: payload.name,
          items: payload.items,
          publish_policy: payload.publish_policy,
          runtime_policy: payload.runtime_policy,
        },
      });
      setPreflightTitle(`预检预览 · ${payload.name}`);
      setPreflightResult(pf);
      setPreflightLaunchAction(() => async () => {
        setPreflightOpen(false);
        await handleBuilderSaveAndRun(payload);
      });
      setPreflightOpen(true);
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    }
  };

  const handleCloneTemplate = async (
    tpl: BatchMeta["builtin_templates"][number],
  ) => {
    try {
      const res = await batchApi<{ plan: BatchPlan; plans: BatchPlan[] }>("plans", {
        method: "POST",
        body: {
          name: tpl.name,
          description: tpl.description,
          pinned: false,
          items: tpl.items,
          publish_policy: tpl.publish_policy,
          runtime_policy: tpl.runtime_policy,
        },
      });
      setPlans(res.plans || []);
      setEditingPlan(res.plan);
      setBuilderOpen(true);
      notice(`已从模板创建「${res.plan.name}」，可按需微调`);
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    }
  };

  const mutateRun = async (
    actionKey: string,
    path: string,
    msg: string,
    body?: unknown,
  ) => {
    setBusyAction(actionKey);
    try {
      const res = await batchApi<{ run: BatchRun }>(path, { method: "POST", body });
      setRuns((prev) =>
        prev.map((r) => (r.id === res.run.id ? res.run : r)),
      );
      await syncBatchOverview();
      notice(msg);
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePauseRun = (runId: string) =>
    mutateRun("pause", `runs/${runId}/pause`, "已发送暂停指令（当前步骤完成后生效）");

  const handleResumeRun = (runId: string) =>
    mutateRun("resume", `runs/${runId}/resume`, "已恢复串行执行队列");

  const handleCancelRun = async (runId: string) => {
    const ok = await confirm({
      title: "确认中止当前批量任务？",
      description: "将立即中止正在运行的步骤与后续排队任务，已完成的视频和已发稿件不会受影响。",
      confirmLabel: "中止整批",
      destructive: true,
    });
    if (!ok) return;
    await mutateRun("cancel", `runs/${runId}/cancel`, "已中止整批任务");
  };

  const handleRetryFailed = (runId: string, itemIds?: string[]) =>
    mutateRun(
      "retry",
      `runs/${runId}/retry-failed`,
      "已重新入队重试（自动跳过已完成步骤）",
      itemIds ? { item_ids: itemIds } : {},
    );

  const handleSkipItem = (runId: string, itemId: string) =>
    mutateRun("skip", `runs/${runId}/items/${itemId}/skip`, "已跳过该子任务");

  const handleDeleteRun = async (run: BatchRun) => {
    if (isBatchRunLive(run.state)) {
      notice("运行中、排队中或已暂停的批次无法删除，请先中止整批");
      return;
    }
    const ok = await confirm({
      title: `删除批次记录「${run.name}」？`,
      description:
        "仅删除该次批次运行记录与执行日志，不会删除已生成的视频成片与已发布的 B 站稿件。",
      confirmLabel: "删除记录",
      destructive: true,
    });
    if (!ok) return;
    setBusyAction("delete");
    try {
      const idx = runs.findIndex((r) => r.id === run.id);
      const res = await batchApi<{
        deleted: string;
        runs: BatchRun[];
        plans?: BatchPlan[];
      }>(`runs/${run.id}`, { method: "DELETE" });
      const nextRuns = res.runs || [];
      setRuns(nextRuns);
      if (res.plans) setPlans(res.plans);
      setSelectedRunId((prev) => {
        if (prev && prev !== run.id && nextRuns.some((r) => r.id === prev)) {
          return prev;
        }
        if (nextRuns.length === 0) return null;
        const fallbackIdx = Math.min(Math.max(idx, 0), nextRuns.length - 1);
        return nextRuns[fallbackIdx]?.id || nextRuns[0]?.id || null;
      });
      await syncBatchOverview();
      notice("已删除批次记录");
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearFinishedRuns = async () => {
    const deletableCount = runs.filter((r) => !isBatchRunLive(r.state)).length;
    if (deletableCount === 0) return;
    const ok = await confirm({
      title: `清理 ${deletableCount} 条已结束的批次记录？`,
      description:
        "仅删除已完成、失败或已中止的历史记录与日志；进行中、排队中与已暂停的批次会保留，已生成的成片与已发稿件不受影响。",
      confirmLabel: "确认清理",
      destructive: true,
    });
    if (!ok) return;
    setBusyAction("delete");
    try {
      const res = await batchApi<{
        deleted_count: number;
        runs: BatchRun[];
        plans?: BatchPlan[];
      }>("runs", { method: "DELETE" });
      const nextRuns = res.runs || [];
      setRuns(nextRuns);
      if (res.plans) setPlans(res.plans);
      setSelectedRunId((prev) => {
        if (prev && nextRuns.some((r) => r.id === prev)) return prev;
        return nextRuns[0]?.id || null;
      });
      await syncBatchOverview();
      notice(
        res.deleted_count > 0
          ? `已清理 ${res.deleted_count} 条历史批次记录`
          : "没有可清理的历史批次记录",
      );
    } catch (err) {
      if (err instanceof Error) notice(err.message);
    } finally {
      setBusyAction(null);
    }
  };

  const openNewsEdition = (channel: string, _editionId: string) => {
    void switchChannel(channel).then(() => navigateToView("film"));
  };

  const openExplainerEpisode = (episodeId: string) => {
    void switchWorkspace("explainer").then(() => selectExplainerEpisode(episodeId));
  };

  const liveCount = runs.filter((r) => isBatchRunLive(r.state)).length;
  const deletableCount = runs.length - liveCount;

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[20px] font-bold tracking-[-0.022em] text-[var(--ink)]">
              批量工作台
            </h1>
            <StatusPill tone="neutral">严格串行 · 支持暂停续跑</StatusPill>
            {meta && (
              <StatusPill tone={meta.platforms.bilibili.ready ? "ready" : "dirty"}>
                {meta.platforms.bilibili.ready
                  ? "B 站发布就绪（默认立即公开）"
                  : "B 站未登录（点击设置配置）"}
              </StatusPill>
            )}
          </div>
          <p className="mt-1 text-[12.5px] text-[var(--muted)]">
            将多频道资讯、大模型周榜与科普 / GitHub 动画编排为一键批量方案，点击即可按顺序自动出片并直发 B 站。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="md"
            variant="secondary"
            pill
            disabled={refreshing}
            onClick={() => void loadAll()}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
            <span>刷新</span>
          </Button>
          <Button
            size="md"
            variant="primary"
            pill
            onClick={() => {
              setEditingPlan(null);
              setBuilderOpen(true);
            }}
          >
            <Plus className="h-4 w-4" />
            <span>新建批量方案</span>
          </Button>
        </div>
      </div>

      {/* Live Spotlight Banner when viewing Plans */}
      {tab === "plans" && activeRunSpotlight && (
        <Card className="border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Activity className="h-4 w-4 text-[var(--accent)]" />
                <span className="text-[13.5px] font-bold text-[var(--ink)]">
                  {activeRunSpotlight.name}
                </span>
                <StatusPill tone={batchStateTone(activeRunSpotlight.state)}>
                  {BATCH_RUN_STATE_LABELS[activeRunSpotlight.state]}
                </StatusPill>
                <span className="font-[var(--mono)] text-[12px] font-bold text-[var(--accent-text)]">
                  {activeRunSpotlight.summary.percent}%（{activeRunSpotlight.summary.done}/
                  {activeRunSpotlight.summary.total}）
                </span>
              </div>
              <div className="mt-1 text-[12px] text-[var(--ink-2)]">
                {activeRunSpotlight.status_note}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {activeRunSpotlight.state === "paused" ? (
                <Button
                  size="sm"
                  variant="primary"
                  pill
                  onClick={() => void handleResumeRun(activeRunSpotlight.id)}
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>继续</span>
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  pill
                  onClick={() => void handlePauseRun(activeRunSpotlight.id)}
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>暂停</span>
                </Button>
              )}
              <Button
                size="sm"
                variant="mono"
                pill
                onClick={() => {
                  setSelectedRunId(activeRunSpotlight.id);
                  setTab("runs");
                }}
              >
                <span>查看实时监控</span>
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Main Segmented Switcher */}
      <div className="flex items-center justify-between gap-3">
        <SegmentedControl<WorkspaceTab>
          value={tab}
          onChange={setTab}
          options={[
            {
              value: "plans",
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5" />
                  <span>一键方案库 ({plans.length})</span>
                </span>
              ),
            },
            {
              value: "runs",
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5" />
                  <span>
                    运行监控与历史 ({runs.length})
                    {liveCount > 0 ? ` · ${liveCount} 进行中` : ""}
                  </span>
                </span>
              ),
            },
          ]}
        />
      </div>

      {/* Tab 1: One-Click Plans Library */}
      {tab === "plans" && (
        <div className="space-y-6">
          {loading ? (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="apple-card h-44 animate-pulse bg-[var(--surface-sub)]" />
              <div className="apple-card h-44 animate-pulse bg-[var(--surface-sub)]" />
            </div>
          ) : plans.length === 0 ? (
            <Card className="flex flex-col items-center justify-center gap-3 py-14 text-center">
              <Layers className="h-9 w-9 text-[var(--muted)]" />
              <div className="text-[15px] font-bold text-[var(--ink)]">
                还没有保存的批量方案
              </div>
              <p className="max-w-md text-[12.5px] text-[var(--muted)]">
                点击下方按钮自由组合多频道资讯、大模型周榜和科普动画，保存后下次即可一键启动串行生产与 B 站发布。
              </p>
              <Button
                variant="primary"
                pill
                onClick={() => {
                  setEditingPlan(null);
                  setBuilderOpen(true);
                }}
              >
                <Plus className="h-4 w-4" />
                <span>新建第一个批量方案</span>
              </Button>
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {plans.map((plan) => {
                const enabledItems = plan.items.filter((i) => i.enabled);
                const biliCount = enabledItems.filter((i) =>
                  i.publish_targets.includes("bilibili"),
                ).length;
                const biliMode = plan.publish_policy?.bilibili?.publish_mode || "public";
                const isLaunching = launchingId === plan.id;
                const typeSet = Array.from(
                  new Set(enabledItems.map((i) => BATCH_TASK_TYPE_LABELS[i.task_type])),
                );

                return (
                  <Card
                    key={plan.id}
                    className={cn(
                      "flex flex-col justify-between p-4 transition",
                      plan.pinned && "ring-1 ring-[var(--accent)]/25",
                    )}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {plan.pinned && (
                              <Pin className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            )}
                            <h3 className="truncate text-[15px] font-bold text-[var(--ink)]">
                              {plan.name}
                            </h3>
                          </div>
                          {plan.description && (
                            <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                              {plan.description}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => void handleTogglePin(plan)}
                            title={plan.pinned ? "取消置顶" : "置顶方案"}
                            className={cn(
                              "inline-flex h-7 w-7 items-center justify-center rounded-lg transition",
                              plan.pinned
                                ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                                : "text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                            )}
                          >
                            <Pin className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPlan(plan);
                              setBuilderOpen(true);
                            }}
                            title="编辑方案"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDuplicatePlan(plan)}
                            title="复制方案"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeletePlan(plan)}
                            title="删除方案"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Badges */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill tone="neutral">
                          {enabledItems.length} 条串行任务
                        </StatusPill>
                        {biliCount > 0 && (
                          <StatusPill
                            tone={biliMode === "public" ? "working" : "indigo"}
                          >
                            B站 {biliCount} 条 · {BILI_MODE_LABELS[biliMode]}
                          </StatusPill>
                        )}
                        {typeSet.slice(0, 3).map((t) => (
                          <StatusPill key={t} tone="neutral">
                            {t}
                          </StatusPill>
                        ))}
                      </div>

                      {/* Compact Task Sequence Preview */}
                      <div className="space-y-1 rounded-[10px] border border-[var(--edge)] bg-[var(--surface-sub)] px-3 py-2 text-[12px]">
                        {enabledItems.slice(0, 4).map((it, idx) => (
                          <div
                            key={it.id}
                            className="flex items-center justify-between gap-2 text-[var(--ink-2)]"
                          >
                            <span className="truncate">
                              <span className="mr-1.5 font-[var(--mono)] text-[11px] text-[var(--muted)]">
                                {idx + 1}.
                              </span>
                              {it.label || BATCH_TASK_TYPE_LABELS[it.task_type]}
                            </span>
                            {it.publish_targets.includes("bilibili") && (
                              <span className="shrink-0 text-[10.5px] font-semibold text-[var(--bili)]">
                                B站
                              </span>
                            )}
                          </div>
                        ))}
                        {enabledItems.length > 4 && (
                          <div className="text-[11px] text-[var(--muted)]">
                            … 以及另外 {enabledItems.length - 4} 条任务
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Footer: Last Run + One-Click Action */}
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--edge)] pt-3">
                      <div className="text-[11.5px] text-[var(--muted)]">
                        {plan.last_run_at ? (
                          <button
                            type="button"
                            onClick={() => {
                              if (plan.last_run_id) {
                                setSelectedRunId(plan.last_run_id);
                                setTab("runs");
                              }
                            }}
                            className="inline-flex items-center gap-1.5 hover:text-[var(--ink)]"
                          >
                            <span>上次：{formatShortTimestamp(plan.last_run_at)}</span>
                            {plan.last_run_state && (
                              <StatusPill tone={batchStateTone(plan.last_run_state)}>
                                {BATCH_RUN_STATE_LABELS[plan.last_run_state] ||
                                  plan.last_run_state}
                              </StatusPill>
                            )}
                          </button>
                        ) : (
                          <span>尚未执行过</span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          pill
                          onClick={() => void handlePreflightPlan(plan)}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>预检</span>
                        </Button>
                        <Button
                          size="sm"
                          variant={biliCount > 0 ? "bili" : "primary"}
                          pill
                          disabled={!enabledItems.length || isLaunching}
                          onClick={() => void launchPlanOneClick(plan)}
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>{isLaunching ? "启动中…" : "一键执行"}</span>
                        </Button>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}

          {/* Built-in Templates Quick Gallery */}
          {meta && meta.builtin_templates.length > 0 && (
            <div className="space-y-2.5 pt-2">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--muted)] uppercase tracking-[0.04em]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>快速参考模板（点击复制为可编辑方案）</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {meta.builtin_templates.map((tpl) => (
                  <Subcard
                    key={tpl.id}
                    className="flex flex-col justify-between gap-2 p-3"
                  >
                    <div>
                      <div className="text-[13px] font-bold text-[var(--ink)]">
                        {tpl.name}
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11.5px] text-[var(--muted)]">
                        {tpl.description}
                      </p>
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[11px] text-[var(--muted)]">
                        {tpl.items.length} 条任务
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        pill
                        onClick={() => void handleCloneTemplate(tpl)}
                      >
                        <Plus className="h-3 w-3" />
                        <span>使用模板</span>
                      </Button>
                    </div>
                  </Subcard>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Live Monitor & Run History */}
      {tab === "runs" && (
        <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          {/* Left History List */}
          <Card className="h-fit overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--edge)] px-3.5 py-2.5 text-[12px] font-bold text-[var(--muted)]">
              <span>批次记录 ({runs.length})</span>
              {deletableCount > 0 && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleClearFinishedRuns()}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--muted)] transition hover:bg-[var(--red-soft)] hover:text-[var(--red)] disabled:opacity-40"
                  title="清理所有已完成、失败或已中止的批次记录"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>清理已结束</span>
                </button>
              )}
            </div>
            {runs.length === 0 ? (
              <div className="px-4 py-8 text-center text-[12.5px] text-[var(--muted)]">
                暂无运行记录，前往方案库点击「一键执行」即可开始。
              </div>
            ) : (
              <div className="max-h-[620px] divide-y divide-[var(--edge)] overflow-y-auto">
                {runs.map((r) => {
                  const active = selectedRun?.id === r.id;
                  const canDelete = !isBatchRunLive(r.state);
                  return (
                    <div
                      key={r.id}
                      className={cn(
                        "group flex items-stretch transition",
                        active
                          ? "bg-[var(--accent-soft)]/70"
                          : "hover:bg-[var(--surface-hover)]",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedRunId(r.id)}
                        className={cn(
                          "flex min-w-0 flex-1 flex-col gap-1 text-left",
                          canDelete ? "py-3 pl-3.5 pr-1.5" : "px-3.5 py-3",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-semibold text-[var(--ink)]">
                            {r.name}
                          </span>
                          <StatusPill tone={batchStateTone(r.state)}>
                            {BATCH_RUN_STATE_LABELS[r.state] || r.state}
                          </StatusPill>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                          <span className="font-[var(--mono)]">
                            {formatShortTimestamp(r.created_at)}
                          </span>
                          <span className="font-[var(--mono)]">
                            {r.summary.done}/{r.summary.total} ({r.summary.percent}%)
                          </span>
                        </div>
                      </button>
                      {canDelete && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleDeleteRun(r)}
                          title="删除批次记录"
                          aria-label={`删除批次记录 ${r.name}`}
                          className="mr-2 inline-flex h-7 w-7 shrink-0 self-center items-center justify-center rounded-lg text-[var(--muted)] opacity-60 transition hover:bg-[var(--red-soft)] hover:text-[var(--red)] hover:opacity-100 group-hover:opacity-100 disabled:opacity-30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Right Live Run Monitor */}
          <div className="min-w-0">
            {selectedRun ? (
              <BatchRunMonitor
                run={selectedRun}
                busyAction={busyAction}
                onPause={handlePauseRun}
                onResume={handleResumeRun}
                onCancel={handleCancelRun}
                onDelete={handleDeleteRun}
                onRetryFailed={handleRetryFailed}
                onSkipItem={handleSkipItem}
                onOpenNewsEdition={openNewsEdition}
                onOpenExplainerEpisode={openExplainerEpisode}
              />
            ) : (
              <Card className="py-16 text-center text-[13px] text-[var(--muted)]">
                请在左侧选择一次批次运行查看实时进度与产物。
              </Card>
            )}
          </div>
        </div>
      )}

      {/* Builder Drawer */}
      <BatchBuilderDrawer
        open={builderOpen}
        meta={meta}
        editingPlan={editingPlan}
        saving={savingPlan}
        onClose={() => {
          setBuilderOpen(false);
          setEditingPlan(null);
        }}
        onSave={handleBuilderSave}
        onSaveAndRun={handleBuilderSaveAndRun}
        onPreflight={handleBuilderPreflight}
      />

      {/* Preflight Modal */}
      <BatchPreflightModal
        open={preflightOpen}
        title={preflightTitle}
        preflight={preflightResult}
        launching={launchingId !== null || savingPlan}
        onClose={() => setPreflightOpen(false)}
        onLaunch={
          preflightLaunchAction
            ? () => {
                void preflightLaunchAction();
              }
            : undefined
        }
        onGoSettings={() => {
          setPreflightOpen(false);
          void navigateToView("environment", { envTab: "accounts" });
        }}
      />
    </div>
  );
}
