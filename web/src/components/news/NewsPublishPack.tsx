import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Sparkles, Upload } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { newsApi } from "../../lib/api";
import { cn, copyToClipboard, formatSeconds, spaced } from "../../lib/format";
import type {
  BilibiliPublishReceipt,
  PublishPack,
  TargetId,
  TargetProfile,
  YouTubePublishReceipt,
} from "../../lib/types";
import { Button, Card, SegmentedControl, StatusPill, Subcard } from "../ui/Primitives";

const BILI_MODE_LABELS: Record<string, string> = {
  only_self: "仅自己可见",
  scheduled: "定时发布",
  public: "立即公开",
};

export function NewsPublishPack() {
  const {
    currentChannel,
    activeChannel,
    targets,
    edition,
    selectedTarget,
    setSelectedTarget,
    tasks,
    hasUnsavedLang,
    setBiliNewsDrawerOpen,
    setYoutubeDrawerOpen,
    reloadEdition,
    notice,
  } = useStudio();

  const [descMode, setDescMode] = useState<"long" | "short">("long");
  const [descDraft, setDescDraft] = useState("");
  const [descDirty, setDescDirty] = useState(false);
  const [descSaving, setDescSaving] = useState(false);
  const [descSavedLabel, setDescSavedLabel] = useState("");
  const [styleHint, setStyleHint] = useState("");
  const [genInflight, setGenInflight] = useState(false);
  const [genError, setGenError] = useState("");

  const autoTriedRef = useRef<Set<string>>(new Set());
  const descSaveTimerRef = useRef<number | null>(null);
  const pendingDescSaveRef = useRef<{
    eid: string;
    ch: string;
    targetId: TargetId;
    lang: "zh" | "en";
    mode: "long" | "short";
    val: string;
  } | null>(null);

  const profile: TargetProfile | undefined = useMemo(
    () => targets.find((t) => t.id === selectedTarget) || targets[0],
    [selectedTarget, targets],
  );
  const delivery = profile ? edition?.deliveries?.[profile.id] : undefined;
  const film = delivery?.film || null;
  const pack = delivery?.publish || null;
  const compact = Boolean(profile?.story_limit);

  const isTargetBusy = useCallback(
    (p: TargetProfile) => {
      return tasks.some((t) => {
        if (t.state !== "queued" && t.state !== "running") return false;
        if (["publish_bilibili", "publish_youtube"].includes(t.kind)) return false;
        const id = t.edition || (t.result?.edition as string | undefined);
        const dayMatch = id ? id === edition?.id : t.day === edition?.date;
        return dayMatch && (t.target === p.id || t.targets?.includes(p.id));
      });
    },
    [edition?.date, edition?.id, tasks],
  );

  const flushDescSave = useCallback(
    async (showToast = false) => {
      if (descSaveTimerRef.current !== null) {
        window.clearTimeout(descSaveTimerRef.current);
        descSaveTimerRef.current = null;
      }
      const patch = pendingDescSaveRef.current;
      if (!patch) return;
      pendingDescSaveRef.current = null;
      setDescSaving(true);
      try {
        await newsApi<PublishPack>(`edition/${patch.eid}/titles`, patch.ch, {
          method: "PUT",
          body:
            patch.mode === "short"
              ? { description_short: patch.val, lang: patch.lang }
              : { description_long: patch.val, lang: patch.lang },
        });
        setDescDirty(false);
        setDescSavedLabel("已自动保存 ✓");
        await reloadEdition(patch.eid, true);
        if (showToast) notice("简介修改已保存");
      } catch (err) {
        setDescDirty(true);
        setDescSavedLabel("保存失败");
        notice(err instanceof Error ? err.message : "简介保存失败");
      } finally {
        setDescSaving(false);
      }
    },
    [notice, reloadEdition],
  );

  useEffect(() => {
    const raw =
      descMode === "short"
        ? pack?.description_short || pack?.summary || ""
        : pack?.description_long || pack?.summary || pack?.description_short || "";
    setDescDraft(raw);
    setDescDirty(false);
    setDescSavedLabel("");
  }, [
    descMode,
    edition?.id,
    pack?.description_long,
    pack?.description_short,
    pack?.summary,
    selectedTarget,
  ]);

  useEffect(() => {
    return () => {
      if (descSaveTimerRef.current !== null) {
        window.clearTimeout(descSaveTimerRef.current);
      }
    };
  }, []);

  const handleGeneratePack = useCallback(
    async ({ auto = false, refresh = false }: { auto?: boolean; refresh?: boolean } = {}) => {
      if (!edition || !profile || compact || !film || genInflight) return;
      const hadTitles = Boolean(pack?.titles?.length);
      const shouldRefresh = !auto && (refresh || hadTitles);
      setGenInflight(true);
      setGenError("");
      try {
        await newsApi<PublishPack>(`edition/${edition.id}/titles`, currentChannel, {
          method: "POST",
          body: {
            refresh: shouldRefresh,
            style_hint: auto ? "" : styleHint.trim(),
            lang: profile.lang,
          },
        });
        await reloadEdition(edition.id, true);
        notice(
          auto
            ? `已自动生成 ${profile.label} 发布标题与简介`
            : shouldRefresh
              ? "已重新生成发布标题和简介"
              : "已生成发布标题和简介",
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "标题与简介生成失败";
        setGenError(msg);
        if (!auto) notice(msg);
      } finally {
        setGenInflight(false);
      }
    },
    [
      compact,
      currentChannel,
      edition,
      film,
      genInflight,
      notice,
      pack?.titles?.length,
      profile,
      reloadEdition,
      styleHint,
    ],
  );

  useEffect(() => {
    if (!edition || !profile || compact || !film || genInflight) return;
    if (isTargetBusy(profile)) return;
    const hasTitles = Boolean(pack?.titles?.length);
    const needsAuto = !hasTitles || Boolean(film.current && delivery?.publish_stale);
    if (!needsAuto) return;
    const key = `${currentChannel}/${edition.id}/${profile.id}/${film.version}`;
    if (autoTriedRef.current.has(key)) return;
    autoTriedRef.current.add(key);
    void handleGeneratePack({ auto: true });
  }, [
    compact,
    currentChannel,
    delivery?.publish_stale,
    edition,
    film,
    genInflight,
    handleGeneratePack,
    isTargetBusy,
    pack?.titles?.length,
    profile,
  ]);

  if (!edition || !profile) return null;

  const activeTitle = pack?.selected || pack?.titles?.[0]?.title || "";
  const chapters = film?.chapters || [];
  const biliReceipt =
    profile.id === "bilibili" ? (delivery?.published as BilibiliPublishReceipt | null) : null;
  const ytReceipt =
    profile.id === "youtube" ? (delivery?.published as YouTubePublishReceipt | null) : null;

  const handleSelectTitle = async (candidateTitle: string) => {
    try {
      await newsApi<PublishPack>(`edition/${edition.id}/titles`, currentChannel, {
        method: "PUT",
        body: { selected: candidateTitle, lang: profile.lang },
      });
      await reloadEdition(edition.id, true);
      notice("已选用此标题");
    } catch (err) {
      notice(err instanceof Error ? err.message : "选用标题失败");
    }
  };

  const handleDescChange = (val: string) => {
    setDescDraft(val);
    if (!pack) return;
    pendingDescSaveRef.current = {
      eid: edition.id,
      ch: currentChannel,
      targetId: profile.id,
      lang: profile.lang,
      mode: descMode,
      val: val.trim(),
    };
    setDescDirty(true);
    setDescSavedLabel("待保存…");
    if (descSaveTimerRef.current !== null) window.clearTimeout(descSaveTimerRef.current);
    descSaveTimerRef.current = window.setTimeout(() => {
      void flushDescSave(false);
    }, 800);
  };

  return (
    <div className="space-y-4">
      {/* Platform target switch + direct publish summary */}
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {targets.map((t) => {
              const selected = profile.id === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={async () => {
                    await flushDescSave(false);
                    setStyleHint("");
                    setDescMode("long");
                    setGenError("");
                    setSelectedTarget(t.id);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-semibold transition",
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                      : "border-[var(--edge)] bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)]",
                  )}
                >
                  <span>{t.label}</span>
                  <span className="font-mono text-[10.5px] opacity-75">{t.aspect}</span>
                </button>
              );
            })}
          </div>

          {profile.id === "bilibili" && (
            <Button
              size="sm"
              variant="bili"
              pill
              disabled={!film || isTargetBusy(profile)}
              onClick={() => setBiliNewsDrawerOpen(true)}
            >
              <Upload className="h-3.5 w-3.5" />
              投稿 B 站
            </Button>
          )}
          {profile.id === "youtube" && (
            <Button
              size="sm"
              variant="primary"
              pill
              disabled={!film || !film.current || hasUnsavedLang("en") || isTargetBusy(profile)}
              onClick={() => setYoutubeDrawerOpen(true)}
            >
              <Upload className="h-3.5 w-3.5" />
              上传 YouTube
            </Button>
          )}
        </div>

        {biliReceipt && (
          <Subcard className="space-y-1 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone="ready">已投稿 B 站</StatusPill>
              {biliReceipt.url ? (
                <a
                  href={biliReceipt.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[12.5px] font-bold text-[var(--accent-text)] hover:underline"
                >
                  {biliReceipt.bvid || "查看稿件"}
                  <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                biliReceipt.bvid && (
                  <span className="font-mono text-[12px] font-semibold">{biliReceipt.bvid}</span>
                )
              )}
              {biliReceipt.publish_mode && (
                <StatusPill tone="neutral">
                  {BILI_MODE_LABELS[biliReceipt.publish_mode] || biliReceipt.publish_mode}
                </StatusPill>
              )}
            </div>
            <div className="text-[11.5px] text-[var(--muted)]">
              {[
                biliReceipt.published_at?.replace("T", " ").slice(0, 16),
                biliReceipt.season_added && biliReceipt.section_id
                  ? `已入合集 ${biliReceipt.section_id}`
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </Subcard>
        )}

        {ytReceipt && (
          <Subcard className="space-y-1 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone="ready">已上传为私密视频</StatusPill>
              {ytReceipt.url && (
                <a
                  href={ytReceipt.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-[var(--accent-text)] hover:underline"
                >
                  打开 YouTube Studio
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
            {ytReceipt.thumbnail_warning && (
              <p className="text-[11.5px] text-[var(--amber)]">{ytReceipt.thumbnail_warning}</p>
            )}
          </Subcard>
        )}

        {profile.id === "youtube" && !ytReceipt && delivery?.publish_error && (
          <p className="text-[12px] text-[var(--red)]">{delivery.publish_error}</p>
        )}

        {compact && (
          <div className="space-y-2.5">
            <div className="rounded-[10px] border border-[var(--edge)] bg-[var(--surface-sub)] p-3 text-[12.5px] leading-relaxed text-[var(--ink-2)]">
              <div className="font-semibold text-[var(--ink)]">
                {activeTitle || `${activeChannel.label} · ${edition.date}`}
              </div>
              <div className="mt-1 text-[var(--muted)]">
                {activeChannel.douyin_tags || "#科技资讯"}
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              pill
              onClick={async () => {
                const text = [
                  activeTitle || `${activeChannel.label} · ${edition.date}`,
                  activeChannel.douyin_tags || "#科技资讯",
                ]
                  .filter(Boolean)
                  .join("\n");
                await copyToClipboard(text);
                notice("已复制抖音发布标题与话题");
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              复制抖音标题与话题
            </Button>
          </div>
        )}
      </Card>

      {/* AI Publish Pack (for long-form Bilibili / YouTube) */}
      {!compact && (
        <Card className="space-y-3.5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[14.5px] font-bold text-[var(--ink)]">
                AI 标题与简介发布包
              </h3>
              <p className="text-[11.5px] text-[var(--muted)]">{profile.label} 发布素材</p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              pill
              disabled={!film || genInflight}
              onClick={() =>
                void handleGeneratePack({ auto: false, refresh: Boolean(pack?.titles?.length) })
              }
            >
              <Sparkles className="h-3.5 w-3.5" />
              {genInflight
                ? "构思中…"
                : pack?.titles?.length
                  ? "重新生成"
                  : genError
                    ? "重试生成"
                    : "生成标题包"}
            </Button>
          </div>

          <input
            type="text"
            value={styleHint}
            onChange={(e) => setStyleHint(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleGeneratePack({ auto: false, refresh: true });
              }
            }}
            placeholder={
              profile.lang === "en"
                ? "风格偏好，如：concise tech briefing"
                : "可选风格偏好，如：偏技术深度解读"
            }
            className="apple-input w-full"
          />

          {!pack?.titles?.length ? (
            <Subcard className="p-4 text-[12.5px] leading-relaxed text-[var(--muted)]">
              {genInflight
                ? "正在调用模型构思标题候选、详情简介与话题标签…"
                : genError
                  ? `生成失败：${genError}。请点击右上角「重试生成」。`
                  : "制作成片后将自动生成 5 组标题候选与长短双版简介，直接选用即可。"}
            </Subcard>
          ) : (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                {pack.titles.map((opt) => {
                  const isSelected = opt.title === activeTitle;
                  return (
                    <div
                      key={`${opt.style}-${opt.title}`}
                      className={cn(
                        "flex items-center gap-2 rounded-[11px] border p-2.5 transition",
                        isSelected
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-[var(--edge)] bg-[var(--surface-sub)] hover:bg-[var(--surface-hover)]",
                      )}
                    >
                      <span className="shrink-0 rounded-md bg-[var(--surface)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--muted)]">
                        {opt.style}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleSelectTitle(opt.title)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="text-[12.5px] font-semibold text-[var(--ink)]">
                          {opt.title}
                        </div>
                        {opt.reason && (
                          <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                            {opt.reason}
                          </div>
                        )}
                      </button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label="复制此标题"
                        onClick={async () => {
                          await copyToClipboard(opt.title);
                          notice("已复制标题");
                        }}
                      >
                        {isSelected ? (
                          <Check className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2 border-t border-[var(--edge)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SegmentedControl
                    value={descMode}
                    onChange={async (m) => {
                      await flushDescSave(false);
                      setDescMode(m);
                    }}
                    options={[
                      { value: "long", label: "详细长简介" },
                      { value: "short", label: "精简短简介" },
                    ]}
                  />
                  <div className="flex items-center gap-2 text-[11px] text-[var(--muted)]">
                    <span className={cn(descDirty ? "text-[var(--amber)]" : "text-[var(--green)]")}>
                      {descSaving ? "保存中…" : descSavedLabel}
                    </span>
                    <span className="font-mono tabular-nums">
                      {Array.from(descDraft).length} 字
                    </span>
                  </div>
                </div>

                <textarea
                  rows={5}
                  value={descDraft}
                  onChange={(e) => handleDescChange(e.target.value)}
                  onBlur={() => void flushDescSave(false)}
                  className="apple-input w-full resize-y text-[12.5px] leading-relaxed"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    pill
                    onClick={async () => {
                      const lines: string[] = [];
                      if (activeTitle) lines.push(activeTitle, "");
                      if (descDraft.trim()) lines.push(descDraft.trim(), "");
                      if (descMode === "long" && chapters.length) {
                        lines.push(profile.lang === "en" ? "Chapters:" : "【章节时间轴】");
                        chapters.forEach((c) => {
                          lines.push(
                            `${formatSeconds(c.start)} ${
                              profile.lang === "en" ? c.title : spaced(c.title)
                            }`,
                          );
                        });
                        lines.push("");
                      }
                      if (pack.tags?.length) {
                        lines.push(pack.tags.map((t) => `#${t}`).join(" "));
                      }
                      await copyToClipboard(lines.join("\n").trim());
                      notice("已复制完整发布文案");
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    复制全套发布文案
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    pill
                    onClick={async () => {
                      if (!descDraft.trim()) return;
                      await copyToClipboard(descDraft.trim());
                      notice(descMode === "short" ? "已复制精简简介" : "已复制详细简介");
                    }}
                  >
                    仅复制简介
                  </Button>
                </div>
              </div>

              {pack.tags?.length > 0 && (
                <div className="space-y-2 border-t border-[var(--edge)] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-semibold text-[var(--muted)]">
                      推荐标签（点击单个复制）
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await copyToClipboard(pack.tags.map((t) => `#${t}`).join(" "));
                        notice("已复制全部话题标签");
                      }}
                    >
                      复制全部
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {pack.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={async () => {
                          await copyToClipboard(`#${tag}`);
                          notice(`已复制 #${tag}`);
                        }}
                        className="rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-2)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
