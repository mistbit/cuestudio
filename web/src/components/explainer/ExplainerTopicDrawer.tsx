import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Flame,
  GitBranch,
  Lightbulb,
  Loader2,
  Radar,
  RefreshCw,
  Rocket,
  Sparkles,
  Wrench,
} from "lucide-react";
import { explainerApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type {
  ExplainerHotSignal,
  ExplainerSeries,
  ExplainerTopicCategory,
  ExplainerTopicItem,
  ExplainerTopicRecommendResponse,
  ExplainerTopicSignalsResponse,
  ExplainerTopicSourceStat,
  ExplainerTopicStrategy,
} from "../../lib/types";
import { Button, Card, SegmentedControl, SlideDrawer, StatusPill } from "../ui/Primitives";

interface ExplainerTopicDrawerProps {
  open: boolean;
  onClose: () => void;
  series: ExplainerSeries;
  llmReady: boolean;
  llmModel: string;
  autoBuild: boolean;
  onOpenLlmSettings: () => void;
  onSelectTopic: (topic: ExplainerTopicItem) => void;
  onDirectGenerateTopic: (topic: ExplainerTopicItem) => Promise<void>;
  onNotice: (msg: string) => void;
}

type CategoryFilter = "all" | ExplainerTopicCategory;
type SortKey = "combined" | "viral" | "trend";

const CATEGORY_META: Record<
  ExplainerTopicCategory,
  { label: string; badgeCls: string; icon: React.ReactNode }
> = {
  hot_trend: {
    label: "实时热点",
    badgeCls: "bg-[#ff3b30]/12 text-[#d92d20] dark:text-[#ff7b72]",
    icon: <Flame className="h-3 w-3" />,
  },
  contrarian: {
    label: "反常识破案",
    badgeCls: "bg-[var(--amber-soft)] text-[var(--amber)]",
    icon: <Lightbulb className="h-3 w-3" />,
  },
  viral_evergreen: {
    label: "爆款常青",
    badgeCls: "bg-[var(--accent-soft)] text-[var(--accent-text)]",
    icon: <Rocket className="h-3 w-3" />,
  },
  tool_pick: {
    label: "实用神器",
    badgeCls: "bg-[var(--green-soft)] text-[var(--green)]",
    icon: <Wrench className="h-3 w-3" />,
  },
};

function formatDuration(sec: number, isEn = false): string {
  if (sec < 60) return `${sec}s`;
  const m = sec / 60;
  const num = Number.isInteger(m) ? String(m) : m.toFixed(1);
  return isEn ? `${num} min` : `${num} 分钟`;
}

function formatStars(stars?: number | null, isEn = false): string {
  if (stars == null || stars <= 0) return "";
  if (isEn) {
    if (stars >= 1_000_000) return `${(stars / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
    if (stars >= 1000) return `${(stars / 1000).toFixed(1).replace(/\.0$/, "")}k`;
    return String(stars);
  }
  if (stars >= 10000) return `${(stars / 10000).toFixed(1).replace(/\.0$/, "")}w`;
  if (stars >= 1000) return `${(stars / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(stars);
}

function scoreToneCls(score: number): string {
  if (score >= 88) {
    return "bg-[#ff3b30]/12 text-[#d92d20] border-[#ff3b30]/20 dark:text-[#ff7b72]";
  }
  if (score >= 80) {
    return "bg-[var(--amber-soft)] text-[var(--amber)] border-[var(--amber)]/20";
  }
  return "bg-[var(--surface-sub)] text-[var(--ink-2)] border-[var(--edge)]";
}

function barColorCls(score: number): string {
  if (score >= 86) return "bg-[#ff5a3c]";
  if (score >= 76) return "bg-[var(--accent)]";
  return "bg-[var(--muted)]/70";
}

function MiniScoreBar({ label, value }: { label: string; value: number }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10.5px]">
        <span className="text-[var(--muted)]">{label}</span>
        <span className="font-semibold text-[var(--ink-2)] tabular-nums">{value}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--seg-track)]">
        <div
          className={cn("h-full rounded-full transition-all duration-300", barColorCls(value))}
          style={{ width: `${Math.max(8, Math.min(100, value))}%` }}
        />
      </div>
    </div>
  );
}

function parseRepoShort(repoUrl: string): string {
  const m = /github\.com\/([^/\s]+\/[^/\s?#]+)/i.exec(repoUrl || "");
  return m ? m[1].replace(/\.git$/i, "") : repoUrl;
}

export function ExplainerTopicDrawer({
  open,
  onClose,
  series,
  llmReady,
  llmModel,
  autoBuild,
  onOpenLlmSettings,
  onSelectTopic,
  onDirectGenerateTopic,
  onNotice,
}: ExplainerTopicDrawerProps) {
  const [strategy, setStrategy] = useState<ExplainerTopicStrategy>("balanced");
  const [focus, setFocus] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("combined");
  const [rawOpen, setRawOpen] = useState(false);
  const [rawSourceFilter, setRawSourceFilter] = useState<string>("all");

  const [cacheBySeries, setCacheBySeries] = useState<
    Record<string, ExplainerTopicRecommendResponse>
  >({});
  const [signalsBySeries, setSignalsBySeries] = useState<
    Record<string, ExplainerTopicSignalsResponse>
  >({});
  const [seenTitlesBySeries, setSeenTitlesBySeries] = useState<Record<string, string[]>>({});

  const [loadingSignals, setLoadingSignals] = useState(false);
  const [loadingRecommend, setLoadingRecommend] = useState(false);
  const [directBusyId, setDirectBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");

  const autoTriggeredRef = useRef<Set<string>>(new Set());
  const signalsTriggeredRef = useRef<Set<string>>(new Set());

  const currentRec = cacheBySeries[series.id] || null;
  const isEnglishSeries =
    currentRec?.language === "en" ||
    series.id.toLowerCase().endsWith("-en") ||
    (series.default_speaker || "").toLowerCase().startsWith("en_");
  const currentSignalsResp = signalsBySeries[series.id] || null;
  const liveSignals: ExplainerHotSignal[] = currentRec?.signals?.length
    ? currentRec.signals
    : currentSignalsResp?.signals || [];
  const sourceStats: ExplainerTopicSourceStat[] = currentRec?.source_stats?.length
    ? currentRec.source_stats
    : currentSignalsResp?.source_stats || [];
  const signalsStatus = currentRec?.signals_status || currentSignalsResp?.status || "";
  const fetchedAt = currentRec?.signals_fetched_at || currentSignalsResp?.fetched_at || "";

  const fetchSignals = useCallback(
    async (refresh = false) => {
      setLoadingSignals(true);
      try {
        const res = await explainerApi<ExplainerTopicSignalsResponse>(
          `topics/signals?series_id=${encodeURIComponent(series.id)}&refresh=${refresh ? "1" : "0"}`,
        );
        setSignalsBySeries((prev) => ({ ...prev, [series.id]: res }));
        if (refresh) {
          onNotice(
            res.total_signals > 0
              ? `已刷新 ${res.total_signals} 条实时热点信号`
              : "暂未抓到外部热点信号，将使用 AI 知识库分析",
          );
        }
      } catch (err) {
        if (refresh) {
          onNotice(err instanceof Error ? err.message : "刷新热点信号失败");
        }
      } finally {
        setLoadingSignals(false);
      }
    },
    [onNotice, series.id],
  );

  const runRecommend = useCallback(
    async (opts?: {
      focusOverride?: string;
      strategyOverride?: ExplainerTopicStrategy;
      excludeCurrent?: boolean;
      forceRefresh?: boolean;
    }) => {
      if (!llmReady) {
        setErrorMsg("尚未配置文稿大模型 API Key，请先到「设置与环境 → 文稿大模型」完成配置。");
        return;
      }
      const effFocus = (opts?.focusOverride ?? focus).trim();
      const effStrategy = opts?.strategyOverride ?? strategy;
      const excludeTitles = opts?.excludeCurrent
        ? Array.from(
            new Set([
              ...(seenTitlesBySeries[series.id] || []),
              ...(currentRec?.topics.map((t) => t.title) || []),
            ]),
          ).slice(-24)
        : [];

      setLoadingRecommend(true);
      setErrorMsg("");
      try {
        const res = await explainerApi<ExplainerTopicRecommendResponse>("topics/recommend", {
          method: "POST",
          body: {
            series_id: series.id,
            focus: effFocus,
            strategy: effStrategy,
            count: 6,
            exclude_titles: excludeTitles,
            force_refresh: Boolean(opts?.forceRefresh),
          },
          fallback: "AI 热点选题分析失败，请稍后重试",
        });
        setCacheBySeries((prev) => ({ ...prev, [series.id]: res }));
        setSignalsBySeries((prev) => ({
          ...prev,
          [series.id]: {
            profile: series.id,
            status: res.signals_status,
            fetched_at: res.signals_fetched_at,
            cache_hit: res.cache_hit,
            total_signals: res.total_signals,
            source_stats: res.source_stats,
            signals: res.signals,
          },
        }));
        setSeenTitlesBySeries((prev) => {
          const merged = Array.from(
            new Set([
              ...(opts?.excludeCurrent ? prev[series.id] || [] : []),
              ...res.topics.map((t) => t.title),
            ]),
          ).slice(-30);
          return { ...prev, [series.id]: merged };
        });
        setCategoryFilter("all");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "AI 热点选题分析失败";
        setErrorMsg(msg);
      } finally {
        setLoadingRecommend(false);
      }
    },
    [currentRec?.topics, focus, llmReady, seenTitlesBySeries, series.id, strategy],
  );

  useEffect(() => {
    if (!open) return;
    setErrorMsg("");
    setCategoryFilter("all");
    setRawSourceFilter("all");
    if (!llmReady) {
      setRawOpen(true);
    }

    const cacheKey = `${series.id}:${strategy}`;
    if (
      !signalsBySeries[series.id] &&
      !cacheBySeries[series.id] &&
      !signalsTriggeredRef.current.has(series.id)
    ) {
      signalsTriggeredRef.current.add(series.id);
      void fetchSignals(false);
    }

    if (!cacheBySeries[series.id] && !autoTriggeredRef.current.has(cacheKey)) {
      autoTriggeredRef.current.add(cacheKey);
      void (async () => {
        try {
          const snap = await explainerApi<{
            cached: ExplainerTopicRecommendResponse | null;
          }>(
            `topics/cached?series_id=${encodeURIComponent(series.id)}&strategy=${encodeURIComponent(strategy)}`,
          );
          if (snap.cached && snap.cached.topics?.length) {
            setCacheBySeries((prev) => ({ ...prev, [series.id]: snap.cached! }));
            if (snap.cached.signals?.length) {
              setSignalsBySeries((prev) => ({
                ...prev,
                [series.id]: {
                  profile: series.id,
                  status: snap.cached!.signals_status,
                  fetched_at: snap.cached!.signals_fetched_at,
                  cache_hit: true,
                  total_signals: snap.cached!.total_signals,
                  source_stats: snap.cached!.source_stats,
                  signals: snap.cached!.signals,
                },
              }));
            }
            return;
          }
        } catch {
          // Non-fatal; proceed to fresh recommendation if LLM is ready
        }
        if (llmReady) {
          void runRecommend({ excludeCurrent: false, forceRefresh: false });
        }
      })();
    }
  }, [
    cacheBySeries,
    fetchSignals,
    llmReady,
    open,
    runRecommend,
    series.id,
    signalsBySeries,
    strategy,
  ]);

  const filteredTopics = useMemo(() => {
    const items = currentRec?.topics || [];
    const subset =
      categoryFilter === "all"
        ? items
        : items.filter((item) => item.category === categoryFilter);
    return [...subset].sort((a, b) => {
      if (a.already_covered !== b.already_covered) return a.already_covered ? 1 : -1;
      if (sortKey === "viral") return b.viral_score - a.viral_score;
      if (sortKey === "trend") return b.trend_score - a.trend_score;
      return b.combined_score - a.combined_score;
    });
  }, [categoryFilter, currentRec?.topics, sortKey]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 0 };
    for (const t of currentRec?.topics || []) {
      counts.all = (counts.all || 0) + 1;
      counts[t.category] = (counts[t.category] || 0) + 1;
    }
    return counts;
  }, [currentRec?.topics]);

  const rawSignalsFiltered = useMemo(() => {
    if (rawSourceFilter === "all") return liveSignals;
    return liveSignals.filter((s) => s.source_id === rawSourceFilter);
  }, [liveSignals, rawSourceFilter]);

  const okSourceStats = sourceStats.filter((s) => s.count > 0);
  const shortModel = (currentRec?.model || llmModel || "").split("/").pop() || "";

  return (
    <SlideDrawer
      open={open}
      onClose={onClose}
      width="xl"
      title={
        <span className="flex items-center gap-2">
          <Radar className="h-4.5 w-4.5 text-[var(--accent-text)]" />
          <span>AI 热点选题雷达</span>
        </span>
      }
      subtitle={
        <span className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ink-2)]">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: series.accent || "#007aff" }}
            />
            {series.title}
          </span>
          {shortModel && (
            <span className="font-mono text-[11px] text-[var(--muted)]">{shortModel}</span>
          )}
          {currentRec?.generated_at && (
            <span className="text-[11px] text-[var(--muted)]">
              生成于 {currentRec.generated_at.slice(11, 16)}
            </span>
          )}
        </span>
      }
      headerActions={
        <Button
          size="sm"
          variant="secondary"
          pill
          disabled={loadingSignals || loadingRecommend}
          onClick={() => {
            if (llmReady) {
              void runRecommend({ excludeCurrent: Boolean(currentRec), forceRefresh: true });
            } else {
              void fetchSignals(true);
            }
          }}
        >
          <RefreshCw
            className={cn(
              "h-3.5 w-3.5",
              (loadingSignals || loadingRecommend) && "animate-spin",
            )}
          />
          <span>刷新热点</span>
        </Button>
      }
    >
      <div className="space-y-4">
        {/* Controls & Live Hotspot Source Status */}
        <Card className="space-y-3 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl<ExplainerTopicStrategy>
              value={strategy}
              onChange={(next) => {
                setStrategy(next);
              }}
              ariaLabel="选题推荐策略"
              options={[
                { value: "balanced", label: "综合推荐" },
                { value: "trending", label: "追实时热点" },
                { value: "evergreen", label: "冲常青爆款" },
              ]}
            />

            <button
              type="button"
              onClick={() => setRawOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-2)] transition hover:border-[var(--accent)]"
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  loadingSignals
                    ? "animate-pulse bg-[var(--accent)]"
                    : signalsStatus === "live"
                      ? "bg-[var(--green-dot)]"
                      : signalsStatus === "partial"
                        ? "bg-[var(--amber)]"
                        : "bg-[var(--muted)]",
                )}
              />
              <span>
                {loadingSignals
                  ? "正在抓实时热点…"
                  : liveSignals.length > 0
                    ? `已接入 ${liveSignals.length} 条实时热点`
                    : "仅 AI 知识分析"}
              </span>
              {rawOpen ? (
                <ChevronUp className="h-3 w-3 text-[var(--muted)]" />
              ) : (
                <ChevronDown className="h-3 w-3 text-[var(--muted)]" />
              )}
            </button>
          </div>

          {okSourceStats.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--muted)]">
              {okSourceStats.map((st) => (
                <span
                  key={st.id}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-sub)] px-2 py-0.5 tabular-nums"
                >
                  <span className="text-[var(--ink-2)]">{st.name}</span>
                  <span>{st.count}</span>
                </span>
              ))}
              {fetchedAt && (
                <span className="ml-auto font-mono text-[10px]">
                  {fetchedAt.slice(11, 16)} 更新
                </span>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <input
              type="text"
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void runRecommend({ excludeCurrent: false, forceRefresh: false });
                }
              }}
              placeholder="想偏向什么方向？（可选，如：Agent、微信缓存、开源平替、程序员效率…）"
              aria-label="选题方向偏好"
              className="apple-input h-9 min-w-0 flex-1 text-[12.5px]"
            />
            <Button
              variant="primary"
              size="md"
              pill
              disabled={loadingRecommend}
              onClick={() =>
                void runRecommend({
                  excludeCurrent: Boolean(currentRec),
                  forceRefresh: false,
                })
              }
              className="h-9 shrink-0 px-4"
            >
              {loadingRecommend ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {loadingRecommend
                  ? "AI 分析中…"
                  : currentRec
                    ? "换一批"
                    : "分析并推荐"}
              </span>
            </Button>
          </div>
        </Card>

        {/* Raw Hotspot Signals Collapsible Panel */}
        {rawOpen && (
          <Card className="apple-fade space-y-2.5 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[12px] font-semibold text-[var(--ink)]">
                实时热点原文池（{liveSignals.length}）
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setRawSourceFilter("all")}
                  className={cn(
                    "rounded-full px-2 py-0.5 text-[10.5px] font-medium transition",
                    rawSourceFilter === "all"
                      ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                      : "bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)]",
                  )}
                >
                  全部
                </button>
                {okSourceStats.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setRawSourceFilter(st.id)}
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10.5px] font-medium transition",
                      rawSourceFilter === st.id
                        ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                        : "bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)]",
                    )}
                  >
                    {st.name}
                  </button>
                ))}
              </div>
            </div>

            {rawSignalsFiltered.length === 0 ? (
              <div className="py-4 text-center text-[12px] text-[var(--muted)]">
                暂无抓取到可用热点信号
              </div>
            ) : (
              <div className="max-h-60 divide-y divide-[var(--edge)] overflow-y-auto pr-1">
                {rawSignalsFiltered.map((sig) => (
                  <div
                    key={sig.id}
                    className="flex items-start justify-between gap-2 py-2 text-[11.5px]"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--muted)]">
                          {sig.source_name}
                        </span>
                        {sig.metric && (
                          <span className="font-mono text-[10px] text-[var(--muted)]">
                            {sig.metric}
                          </span>
                        )}
                      </div>
                      <a
                        href={sig.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="line-clamp-2 inline-flex items-start gap-1 font-medium text-[var(--ink-2)] hover:text-[var(--accent-text)] hover:underline"
                      >
                        <span>{sig.title}</span>
                        <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 opacity-60" />
                      </a>
                    </div>
                    {llmReady ? (
                      <button
                        type="button"
                        disabled={loadingRecommend}
                        onClick={() => {
                          const kw = sig.repo_full_name || sig.title.slice(0, 32);
                          setFocus(kw);
                          setRawOpen(false);
                          void runRecommend({
                            focusOverride: kw,
                            strategyOverride: "trending",
                            excludeCurrent: false,
                          });
                        }}
                        className="shrink-0 rounded-full border border-[var(--edge)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-text)] transition hover:border-[var(--accent)] disabled:opacity-40"
                      >
                        深挖选题
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          const repoUrl = sig.repo_full_name
                            ? `https://github.com/${sig.repo_full_name}`
                            : "";
                          onSelectTopic({
                            id: sig.id,
                            title: sig.title,
                            hook: "",
                            category: "hot_trend",
                            viral_score: 80,
                            trend_score: 85,
                            combined_score: 82,
                            score_breakdown: {
                              curiosity: 80,
                              utility: 80,
                              timeliness: 85,
                              competition_gap: 75,
                            },
                            why_viral: "",
                            trend_signal: sig.source_name,
                            sources: [
                              {
                                id: sig.id,
                                source_id: sig.source_id,
                                source_name: sig.source_name,
                                title: sig.title,
                                url: sig.url,
                                metric: sig.metric,
                              },
                            ],
                            repo_url: repoUrl,
                            repo_stars: sig.repo_stars ?? null,
                            repo_language: sig.repo_language || "",
                            prompt: sig.title,
                            recommended_duration_sec: series.default_duration_sec || 180,
                            tags: [],
                            already_covered: false,
                          });
                        }}
                        className="shrink-0 rounded-full border border-[var(--edge)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-text)] transition hover:border-[var(--accent)]"
                      >
                        选用热点
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        )}

        {/* LLM Missing Warning */}
        {!llmReady && (
          <Card className="flex flex-wrap items-center justify-between gap-3 border-[var(--amber)]/35 bg-[var(--amber-soft)]/50 p-4">
            <div className="space-y-0.5">
              <div className="text-[13px] font-semibold text-[var(--ink)]">
                尚未配置文稿大模型 API Key
              </div>
              <p className="text-[12px] text-[var(--muted)]">
                热点信号仍可展开浏览；配置模型 Key 后即可解锁 AI 热点研判与爆款选题评分。
              </p>
            </div>
            <Button size="sm" variant="primary" pill onClick={onOpenLlmSettings}>
              去配置模型 →
            </Button>
          </Card>
        )}

        {/* Error Box */}
        {errorMsg && (
          <div className="rounded-[12px] border border-[var(--red)]/30 bg-[var(--red-soft)] px-3.5 py-2.5 text-[12px] text-[var(--red)]">
            {errorMsg}
          </div>
        )}

        {/* Loading Skeleton */}
        {loadingRecommend && (
          <div className="space-y-3">
            <Card className="space-y-2 p-4">
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--accent-text)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>正在结合实时热点信号分析「{series.title}」的爆款机会…</span>
              </div>
              <div className="h-3 w-4/5 animate-pulse rounded bg-[var(--seg-track)]" />
              <div className="h-3 w-3/5 animate-pulse rounded bg-[var(--seg-track)]" />
            </Card>
            {[0, 1, 2].map((idx) => (
              <Card key={idx} className="space-y-2.5 p-4">
                <div className="h-4 w-2/3 animate-pulse rounded bg-[var(--seg-track)]" />
                <div className="h-3 w-full animate-pulse rounded bg-[var(--seg-track)]" />
                <div className="h-3 w-4/5 animate-pulse rounded bg-[var(--seg-track)]" />
              </Card>
            ))}
          </div>
        )}

        {/* AI Hotspot Insight Card */}
        {!loadingRecommend && currentRec && (currentRec.analysis.summary || currentRec.analysis.clusters.length > 0) && (
          <Card className="space-y-3 border-[var(--accent)]/20 bg-[var(--accent-soft)]/25 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[var(--accent-text)]">
                <Flame className="h-3.5 w-3.5" />
                当前热点趋势洞察
              </span>
              {currentRec.existing_titles_count > 0 && (
                <span className="text-[10.5px] text-[var(--muted)]">
                  已对照本栏目 {currentRec.existing_titles_count} 集历史内容避重
                </span>
              )}
            </div>
            {currentRec.analysis.summary && (
              <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
                {currentRec.analysis.summary}
              </p>
            )}
            {currentRec.analysis.clusters.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {currentRec.analysis.clusters.map((cl) => (
                  <button
                    key={cl.label}
                    type="button"
                    title={cl.insight || "点击围绕该热点方向深挖推荐"}
                    onClick={() => {
                      setFocus(cl.label);
                      void runRecommend({
                        focusOverride: cl.label,
                        strategyOverride: "trending",
                        excludeCurrent: false,
                      });
                    }}
                    className="group flex flex-col items-start gap-0.5 rounded-[10px] border border-[var(--edge)] bg-[var(--surface)] px-2.5 py-1.5 text-left transition hover:border-[var(--accent)]"
                  >
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--ink)] group-hover:text-[var(--accent-text)]">
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          cl.heat === "high"
                            ? "bg-[#ff3b30]"
                            : cl.heat === "medium"
                              ? "bg-[var(--amber)]"
                              : "bg-[var(--muted)]",
                        )}
                      />
                      <span>{cl.label}</span>
                      {cl.signal_count > 0 && (
                        <span className="font-mono text-[10px] font-normal text-[var(--muted)]">
                          {cl.signal_count}
                        </span>
                      )}
                    </span>
                    {cl.insight && (
                      <span className="line-clamp-1 max-w-[240px] text-[10.5px] text-[var(--muted)]">
                        {cl.insight}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </Card>
        )}

        {/* Filter & Sort Toolbar */}
        {!loadingRecommend && currentRec && currentRec.topics.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", "全部"],
                  ["hot_trend", "实时热点"],
                  ["contrarian", "反常识"],
                  ["viral_evergreen", "爆款常青"],
                  ["tool_pick", "实用神器"],
                ] as const
              )
                .filter(([key]) => key === "all" || (categoryCounts[key] || 0) > 0)
                .map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setCategoryFilter(key)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition",
                      categoryFilter === key
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                        : "border-[var(--edge)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--ink)]",
                    )}
                  >
                    {label} ({categoryCounts[key] || 0})
                  </button>
                ))}
            </div>

            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              aria-label="排序方式"
              className="apple-input h-7 w-28 py-0 text-[11.5px]"
            >
              <option value="combined">按综合分</option>
              <option value="viral">按爆款潜力</option>
              <option value="trend">按热点时效</option>
            </select>
          </div>
        )}

        {/* Topic Recommendation Cards */}
        {!loadingRecommend && filteredTopics.length > 0 && (
          <div className="space-y-3">
            {filteredTopics.map((topic) => {
              const catMeta = CATEGORY_META[topic.category] || CATEGORY_META.viral_evergreen;
              const isDirectBusy = directBusyId === topic.id;
              return (
                <Card
                  key={topic.id}
                  className={cn(
                    "space-y-3 p-4 transition hover:border-[var(--accent)]/50",
                    topic.already_covered && "opacity-75",
                  )}
                >
                  {/* Top Badge + Scores Row */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold",
                          catMeta.badgeCls,
                        )}
                      >
                        {catMeta.icon}
                        {catMeta.label}
                      </span>
                      <span className="rounded-full bg-[var(--surface-sub)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--muted)] tabular-nums">
                        {isEnglishSeries ? "Est." : "建议"}{" "}
                        {formatDuration(topic.recommended_duration_sec, isEnglishSeries)}
                      </span>
                      {topic.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full border border-[var(--edge)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]"
                        >
                          #{tag}
                        </span>
                      ))}
                      {topic.already_covered && (
                        <StatusPill tone="dirty">可能与已有剧集重复</StatusPill>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold tabular-nums",
                          scoreToneCls(topic.viral_score),
                        )}
                        title="AI 预估爆款潜力分（0-100）"
                      >
                        爆款 {topic.viral_score}
                      </span>
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ink-2)] tabular-nums"
                        title="热点时效分（0-100）"
                      >
                        热度 {topic.trend_score}
                      </span>
                    </div>
                  </div>

                  {/* Title & Hook */}
                  <div className="space-y-1">
                    <h4 className="text-[14.5px] leading-snug font-bold text-[var(--ink)]">
                      {topic.title}
                    </h4>
                    {topic.hook && (
                      <p className="rounded-[9px] bg-[var(--surface-sub)]/80 px-2.5 py-1.5 text-[12px] leading-relaxed text-[var(--ink-2)]">
                        <span className="font-semibold text-[var(--accent-text)]">开场钩子：</span>
                        {topic.hook}
                      </p>
                    )}
                  </div>

                  {/* 4-Dimension Breakdown */}
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                    <MiniScoreBar label="好奇心" value={topic.score_breakdown.curiosity} />
                    <MiniScoreBar label="收藏价值" value={topic.score_breakdown.utility} />
                    <MiniScoreBar label="时效热度" value={topic.score_breakdown.timeliness} />
                    <MiniScoreBar label="蓝海度" value={topic.score_breakdown.competition_gap} />
                  </div>

                  {/* Viral Reason & Trend Signal */}
                  <div className="space-y-1.5 text-[12px] leading-relaxed">
                    {topic.why_viral && (
                      <p className="text-[var(--ink-2)]">
                        <span className="font-semibold text-[var(--ink)]">爆款预估：</span>
                        {topic.why_viral}
                      </p>
                    )}
                    {topic.trend_signal && (
                      <p className="text-[var(--muted)]">
                        <span className="font-semibold text-[var(--ink-2)]">热点依据：</span>
                        {topic.trend_signal}
                      </p>
                    )}
                  </div>

                  {/* Verified Source Links */}
                  {topic.sources.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {topic.sources.map((src) => (
                        <a
                          key={src.id}
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={src.title}
                          className="inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)]/70 px-2 py-0.5 text-[10.5px] font-medium text-[var(--ink-2)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                        >
                          <span className="shrink-0 font-semibold">{src.source_name}</span>
                          {src.metric && (
                            <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                              · {src.metric}
                            </span>
                          )}
                          <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-60" />
                        </a>
                      ))}
                    </div>
                  )}

                  {/* Repo Pill + Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--edge)] pt-2.5">
                    <div className="min-w-0">
                      {topic.repo_url && (
                        <a
                          href={topic.repo_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink-2)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                        >
                          <GitBranch className="h-3 w-3 shrink-0 text-[#34c759]" />
                          <span className="truncate">{parseRepoShort(topic.repo_url)}</span>
                          {topic.repo_stars != null && (
                            <span className="shrink-0 text-[var(--muted)]">
                              ★ {formatStars(topic.repo_stars, isEnglishSeries)}
                            </span>
                          )}
                        </a>
                      )}
                    </div>

                    <div className="ml-auto flex shrink-0 items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        pill
                        disabled={Boolean(directBusyId)}
                        onClick={() => {
                          setDirectBusyId(topic.id);
                          void onDirectGenerateTopic(topic).finally(() => setDirectBusyId(null));
                        }}
                      >
                        {isDirectBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                        )}
                        <span>{autoBuild ? "直接出片" : "直接出稿"}</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        pill
                        onClick={() => onSelectTopic(topic)}
                      >
                        <span>选用并填入</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}

        {/* Empty State (before first analysis or filtered empty) */}
        {!loadingRecommend && filteredTopics.length === 0 && llmReady && (
          <Card className="p-8 text-center">
            <div className="text-[13.5px] font-semibold text-[var(--ink)]">
              {currentRec ? "当前筛选分类下暂无选题" : "准备好分析当下热点并推荐选题"}
            </div>
            <p className="mt-1 text-[12px] text-[var(--muted)]">
              {currentRec
                ? "切回「全部」查看本轮完整推荐，或点击「换一批」重新生成。"
                : "点击上方「分析并推荐」，将聚合多平台实时热榜并由 AI 评估爆款潜力。"}
            </p>
            {currentRec && categoryFilter !== "all" && (
              <div className="mt-3">
                <Button size="sm" variant="secondary" pill onClick={() => setCategoryFilter("all")}>
                  查看全部选题
                </Button>
              </div>
            )}
          </Card>
        )}

        {/* Subtle Honesty Footnote */}
        <p className="px-1 pb-2 text-center text-[10.5px] leading-relaxed text-[var(--muted)]">
          注：爆款潜力与热度评分为 AI 基于公开热点信号（B站热搜 / 掘金 / V2EX / IT之家 / 少数派 / Hacker News / GitHub / HF 论文）与内容传播结构做出的预估参考，非平台播放量保证。
        </p>
      </div>
    </SlideDrawer>
  );
}
