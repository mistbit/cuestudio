import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Globe,
  HardDrive,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Volume2,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { cn } from "../../lib/format";
import type { EnvCard, EnvTabId, RuntimeSettings } from "../../lib/types";
import { Button, Card, StatusPill } from "../ui/Primitives";
import { IconBadge, SectionCard, SectionHeader, type BadgeTone } from "./SettingsPrimitives";

function resolveCardSection(card: EnvCard): EnvTabId | null {
  if (card.section && card.section !== "overview") return card.section;
  const label = card.label || "";
  if (label.includes("LLM") || label.includes("大模型")) return "llm";
  if (
    label.includes("配音") ||
    label.includes("TTS") ||
    label.includes("豆包") ||
    label.includes("字幕精确对齐")
  ) {
    return "tts";
  }
  if (label.includes("B 站") || label.includes("YouTube")) return "accounts";
  if (label.includes("截图") || label.includes("FFmpeg") || label.includes("视频合成")) {
    return "advanced";
  }
  return null;
}

const SECTION_ACTION_LABELS: Partial<Record<EnvTabId, string>> = {
  llm: "配置模型",
  tts: "配置语音",
  accounts: "管理账号",
  advanced: "检查运维项",
  sources: "配置信源",
  storage: "存储管理",
};

export function EnvOverviewSection({
  rt,
  refreshing,
  onRefresh,
  onJumpSection,
}: {
  rt: RuntimeSettings | null;
  refreshing: boolean;
  onRefresh: () => void;
  onJumpSection: (tab: EnvTabId) => void;
}) {
  const { envCards } = useStudio();

  const coreCards = envCards.filter((c) => !c.optional);
  const optionalCards = envCards.filter((c) => c.optional);

  const coreReadyCount = coreCards.filter((c) => c.ready && !c.degraded).length;
  const coreTotal = coreCards.length;
  const allCoreReady = coreTotal > 0 && coreReadyCount === coreTotal;
  const optionalReadyCount = optionalCards.filter((c) => c.ready).length;

  const firstUnreadyCore = coreCards.find((c) => !c.ready || c.degraded);
  const firstUnreadyTarget = firstUnreadyCore ? resolveCardSection(firstUnreadyCore) : null;
  const progressPct = coreTotal > 0 ? Math.round((coreReadyCount / coreTotal) * 100) : 0;

  const quickEntries: {
    tab: EnvTabId;
    title: string;
    desc: string;
    meta: string;
    icon: typeof Sparkles;
    tone: BadgeTone;
  }[] = [
    {
      tab: "llm",
      title: "写稿大模型",
      desc: "网关预设、密钥与模型连通探测",
      meta: rt?.llm_ready ? rt.llm_model || "已就绪" : "待配置",
      icon: Sparkles,
      tone: "indigo",
    },
    {
      tab: "tts",
      title: "语音合成与音色",
      desc: "MLX 本地权重、豆包凭据与克隆音色",
      meta: rt ? `当前 ${rt.tts_provider.toUpperCase()}` : "加载中",
      icon: Volume2,
      tone: "purple",
    },
    {
      tab: "sources",
      title: "频道与信源",
      desc: "资讯频道、RSS 订阅与科普栏目矩阵",
      meta: "内容源管理",
      icon: Globe,
      tone: "teal",
    },
    {
      tab: "accounts",
      title: "发布账号",
      desc: "B 站扫码投稿与 YouTube OAuth",
      meta: "跨平台发布",
      icon: UserCheck,
      tone: "pink",
    },
    {
      tab: "integrations",
      title: "第三方素材 API",
      desc: "X 动态、GitHub、Pexels 与 Pixabay",
      meta: "可选增强",
      icon: KeyRound,
      tone: "orange",
    },
    {
      tab: "storage",
      title: "存储与清理",
      desc: "各频道磁盘分布与旧缓存回收",
      meta: "空间维护",
      icon: HardDrive,
      tone: "slate",
    },
  ];

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={ShieldCheck}
        tone={allCoreReady ? "emerald" : "orange"}
        title="环境与健康"
        description="统一检测「资讯简报」与「科普动画」双工坊运行依赖；必需项全部就绪即可顺畅出片。"
        actions={
          <Button size="sm" variant="secondary" pill disabled={refreshing} onClick={onRefresh}>
            <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
            重新检测
          </Button>
        }
      />

      {/* Readiness Hero Banner */}
      <Card
        className={cn(
          "overflow-hidden border p-5",
          allCoreReady
            ? "border-[var(--green)]/25 bg-gradient-to-br from-[var(--green-soft)]/70 via-[var(--surface)] to-[var(--surface)]"
            : "border-[var(--amber)]/30 bg-gradient-to-br from-[var(--amber-soft)]/75 via-[var(--surface)] to-[var(--surface)]",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <span
              className={cn(
                "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] ring-1 ring-inset",
                allCoreReady
                  ? "bg-[var(--green-soft)] text-[var(--green)] ring-[var(--green)]/20"
                  : "bg-[var(--amber-soft)] text-[var(--amber)] ring-[var(--amber)]/20",
              )}
            >
              {allCoreReady ? (
                <CheckCircle2 className="h-5 w-5" />
              ) : (
                <AlertTriangle className="h-5 w-5" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[15.5px] font-bold tracking-[-0.015em] text-[var(--ink)]">
                  {allCoreReady
                    ? "核心制片环境已全部就绪"
                    : `还有 ${coreTotal - coreReadyCount} 项核心依赖待完成或降级`}
                </h3>
                <StatusPill tone={allCoreReady ? "ready" : "dirty"}>
                  核心 {coreReadyCount}/{coreTotal}
                </StatusPill>
                <StatusPill tone="neutral">
                  增强 {optionalReadyCount}/{optionalCards.length}
                </StatusPill>
              </div>
              <p className="mt-1 text-[12.5px] text-[var(--muted)]">
                {allCoreReady
                  ? "当前可直接生成资讯视频与科普动画；如需自动投稿或云端高清素材，可按需配置下方增强项。"
                  : firstUnreadyCore
                    ? `优先处理「${firstUnreadyCore.label}」：${firstUnreadyCore.hint}`
                    : "正在获取运行环境体检结果…"}
              </p>
            </div>
          </div>

          {!allCoreReady && firstUnreadyTarget && (
            <Button
              size="md"
              variant="primary"
              pill
              onClick={() => onJumpSection(firstUnreadyTarget)}
            >
              立即去配置
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>

        {/* Subtle Readiness Bar */}
        <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[var(--seg-track)]">
          <div
            className={cn(
              "h-full rounded-full transition-all duration-500",
              allCoreReady ? "bg-[var(--green-dot)]" : "bg-[var(--amber-dot)]",
            )}
            style={{ width: `${Math.max(progressPct, coreTotal ? 8 : 0)}%` }}
          />
        </div>
      </Card>

      {/* Core Dependencies */}
      <SectionCard
        title="出片必需依赖"
        description="决定文稿生成、配音合成、网页截图与视频渲染能否正常运行。"
        icon={Cpu}
        tone="blue"
        badge={
          <StatusPill tone={allCoreReady ? "ready" : "dirty"}>
            {coreReadyCount}/{coreTotal} 就绪
          </StatusPill>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {coreCards.map((row) => {
            const target = resolveCardSection(row);
            const tone = row.degraded ? "dirty" : row.ready ? "ready" : "error";
            const statusText = row.degraded ? "降级可用" : row.ready ? "已就绪" : "待配置";
            return (
              <div
                key={row.label}
                className={cn(
                  "group flex min-w-0 flex-col justify-between gap-3 rounded-[13px] border p-3.5 transition",
                  !row.ready
                    ? "border-[var(--red)]/25 bg-[var(--red-soft)]/35"
                    : row.degraded
                      ? "border-[var(--amber)]/30 bg-[var(--amber-soft)]/35"
                      : "border-[var(--edge)] bg-[var(--surface-sub)]/65 hover:border-[var(--edge-strong)]",
                )}
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[13.5px] font-bold text-[var(--ink)]">{row.label}</span>
                    <StatusPill tone={tone}>{statusText}</StatusPill>
                  </div>
                  <p className="break-words [overflow-wrap:anywhere] text-[12px] leading-relaxed text-[var(--muted)]">
                    {row.hint}
                  </p>
                </div>

                {target && (
                  <div className="flex justify-end border-t border-[var(--edge)]/70 pt-2">
                    <button
                      type="button"
                      onClick={() => onJumpSection(target)}
                      className="inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--accent-text)] transition hover:underline"
                    >
                      {!row.ready || row.degraded
                        ? `前往${SECTION_ACTION_LABELS[target] || "配置"}`
                        : SECTION_ACTION_LABELS[target] || "查看配置"}
                      <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </SectionCard>

      {/* Optional Enhancements */}
      {optionalCards.length > 0 && (
        <SectionCard
          title="增强与发布能力（按需开启）"
          description="未配置不影响基础制片；开启后支持云端拟人语音、精确字幕对齐、英文版与一键投稿。"
          icon={Sparkles}
          tone="indigo"
          badge={
            <StatusPill tone="neutral">
              已启用 {optionalReadyCount}/{optionalCards.length}
            </StatusPill>
          }
        >
          <div className="divide-y divide-[var(--edge)] overflow-hidden rounded-[12px] border border-[var(--edge)] bg-[var(--surface-sub)]/45">
            {optionalCards.map((row) => {
              const target = resolveCardSection(row);
              const tone = row.degraded ? "dirty" : row.ready ? "ready" : "neutral";
              const statusText = row.degraded ? "待授权" : row.ready ? "已就绪" : "未启用";
              return (
                <div
                  key={row.label}
                  className="flex flex-col gap-2 px-4 py-3 transition hover:bg-[var(--surface-hover)] sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full",
                          row.ready
                            ? "bg-[var(--green-dot)]"
                            : row.degraded
                              ? "bg-[var(--amber-dot)]"
                              : "bg-[var(--crumb-sep)]",
                        )}
                      />
                      <span className="text-[13px] font-semibold text-[var(--ink)]">
                        {row.label}
                      </span>
                      <StatusPill tone={tone}>{statusText}</StatusPill>
                    </div>
                    <p className="mt-1 pl-4 break-words [overflow-wrap:anywhere] text-[11.5px] leading-relaxed text-[var(--muted)]">
                      {row.hint}
                    </p>
                  </div>

                  {target && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="shrink-0 self-end text-[var(--accent-text)] sm:self-center"
                      onClick={() => onJumpSection(target)}
                    >
                      {SECTION_ACTION_LABELS[target] || "去设置"}
                      <ArrowRight className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </SectionCard>
      )}

      {/* Quick Navigation Tiles */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {quickEntries.map((item) => (
          <button
            key={item.tab}
            type="button"
            onClick={() => onJumpSection(item.tab)}
            className="apple-card group flex flex-col justify-between gap-3 p-4 text-left transition hover:-translate-y-[1px] hover:border-[var(--accent)]/45 hover:bg-[var(--surface-elevated)]"
          >
            <div className="flex items-center justify-between gap-2">
              <IconBadge icon={item.icon} tone={item.tone} size="md" />
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-sub)] px-2 py-0.5 text-[11px] font-medium text-[var(--muted)]">
                <span className="max-w-[110px] truncate">{item.meta}</span>
                <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
              </span>
            </div>
            <div>
              <div className="text-[13.5px] font-bold text-[var(--ink)]">{item.title}</div>
              <div className="mt-0.5 text-[11.5px] leading-snug text-[var(--muted)]">
                {item.desc}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
