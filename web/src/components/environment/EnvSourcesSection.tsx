import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCheck,
  GitBranch,
  Globe,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trophy,
  X,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { rootApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type {
  ChannelInfo,
  ChannelSourcesData,
  FeedItem,
  LeaderboardsStatus,
} from "../../lib/types";
import { Button, Field, StatusPill, Subcard, Switch } from "../ui/Primitives";
import { NumberInput, SectionCard, SectionHeader } from "./SettingsPrimitives";

function buildSourcesPayload(st: ChannelSourcesData) {
  return {
    source_kind: st.source_kind || "multi_source",
    digest_url_template: String(st.digest_url_template || "").trim(),
    target_count: Math.max(3, Math.min(30, Number(st.target_count) || 12)),
    disabled_urls: (st.feeds || []).filter((f) => !f.custom && !f.enabled).map((f) => f.url),
    custom_feeds: (st.feeds || [])
      .filter((f) => f.custom)
      .map((f) => ({
        url: String(f.url || "").trim(),
        name: String(f.name || "").trim(),
        section: String(f.section || "").trim(),
        kind: f.kind || "rss",
        tier: f.tier || "media",
        require_topic: Boolean(f.require_topic),
        exclude_deals: Boolean(f.exclude_deals),
        enabled: Boolean(f.enabled),
        custom: true,
      })),
  };
}

export function EnvSourcesSection({
  onSourcesDirtyChange,
  onRegisterSourcesSave,
}: {
  onSourcesDirtyChange: (dirty: boolean) => void;
  onRegisterSourcesSave?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const {
    channels,
    setChannels,
    currentChannel,
    openNewsChannelModal,
    explainerSeries,
    openExplainerSeriesModal,
    switchExplainerSeries,
    confirm,
    notice,
  } = useStudio();

  const [selectedCh, setSelectedCh] = useState(currentChannel || "ai");
  const [srcState, setSrcState] = useState<ChannelSourcesData | null>(null);
  const [srcBaseline, setSrcBaseline] = useState("");
  const [savingSrc, setSavingSrc] = useState(false);

  // Feed filters & test states
  const [feedQuery, setFeedQuery] = useState("");
  const [sectionFilter, setSectionFilter] = useState<string>("all");
  const [batchTesting, setBatchTesting] = useState(false);
  const [feedTests, setFeedTests] = useState<
    Record<string, { busy?: boolean; ok?: boolean; text?: string }>
  >({});

  // Collapsible add-feed drawer/panel
  const [addFormOpen, setAddFormOpen] = useState(false);
  const [addName, setAddName] = useState("");
  const [addUrl, setAddUrl] = useState("");
  const [addSection, setAddSection] = useState("");
  const [addKind, setAddKind] = useState<FeedItem["kind"]>("rss");
  const [addTier, setAddTier] = useState<FeedItem["tier"]>("media");
  const [addReqTopic, setAddReqTopic] = useState(false);

  // Leaderboards
  const [lbStatus, setLbStatus] = useState<LeaderboardsStatus | null>(null);
  const [fetchingLb, setFetchingLb] = useState(false);

  const prevChannelIdsRef = useRef<string[]>(channels.map((c) => c.id));

  const loadSources = useCallback(async (chId: string) => {
    setSelectedCh(chId);
    setFeedTests({});
    setFeedQuery("");
    setSectionFilter("all");
    const data = await rootApi<ChannelSourcesData>(`sources/${encodeURIComponent(chId)}`);
    setSrcState(data);
    setSrcBaseline(JSON.stringify(buildSourcesPayload(data)));
    if (chId === "leaderboards") {
      try {
        const lb = await rootApi<LeaderboardsStatus>("leaderboards/status");
        setLbStatus(lb);
      } catch {
        // optional
      }
    }
  }, []);

  useEffect(() => {
    void loadSources(currentChannel || "ai").catch((e) => {
      if (e instanceof Error) notice(e.message);
    });
  }, [currentChannel, loadSources, notice]);

  // Auto-select newly created channel or recover if current selected channel was deleted via NewsChannelModal
  useEffect(() => {
    const prevIds = prevChannelIdsRef.current;
    const nextIds = channels.map((c) => c.id);
    prevChannelIdsRef.current = nextIds;

    const added = nextIds.find((id) => !prevIds.includes(id));
    if (added) {
      void loadSources(added).catch(() => {});
      return;
    }
    if (selectedCh && nextIds.length > 0 && !nextIds.includes(selectedCh)) {
      void loadSources(nextIds[0]).catch(() => {});
    }
  }, [channels, loadSources, selectedCh]);

  const sourcesDirty = Boolean(
    srcState &&
      srcState.channel !== "leaderboards" &&
      srcBaseline &&
      JSON.stringify(buildSourcesPayload(srcState)) !== srcBaseline,
  );

  useEffect(() => {
    onSourcesDirtyChange(sourcesDirty);
  }, [onSourcesDirtyChange, sourcesDirty]);

  const handleSaveSources = useCallback(async (): Promise<boolean> => {
    if (!srcState || savingSrc) return false;
    const payload = buildSourcesPayload(srcState);
    if (payload.source_kind === "hex2077" && !payload.digest_url_template) {
      notice("请填写聚合日报 URL 模板");
      return false;
    }
    setSavingSrc(true);
    try {
      const saved = await rootApi<ChannelSourcesData>(
        `sources/${encodeURIComponent(srcState.channel)}`,
        { method: "PUT", body: payload },
      );
      setSrcState(saved);
      setSrcBaseline(JSON.stringify(buildSourcesPayload(saved)));
      const refreshed = await rootApi<ChannelInfo[]>("channels").catch(() => null);
      if (Array.isArray(refreshed) && refreshed.length) setChannels(refreshed);
      notice(`已保存「${saved.label}」新闻信源配置`);
      return true;
    } catch (err) {
      notice(err instanceof Error ? err.message : "保存信源失败");
      return false;
    } finally {
      setSavingSrc(false);
    }
  }, [notice, savingSrc, setChannels, srcState]);

  useEffect(() => {
    if (!onRegisterSourcesSave) return;
    onRegisterSourcesSave(sourcesDirty ? handleSaveSources : null);
    return () => onRegisterSourcesSave(null);
  }, [handleSaveSources, onRegisterSourcesSave, sourcesDirty]);

  const handleSelectChannel = async (nextId: string) => {
    if (nextId === selectedCh) return;
    if (sourcesDirty) {
      const ok = await confirm({
        title: "放弃当前频道未保存的信源更改？",
        description: `「${srcState?.label || selectedCh}」有尚未保存的订阅源修改，切换频道将丢弃这些改动。`,
        confirmLabel: "放弃并切换",
        destructive: true,
      });
      if (!ok) return;
    }
    try {
      await loadSources(nextId);
    } catch (err) {
      notice(err instanceof Error ? err.message : "加载频道信源失败");
    }
  };

  const handleResetSources = async () => {
    if (!srcState) return;
    const ok = await confirm({
      title: `恢复「${srcState.label}」默认信源？`,
      description: "将清除该频道的自定义 RSS/API 订阅及开关覆盖，还原为项目内置默认数据源。",
      confirmLabel: "恢复默认",
      destructive: true,
    });
    if (!ok) return;
    try {
      const reset = await rootApi<ChannelSourcesData>(
        `sources/${encodeURIComponent(srcState.channel)}/reset`,
        { method: "POST" },
      );
      setSrcState(reset);
      setSrcBaseline(JSON.stringify(buildSourcesPayload(reset)));
      setFeedTests({});
      notice(`已恢复「${reset.label}」默认新闻信源`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "恢复默认信源失败");
    }
  };

  const handleTestFeed = async (feed: FeedItem) => {
    if (!srcState) return;
    setFeedTests((prev) => ({ ...prev, [feed.url]: { busy: true } }));
    try {
      const res = await rootApi<{
        ok: boolean;
        received?: number;
        elapsed_ms?: number;
        sample_title?: string;
        error?: string;
      }>("sources/test", {
        method: "POST",
        body: { channel: srcState.channel, feed },
      });
      setFeedTests((prev) => ({
        ...prev,
        [feed.url]: {
          ok: Boolean(res.ok),
          text: res.ok
            ? `正常 · ${res.received} 条 (${res.elapsed_ms}ms)${res.sample_title ? " · " + res.sample_title : ""}`
            : `失败：${res.error || "不可达"}`,
        },
      }));
    } catch (err) {
      setFeedTests((prev) => ({
        ...prev,
        [feed.url]: {
          ok: false,
          text: err instanceof Error ? err.message : "测试失败",
        },
      }));
    }
  };

  const handleBatchTestEnabled = async () => {
    if (!srcState || batchTesting) return;
    const targets = srcState.feeds.filter((f) => f.enabled);
    if (!targets.length) {
      notice("当前没有已启用的订阅源");
      return;
    }
    setBatchTesting(true);
    try {
      // Run in small batches of 3 to avoid saturating network/server
      for (let i = 0; i < targets.length; i += 3) {
        await Promise.all(targets.slice(i, i + 3).map((feed) => handleTestFeed(feed)));
      }
      notice(`已完成 ${targets.length} 个已启用信源的连通性检测`);
    } finally {
      setBatchTesting(false);
    }
  };

  const handleAddFeed = () => {
    if (!srcState) return;
    const name = addName.trim();
    const url = addUrl.trim();
    const section = addSection.trim() || srcState.sections?.[0] || "精选";
    if (!name) {
      notice("请填写订阅源名称");
      return;
    }
    if (!/^https?:\/\/\S+$/i.test(url)) {
      notice("订阅源地址必须以 http:// 或 https:// 开头");
      return;
    }
    if (srcState.feeds.some((f) => f.url === url)) {
      notice("列表中已存在相同 URL 的订阅源");
      return;
    }
    setSrcState({
      ...srcState,
      feeds: [
        ...srcState.feeds,
        {
          url,
          name,
          section,
          kind: addKind,
          tier: addTier,
          require_topic: addReqTopic,
          exclude_deals: false,
          enabled: true,
          custom: true,
        },
      ],
    });
    setAddName("");
    setAddUrl("");
    setAddReqTopic(false);
    setAddFormOpen(false);
    notice("已添加到列表，请点击「保存信源配置」生效");
  };

  const curMeta = channels.find((c) => c.id === selectedCh);
  const isCustomCh = Boolean(curMeta && curMeta.builtin === false);

  const uniqueSections = useMemo(() => {
    if (!srcState) return [];
    const set = new Set<string>();
    for (const f of srcState.feeds) {
      if (f.section) set.add(f.section);
    }
    return Array.from(set);
  }, [srcState]);

  const filteredFeeds = useMemo(() => {
    if (!srcState) return [];
    const q = feedQuery.trim().toLowerCase();
    return srcState.feeds.filter((f) => {
      if (sectionFilter !== "all" && f.section !== sectionFilter) return false;
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.url.toLowerCase().includes(q) ||
        (f.section || "").toLowerCase().includes(q)
      );
    });
  }, [feedQuery, sectionFilter, srcState]);

  const enabledFeedsCount = srcState ? srcState.feeds.filter((f) => f.enabled).length : 0;

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={Globe}
        tone="teal"
        title="频道、栏目与信源"
        description="统一管理资讯频道的 RSS / API 订阅源、周榜快照，以及科普动画的栏目矩阵。"
      />

      {/* News Channels & Feeds Management */}
      <SectionCard
        title="资讯频道与订阅源"
        description="点击频道标签切换查看与配置；自定义频道支持在弹窗中编辑主题色与栏目版块。"
        icon={Globe}
        tone="teal"
        badge={
          <>
            <StatusPill tone="working">资讯简报</StatusPill>
            {sourcesDirty && <StatusPill tone="dirty">信源未保存</StatusPill>}
          </>
        }
        headerActions={
          <Button
            size="sm"
            variant="secondary"
            pill
            onClick={() => openNewsChannelModal(null)}
          >
            <Plus className="h-3.5 w-3.5" />
            新建频道
          </Button>
        }
      >
        <div className="space-y-4">
          {/* Visual Channel Selector Pill Bar */}
          <div className="flex flex-wrap items-center gap-1.5">
            {channels.map((ch) => {
              const active = ch.id === selectedCh;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => void handleSelectChannel(ch.id)}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[12.5px] font-semibold transition",
                    active
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] shadow-[0_1px_4px_rgba(0,122,255,0.12)]"
                      : "border-[var(--edge)] bg-[var(--surface-sub)]/75 text-[var(--ink-2)] hover:border-[var(--edge-strong)] hover:bg-[var(--surface-hover)]",
                  )}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: ch.accent || "#007aff" }}
                  />
                  <span>{ch.label}</span>
                  {!ch.builtin && (
                    <span className="rounded bg-[var(--surface)] px-1 text-[10px] font-medium text-[var(--muted)]">
                      自定义
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Active Channel Metadata Bar */}
          {curMeta && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--edge)] bg-[var(--surface-sub)]/55 px-3.5 py-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px]">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ background: curMeta.accent || "#007aff" }}
                />
                <span className="font-bold text-[var(--ink)]">{curMeta.label}</span>
                <code className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted)]">
                  {curMeta.id}
                </code>
                {curMeta.scope && (
                  <span className="hidden truncate text-[var(--muted)] md:inline">
                    · {curMeta.scope}
                  </span>
                )}
              </div>

              <Button
                size="sm"
                variant="ghost"
                onClick={() => openNewsChannelModal(curMeta)}
              >
                <Pencil className="h-3.5 w-3.5" />
                {isCustomCh ? "编辑 / 删除频道" : "频道信息"}
              </Button>
            </div>
          )}

          {/* Leaderboard Special Panel */}
          {selectedCh === "leaderboards" && (
            <Subcard className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Trophy className="h-4 w-4 text-[var(--amber)]" />
                  <span className="text-[13.5px] font-bold text-[var(--ink)]">
                    AI 大模型周榜公开快照（LMSYS / SWE-bench / OpenCompass 等）
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  pill
                  disabled={fetchingLb}
                  onClick={async () => {
                    setFetchingLb(true);
                    try {
                      const data = await rootApi<LeaderboardsStatus>("leaderboards/fetch", {
                        method: "POST",
                        body: {},
                      });
                      setLbStatus(data);
                      notice(`已抓取 ${data.week} 大模型周榜（成功 ${data.ok_count} 榜）`);
                    } catch (err) {
                      notice(err instanceof Error ? err.message : "抓取周榜失败");
                    } finally {
                      setFetchingLb(false);
                    }
                  }}
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", fetchingLb && "animate-spin")} />
                  {fetchingLb ? "抓取中…" : "立即抓取本周榜单"}
                </Button>
              </div>
              {lbStatus?.has_snapshot ? (
                <div className="grid gap-2.5 sm:grid-cols-3">
                  {lbStatus.boards.map((b) => (
                    <div
                      key={b.id}
                      className="rounded-[11px] border border-[var(--edge)] bg-[var(--surface)] p-3 text-[12px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-bold text-[var(--ink)]">{b.title_zh}</span>
                        <StatusPill tone={b.status === "ok" ? "ready" : "error"}>
                          {b.status === "ok" ? `${b.count} 项` : "失败"}
                        </StatusPill>
                      </div>
                      <div className="mt-1 truncate text-[11px] text-[var(--muted)]">
                        Top 1: {b.top_model || "-"}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[12px] text-[var(--muted)]">
                  暂无历史榜单快照，点击右上角可立即采集并缓存。
                </p>
              )}
            </Subcard>
          )}

          {/* Multi-source / Hex2077 Config */}
          {srcState && selectedCh !== "leaderboards" && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="信源工作模式">
                  <select
                    value={srcState.source_kind}
                    disabled={!isCustomCh && srcState.source_kind !== "hex2077"}
                    onChange={(e) => setSrcState({ ...srcState, source_kind: e.target.value })}
                    className="apple-input w-full"
                  >
                    <option value="multi_source">multi_source · 多源 RSS / API 订阅精选</option>
                    <option value="hex2077">hex2077 · 何夕日报聚合页面</option>
                  </select>
                </Field>
                <Field label="每期入选新闻上限 (3–30)">
                  <NumberInput
                    min={3}
                    max={30}
                    fallback={12}
                    value={srcState.target_count}
                    onChange={(n) => setSrcState({ ...srcState, target_count: n })}
                  />
                </Field>
                {srcState.source_kind === "hex2077" && (
                  <Field label="聚合日报 URL 模板">
                    <input
                      value={srcState.digest_url_template}
                      onChange={(e) =>
                        setSrcState({ ...srcState, digest_url_template: e.target.value })
                      }
                      className="apple-input w-full font-mono text-[12px]"
                    />
                  </Field>
                )}
              </div>

              {srcState.source_kind !== "hex2077" && (
                <div className="space-y-3">
                  {/* Feed Toolbar: Search + Section Pills + Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="relative min-w-[200px] flex-1 max-w-xs">
                      <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                      <input
                        value={feedQuery}
                        onChange={(e) => setFeedQuery(e.target.value)}
                        placeholder={`筛选 ${srcState.feeds.length} 个订阅源（已启用 ${enabledFeedsCount}）…`}
                        className="apple-input w-full py-1.5 pr-7 pl-8 text-[12px]"
                      />
                      {feedQuery && (
                        <button
                          type="button"
                          onClick={() => setFeedQuery("")}
                          aria-label="清空搜索"
                          className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={batchTesting}
                        onClick={() => void handleBatchTestEnabled()}
                      >
                        <CheckCheck className="h-3.5 w-3.5" />
                        {batchTesting ? "批量测试中…" : "一键测试已启用"}
                      </Button>
                      <Button
                        size="sm"
                        variant={addFormOpen ? "primary" : "secondary"}
                        pill
                        onClick={() => setAddFormOpen((v) => !v)}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        添加订阅源
                      </Button>
                    </div>
                  </div>

                  {/* Section Filter Chips */}
                  {uniqueSections.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSectionFilter("all")}
                        className={cn(
                          "rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold transition",
                          sectionFilter === "all"
                            ? "bg-[var(--ink)] text-[var(--surface)]"
                            : "bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)]",
                        )}
                      >
                        全部 ({srcState.feeds.length})
                      </button>
                      {uniqueSections.map((sec) => {
                        const cnt = srcState.feeds.filter((f) => f.section === sec).length;
                        return (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setSectionFilter(sec)}
                            className={cn(
                              "rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold transition",
                              sectionFilter === sec
                                ? "bg-[var(--ink)] text-[var(--surface)]"
                                : "bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)]",
                            )}
                          >
                            {sec} ({cnt})
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Collapsible Add Custom Feed Form */}
                  {addFormOpen && (
                    <Subcard className="apple-fade space-y-3 border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 p-4">
                      <div className="flex items-center justify-between">
                        <span className="text-[13px] font-bold text-[var(--ink)]">
                          添加自定义订阅源
                        </span>
                        <button
                          type="button"
                          onClick={() => setAddFormOpen(false)}
                          className="text-[var(--muted)] hover:text-[var(--ink)]"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                        <input
                          value={addName}
                          onChange={(e) => setAddName(e.target.value)}
                          placeholder="名称（如 OpenAI Blog）"
                          className="apple-input text-[12px]"
                        />
                        <input
                          value={addUrl}
                          onChange={(e) => setAddUrl(e.target.value)}
                          placeholder="https://.../rss.xml"
                          className="apple-input font-mono text-[12px] lg:col-span-2"
                        />
                        <input
                          value={addSection}
                          onChange={(e) => setAddSection(e.target.value)}
                          placeholder={`归属板块（默认 ${srcState.sections?.[0] || "精选"}）`}
                          className="apple-input text-[12px]"
                        />
                        <div className="flex gap-2">
                          <select
                            value={addKind}
                            onChange={(e) => setAddKind(e.target.value as FeedItem["kind"])}
                            className="apple-input flex-1 text-[12px]"
                          >
                            <option value="rss">RSS / Atom</option>
                            <option value="hn_api">HN API</option>
                            <option value="github_repos_api">GitHub Repos</option>
                            <option value="spaceflight_api">Spaceflight</option>
                          </select>
                          <select
                            value={addTier}
                            onChange={(e) => setAddTier(e.target.value as FeedItem["tier"])}
                            className="apple-input flex-1 text-[12px]"
                          >
                            <option value="media">媒体</option>
                            <option value="official">官方</option>
                          </select>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[var(--ink-2)]">
                          <input
                            type="checkbox"
                            checked={addReqTopic}
                            onChange={(e) => setAddReqTopic(e.target.checked)}
                            className="h-4 w-4 accent-[var(--accent)]"
                          />
                          <span>仅收录命中频道主题关键词的文章</span>
                        </label>
                        <div className="flex gap-2">
                          <Button size="sm" variant="ghost" onClick={() => setAddFormOpen(false)}>
                            取消
                          </Button>
                          <Button size="sm" variant="primary" pill onClick={handleAddFeed}>
                            添加到列表
                          </Button>
                        </div>
                      </div>
                    </Subcard>
                  )}

                  {/* Feeds Inset List */}
                  <div className="max-h-[460px] divide-y divide-[var(--edge)] overflow-y-auto rounded-[12px] border border-[var(--edge)] bg-[var(--surface-sub)]/45">
                    {filteredFeeds.length === 0 ? (
                      <div className="p-6 text-center text-[12.5px] text-[var(--muted)]">
                        没有匹配的订阅源
                      </div>
                    ) : (
                      filteredFeeds.map((feed) => {
                        const testInfo = feedTests[feed.url];
                        return (
                          <div
                            key={feed.url}
                            className={cn(
                              "flex flex-col gap-2 px-3.5 py-2.5 transition hover:bg-[var(--surface-hover)] sm:flex-row sm:items-center sm:justify-between",
                              !feed.enabled && "opacity-65",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                              <Switch
                                checked={feed.enabled}
                                onChange={(v) => {
                                  setSrcState({
                                    ...srcState,
                                    feeds: srcState.feeds.map((f) =>
                                      f.url === feed.url ? { ...f, enabled: v } : f,
                                    ),
                                  });
                                }}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[13px] font-semibold text-[var(--ink)]">
                                    {feed.name}
                                  </span>
                                  <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
                                    {feed.section}
                                  </span>
                                  {feed.tier === "official" && (
                                    <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-text)]">
                                      官方
                                    </span>
                                  )}
                                  {feed.custom && <StatusPill tone="indigo">自定义</StatusPill>}
                                </div>
                                <div className="truncate font-mono text-[11px] text-[var(--tertiary)]">
                                  {feed.url}
                                </div>
                                {testInfo?.text && (
                                  <div
                                    className={cn(
                                      "mt-1 text-[11.5px]",
                                      testInfo.ok ? "text-[var(--green)]" : "text-[var(--red)]",
                                    )}
                                  >
                                    {testInfo.text}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={testInfo?.busy}
                                onClick={() => void handleTestFeed(feed)}
                              >
                                {testInfo?.busy ? "测试中…" : "测试"}
                              </Button>
                              {feed.custom && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="text-[var(--red)] hover:bg-[var(--red-soft)]"
                                  onClick={() =>
                                    setSrcState({
                                      ...srcState,
                                      feeds: srcState.feeds.filter((f) => f.url !== feed.url),
                                    })
                                  }
                                >
                                  删除
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* Sources Save Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--edge)] pt-3">
                <Button size="sm" variant="ghost" onClick={handleResetSources}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  恢复默认信源
                </Button>
                <div className="flex items-center gap-2">
                  {sourcesDirty && (
                    <span className="text-[12px] font-medium text-[var(--amber)]">
                      有未保存的信源更改
                    </span>
                  )}
                  <Button
                    size="sm"
                    variant="primary"
                    pill
                    disabled={!sourcesDirty || savingSrc}
                    onClick={() => void handleSaveSources()}
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingSrc ? "保存中…" : "保存信源配置"}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </SectionCard>

      {/* Explainer Series Matrix */}
      <SectionCard
        title="科普动画栏目矩阵"
        description="统一管理通用科普与 GitHub 开源拆解栏目；点击「编辑」可修改默认时长与主机风格。"
        icon={Sparkles}
        tone="indigo"
        badge={<StatusPill tone="indigo">科普动画</StatusPill>}
        headerActions={
          <Button
            size="sm"
            variant="secondary"
            pill
            onClick={() => openExplainerSeriesModal(null)}
          >
            <Plus className="h-3.5 w-3.5" />
            新建栏目
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {explainerSeries.map((series) => (
            <Subcard key={series.id} className="flex flex-col justify-between gap-2.5 p-3.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: series.accent || "#007aff" }}
                    />
                    <span className="truncate text-[13.5px] font-bold text-[var(--ink)]">
                      {series.title}
                    </span>
                  </div>
                  <StatusPill
                    tone={
                      series.kind === "github_repo"
                        ? "dirty"
                        : series.editorial_preset === "counterintuitive"
                          ? "indigo"
                          : series.editorial_preset === "oss_alt"
                            ? "working"
                            : "neutral"
                    }
                  >
                    {series.kind === "github_repo" ? (
                      <span className="inline-flex items-center gap-1">
                        <GitBranch className="h-3 w-3" />
                        GitHub
                      </span>
                    ) : series.editorial_preset === "counterintuitive" ? (
                      "反直觉科普"
                    ) : series.editorial_preset === "oss_alt" ? (
                      "开源平替"
                    ) : (
                      "通用科普"
                    )}
                  </StatusPill>
                </div>
                {series.description && (
                  <p className="line-clamp-2 text-[11.5px] leading-snug text-[var(--muted)]">
                    {series.description}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-[var(--edge)] pt-2 text-[11.5px] text-[var(--muted)]">
                <span className="font-mono tabular-nums">
                  {series.episodes_count ?? 0} 集 · {Math.round((series.default_duration_sec || 180) / 60)}m
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => openExplainerSeriesModal(series)}
                  >
                    <Pencil className="h-3 w-3" />
                    编辑
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void switchExplainerSeries(series.id)}
                  >
                    进入
                  </Button>
                </div>
              </div>
            </Subcard>
          ))}
        </div>
      </SectionCard>
    </div>
  );
}
