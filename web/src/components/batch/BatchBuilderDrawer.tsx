import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Film,
  Play,
  Plus,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { cn, shanghaiToday } from "../../lib/format";
import type {
  BatchDayMode,
  BatchFailurePolicy,
  BatchItemTemplate,
  BatchMeta,
  BatchPlan,
  BatchPlatformId,
  BatchPublishPolicy,
  BatchRuntimePolicy,
  BilibiliBatchPublishMode,
} from "../../lib/types";
import {
  Button,
  Field,
  SegmentedControl,
  SlideDrawer,
  StatusPill,
  Subcard,
  Switch,
} from "../ui/Primitives";
import {
  BATCH_TASK_TYPE_LABELS,
  BILI_MODE_LABELS,
  FAILURE_POLICY_LABELS,
  defaultPublishPolicy,
  defaultRuntimePolicy,
  makeBatchItem,
} from "./batchHelpers";

export interface BatchBuilderPayload {
  planId?: string;
  name: string;
  description: string;
  pinned: boolean;
  items: BatchItemTemplate[];
  publish_policy: BatchPublishPolicy;
  runtime_policy: BatchRuntimePolicy;
}

type AddTab = "news" | "leaderboard" | "explainer";
type ExplainerAddMode = "prompt" | "existing";

export function BatchBuilderDrawer({
  open,
  meta,
  editingPlan,
  saving,
  onClose,
  onSave,
  onSaveAndRun,
  onPreflight,
}: {
  open: boolean;
  meta: BatchMeta | null;
  editingPlan: BatchPlan | null;
  saving: boolean;
  onClose: () => void;
  onSave: (payload: BatchBuilderPayload) => Promise<void>;
  onSaveAndRun: (payload: BatchBuilderPayload) => Promise<void>;
  onPreflight: (payload: BatchBuilderPayload) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [pinned, setPinned] = useState(true);
  const [items, setItems] = useState<BatchItemTemplate[]>([]);
  const [publishPolicy, setPublishPolicy] = useState<BatchPublishPolicy>(
    defaultPublishPolicy(),
  );
  const [runtimePolicy, setRuntimePolicy] = useState<BatchRuntimePolicy>(
    defaultRuntimePolicy(),
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Quick-add state
  const [addTab, setAddTab] = useState<AddTab>("news");
  const [newsAction, setNewsAction] = useState<"news_produce" | "news_prepare" | "news_publish">(
    "news_produce",
  );
  const [selectedChannels, setSelectedChannels] = useState<string[]>(["ai"]);
  const [newsDayMode, setNewsDayMode] = useState<BatchDayMode>("today");
  const [newsFixedDay, setNewsFixedDay] = useState(shanghaiToday());
  const [newsPublishBili, setNewsPublishBili] = useState(true);
  const [showMorePlatforms, setShowMorePlatforms] = useState(false);
  const [newsExtraTargets, setNewsExtraTargets] = useState<BatchPlatformId[]>([]);

  // Leaderboard quick-add state
  const [lbAction, setLbAction] = useState<"leaderboard_produce" | "leaderboard_fetch">(
    "leaderboard_produce",
  );
  const [lbFetchFirst, setLbFetchFirst] = useState(true);
  const [lbPublishBili, setLbPublishBili] = useState(true);

  // Explainer quick-add state
  const [expAddMode, setExpAddMode] = useState<ExplainerAddMode>("prompt");
  const [expPromptsText, setExpPromptsText] = useState("");
  const [expSeriesId, setExpSeriesId] = useState<string>("");
  const [expDuration, setExpDuration] = useState<number>(180);
  const [expAutoMedia, setExpAutoMedia] = useState(true);
  const [expAutoBuild, setExpAutoBuild] = useState(true);
  const [expPublishBili, setExpPublishBili] = useState(true);
  const [selectedEpisodes, setSelectedEpisodes] = useState<string[]>([]);
  const [existingEpAction, setExistingEpAction] = useState<"explainer_build" | "explainer_publish">(
    "explainer_publish",
  );

  const newsChannels = useMemo(
    () => (meta?.channels || []).filter((c) => c.id !== "leaderboards"),
    [meta?.channels],
  );
  const channelLabelMap = useMemo(
    () => new Map((meta?.channels || []).map((c) => [c.id, c.label])),
    [meta?.channels],
  );

  useEffect(() => {
    if (!open) return;
    if (editingPlan) {
      setName(editingPlan.name);
      setDescription(editingPlan.description || "");
      setPinned(Boolean(editingPlan.pinned));
      setItems(editingPlan.items.map((it) => ({ ...it, bilibili_overrides: { ...(it.bilibili_overrides || {}) } })));
      setPublishPolicy({
        ...defaultPublishPolicy(),
        ...(editingPlan.publish_policy || {}),
        bilibili: {
          ...defaultPublishPolicy().bilibili,
          ...(editingPlan.publish_policy?.bilibili || {}),
        },
      });
      setRuntimePolicy({
        ...defaultRuntimePolicy(),
        ...(editingPlan.runtime_policy || {}),
      });
    } else {
      setName("");
      setDescription("");
      setPinned(true);
      setItems([]);
      setPublishPolicy(defaultPublishPolicy());
      setRuntimePolicy(defaultRuntimePolicy());
    }
    setExpandedId(null);
    setExpPromptsText("");
    setSelectedEpisodes([]);
    setSelectedChannels(["ai"]);
    setShowMorePlatforms(false);
    setNewsExtraTargets([]);
  }, [editingPlan, open]);

  const buildPayload = (): BatchBuilderPayload => ({
    planId: editingPlan?.id,
    name: name.trim() || "自定义批量方案",
    description: description.trim(),
    pinned,
    items,
    publish_policy: publishPolicy,
    runtime_policy: runtimePolicy,
  });

  const toggleChannel = (cid: string) => {
    setSelectedChannels((prev) =>
      prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev, cid],
    );
  };

  const toggleExtraPlatform = (pid: BatchPlatformId) => {
    setNewsExtraTargets((prev) =>
      prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid],
    );
  };

  const handleAddNewsItems = () => {
    if (!selectedChannels.length) return;
    const renderTargets: BatchPlatformId[] = ["bilibili", ...newsExtraTargets];
    const pubTargets: BatchPlatformId[] = [];
    if (newsAction !== "news_prepare") {
      if (newsPublishBili) pubTargets.push("bilibili");
      if (newsExtraTargets.includes("youtube")) pubTargets.push("youtube");
      if (newsAction === "news_publish" && newsExtraTargets.includes("douyin")) {
        pubTargets.push("douyin");
      }
    }
    const created = selectedChannels.map((cid) => {
      const chName = channelLabelMap.get(cid) || cid;
      const suffix =
        newsAction === "news_prepare"
          ? "备稿"
          : newsAction === "news_publish"
            ? "最新成片补发"
            : pubTargets.includes("bilibili")
              ? "出片并发布 B 站"
              : "仅本地出片";
      return makeBatchItem({
        task_type: newsAction,
        label: `${chName} · ${suffix}`,
        channel: cid,
        day_mode: newsDayMode,
        fixed_day: newsDayMode === "fixed" ? newsFixedDay : null,
        lang: renderTargets.includes("youtube") ? "both" : "zh",
        targets: renderTargets,
        publish_targets: pubTargets,
      });
    });
    setItems((prev) => [...prev, ...created]);
  };

  const handleAddLeaderboardItem = () => {
    const item = makeBatchItem({
      task_type: lbAction,
      label:
        lbAction === "leaderboard_fetch"
          ? "大模型周榜 · 抓取 6 源 10 榜快照"
          : lbPublishBili
            ? "大模型周榜 · 出片并发布 B 站"
            : "大模型周榜 · 数据动画出片",
      channel: "leaderboards",
      day_mode: "today",
      fetch_first: lbFetchFirst,
      targets: ["bilibili"],
      publish_targets: lbAction === "leaderboard_produce" && lbPublishBili ? ["bilibili"] : [],
    });
    setItems((prev) => [...prev, item]);
  };

  const handleAddExplainerItems = () => {
    if (expAddMode === "prompt") {
      const lines = expPromptsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!lines.length) return;
      const selectedExpSeries = (meta?.explainer_series || []).find(
        (s) => s.id === expSeriesId,
      );
      const created = lines.map((line) => {
        const isRepo = /github\.com\/[^/\s]+\/[^/\s]+/i.test(line);
        const short = line.length > 26 ? `${line.slice(0, 25)}…` : line;
        const prefixLabel =
          selectedExpSeries?.editorial_preset === "counterintuitive"
            ? "反直觉科普"
            : selectedExpSeries?.editorial_preset === "oss_alt"
              ? isRepo
                ? "开源平替单品"
                : "开源平替合集"
              : isRepo
                ? "GitHub 拆解"
                : "科普动画";
        return makeBatchItem({
          task_type: "explainer_generate",
          label: `${prefixLabel} · ${short}`,
          prompt: isRepo ? "" : line,
          repo_url: isRepo ? line : null,
          series_id: expSeriesId || null,
          editorial_preset: selectedExpSeries?.editorial_preset || null,
          target_duration_sec: expDuration,
          auto_source_media: expAutoMedia,
          auto_build: expAutoBuild,
          publish_targets: expAutoBuild && expPublishBili ? ["bilibili"] : [],
        });
      });
      setItems((prev) => [...prev, ...created]);
      setExpPromptsText("");
      return;
    }

    if (!selectedEpisodes.length) return;
    const epMap = new Map(
      (meta?.explainer_episodes || []).map((ep) => [ep.episode_id, ep]),
    );
    const created = selectedEpisodes.map((epId) => {
      const ep = epMap.get(epId);
      const epLabel = ep ? `EP${ep.episode_number} ${ep.title}` : epId;
      return makeBatchItem({
        task_type: existingEpAction,
        label:
          existingEpAction === "explainer_publish"
            ? `科普投稿 B 站 · ${epLabel.slice(0, 32)}`
            : `科普渲染${expPublishBili ? "+发B站" : ""} · ${epLabel.slice(0, 28)}`,
        episode_id: epId,
        publish_targets:
          existingEpAction === "explainer_publish" || expPublishBili ? ["bilibili"] : [],
      });
    });
    setItems((prev) => [...prev, ...created]);
    setSelectedEpisodes([]);
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    setItems((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  };

  const updateItem = (id: string, patch: Partial<BatchItemTemplate>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const duplicateItem = (it: BatchItemTemplate) => {
    const copy: BatchItemTemplate = {
      ...it,
      id: `it_${Math.random().toString(36).slice(2, 10)}`,
      bilibili_overrides: { ...(it.bilibili_overrides || {}) },
    };
    setItems((prev) => [...prev, copy]);
  };

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
    if (expandedId === id) setExpandedId(null);
  };

  const enabledCount = items.filter((it) => it.enabled).length;

  return (
    <SlideDrawer
      open={open}
      onClose={onClose}
      width="xl"
      title={editingPlan ? "编辑批量方案" : "新建批量任务方案"}
      subtitle="自由组合资讯、榜单与科普动画任务，按顺序串行执行并直发 B 站"
      footer={
        <>
          <Button
            variant="secondary"
            pill
            disabled={!enabledCount || saving}
            onClick={() => void onPreflight(buildPayload())}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>预检方案</span>
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" pill onClick={onClose}>
              取消
            </Button>
            <Button
              variant="secondary"
              pill
              disabled={!items.length || saving}
              onClick={() => void onSave(buildPayload())}
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? "保存中…" : "仅保存方案"}</span>
            </Button>
            <Button
              variant="primary"
              pill
              disabled={!enabledCount || saving}
              onClick={() => void onSaveAndRun(buildPayload())}
            >
              <Play className="h-3.5 w-3.5" />
              <span>{saving ? "启动中…" : `保存并一键执行（${enabledCount}）`}</span>
            </Button>
          </div>
        </>
      }
    >
      <div className="space-y-6">
        {/* 1. Plan Metadata */}
        <Subcard className="space-y-3.5 p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="方案名称">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：每日三频道资讯 + 科普 B 站直发"
                className="apple-input w-full"
                maxLength={80}
              />
            </Field>
            <Field label="用途备注（可选）">
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="说明适用场景，方便团队或自己快速辨认"
                className="apple-input w-full"
                maxLength={240}
              />
            </Field>
          </div>
          <div className="flex items-center justify-between border-t border-[var(--edge)] pt-3">
            <div>
              <div className="text-[12.5px] font-semibold text-[var(--ink)]">
                置顶为常用一键方案
              </div>
              <div className="text-[11.5px] text-[var(--muted)]">
                置顶后会优先显示在批量工作台顶部与 ⌘K 快捷指令面板中
              </div>
            </div>
            <Switch checked={pinned} onChange={setPinned} ariaLabel="置顶为常用一键方案" />
          </div>
        </Subcard>

        {/* 2. Quick Add Heterogeneous Tasks */}
        <Subcard className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13px] font-bold text-[var(--ink)]">
              添加任务到队列
            </div>
            <SegmentedControl<AddTab>
              value={addTab}
              onChange={setAddTab}
              options={[
                {
                  value: "news",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <Film className="h-3.5 w-3.5" />
                      <span>资讯简报</span>
                    </span>
                  ),
                },
                {
                  value: "leaderboard",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <BarChart3 className="h-3.5 w-3.5" />
                      <span>大模型周榜</span>
                    </span>
                  ),
                },
                {
                  value: "explainer",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>科普 / GitHub</span>
                    </span>
                  ),
                },
              ]}
            />
          </div>

          {addTab === "news" && (
            <div className="space-y-3.5">
              <div>
                <div className="mb-1.5 text-[12px] font-semibold text-[var(--muted)]">
                  多选资讯频道（将按勾选顺序拆为多条串行任务）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {newsChannels.map((ch) => {
                    const active = selectedChannels.includes(ch.id);
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => toggleChannel(ch.id)}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-semibold transition",
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                            : "border-[var(--edge)] bg-[var(--surface)] text-[var(--ink-2)] hover:bg-[var(--surface-hover)]",
                        )}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: ch.accent }}
                        />
                        <span>{ch.label}</span>
                        {active && <Check className="h-3 w-3" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="执行模式">
                  <select
                    value={newsAction}
                    onChange={(e) =>
                      setNewsAction(
                        e.target.value as "news_produce" | "news_prepare" | "news_publish",
                      )
                    }
                    className="apple-input w-full"
                  >
                    <option value="news_produce">全自动采编出片 + 发布</option>
                    <option value="news_prepare">仅采编备稿（留待人工审阅）</option>
                    <option value="news_publish">已有最新成片直接补发</option>
                  </select>
                </Field>
                {newsAction !== "news_publish" && (
                  <Field label="目标日期">
                    <div className="flex items-center gap-2">
                      <select
                        value={newsDayMode}
                        onChange={(e) => setNewsDayMode(e.target.value as BatchDayMode)}
                        className="apple-input flex-1"
                      >
                        <option value="today">执行当天（推荐）</option>
                        <option value="yesterday">昨天</option>
                        <option value="fixed">固定日期</option>
                      </select>
                      {newsDayMode === "fixed" && (
                        <input
                          type="date"
                          value={newsFixedDay}
                          onChange={(e) => setNewsFixedDay(e.target.value)}
                          className="apple-input w-[142px]"
                        />
                      )}
                    </div>
                  </Field>
                )}
              </div>

              {newsAction !== "news_prepare" && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--edge)] bg-[var(--surface)] px-3 py-2.5">
                  <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-[var(--ink)]">
                    <input
                      type="checkbox"
                      checked={newsPublishBili}
                      onChange={(e) => setNewsPublishBili(e.target.checked)}
                      className="h-4 w-4 accent-[var(--bili)]"
                    />
                    <span>完成后自动发布到 B 站</span>
                    <StatusPill tone="working">主发布平台</StatusPill>
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowMorePlatforms((v) => !v)}
                    className="text-[11.5px] font-semibold text-[var(--muted)] hover:text-[var(--ink)]"
                  >
                    {showMorePlatforms ? "收起更多平台" : "更多交付平台…"}
                  </button>
                  {showMorePlatforms && (
                    <div className="mt-1 flex w-full flex-wrap items-center gap-3 border-t border-[var(--edge)] pt-2 text-[12px] text-[var(--ink-2)]">
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={newsExtraTargets.includes("douyin")}
                          onChange={() => toggleExtraPlatform("douyin")}
                          className="accent-[var(--accent)]"
                        />
                        <span>同时生成抖音 9:16 竖屏交付包</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={newsExtraTargets.includes("youtube")}
                          onChange={() => toggleExtraPlatform("youtube")}
                          className="accent-[var(--accent)]"
                        />
                        <span>同时生成并上传 YouTube 英文私密版</span>
                      </label>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="mono"
                  pill
                  disabled={!selectedChannels.length}
                  onClick={handleAddNewsItems}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>添加 {selectedChannels.length} 条资讯任务</span>
                </Button>
              </div>
            </div>
          )}

          {addTab === "leaderboard" && (
            <div className="space-y-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="榜单任务类型">
                  <select
                    value={lbAction}
                    onChange={(e) =>
                      setLbAction(e.target.value as "leaderboard_produce" | "leaderboard_fetch")
                    }
                    className="apple-input w-full"
                  >
                    <option value="leaderboard_produce">抓榜 + 数据动画出片 + 发布</option>
                    <option value="leaderboard_fetch">仅抓取 6 源 10 榜周度快照</option>
                  </select>
                </Field>
                {lbAction === "leaderboard_produce" && (
                  <div className="flex flex-col justify-end gap-2 pb-1 text-[12.5px] font-medium text-[var(--ink)]">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={lbFetchFirst}
                        onChange={(e) => setLbFetchFirst(e.target.checked)}
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                      <span>出片前先实时抓取最新 10 榜数据</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={lbPublishBili}
                        onChange={(e) => setLbPublishBili(e.target.checked)}
                        className="h-4 w-4 accent-[var(--bili)]"
                      />
                      <span>完成后自动投稿发布 B 站</span>
                    </label>
                  </div>
                )}
              </div>
              <div className="flex justify-end">
                <Button size="sm" variant="mono" pill onClick={handleAddLeaderboardItem}>
                  <Plus className="h-3.5 w-3.5" />
                  <span>添加大模型周榜任务</span>
                </Button>
              </div>
            </div>
          )}

          {addTab === "explainer" && (
            <div className="space-y-3.5">
              <SegmentedControl<ExplainerAddMode>
                value={expAddMode}
                onChange={setExpAddMode}
                options={[
                  { value: "prompt", label: "主题 / GitHub 链接批量导入" },
                  {
                    value: "existing",
                    label: `从已有剧集多选 (${meta?.explainer_episodes.length || 0})`,
                  },
                ]}
              />

              {expAddMode === "prompt" ? (
                <>
                  <Field
                    label="批量输入主题或 GitHub 仓库链接（每行一条）"
                    hint="系统会自动识别 github.com 链接并切换为开源拆解模式；普通文本自动编排深度科普长片。"
                  >
                    <textarea
                      rows={4}
                      value={expPromptsText}
                      onChange={(e) => setExpPromptsText(e.target.value)}
                      placeholder={
                        expSeriesId === "counterintuitive-lab"
                          ? "为什么 AI 越聊越傻？拆解长对话里的上下文腐烂\n为什么微信轻轻松松占掉手机 80G 空间？"
                          : expSeriesId === "oss-alternatives"
                            ? "https://github.com/localsend/localsend\n告别高价 PDF 与传文件会员！盘点 5 个免费开源平替神器"
                            : "为什么 AI 越聊越傻？\nhttps://github.com/localsend/localsend"
                      }
                      className="apple-input w-full resize-y py-2 font-normal"
                    />
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="归属科普栏目">
                      <select
                        value={expSeriesId}
                        onChange={(e) => setExpSeriesId(e.target.value)}
                        className="apple-input w-full"
                      >
                        <option value="">自动识别（按普通科普 / GitHub 拆解）</option>
                        {(meta?.explainer_series || []).map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                            {s.editorial_preset === "counterintuitive"
                              ? "（反直觉破案）"
                              : s.editorial_preset === "oss_alt"
                                ? "（单品 / 合集平替）"
                                : s.kind === "github_repo"
                                  ? "（GitHub 拆解）"
                                  : ""}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="目标时长">
                      <select
                        value={expDuration}
                        onChange={(e) => setExpDuration(Number(e.target.value))}
                        className="apple-input w-full"
                      >
                        <option value={90}>约 1.5 分钟 (90s)</option>
                        <option value={180}>约 3 分钟 (180s · 推荐)</option>
                        <option value={240}>约 4 分钟 (240s)</option>
                        <option value={300}>约 5 分钟 (300s)</option>
                        <option value={420}>约 7 分钟 (420s)</option>
                      </select>
                    </Field>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-[12.5px] font-medium text-[var(--ink)]">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={expAutoMedia}
                        onChange={(e) => setExpAutoMedia(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>AI 自动搜配实景素材</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={expAutoBuild}
                        onChange={(e) => setExpAutoBuild(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>自动配音并渲染成片</span>
                    </label>
                    {expAutoBuild && (
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={expPublishBili}
                          onChange={(e) => setExpPublishBili(e.target.checked)}
                          className="accent-[var(--bili)]"
                        />
                        <span>成片后直接投稿 B 站</span>
                      </label>
                    )}
                  </div>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="mono"
                      pill
                      disabled={!expPromptsText.trim()}
                      onClick={handleAddExplainerItems}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>
                        批量添加（
                        {expPromptsText
                          .split(/\r?\n/)
                          .filter((s) => s.trim()).length}{" "}
                        条）
                      </span>
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <select
                      value={existingEpAction}
                      onChange={(e) =>
                        setExistingEpAction(
                          e.target.value as "explainer_build" | "explainer_publish",
                        )
                      }
                      className="apple-input"
                    >
                      <option value="explainer_publish">已有成片直接批量投稿 B 站</option>
                      <option value="explainer_build">批量渲染构建（可选自动发 B 站）</option>
                    </select>
                    {existingEpAction === "explainer_build" && (
                      <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px] font-medium">
                        <input
                          type="checkbox"
                          checked={expPublishBili}
                          onChange={(e) => setExpPublishBili(e.target.checked)}
                          className="accent-[var(--bili)]"
                        />
                        <span>渲染后投稿 B 站</span>
                      </label>
                    )}
                  </div>
                  <div className="max-h-[180px] space-y-1.5 overflow-y-auto rounded-[10px] border border-[var(--edge)] bg-[var(--surface)] p-2">
                    {(meta?.explainer_episodes || []).length === 0 ? (
                      <div className="py-4 text-center text-[12px] text-[var(--muted)]">
                        暂无已有科普剧集
                      </div>
                    ) : (
                      (meta?.explainer_episodes || []).map((ep) => {
                        const checked = selectedEpisodes.includes(ep.episode_id);
                        return (
                          <label
                            key={ep.episode_id}
                            className={cn(
                              "flex cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-[12.5px] transition",
                              checked
                                ? "bg-[var(--accent-soft)] text-[var(--ink)]"
                                : "hover:bg-[var(--surface-hover)]",
                            )}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSelectedEpisodes((prev) =>
                                    prev.includes(ep.episode_id)
                                      ? prev.filter((x) => x !== ep.episode_id)
                                      : [...prev, ep.episode_id],
                                  )
                                }
                                className="accent-[var(--accent)]"
                              />
                              <span className="font-[var(--mono)] text-[11px] text-[var(--muted)]">
                                EP{ep.episode_number}
                              </span>
                              <span className="truncate font-medium">{ep.title}</span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <StatusPill tone={ep.has_video ? "ready" : "neutral"}>
                                {ep.has_video ? "已成片" : "仅剧本"}
                              </StatusPill>
                              {ep.published_bilibili && (
                                <StatusPill tone="indigo">已发 B 站</StatusPill>
                              )}
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="mono"
                      pill
                      disabled={!selectedEpisodes.length}
                      onClick={handleAddExplainerItems}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>添加 {selectedEpisodes.length} 集到队列</span>
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </Subcard>

        {/* 3. Ordered Serial Queue List */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-[13px] font-bold text-[var(--ink)]">
              串行任务队列（共 {items.length} 条，启用 {enabledCount} 条）
            </div>
            {items.length > 0 && (
              <span className="text-[11.5px] text-[var(--muted)]">
                将严格按从上到下顺序依次执行，支持运行中暂停
              </span>
            )}
          </div>

          {items.length === 0 ? (
            <Subcard className="py-8 text-center text-[12.5px] text-[var(--muted)]">
              队列为空，请从上方按类型快速添加至少 1 条任务。
            </Subcard>
          ) : (
            <div className="space-y-2">
              {items.map((it, idx) => {
                const isExpanded = expandedId === it.id;
                const hasBili = it.publish_targets.includes("bilibili");
                const ovMode = (it.bilibili_overrides?.publish_mode as BilibiliBatchPublishMode | undefined);
                const effMode = ovMode || publishPolicy.bilibili.publish_mode;
                return (
                  <div
                    key={it.id}
                    className={cn(
                      "rounded-[12px] border bg-[var(--surface)] transition",
                      it.enabled
                        ? "border-[var(--edge-strong)]"
                        : "border-[var(--edge)] opacity-60",
                    )}
                  >
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      <span className="w-6 text-center font-[var(--mono)] text-[11.5px] font-bold text-[var(--muted)]">
                        #{idx + 1}
                      </span>
                      <Switch
                        checked={it.enabled}
                        onChange={(next) => updateItem(it.id, { enabled: next })}
                        ariaLabel="启用该任务"
                      />
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : it.id)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-semibold text-[var(--ink)]">
                            {it.label || BATCH_TASK_TYPE_LABELS[it.task_type]}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted)]">
                            <span>{BATCH_TASK_TYPE_LABELS[it.task_type]}</span>
                            {it.task_type.startsWith("news_") && (
                              <span>· 频道 {channelLabelMap.get(it.channel) || it.channel}</span>
                            )}
                            {hasBili && (
                              <span className="font-semibold text-[var(--bili)]">
                                · B站({BILI_MODE_LABELS[effMode]})
                              </span>
                            )}
                          </div>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveItem(idx, -1)}
                          title="上移"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-30"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === items.length - 1}
                          onClick={() => moveItem(idx, 1)}
                          title="下移"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-30"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => duplicateItem(it)}
                          title="复制一条"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeItem(it.id)}
                          title="删除"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="space-y-3 border-t border-[var(--edge)] bg-[var(--surface-sub)] px-3.5 py-3">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field label="自定义任务名称">
                            <input
                              type="text"
                              value={it.label}
                              onChange={(e) => updateItem(it.id, { label: e.target.value })}
                              className="apple-input w-full"
                            />
                          </Field>
                          {(it.task_type === "news_produce" ||
                            it.task_type === "news_prepare" ||
                            it.task_type === "leaderboard_produce") && (
                            <Field label="日期策略">
                              <div className="flex items-center gap-2">
                                <select
                                  value={it.day_mode}
                                  onChange={(e) =>
                                    updateItem(it.id, {
                                      day_mode: e.target.value as BatchDayMode,
                                    })
                                  }
                                  className="apple-input flex-1"
                                >
                                  <option value="today">执行当天</option>
                                  <option value="yesterday">昨天</option>
                                  <option value="fixed">固定日期</option>
                                </select>
                                {it.day_mode === "fixed" && (
                                  <input
                                    type="date"
                                    value={it.fixed_day || shanghaiToday()}
                                    onChange={(e) =>
                                      updateItem(it.id, { fixed_day: e.target.value })
                                    }
                                    className="apple-input w-[138px]"
                                  />
                                )}
                              </div>
                            </Field>
                          )}
                        </div>

                        {it.task_type === "explainer_generate" && (
                          <Field label={it.repo_url ? "GitHub 仓库链接" : "科普主题提示词"}>
                            <input
                              type="text"
                              value={it.repo_url || it.prompt}
                              onChange={(e) =>
                                updateItem(
                                  it.id,
                                  it.repo_url
                                    ? { repo_url: e.target.value }
                                    : { prompt: e.target.value },
                                )
                              }
                              className="apple-input w-full"
                            />
                          </Field>
                        )}

                        {it.task_type !== "news_prepare" &&
                          it.task_type !== "leaderboard_fetch" && (
                            <div className="grid gap-3 sm:grid-cols-2">
                              <Field label="单条覆盖 B 站发布模式">
                                <select
                                  value={String(it.bilibili_overrides?.publish_mode || "")}
                                  onChange={(e) => {
                                    const nextOv = { ...(it.bilibili_overrides || {}) };
                                    if (e.target.value) {
                                      nextOv.publish_mode = e.target.value;
                                    } else {
                                      delete nextOv.publish_mode;
                                    }
                                    updateItem(it.id, { bilibili_overrides: nextOv });
                                  }}
                                  className="apple-input w-full"
                                >
                                  <option value="">
                                    跟随方案全局（{BILI_MODE_LABELS[publishPolicy.bilibili.publish_mode]}）
                                  </option>
                                  <option value="public">立即公开</option>
                                  <option value="only_self">仅自己可见</option>
                                  <option value="scheduled">错峰定时</option>
                                </select>
                              </Field>
                              <Field label="单条覆盖 B 站分区">
                                <select
                                  value={String(it.bilibili_overrides?.tid || "")}
                                  onChange={(e) => {
                                    const nextOv = { ...(it.bilibili_overrides || {}) };
                                    if (e.target.value) {
                                      nextOv.tid = Number(e.target.value);
                                    } else {
                                      delete nextOv.tid;
                                    }
                                    updateItem(it.id, { bilibili_overrides: nextOv });
                                  }}
                                  className="apple-input w-full"
                                >
                                  <option value="">跟随全局 / 频道默认</option>
                                  {(meta?.platforms.bilibili.partitions || []).map((p) => (
                                    <option key={p.tid} value={p.tid}>
                                      {p.label} ({p.tid})
                                    </option>
                                  ))}
                                </select>
                              </Field>
                            </div>
                          )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 4. Global Bilibili Publish & Serial Execution Policies */}
        <Subcard className="space-y-4 p-4">
          <div className="flex items-center justify-between">
            <div className="text-[13px] font-bold text-[var(--ink)]">
              全局 B 站发布与串行策略
            </div>
            <StatusPill
              tone={meta?.platforms.bilibili.ready ? "ready" : "error"}
            >
              {meta?.platforms.bilibili.ready ? "B 站已就绪" : "B 站未就绪"}
            </StatusPill>
          </div>

          <div className="space-y-3">
            <Field
              label="B 站默认发布模式"
              hint="默认采用「立即公开」直发；也可切换为仅自己可见，或批量错峰定时发布。"
            >
              <SegmentedControl<BilibiliBatchPublishMode>
                value={publishPolicy.bilibili.publish_mode}
                onChange={(mode) =>
                  setPublishPolicy((p) => ({
                    ...p,
                    bilibili: { ...p.bilibili, publish_mode: mode },
                  }))
                }
                options={[
                  { value: "public", label: "立即公开（默认）" },
                  { value: "only_self", label: "仅自己可见" },
                  { value: "scheduled", label: "错峰定时" },
                ]}
              />
            </Field>

            {publishPolicy.bilibili.publish_mode === "scheduled" && (
              <div className="grid gap-3 rounded-[10px] border border-[var(--edge)] bg-[var(--surface)] p-3 sm:grid-cols-2">
                <Field
                  label="首条定时时间（可选）"
                  hint="留空默认自动取 4.5 小时后整点；也可填 +5h 或 2026-12-18 10:00"
                >
                  <input
                    type="text"
                    value={publishPolicy.bilibili.stagger_start}
                    onChange={(e) =>
                      setPublishPolicy((p) => ({
                        ...p,
                        bilibili: { ...p.bilibili, stagger_start: e.target.value },
                      }))
                    }
                    placeholder="留空自动计算，或填 +5h"
                    className="apple-input w-full"
                  />
                </Field>
                <Field label="相邻两条错峰间隔（分钟）">
                  <input
                    type="number"
                    min={30}
                    max={10080}
                    value={publishPolicy.bilibili.stagger_interval_minutes}
                    onChange={(e) =>
                      setPublishPolicy((p) => ({
                        ...p,
                        bilibili: {
                          ...p.bilibili,
                          stagger_interval_minutes: Math.max(30, Number(e.target.value) || 240),
                        },
                      }))
                    }
                    className="apple-input w-full"
                  />
                </Field>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="B 站全局分区（可选）">
                <select
                  value={String(publishPolicy.bilibili.tid || "")}
                  onChange={(e) =>
                    setPublishPolicy((p) => ({
                      ...p,
                      bilibili: {
                        ...p.bilibili,
                        tid: e.target.value ? Number(e.target.value) : null,
                      },
                    }))
                  }
                  className="apple-input w-full"
                >
                  <option value="">沿用各频道默认分区</option>
                  {(meta?.platforms.bilibili.partitions || []).map((p) => (
                    <option key={p.tid} value={p.tid}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="连续投稿防频控冷却（秒）">
                <input
                  type="number"
                  min={0}
                  max={600}
                  value={publishPolicy.bilibili.cooldown_sec}
                  onChange={(e) =>
                    setPublishPolicy((p) => ({
                      ...p,
                      bilibili: {
                        ...p.bilibili,
                        cooldown_sec: Math.max(0, Number(e.target.value) || 0),
                      },
                    }))
                  }
                  className="apple-input w-full"
                />
              </Field>
              <Field label="串行失败容错策略">
                <select
                  value={runtimePolicy.failure_policy}
                  onChange={(e) =>
                    setRuntimePolicy((r) => ({
                      ...r,
                      failure_policy: e.target.value as BatchFailurePolicy,
                    }))
                  }
                  className="apple-input w-full"
                >
                  {(
                    Object.entries(FAILURE_POLICY_LABELS) as [BatchFailurePolicy, string][]
                  ).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-5 pt-1 text-[12.5px] font-medium text-[var(--ink)]">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={publishPolicy.auto_generate_titles}
                  onChange={(e) =>
                    setPublishPolicy((p) => ({
                      ...p,
                      auto_generate_titles: e.target.checked,
                    }))
                  }
                  className="accent-[var(--accent)]"
                />
                <span>发布前自动生成 AI 标题、简介与标签</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={publishPolicy.bilibili.force}
                  onChange={(e) =>
                    setPublishPolicy((p) => ({
                      ...p,
                      bilibili: { ...p.bilibili, force: e.target.checked },
                    }))
                  }
                  className="accent-[var(--accent)]"
                />
                <span>允许覆盖重投已发过的同版本成片</span>
              </label>
            </div>
          </div>
        </Subcard>
      </div>
    </SlideDrawer>
  );
}
