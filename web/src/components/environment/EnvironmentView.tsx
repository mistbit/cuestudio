import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  AudioLines,
  CalendarClock,
  Copy,
  Globe,
  HardDrive,
  KeyRound,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { rootApi } from "../../lib/api";
import { cn, copyToClipboard } from "../../lib/format";
import type { EnvTabId, RuntimeSettings } from "../../lib/types";
import { Button, Card, Subcard } from "../ui/Primitives";
import { EnvAccountsSection } from "./EnvAccountsSection";
import { EnvAdvancedSection } from "./EnvAdvancedSection";
import { EnvIntegrationsSection } from "./EnvIntegrationsSection";
import { EnvLlmSection } from "./EnvLlmSection";
import { EnvOverviewSection } from "./EnvOverviewSection";
import { EnvScheduleSection } from "./EnvScheduleSection";
import { EnvSourcesSection } from "./EnvSourcesSection";
import { EnvStorageSection } from "./EnvStorageSection";
import { EnvTtsSection } from "./EnvTtsSection";
import { IconBadge, type BadgeTone } from "./SettingsPrimitives";
import {
  CLEAR_SECRET_KEYS,
  getDirtyKeys,
  normalizeEnvTab,
  runtimeToDraft,
  SECRET_KEYS,
  SECTION_RUNTIME_KEYS,
  SETTINGS_SEARCH_INDEX,
  type RuntimeDraft,
  type RuntimeKey,
} from "./types";

interface NavItemDef {
  id: EnvTabId;
  label: string;
  shortLabel: string;
  icon: typeof ShieldCheck;
  tone: BadgeTone;
}

interface NavGroupDef {
  key: string;
  label: string;
  items: NavItemDef[];
}

const NAV_GROUPS: NavGroupDef[] = [
  {
    key: "overview",
    label: "概览",
    items: [
      {
        id: "overview",
        label: "环境与健康",
        shortLabel: "健康",
        icon: ShieldCheck,
        tone: "emerald",
      },
    ],
  },
  {
    key: "ai",
    label: "AI 引擎",
    items: [
      {
        id: "llm",
        label: "写稿大模型",
        shortLabel: "大模型",
        icon: Sparkles,
        tone: "indigo",
      },
      {
        id: "tts",
        label: "语音合成与音色",
        shortLabel: "语音",
        icon: AudioLines,
        tone: "purple",
      },
    ],
  },
  {
    key: "content",
    label: "内容与发布",
    items: [
      {
        id: "sources",
        label: "频道、栏目与信源",
        shortLabel: "信源",
        icon: Globe,
        tone: "teal",
      },
      {
        id: "integrations",
        label: "第三方素材与 API",
        shortLabel: "API",
        icon: KeyRound,
        tone: "orange",
      },
      {
        id: "accounts",
        label: "发布账号",
        shortLabel: "账号",
        icon: UserCheck,
        tone: "pink",
      },
      {
        id: "schedule",
        label: "定时排班",
        shortLabel: "定时",
        icon: CalendarClock,
        tone: "sky",
      },
    ],
  },
  {
    key: "system",
    label: "系统与运维",
    items: [
      {
        id: "storage",
        label: "存储与清理",
        shortLabel: "存储",
        icon: HardDrive,
        tone: "slate",
      },
      {
        id: "advanced",
        label: "网络与高级运维",
        shortLabel: "高级",
        icon: SlidersHorizontal,
        tone: "slate",
      },
    ],
  },
];

// Backward-compatibility alias map for legacy section links ("models" -> "tts", "system" -> "accounts")
const LEGACY_TAB_MAP: Record<string, EnvTabId> = {
  models: "tts",
  system: "accounts",
};

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

function copyDraftKey<K extends RuntimeKey>(
  target: RuntimeDraft,
  source: RuntimeDraft,
  key: K,
) {
  target[key] = source[key];
}

export function EnvironmentView() {
  const {
    envTab: rawTab,
    setEnvTab,
    envCards,
    refreshEnvCards,
    registerDirtyHandler,
    notice,
  } = useStudio();

  const tab = LEGACY_TAB_MAP[rawTab] || normalizeEnvTab(rawTab);

  const [rt, setRt] = useState<RuntimeSettings | null>(null);
  const [draft, setDraft] = useState<RuntimeDraft | null>(null);
  const [baseline, setBaseline] = useState<RuntimeDraft | null>(null);
  const [sourcesDirty, setSourcesDirty] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [accountsRefreshSignal, setAccountsRefreshSignal] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");

  const sourcesSaveRef = useRef<(() => Promise<boolean>) | null>(null);

  const registerSourcesSave = useCallback((fn: (() => Promise<boolean>) | null) => {
    sourcesSaveRef.current = fn;
  }, []);

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshEnvCards();
      const data = await rootApi<RuntimeSettings>("settings/runtime");
      const snap = runtimeToDraft(data);
      setRt(data);
      setDraft(snap);
      setBaseline(snap);
    } finally {
      setRefreshing(false);
    }
  }, [refreshEnvCards]);

  useEffect(() => {
    void loadAll().catch((e) => {
      if (e instanceof Error) notice(e.message);
    });
  }, [loadAll, notice]);

  // Compute dirty keys per section & globally
  const sectionDirtyMap = useMemo(() => {
    const map: Partial<Record<EnvTabId, RuntimeKey[]>> = {};
    for (const [sec, keys] of Object.entries(SECTION_RUNTIME_KEYS) as [
      EnvTabId,
      readonly RuntimeKey[],
    ][]) {
      map[sec] = getDirtyKeys(draft, baseline, keys);
    }
    return map;
  }, [baseline, draft]);

  const allRuntimeDirtyKeys = useMemo(
    () => getDirtyKeys(draft, baseline),
    [baseline, draft],
  );
  const runtimeDirty = allRuntimeDirtyKeys.length > 0;
  const anyDirty = runtimeDirty || sourcesDirty;

  // Save a specific subset of runtime keys (per-section save) or all dirty runtime keys
  const saveRuntimeKeys = useCallback(
    async (subsetKeys?: readonly RuntimeKey[], successMessage?: string): Promise<boolean> => {
      if (!draft || !baseline || saving) return false;

      const keysToInspect = subsetKeys ?? (Object.keys(draft) as RuntimeKey[]);
      const reqBody: Record<string, unknown> = {};

      for (const key of keysToInspect) {
        const val = draft[key];
        const baseVal = baseline[key];
        if (val !== baseVal) {
          reqBody[key] = typeof val === "string" ? val.trim() : val;
        }
      }
      if ("llm_provider" in reqBody) {
        reqBody.llm_base_url = draft.llm_base_url.trim();
        reqBody.llm_model = draft.llm_model.trim();
      }
      for (const secKey of SECRET_KEYS) {
        if (!reqBody[secKey]) delete reqBody[secKey];
      }
      for (const clrKey of CLEAR_SECRET_KEYS) {
        if (!reqBody[clrKey]) delete reqBody[clrKey];
      }

      if ("llm_base_url" in reqBody && !/^https?:\/\/\S+$/i.test(String(reqBody.llm_base_url))) {
        setEnvTab("llm");
        notice("请填写有效的 HTTP/HTTPS 大模型网关地址");
        return false;
      }
      if ("llm_model" in reqBody && !String(reqBody.llm_model)) {
        setEnvTab("llm");
        notice("写稿模型名称不能为空");
        return false;
      }

      if (Object.keys(reqBody).length === 0) {
        if (subsetKeys) {
          setBaseline((prev) => {
            if (!prev || !draft) return prev;
            const next = { ...prev };
            for (const k of subsetKeys) {
              copyDraftKey(next, draft, k);
            }
            return next;
          });
        } else {
          setBaseline(draft);
        }
        notice("当前没有需要保存的配置更改");
        return true;
      }

      setSaving(true);
      try {
        const updated = await rootApi<RuntimeSettings>("settings/runtime", {
          method: "PUT",
          body: reqBody,
        });
        const freshSnap = runtimeToDraft(updated);
        setRt(updated);
        setBaseline(freshSnap);

        // Preserve any unsaved edits in OTHER sections when saving a single section
        if (subsetKeys) {
          const savedSet = new Set<RuntimeKey>(subsetKeys);
          setDraft((prev) => {
            if (!prev) return freshSnap;
            const merged: RuntimeDraft = { ...freshSnap };
            for (const k of Object.keys(prev) as RuntimeKey[]) {
              if (!savedSet.has(k) && prev[k] !== baseline[k]) {
                copyDraftKey(merged, prev, k);
              }
            }
            return merged;
          });
        } else {
          setDraft(freshSnap);
        }

        await refreshEnvCards();
        if (!subsetKeys || subsetKeys === SECTION_RUNTIME_KEYS.accounts) {
          setAccountsRefreshSignal((n) => n + 1);
        }
        notice(
          updated.restart_required
            ? "配置已保存（目录或 Web 监听改动需重启 ./studio-ui.sh restart 生效）"
            : successMessage || "配置已保存并热生效",
        );
        return true;
      } catch (err) {
        notice(err instanceof Error ? err.message : "保存配置失败");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [baseline, draft, notice, refreshEnvCards, saving, setEnvTab],
  );

  const resetSectionKeys = useCallback(
    (keys: readonly RuntimeKey[]) => {
      if (!baseline) return;
      setDraft((prev) => {
        if (!prev) return prev;
        const next = { ...prev };
        for (const k of keys) {
          copyDraftKey(next, baseline, k);
        }
        return next;
      });
      notice("已还原本页未保存的更改");
    },
    [baseline, notice],
  );

  const handleRefAudioPersisted = useCallback((path: string) => {
    setDraft((prev) => (prev ? { ...prev, zh_ref_audio: path } : prev));
    setBaseline((prev) => (prev ? { ...prev, zh_ref_audio: path } : prev));
  }, []);

  // Unified dirty guard when navigating out of the Settings view (covers BOTH runtime & sources!)
  useEffect(() => {
    registerDirtyHandler({
      isDirty: () => anyDirty,
      title: "放弃未保存的环境与配置？",
      description:
        runtimeDirty && sourcesDirty
          ? "「系统配置」与「频道信源」均有未保存修改，离开后将丢失这些改动。"
          : runtimeDirty
            ? `有 ${allRuntimeDirtyKeys.length} 项配置尚未保存，离开后将丢失。`
            : "「频道新闻数据源」存在尚未保存的修改，离开后将丢失。",
      save: async () => {
        if (runtimeDirty) {
          const ok = await saveRuntimeKeys();
          if (!ok) return;
        }
        if (sourcesDirty && sourcesSaveRef.current) {
          await sourcesSaveRef.current();
        }
      },
    });
    return () => registerDirtyHandler(null);
  }, [
    allRuntimeDirtyKeys.length,
    anyDirty,
    registerDirtyHandler,
    runtimeDirty,
    saveRuntimeKeys,
    sourcesDirty,
  ]);

  // Search results filtering
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    return SETTINGS_SEARCH_INDEX.filter((item) => {
      const hay = `${item.title} ${item.description} ${item.sectionLabel} ${item.keywords}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [searchQuery]);

  // Compute subtle status indicators for Left Rail items
  const coreCards = envCards.filter((c) => !c.optional);
  const coreReadyCount = coreCards.filter((c) => c.ready && !c.degraded).length;
  const allCoreReady = coreCards.length > 0 && coreReadyCount === coreCards.length;

  // Count dirty items in OTHER sections (so user notices if they modified another tab and forgot)
  const currentSectionDirtyKeys = sectionDirtyMap[tab] || [];
  const otherSectionsDirtyCount = allRuntimeDirtyKeys.length - currentSectionDirtyKeys.length;

  const jumpToSection = (next: EnvTabId) => {
    setSearchQuery("");
    setEnvTab(next);
  };

  return (
    <div className="mx-auto max-w-[1160px] pb-20">
      {/* Mobile / Tablet Compact Horizontal Nav + Search */}
      <div className="mb-4 space-y-3 lg:hidden">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索设置项、模型、代理、账号…"
            className="apple-input w-full py-2 pr-8 pl-9 text-[12.5px]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="清空搜索"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {ALL_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id && !searchQuery.trim();
            const isItemDirty =
              (sectionDirtyMap[item.id]?.length ?? 0) > 0 ||
              (item.id === "sources" && sourcesDirty);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => jumpToSection(item.id)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-semibold transition",
                  active
                    ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                    : "border-[var(--edge)] bg-[var(--surface)] text-[var(--ink-2)]",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.shortLabel}</span>
                {isItemDirty && (
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      active ? "bg-white" : "bg-[var(--amber-dot)]",
                    )}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main 2-Column Apple System Settings Layout */}
      <div className="flex items-start gap-6">
        {/* Sticky Left Navigation Rail (Desktop) */}
        <aside className="sticky top-5 hidden w-[238px] shrink-0 lg:block">
          <div className="apple-card flex flex-col overflow-hidden">
            {/* Search Box */}
            <div className="border-b border-[var(--edge)] p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索设置项…"
                  aria-label="搜索设置项"
                  className="apple-input w-full py-1.5 pr-7 pl-8 text-[12px]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="清空搜索"
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Grouped Navigation Items */}
            <nav aria-label="系统设置目录" className="space-y-3.5 p-2.5">
              {NAV_GROUPS.map((group) => (
                <div key={group.key}>
                  <div className="px-2 pb-1 text-[10.5px] font-semibold tracking-wider text-[var(--tertiary)] uppercase">
                    {group.label}
                  </div>
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const active = tab === item.id && !searchQuery.trim();
                      const dirtyCnt =
                        (sectionDirtyMap[item.id]?.length ?? 0) +
                        (item.id === "sources" && sourcesDirty ? 1 : 0);

                      let rightIndicator: React.ReactNode = null;
                      if (dirtyCnt > 0) {
                        rightIndicator = (
                          <span
                            title="存在未保存更改"
                            className={cn(
                              "h-2 w-2 shrink-0 rounded-full",
                              active ? "bg-white" : "bg-[var(--amber-dot)]",
                            )}
                          />
                        );
                      } else if (item.id === "overview" && coreCards.length > 0) {
                        rightIndicator = (
                          <span
                            className={cn(
                              "rounded-full px-1.5 py-[1px] font-mono text-[10.5px] font-semibold",
                              active
                                ? "bg-white/20 text-white"
                                : allCoreReady
                                  ? "bg-[var(--green-soft)] text-[var(--green)]"
                                  : "bg-[var(--amber-soft)] text-[var(--amber)]",
                            )}
                          >
                            {coreReadyCount}/{coreCards.length}
                          </span>
                        );
                      } else if (item.id === "llm" && rt) {
                        rightIndicator = (
                          <span
                            className={cn(
                              "h-2 w-2 shrink-0 rounded-full",
                              active
                                ? "bg-white/90"
                                : rt.llm_ready
                                  ? "bg-[var(--green-dot)]"
                                  : "bg-[var(--amber-dot)]",
                            )}
                          />
                        );
                      } else if (item.id === "tts" && rt) {
                        rightIndicator = (
                          <span
                            className={cn(
                              "rounded px-1.5 py-[1px] font-mono text-[10px] font-semibold uppercase",
                              active
                                ? "bg-white/20 text-white"
                                : "bg-[var(--surface-sub)] text-[var(--muted)]",
                            )}
                          >
                            {rt.tts_provider}
                          </span>
                        );
                      }

                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-current={active ? "page" : undefined}
                          onClick={() => jumpToSection(item.id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-[10px] px-2 py-1.5 text-left text-[12.5px] transition",
                            active
                              ? "bg-[var(--accent)] font-semibold text-white shadow-[0_1px_4px_rgba(0,122,255,0.28)]"
                              : "font-medium text-[var(--ink-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            {active ? (
                              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-white/20 text-white">
                                <item.icon className="h-3.5 w-3.5" />
                              </span>
                            ) : (
                              <IconBadge icon={item.icon} tone={item.tone} size="sm" />
                            )}
                            <span className="truncate">{item.label}</span>
                          </span>
                          {rightIndicator}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>

            {/* Rail Footer */}
            <div className="border-t border-[var(--edge)] bg-[var(--surface-elevated)]/65 px-3 py-2.5">
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void loadAll().then(() => notice("已刷新全部环境与配置状态"))}
                className="flex w-full items-center justify-center gap-1.5 rounded-[9px] py-1.5 text-[12px] font-semibold text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)] disabled:opacity-50"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
                {refreshing ? "正在刷新…" : "刷新全部检测"}
              </button>
            </div>
          </div>
        </aside>

        {/* Right Content Stage */}
        <div className="min-w-0 flex-1 space-y-5">
          {/* Restart Required Banner */}
          {rt?.restart_required && (
            <Subcard className="flex flex-wrap items-center justify-between gap-3 border-[var(--amber)]/35 bg-[var(--amber-soft)]/80 px-4 py-3 text-[12.5px]">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--amber)]" />
                <span className="text-[var(--ink)]">
                  检测到目录或 Web 服务监听设置已修改，请在终端执行{" "}
                  <code className="rounded bg-black/10 px-1.5 py-0.5 font-mono text-[12px] dark:bg-white/10">
                    ./studio-ui.sh restart
                  </code>{" "}
                  重启后台服务生效。
                </span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                pill
                onClick={async () => {
                  await copyToClipboard("./studio-ui.sh restart");
                  notice("已复制重启命令");
                }}
              >
                <Copy className="h-3.5 w-3.5" />
                复制命令
              </Button>
            </Subcard>
          )}

          {/* Instant Search Results View */}
          {searchQuery.trim() ? (
            <Card className="apple-fade overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--edge)] bg-[var(--surface-elevated)]/70 px-5 py-3.5">
                <div className="text-[13.5px] font-bold text-[var(--ink)]">
                  搜索「{searchQuery.trim()}」· 匹配 {searchResults.length} 项设置
                </div>
                <Button size="sm" variant="ghost" onClick={() => setSearchQuery("")}>
                  返回当前页
                </Button>
              </div>
              {searchResults.length === 0 ? (
                <div className="p-10 text-center text-[13px] text-[var(--muted)]">
                  未找到匹配的设置项，试试搜索「大模型」「豆包」「代理」「YouTube」「清理」
                </div>
              ) : (
                <div className="divide-y divide-[var(--edge)]">
                  {searchResults.map((res) => {
                    const navItem = ALL_NAV_ITEMS.find((i) => i.id === res.section);
                    return (
                      <button
                        key={res.id}
                        type="button"
                        onClick={() => jumpToSection(res.section)}
                        className="group flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition hover:bg-[var(--surface-hover)]"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {navItem && (
                            <IconBadge icon={navItem.icon} tone={navItem.tone} size="md" />
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[13.5px] font-bold text-[var(--ink)]">
                                {res.title}
                              </span>
                              <span className="rounded-full bg-[var(--surface-sub)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--muted)]">
                                {res.sectionLabel}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                              {res.description}
                            </p>
                          </div>
                        </div>
                        <ArrowRight className="h-4 w-4 shrink-0 text-[var(--muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent-text)]" />
                      </button>
                    );
                  })}
                </div>
              )}
            </Card>
          ) : (
            <div key={tab} className="apple-fade">
              {tab === "overview" && (
                <EnvOverviewSection
                  rt={rt}
                  refreshing={refreshing}
                  onRefresh={() => void loadAll().then(() => notice("已刷新环境体检状态"))}
                  onJumpSection={jumpToSection}
                />
              )}

              {tab === "llm" &&
                (rt && draft ? (
                  <EnvLlmSection
                    rt={rt}
                    draft={draft}
                    setDraft={setDraft}
                    dirtyKeys={sectionDirtyMap.llm || []}
                    saving={saving}
                    onSave={() =>
                      void saveRuntimeKeys(SECTION_RUNTIME_KEYS.llm, "大模型配置已保存并热生效")
                    }
                    onReset={() => resetSectionKeys(SECTION_RUNTIME_KEYS.llm || [])}
                  />
                ) : (
                  <LoadingCard label="正在读取大模型配置…" />
                ))}

              {tab === "tts" &&
                (rt && draft ? (
                  <EnvTtsSection
                    rt={rt}
                    draft={draft}
                    setDraft={setDraft}
                    dirtyKeys={sectionDirtyMap.tts || []}
                    saving={saving}
                    onSave={() =>
                      void saveRuntimeKeys(SECTION_RUNTIME_KEYS.tts, "语音与音色配置已保存并热生效")
                    }
                    onReset={() => resetSectionKeys(SECTION_RUNTIME_KEYS.tts || [])}
                    onRefAudioPersisted={handleRefAudioPersisted}
                  />
                ) : (
                  <LoadingCard label="正在读取语音合成与本地模型状态…" />
                ))}

              {tab === "sources" && (
                <EnvSourcesSection
                  onSourcesDirtyChange={setSourcesDirty}
                  onRegisterSourcesSave={registerSourcesSave}
                />
              )}

              {tab === "integrations" &&
                (rt && draft ? (
                  <EnvIntegrationsSection
                    rt={rt}
                    draft={draft}
                    setDraft={setDraft}
                    dirtyKeys={sectionDirtyMap.integrations || []}
                    saving={saving}
                    onSave={() =>
                      void saveRuntimeKeys(
                        SECTION_RUNTIME_KEYS.integrations,
                        "第三方 API 凭据已保存并热生效",
                      )
                    }
                    onReset={() => resetSectionKeys(SECTION_RUNTIME_KEYS.integrations || [])}
                  />
                ) : (
                  <LoadingCard label="正在读取第三方 API 凭据…" />
                ))}

              {tab === "accounts" &&
                (rt && draft ? (
                  <EnvAccountsSection
                    rt={rt}
                    draft={draft}
                    setDraft={setDraft}
                    dirtyKeys={sectionDirtyMap.accounts || []}
                    saving={saving}
                    refreshSignal={accountsRefreshSignal}
                    onSave={() =>
                      saveRuntimeKeys(SECTION_RUNTIME_KEYS.accounts, "YouTube OAuth 配置已保存")
                    }
                    onReset={() => resetSectionKeys(SECTION_RUNTIME_KEYS.accounts || [])}
                  />
                ) : (
                  <LoadingCard label="正在读取发布账号状态…" />
                ))}

              {tab === "schedule" && <EnvScheduleSection />}

              {tab === "storage" &&
                (rt && draft ? (
                  <EnvStorageSection
                    rt={rt}
                    draft={draft}
                    setDraft={setDraft}
                    dirtyKeys={sectionDirtyMap.storage || []}
                    saving={saving}
                    onSave={() =>
                      void saveRuntimeKeys(SECTION_RUNTIME_KEYS.storage, "存储目录配置已保存")
                    }
                    onReset={() => resetSectionKeys(SECTION_RUNTIME_KEYS.storage || [])}
                  />
                ) : (
                  <LoadingCard label="正在扫描存储与目录状态…" />
                ))}

              {tab === "advanced" &&
                (rt && draft ? (
                  <EnvAdvancedSection
                    rt={rt}
                    draft={draft}
                    setDraft={setDraft}
                    dirtyKeys={sectionDirtyMap.advanced || []}
                    saving={saving}
                    onSave={() =>
                      void saveRuntimeKeys(
                        SECTION_RUNTIME_KEYS.advanced,
                        "网络与高级配置已保存并热生效",
                      )
                    }
                    onReset={() => resetSectionKeys(SECTION_RUNTIME_KEYS.advanced || [])}
                  />
                ) : (
                  <LoadingCard label="正在读取网络与高级运维参数…" />
                ))}
            </div>
          )}
        </div>
      </div>

      {/* Subtle Floating Pill ONLY when unsaved changes exist in OTHER sections */}
      {otherSectionsDirtyCount > 0 && (
        <div className="apple-fade fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border border-[var(--edge-strong)] bg-[var(--surface-elevated)] px-5 py-2.5 shadow-[0_12px_32px_rgba(0,0,0,0.16)]">
          <span className="h-2 w-2 rounded-full bg-[var(--amber-dot)]" />
          <span className="text-[12.5px] font-semibold text-[var(--ink)]">
            其他设置分区还有 {otherSectionsDirtyCount} 项未保存更改
          </span>
          <Button
            size="sm"
            variant="primary"
            pill
            disabled={saving}
            onClick={() => void saveRuntimeKeys(undefined, "全部设置更改已保存")}
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "保存中…" : "保存全部"}
          </Button>
        </div>
      )}
    </div>
  );
}

function LoadingCard({ label }: { label: string }) {
  return (
    <Card className="p-10 text-center text-[13px] text-[var(--muted)]">{label}</Card>
  );
}
