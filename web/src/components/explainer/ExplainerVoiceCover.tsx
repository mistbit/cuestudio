import { useEffect, useState } from "react";
import { ChevronDown, Plus, SlidersHorizontal, Trash2, Volume2 } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type { ExplainerJob, ExplainerMeta, ExplainerSpeaker, ExplainerTtsProvider } from "../../lib/types";
import { Button, Card, Field, Subcard, Switch } from "../ui/Primitives";

function speakersForProvider(
  meta: ExplainerMeta | null | undefined,
  provider?: ExplainerTtsProvider,
): ExplainerSpeaker[] {
  if (provider === "mlx") return meta?.mlx_speakers || [];
  if (provider === "edge") return meta?.edge_speakers || [];
  if (provider === "openai") return meta?.openai_speakers || [];
  if (provider === "http") return meta?.http_speakers || [];
  return meta?.volc_speakers || [];
}

function renderHighlightedHeadline(
  headline: string,
  highlight: string,
  darkStudio = false,
): React.ReactNode {
  const h = headline || "";
  const hi = (highlight || "").trim();
  if (!hi) return h;
  const idx = h.indexOf(hi);
  if (idx < 0) return h;
  return (
    <>
      {h.slice(0, idx)}
      <span
        className={
          darkStudio
            ? "rounded bg-[#f59e0b]/25 px-1.5 py-0.5 text-[#fbbf24]"
            : "rounded bg-[#ff6b35]/15 px-1.5 py-0.5 text-[#ff6b35]"
        }
      >
        {hi}
      </span>
      {h.slice(idx + hi.length)}
    </>
  );
}

function previewBilibiliTitle(
  seriesTitle: string,
  episodeNumber: string,
  title: string,
  preset?: string,
): string {
  const cleanTitle = (title || "").trim();
  const cleanSeries = (seriesTitle || "").trim();
  const isGrowth =
    preset === "counterintuitive" ||
    preset === "oss_alt" ||
    cleanSeries.includes("反直觉") ||
    cleanSeries.includes("反常识") ||
    cleanSeries.includes("开源平替");
  if (isGrowth) {
    if (cleanSeries && !cleanTitle.includes(cleanSeries)) {
      const withSuffix = `${cleanTitle}｜${cleanSeries}`;
      if (withSuffix.length <= 80) return withSuffix;
    }
    return cleanTitle.slice(0, 80);
  }
  return `【${cleanSeries} EP${episodeNumber}】${cleanTitle}`.slice(0, 80);
}

function formatSpeechMultiplier(rate: number): string {
  const mult = Math.max(0.5, 1 + (Number(rate) || 0) / 100);
  return `${mult.toFixed(2)}×`;
}

function formatBgmPercent(gain: number): string {
  return `${Math.round(Math.max(0, Number(gain) || 0) * 100)}%`;
}

export function ExplainerVoiceCover() {
  const {
    explainerMeta,
    explainerSeries,
    explainerDetail,
    explainerScript,
    explainerDirty,
    openExplainerSeriesModal,
    updateExplainerScript,
    saveExplainerScript,
    trackExplainerJob,
    notice,
  } = useStudio();

  const auditions = explainerDetail?.episode?.assets?.auditions || [];
  const [audSpeakers, setAudSpeakers] = useState<string[]>([]);
  const [auditioning, setAuditioning] = useState(false);
  const [showAudition, setShowAudition] = useState(auditions.length > 0);
  const [showAdvancedVoice, setShowAdvancedVoice] = useState(false);

  const speakers = speakersForProvider(explainerMeta, explainerScript?.tts_provider);
  const studioCharacters = explainerMeta?.studio_characters?.length
    ? explainerMeta.studio_characters
    : [
        {
          id: "momo",
          label: "Momo · 暖阳书桌主播（内置）",
          description: "书桌口播立绘 + 4 款 Q 版动态贴纸",
          has_host: true,
          has_chibi: true,
        },
      ];

  useEffect(() => {
    if (!explainerScript) return;
    const defaults = speakers
      .filter((sp) => sp.recommended || sp.id === explainerScript.default_speaker)
      .map((sp) => sp.id);
    setAudSpeakers(defaults.length ? defaults : [explainerScript.default_speaker]);
  }, [explainerScript?.episode_id, explainerScript?.tts_provider]);

  useEffect(() => {
    if (auditions.length > 0) setShowAudition(true);
  }, [auditions.length]);

  if (!explainerScript) return null;

  const glossaryEntries = Object.entries(explainerScript.pronunciation_map || {});
  const headline = explainerScript.cover_headline || explainerScript.title;
  const badge = explainerScript.cover_badge || explainerScript.series_title;
  const isStudioVisual = (explainerScript.visual_style || "studio") !== "classic";
  const matchedSeries = explainerSeries.find(
    (s) => s.title.trim() === (explainerScript.series_title || "").trim(),
  );
  const biliTitlePreview = previewBilibiliTitle(
    explainerScript.series_title,
    explainerScript.episode_number,
    explainerScript.title,
    matchedSeries?.editorial_preset,
  );
  const hookStats = Array.isArray(explainerScript.scenes?.[0]?.props?.stats)
    ? (explainerScript.scenes[0].props.stats as Array<{
        label?: string;
        countTo?: number;
        countSuffix?: string;
        tone?: string;
      }>).slice(0, 2)
    : [];
  const headlineLen = (explainerScript.cover_headline || "").trim().length;
  const seriesOptions = matchedSeries
    ? explainerSeries
    : [
        ...explainerSeries,
        {
          id: "__legacy__",
          title: explainerScript.series_title,
          kind: "general" as const,
          accent: "#007aff",
          description: "",
          default_duration_sec: 180,
          default_speaker: "",
          builtin: false,
        },
      ];

  const handleAudition = async () => {
    if (auditioning) return;
    setAuditioning(true);
    try {
      if (explainerDirty) await saveExplainerScript(false);
      const picked = audSpeakers.length ? audSpeakers : [explainerScript.default_speaker];
      const job = await explainerApi<ExplainerJob>(
        `episodes/${encodeURIComponent(explainerScript.episode_id)}/audition`,
        {
          method: "POST",
          body: {
            speakers: picked,
            provider: explainerScript.tts_provider,
            speech_rate: explainerScript.speech_rate,
            tts_context: explainerScript.tts_context,
            with_bgm: true,
          },
        },
      );
      trackExplainerJob(job);
      notice(`开始合成 ${picked.length} 个音色试听对比`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "启动试听失败");
    } finally {
      setAuditioning(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Card 1: Visual-First Live Cover & Titles */}
      <Card className="space-y-4 p-4">
        <div className="text-[14.5px] font-bold text-[var(--ink)]">封面设计预览与标题</div>

        <div
          className={cn(
            "rounded-[14px] border p-4 shadow-sm transition-colors",
            isStudioVisual
              ? "border-white/10 bg-gradient-to-br from-[#121723] via-[#171d2c] to-[#231d19] text-[#f8fafc]"
              : "border-black/10 bg-gradient-to-br from-[#faf8f4] to-[#f1ece1] text-[#1c1b18]",
          )}
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  "rounded-full px-2.5 py-0.5",
                  isStudioVisual
                    ? "bg-[#f59e0b] text-[#111521]"
                    : "border border-black/10 bg-white/80",
                )}
              >
                {explainerScript.series_title} · EP{explainerScript.episode_number}
              </span>
              {badge && (
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5",
                    isStudioVisual
                      ? "border border-white/12 bg-white/8 text-white/80"
                      : "bg-[#007aff]/12 text-[#007aff]",
                  )}
                >
                  {badge}
                </span>
              )}
            </div>
            <span
              className={cn(
                "font-mono text-[10px]",
                isStudioVisual ? "text-white/45" : "text-black/45",
              )}
            >
              {isStudioVisual ? `STUDIO · ${explainerScript.studio_character || "momo"}` : "CLASSIC · 16:9"}
            </span>
          </div>

          <div className="my-4 text-[22px] font-extrabold leading-tight tracking-tight">
            {renderHighlightedHeadline(headline, explainerScript.cover_highlight, isStudioVisual)}
          </div>

          {isStudioVisual && hookStats.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-2">
              {hookStats.map((st, idx) => (
                <span
                  key={`${st.label}-${idx}`}
                  className="inline-flex items-baseline gap-1.5 rounded-[9px] border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px]"
                >
                  <span
                    className={cn(
                      "font-mono text-[13px] font-bold tabular-nums",
                      st.tone === "green" ? "text-[#34d399]" : "text-[#fbbf24]",
                    )}
                  >
                    {st.countTo ?? ""}
                    {st.countSuffix ?? ""}
                  </span>
                  <span className="text-white/65">{st.label || ""}</span>
                </span>
              ))}
            </div>
          )}

          <div
            className={cn(
              "flex items-center justify-between gap-2 text-[11px]",
              isStudioVisual ? "text-white/55" : "text-black/55",
            )}
          >
            <span className="truncate">{explainerScript.title}</span>
            <span className="shrink-0 font-mono tabular-nums">
              {explainerScript.width}×{explainerScript.height}
            </span>
          </div>
        </div>

        <Field
          label="完整剧集标题"
          hint={`B 站默认投稿标题：${biliTitlePreview}`}
        >
          <input
            value={explainerScript.title}
            onChange={(e) =>
              updateExplainerScript((prev) => ({ ...prev, title: e.target.value }), false)
            }
            className="apple-input w-full"
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="封面主标语"
            hint={
              headlineLen > 12
                ? `当前 ${headlineLen} 字（偏长，建议精简至 6–12 字防止手机端折行）`
                : `当前 ${headlineLen} 字（推荐 6–12 字单行展示）`
            }
          >
            <input
              value={explainerScript.cover_headline || ""}
              onChange={(e) =>
                updateExplainerScript(
                  (prev) => ({ ...prev, cover_headline: e.target.value }),
                  false,
                )
              }
              className="apple-input w-full"
            />
          </Field>
          <Field label="高亮关键词">
            <input
              value={explainerScript.cover_highlight || ""}
              onChange={(e) =>
                updateExplainerScript(
                  (prev) => ({ ...prev, cover_highlight: e.target.value }),
                  false,
                )
              }
              className="apple-input w-full"
            />
          </Field>
          <Field label="所属栏目">
            <div className="flex items-center gap-2">
              <select
                value={explainerScript.series_title}
                onChange={(e) =>
                  updateExplainerScript(
                    (prev) => ({ ...prev, series_title: e.target.value }),
                    false,
                  )
                }
                className="apple-input flex-1"
              >
                {seriesOptions.map((s) => (
                  <option key={s.id} value={s.title}>
                    {s.title}
                  </option>
                ))}
              </select>
              {matchedSeries && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => openExplainerSeriesModal(matchedSeries)}
                >
                  编辑栏目
                </Button>
              )}
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="封面角标">
              <input
                value={explainerScript.cover_badge || ""}
                onChange={(e) =>
                  updateExplainerScript(
                    (prev) => ({ ...prev, cover_badge: e.target.value }),
                    false,
                  )
                }
                className="apple-input w-full"
              />
            </Field>
            <Field label="期号">
              <input
                value={explainerScript.episode_number}
                onChange={(e) =>
                  updateExplainerScript(
                    (prev) => ({ ...prev, episode_number: e.target.value }),
                    false,
                  )
                }
                className="apple-input w-full font-mono"
              />
            </Field>
          </div>
        </div>
      </Card>

      {/* Card 1.5: Visual Packaging & Studio Settings */}
      <Card className="space-y-3.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[14.5px] font-bold text-[var(--ink)]">画面风格与演播室设置</div>
            <div className="mt-0.5 text-[11.5px] text-[var(--muted)]">
              全局控制本集视觉包装、角色形象、Q 版贴纸与转场渲染模式
            </div>
          </div>
          <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-text)]">
            {(explainerScript.visual_style || "studio") === "studio"
              ? "精装动漫演播室"
              : "经典暖白手记"}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {[
            {
              id: "studio" as const,
              title: "精装动漫演播室（默认）",
              desc: "虚拟主播口播 + 黑板 / 3D / 剪报多画布 + Q 版动态贴纸与平滑转场",
              previewCls: "from-amber-200 via-orange-100 to-emerald-900 text-stone-900",
            },
            {
              id: "classic" as const,
              title: "经典暖白手记",
              desc: "极简无人物网格纸风格，专注手绘图表并始终走单幕增量快缓存",
              previewCls: "from-stone-100 via-neutral-50 to-amber-50 text-stone-900",
            },
          ].map((opt) => {
            const active = (explainerScript.visual_style || "studio") === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() =>
                  updateExplainerScript((prev) => {
                    if (opt.id === "classic") {
                      return {
                        ...prev,
                        visual_style: "classic",
                        studio_mascot: false,
                        studio_transitions: false,
                      };
                    }
                    const nextChar = prev.studio_character || "momo";
                    const hasAnyTrans = prev.scenes.some(
                      (sc, i) => i > 0 && sc.transition && sc.transition !== "none",
                    );
                    const hasAnyMascot = prev.scenes.some((sc) => sc.mascot?.enabled);
                    const cycle: Array<"fade" | "slide" | "wipe"> = ["fade", "wipe", "slide"];
                    return {
                      ...prev,
                      visual_style: "studio",
                      studio_character: nextChar,
                      studio_mascot: true,
                      studio_transitions: true,
                      scenes: prev.scenes.map((sc, idx) => ({
                        ...sc,
                        transition:
                          !hasAnyTrans && idx > 0
                            ? sc.transition || cycle[idx % cycle.length]
                            : sc.transition,
                        mascot:
                          !hasAnyMascot && sc.component !== "TalkingHostScene"
                            ? sc.mascot || {
                                enabled: true,
                                position: "bottom_right",
                                defaultPose: "point",
                              }
                            : sc.mascot,
                      })),
                    };
                  }, false)
                }
                className={cn(
                  "rounded-[12px] border p-3 text-left transition",
                  active
                    ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
                    : "border-[var(--edge)] hover:bg-[var(--surface-hover)]",
                )}
              >
                <div
                  className={cn(
                    "mb-2 flex h-11 items-center justify-center rounded-[8px] bg-gradient-to-br text-[12px] font-bold shadow-inner",
                    opt.previewCls,
                  )}
                >
                  {opt.title}
                </div>
                <div className="text-[11.5px] leading-snug text-[var(--muted)]">{opt.desc}</div>
              </button>
            );
          })}
        </div>

        {(explainerScript.visual_style || "studio") === "studio" && (
          <Subcard className="space-y-3 p-3.5">
            <Field label="虚拟主播与贴纸角色包">
              <select
                value={explainerScript.studio_character || "momo"}
                onChange={(e) => {
                  const nextChar = e.target.value || "momo";
                  updateExplainerScript((prev) => ({
                    ...prev,
                    studio_character: nextChar,
                    scenes: prev.scenes.map((sc) =>
                      sc.component === "TalkingHostScene"
                        ? { ...sc, props: { ...(sc.props || {}), character: nextChar } }
                        : sc,
                    ),
                  }), false);
                }}
                className="apple-input w-full text-[12.5px]"
              >
                {studioCharacters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--edge)] bg-[var(--surface)] px-3 py-2">
                <div>
                  <div className="text-[12.5px] font-semibold text-[var(--ink)]">角落 Q 版贴纸</div>
                  <div className="text-[11px] text-[var(--muted)]">
                    一键开关全片角色情绪互动贴纸
                  </div>
                </div>
                <Switch
                  checked={explainerScript.studio_mascot !== false}
                  onChange={(v) =>
                    updateExplainerScript((prev) => {
                      const hasAny = prev.scenes.some((sc) => sc.mascot?.enabled);
                      return {
                        ...prev,
                        studio_mascot: v,
                        scenes:
                          v && !hasAny
                            ? prev.scenes.map((sc) =>
                                sc.component === "TalkingHostScene"
                                  ? sc
                                  : {
                                      ...sc,
                                      mascot: {
                                        enabled: true,
                                        position: "bottom_right",
                                        defaultPose: "point",
                                      },
                                    },
                              )
                            : prev.scenes,
                      };
                    }, false)
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--edge)] bg-[var(--surface)] px-3 py-2">
                <div>
                  <div className="text-[12.5px] font-semibold text-[var(--ink)]">平滑画面转场</div>
                  <div className="text-[11px] text-[var(--muted)]">
                    关闭后走单幕增量快缓存，改单句秒级重渲
                  </div>
                </div>
                <Switch
                  checked={explainerScript.studio_transitions !== false}
                  onChange={(v) =>
                    updateExplainerScript((prev) => {
                      const hasAny = prev.scenes.some(
                        (sc, i) => i > 0 && sc.transition && sc.transition !== "none",
                      );
                      const cycle: Array<"fade" | "slide" | "wipe"> = ["fade", "wipe", "slide"];
                      return {
                        ...prev,
                        studio_transitions: v,
                        scenes:
                          v && !hasAny
                            ? prev.scenes.map((sc, i) =>
                                i > 0 ? { ...sc, transition: cycle[i % cycle.length] } : sc,
                              )
                            : prev.scenes,
                      };
                    }, false)
                  }
                />
              </div>
            </div>
          </Subcard>
        )}
      </Card>

      {/* Card 2: Speaker Selection & BGM */}
      <Card className="space-y-3.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[14.5px] font-bold text-[var(--ink)]">配音音色与背景音</div>
          <span className="font-mono text-[11.5px] text-[var(--muted)] tabular-nums">
            语速 {formatSpeechMultiplier(explainerScript.speech_rate)} · BGM{" "}
            {explainerScript.bgm_enabled ? formatBgmPercent(explainerScript.bgm_gain) : "关"}
          </span>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          {speakers.map((sp) => {
            const active = explainerScript.default_speaker === sp.id;
            return (
              <button
                key={sp.id}
                type="button"
                onClick={() =>
                  updateExplainerScript(
                    (prev) => ({ ...prev, default_speaker: sp.id }),
                    false,
                  )
                }
                className={cn(
                  "rounded-[11px] border p-2.5 text-left transition",
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                    : "border-[var(--edge)] bg-[var(--surface-sub)] hover:bg-[var(--surface-hover)]",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold text-[var(--ink)]">{sp.name}</span>
                  {(sp.tag || sp.resource) && (
                    <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted)]">
                      {sp.tag || sp.resource}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--muted)]">{sp.note || sp.id}</div>
              </button>
            );
          })}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label={
              <span className="flex items-center justify-between">
                <span>播报语速倍率</span>
                <span className="font-mono text-[11.5px] font-semibold text-[var(--accent-text)] tabular-nums">
                  {formatSpeechMultiplier(explainerScript.speech_rate)}{" "}
                  <span className="font-normal text-[var(--muted)]">
                    ({explainerScript.speech_rate >= 0 ? `+${explainerScript.speech_rate}` : explainerScript.speech_rate})
                  </span>
                </span>
              </span>
            }
          >
            <input
              type="range"
              min={-50}
              max={100}
              step={5}
              value={explainerScript.speech_rate}
              onChange={(e) =>
                updateExplainerScript(
                  (prev) => ({ ...prev, speech_rate: Number(e.target.value) }),
                  false,
                )
              }
              className="mt-1 w-full accent-[var(--accent)]"
            />
          </Field>

          <Field
            label={
              <span className="flex items-center justify-between">
                <span>背景音乐 (BGM)</span>
                <span className="font-mono text-[11.5px] font-semibold text-[var(--muted)] tabular-nums">
                  {explainerScript.bgm_enabled
                    ? formatBgmPercent(explainerScript.bgm_gain)
                    : "已关闭"}
                </span>
              </span>
            }
          >
            <div className="flex items-center gap-2.5">
              <Switch
                checked={explainerScript.bgm_enabled}
                onChange={(v) =>
                  updateExplainerScript((prev) => ({ ...prev, bgm_enabled: v }), false)
                }
              />
              <input
                type="range"
                min={0}
                max={0.6}
                step={0.01}
                disabled={!explainerScript.bgm_enabled}
                value={explainerScript.bgm_gain}
                onChange={(e) =>
                  updateExplainerScript(
                    (prev) => ({ ...prev, bgm_gain: Number(e.target.value) }),
                    false,
                  )
                }
                className="w-full accent-[var(--accent)]"
              />
            </div>
          </Field>
        </div>
      </Card>

      {/* Collapsible 1: Multi-Speaker Audition */}
      <Card className="overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAudition((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-[var(--surface-hover)]"
        >
          <span className="inline-flex items-center gap-2 text-[13.5px] font-bold text-[var(--ink)]">
            <Volume2 className="h-4 w-4 text-[var(--accent-text)]" />
            <span>多音色试听对比{auditions.length ? ` (${auditions.length})` : ""}</span>
          </span>
          <ChevronDown
            className={cn("h-4 w-4 text-[var(--muted)] transition", showAudition && "rotate-180")}
          />
        </button>

        {showAudition && (
          <div className="space-y-3 border-t border-[var(--edge)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-3">
                {speakers.map((sp) => (
                  <label
                    key={sp.id}
                    className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-[var(--ink)]"
                  >
                    <input
                      type="checkbox"
                      checked={audSpeakers.includes(sp.id)}
                      onChange={() =>
                        setAudSpeakers((prev) =>
                          prev.includes(sp.id)
                            ? prev.filter((x) => x !== sp.id)
                            : [...prev, sp.id],
                        )
                      }
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                    <span>{sp.name}</span>
                  </label>
                ))}
              </div>
              <Button
                size="sm"
                variant="primary"
                pill
                disabled={auditioning}
                onClick={handleAudition}
              >
                <Volume2 className="h-3.5 w-3.5" />
                {auditioning ? "生成中…" : "生成前 3 句试听"}
              </Button>
            </div>

            {auditions.length > 0 && (
              <div className="space-y-2">
                {auditions.map((a) => (
                  <Subcard key={a.url} className="space-y-1 p-2.5">
                    <div className="text-[11.5px] font-semibold text-[var(--ink-2)]">
                      {a.filename} {a.is_bgm_mix ? "· 含 BGM" : "· 纯人声"}
                    </div>
                    <audio controls preload="none" src={a.url} className="h-8 w-full" />
                  </Subcard>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Collapsible 2: Advanced TTS Engine, Style Prompt & Pronunciation Dictionary */}
      <Card className="overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvancedVoice((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-[var(--surface-hover)]"
        >
          <span className="inline-flex items-center gap-2 text-[13.5px] font-bold text-[var(--ink)]">
            <SlidersHorizontal className="h-4 w-4 text-[var(--muted)]" />
            <span>高级配音参数与专词注音（可选）</span>
          </span>
          <ChevronDown
            className={cn(
              "h-4 w-4 text-[var(--muted)] transition",
              showAdvancedVoice && "rotate-180",
            )}
          />
        </button>

        {showAdvancedVoice && (
          <div className="space-y-4 border-t border-[var(--edge)] p-4">
            <Field label="配音后端 (tts_provider)">
              <select
                value={explainerScript.tts_provider}
                onChange={(e) => {
                  const nextProv = e.target.value as ExplainerTtsProvider;
                  const nextList = speakersForProvider(explainerMeta, nextProv);
                  updateExplainerScript((prev) => ({
                    ...prev,
                    tts_provider: nextProv,
                    default_speaker: nextList[0]?.id || prev.default_speaker,
                  }));
                }}
                className="apple-input w-full"
              >
                <option value="volc">火山引擎豆包语音 Seed-TTS V3 (volc)</option>
                <option value="edge">微软 Edge 在线神经语音 · 免 Key 词级对齐 (edge)</option>
                <option value="mlx">本机 Apple Silicon Qwen3-TTS 离线 (mlx)</option>
                <option value="openai">OpenAI / 兼容语音网关 (openai)</option>
                <option value="http">自定义本地 / 私有 HTTP 语音服务 (http)</option>
              </select>
            </Field>

            <Field label="豆包 2.0 语气风格指令 (tts_context)">
              <textarea
                rows={2}
                value={explainerScript.tts_context || ""}
                onChange={(e) =>
                  updateExplainerScript(
                    (prev) => ({ ...prev, tts_context: e.target.value }),
                    false,
                  )
                }
                className="apple-input w-full resize-y"
              />
            </Field>

            <div className="space-y-2 border-t border-[var(--edge)] pt-3">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-[var(--ink)]">
                  专词口播注音词典 (pronunciation_map)
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    updateExplainerScript((prev) => ({
                      ...prev,
                      pronunciation_map: {
                        ...prev.pronunciation_map,
                        [`term_${Object.keys(prev.pronunciation_map || {}).length + 1}`]:
                          "",
                      },
                    }));
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加词条
                </Button>
              </div>

              {glossaryEntries.map(([k, v], gIdx) => (
                <div key={`${k}-${gIdx}`} className="flex items-center gap-2">
                  <input
                    value={k}
                    placeholder="原词"
                    onChange={(e) => {
                      const nextKey = e.target.value;
                      updateExplainerScript((prev) => {
                        const entries = Object.entries(prev.pronunciation_map || {});
                        entries[gIdx] = [nextKey, entries[gIdx]?.[1] || ""];
                        return {
                          ...prev,
                          pronunciation_map: Object.fromEntries(entries),
                        };
                      });
                    }}
                    className="apple-input flex-1 text-[12.5px]"
                  />
                  <input
                    value={v}
                    placeholder="口播读音"
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      updateExplainerScript((prev) => ({
                        ...prev,
                        pronunciation_map: {
                          ...prev.pronunciation_map,
                          [k]: nextVal,
                        },
                      }));
                    }}
                    className="apple-input flex-1 text-[12.5px]"
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      updateExplainerScript((prev) => {
                        const copy = { ...prev.pronunciation_map };
                        delete copy[k];
                        return { ...prev, pronunciation_map: copy };
                      });
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-[var(--red)]" />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
