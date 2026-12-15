import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Film,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi } from "../../lib/api";
import { cn, formatPadTwo } from "../../lib/format";
import { Button, Card, Subcard } from "../ui/Primitives";

const COMP_DOT: Record<string, string> = {
  ChatBugScene: "bg-[var(--accent)]",
  TitleRevealScene: "bg-[var(--amber)]",
  TokenSplitScene: "bg-[var(--green-dot)]",
  AlgoStepBoardScene: "bg-[var(--indigo)]",
  BarDistributionScene: "bg-[var(--accent)]",
  TakeawaySheetScene: "bg-[var(--green-dot)]",
  RepoHeroScene: "bg-[var(--amber)]",
  MediaShowcaseScene: "bg-[var(--accent)]",
  TerminalDemoScene: "bg-[var(--green-dot)]",
  CompareMatrixScene: "bg-[var(--indigo)]",
};

function cleanChapterLabel(chapter: string): string {
  return String(chapter || "")
    .replace(/^\s*0?\d+\s*[·.\-、:：]\s*/, "")
    .trim();
}

function AutoResizeTextarea({
  value,
  onChange,
  ariaLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  const syncHeight = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.max(36, el.scrollHeight)}px`;
  }, []);

  useLayoutEffect(() => {
    syncHeight();
  }, [value, syncHeight]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncHeight());
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncHeight]);

  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full resize-none overflow-hidden rounded-[9px] border border-transparent bg-transparent px-2.5 py-1.5 text-[14px] leading-[1.7] text-[var(--ink)] transition-colors hover:bg-[var(--surface-hover)] focus:border-[var(--edge-strong)] focus:bg-[var(--surface-sub)]/70 focus:outline-none"
    />
  );
}

export function ExplainerOutline({
  onPreviewScene,
  onOpenMediaPicker,
  onOpenAdvancedScene,
  onJumpVideoTime,
}: {
  onPreviewScene: (sceneId: string) => void;
  onOpenMediaPicker: (sceneId: string) => void;
  onOpenAdvancedScene: (sceneId: string) => void;
  onJumpVideoTime: (seconds: number) => void;
}) {
  const {
    explainerDetail,
    explainerScript,
    explainerCheck,
    explainerDirty,
    updateExplainerScript,
    saveExplainerScript,
    selectExplainerEpisode,
    triggerExplainerPrompt,
    setLightbox,
    notice,
  } = useStudio();

  const [castingBusySceneId, setCastingBusySceneId] = useState<string | null>(null);

  if (!explainerScript) return null;
  const timeline = explainerDetail?.timeline;
  const fps = Number(timeline?.fps || explainerScript.fps || 30);

  const handleCycleCandidate = async (sceneId: string, candidateIndex: number) => {
    if (castingBusySceneId) return;
    setCastingBusySceneId(sceneId);
    try {
      if (explainerDirty) {
        await saveExplainerScript(false);
      }
      await explainerApi(
        `episodes/${encodeURIComponent(explainerScript.episode_id)}/media/apply-candidate`,
        {
          method: "POST",
          body: { scene_id: sceneId, candidate_index: candidateIndex },
        },
      );
      await selectExplainerEpisode(explainerScript.episode_id);
      notice(`已切换第 ${candidateIndex + 1} 号候选素材`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "切换候选素材失败");
    } finally {
      setCastingBusySceneId(null);
    }
  };

  const handleRecastScene = async (sceneId: string) => {
    if (castingBusySceneId) return;
    setCastingBusySceneId(sceneId);
    try {
      if (explainerDirty) {
        await saveExplainerScript(false);
      }
      const res = await explainerApi<{
        matched?: boolean;
        reason?: string;
        media_casting?: Record<string, { reason?: string }>;
      }>(
        `episodes/${encodeURIComponent(explainerScript.episode_id)}/scenes/${encodeURIComponent(sceneId)}/recast-media`,
        { method: "POST", body: {} },
      );
      await selectExplainerEpisode(explainerScript.episode_id);
      notice(
        res?.reason ||
          res?.media_casting?.[sceneId]?.reason ||
          (res?.matched ? "已完成该幕素材重搜与视觉选片" : "未找到更契合的外部素材，已保持原样"),
      );
    } catch (err) {
      notice(err instanceof Error ? err.message : "AI 重搜素材失败");
    } finally {
      setCastingBusySceneId(null);
    }
  };

  const toMediaUrl = (studioRel: string): string => {
    const fname = String(studioRel || "").split("/").filter(Boolean).pop() || "";
    return fname
      ? `/media/explainer/${encodeURIComponent(explainerScript.episode_id)}/media/${encodeURIComponent(fname)}`
      : "";
  };
  const tlMap = new Map((timeline?.scenes || []).map((s) => [s.id, s]));
  const pronMap = new Map(
    (explainerCheck?.pronunciation_preview || []).map((p) => [
      `${p.scene_id}/${p.line_id}`,
      p,
    ]),
  );

  const hasIssues = Boolean(
    explainerCheck && (!explainerCheck.ok || explainerCheck.warnings.length > 0),
  );

  return (
    <div className="min-w-0 space-y-3">
      {/* Conditional Warning/Error Banner Only */}
      {hasIssues && explainerCheck && (
        <Subcard
          className={cn(
            "px-4 py-2.5 text-[12.5px]",
            !explainerCheck.ok
              ? "border-[var(--red)]/35 bg-[var(--red-soft)] text-[var(--red)]"
              : "border-[var(--amber)]/35 bg-[var(--amber-soft)] text-[var(--ink)]",
          )}
        >
          {!explainerCheck.ok ? (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 font-bold">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>发现 {explainerCheck.errors.length} 处对齐或结构问题</span>
              </div>
              <ul className="list-disc pl-5 text-[12px]">
                {explainerCheck.errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="font-semibold text-[var(--amber)]">
                提示 · {explainerCheck.warnings.length} 条优化建议
              </div>
              <ul className="list-disc pl-5 text-[12px] text-[var(--ink-2)]">
                {explainerCheck.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </Subcard>
      )}

      {/* Single Serene De-Boxed Script Document Surface */}
      <Card className="divide-y divide-[var(--edge)] px-5 py-2">
        {explainerScript.scenes.map((sc, sIdx) => {
          const dotCls = COMP_DOT[sc.component] || "bg-[var(--accent)]";
          const tls = tlMap.get(sc.id);
          const durSec = tls ? `${(tls.duration_frames / fps).toFixed(1)}s` : "";
          const seekSec = tls ? tls.start_frame / fps : null;
          const chapterClean = cleanChapterLabel(sc.chapter);
          const casting = explainerDetail?.media_casting?.[sc.id];
          const candidates = casting?.candidates || [];
          const selectedIdx =
            typeof casting?.selected_index === "number" && casting.selected_index >= 0
              ? casting.selected_index
              : 0;
          const sceneBusy = castingBusySceneId === sc.id;

          return (
            <section
              key={sc.id}
              id={`exp-outline-scene-${sc.id}`}
              className="group py-4 first:pt-3 last:pb-3"
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className={cn("h-2 w-2 shrink-0 rounded-full", dotCls)} />
                  <span className="font-mono text-[11.5px] font-semibold text-[var(--muted)] tabular-nums">
                    {formatPadTwo(sIdx + 1)}
                  </span>
                  <h3 className="truncate text-[14.5px] font-bold text-[var(--ink)]">
                    {sc.title || chapterClean || sc.id}
                  </h3>
                  {chapterClean && chapterClean !== sc.title && (
                    <span className="truncate text-[12px] text-[var(--muted)]">
                      {chapterClean}
                    </span>
                  )}
                  {durSec && (
                    <button
                      type="button"
                      onClick={() => {
                        if (seekSec !== null) onJumpVideoTime(seekSec);
                      }}
                      title="跳转到此幕视频位置"
                      className="rounded-full bg-[var(--surface-sub)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--muted)] tabular-nums hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)]"
                    >
                      {durSec}
                    </button>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      triggerExplainerPrompt({
                        mode: "revise",
                        text: `针对第 ${formatPadTwo(sIdx + 1)} 幕「${sc.title || chapterClean}」：`,
                      })
                    }
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                    AI 改这幕
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onOpenMediaPicker(sc.id)}
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                    {sc.props?.videoFile || sc.props?.imageFile ? "换素材" : "配素材"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onPreviewScene(sc.id)}
                  >
                    <Zap className="h-3.5 w-3.5 text-[var(--amber)]" />
                    预览
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="调整此分镜底层参数（开发者）"
                    aria-label="调整底层参数"
                    onClick={() => onOpenAdvancedScene(sc.id)}
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              {(typeof sc.props?.videoFile === "string" && sc.props.videoFile) ||
              (typeof sc.props?.imageFile === "string" && sc.props.imageFile) ? (
                (() => {
                  const videoRel =
                    typeof sc.props?.videoFile === "string" ? sc.props.videoFile : "";
                  const imageRel =
                    typeof sc.props?.imageFile === "string" ? sc.props.imageFile : "";
                  const activeRel = videoRel || imageRel;
                  const isVid = Boolean(videoRel);
                  const previewUrl = toMediaUrl(activeRel);
                  const fname = activeRel.split("/").filter(Boolean).pop() || activeRel;
                  const currentLayout = sc.props?.layout === "full" ? "full" : "split";

                  return (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--edge)] bg-[var(--surface-sub)]/70 px-2.5 py-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {isVid ? (
                          <div className="flex h-10 w-16 shrink-0 items-center justify-center rounded-[6px] bg-[var(--amber-soft)] text-[var(--amber)]">
                            <Film className="h-4 w-4" />
                          </div>
                        ) : previewUrl ? (
                          <button
                            type="button"
                            onClick={() => setLightbox({ url: previewUrl, title: fname })}
                            className="h-10 w-16 shrink-0 cursor-zoom-in overflow-hidden rounded-[6px] border border-[var(--edge)] bg-[var(--surface)]"
                            title="点击放大预览"
                          >
                            <img
                              src={previewUrl}
                              alt={fname}
                              className="h-full w-full object-cover"
                            />
                          </button>
                        ) : null}

                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink)]">
                            <span>{isVid ? "已绑定视频素材" : "已绑定图片素材"}</span>
                            <span className="truncate font-mono text-[11px] font-normal text-[var(--muted)]">
                              {fname}
                            </span>
                          </div>
                          {typeof sc.props?.sourceLabel === "string" && sc.props.sourceLabel ? (
                            <div className="truncate text-[11px] text-[var(--muted)]">
                              {sc.props.sourceLabel}
                            </div>
                          ) : null}
                          {casting?.reason ? (
                            <div
                              className="mt-0.5 flex items-center gap-1 text-[11px] text-[var(--accent-text)]"
                              title={casting.reason}
                            >
                              <Sparkles className="h-3 w-3 shrink-0" />
                              <span className="truncate">{casting.reason}</span>
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {isVid && (
                          <div className="flex items-center gap-1 rounded-[8px] border border-[var(--edge)] bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
                            <span>裁剪</span>
                            <input
                              type="number"
                              min={0}
                              step={0.5}
                              aria-label="视频裁剪开始秒"
                              value={
                                typeof sc.props?.trimStartSec === "number"
                                  ? sc.props.trimStartSec
                                  : 0
                              }
                              onChange={(e) => {
                                const val = Math.max(0, Number(e.target.value) || 0);
                                updateExplainerScript((prev) => ({
                                  ...prev,
                                  scenes: prev.scenes.map((item) =>
                                    item.id === sc.id
                                      ? {
                                          ...item,
                                          props: {
                                            ...(item.props || {}),
                                            trimStartSec: val,
                                          },
                                        }
                                      : item,
                                  ),
                                }));
                              }}
                              className="w-11 bg-transparent text-center font-mono text-[var(--ink)] outline-none"
                            />
                            <span>~</span>
                            <input
                              type="number"
                              min={0}
                              step={0.5}
                              aria-label="视频裁剪结束秒"
                              placeholder="末尾"
                              value={
                                typeof sc.props?.trimEndSec === "number" &&
                                sc.props.trimEndSec > 0
                                  ? sc.props.trimEndSec
                                  : ""
                              }
                              onChange={(e) => {
                                const raw = e.target.value.trim();
                                const val = raw === "" ? 0 : Math.max(0, Number(raw) || 0);
                                updateExplainerScript((prev) => ({
                                  ...prev,
                                  scenes: prev.scenes.map((item) =>
                                    item.id === sc.id
                                      ? {
                                          ...item,
                                          props: {
                                            ...(item.props || {}),
                                            trimEndSec: val,
                                          },
                                        }
                                      : item,
                                  ),
                                }));
                              }}
                              className="w-12 bg-transparent text-center font-mono text-[var(--ink)] outline-none"
                            />
                            <span>s</span>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            updateExplainerScript((prev) => ({
                              ...prev,
                              scenes: prev.scenes.map((item) =>
                                item.id === sc.id
                                  ? {
                                      ...item,
                                      props: {
                                        ...(item.props || {}),
                                        layout: currentLayout === "full" ? "split" : "full",
                                      },
                                    }
                                  : item,
                              ),
                            }))
                          }
                          className="rounded-[8px] border border-[var(--edge)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                        >
                          {currentLayout === "full" ? "版式：全屏画布" : "版式：左图右注"}
                        </button>
                        {candidates.length > 1 && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={sceneBusy}
                            title="切换到 AI 筛选的下一个备选素材"
                            onClick={() =>
                              void handleCycleCandidate(
                                sc.id,
                                (selectedIdx + 1) % candidates.length,
                              )
                            }
                          >
                            {sceneBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            换备选 ({Math.min(selectedIdx + 1, candidates.length)}/{candidates.length})
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={sceneBusy}
                          title="让 AI 根据当前台词重新搜索并选片"
                          onClick={() => void handleRecastScene(sc.id)}
                        >
                          {sceneBusy && candidates.length <= 1 ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Search className="h-3 w-3" />
                          )}
                          AI 重搜
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => onOpenMediaPicker(sc.id)}
                        >
                          换素材
                        </Button>
                        <button
                          type="button"
                          title="移除绑定素材"
                          aria-label="移除绑定素材"
                          onClick={() =>
                            updateExplainerScript((prev) => ({
                              ...prev,
                              scenes: prev.scenes.map((item) => {
                                if (item.id !== sc.id) return item;
                                const nextProps = { ...(item.props || {}) };
                                delete nextProps.imageFile;
                                delete nextProps.videoFile;
                                return { ...item, props: nextProps };
                              }),
                            }))
                          }
                          className="inline-flex h-7 w-7 items-center justify-center rounded-[8px] text-[var(--muted)] hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })()
              ) : casting || sc.component === "MediaShowcaseScene" ? (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-dashed border-[var(--edge-strong)] bg-[var(--surface-sub)]/50 px-3 py-2 text-[11.5px]">
                  <div className="flex min-w-0 items-center gap-1.5 text-[var(--muted)]">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                    <span className="truncate">
                      {casting?.reason || "尚未绑定画面素材，可让 AI 重搜或手动从素材库挑选"}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {candidates.length > 0 && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={sceneBusy}
                        onClick={() => void handleCycleCandidate(sc.id, 0)}
                      >
                        <RefreshCw className="h-3 w-3" />
                        选用候选 (1/{candidates.length})
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={sceneBusy}
                      onClick={() => void handleRecastScene(sc.id)}
                    >
                      {sceneBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Search className="h-3 w-3" />
                      )}
                      AI 重搜
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onOpenMediaPicker(sc.id)}
                    >
                      手动选图
                    </Button>
                  </div>
                </div>
              ) : null}

              <div className="space-y-1 pl-3">
                {sc.lines.map((line, lIdx) => {
                  const pron = pronMap.get(`${sc.id}/${line.id}`);
                  return (
                    <div key={line.id}>
                      <AutoResizeTextarea
                        ariaLabel={`第 ${sIdx + 1} 幕台词`}
                        value={line.text}
                        onChange={(nextVal) => {
                          updateExplainerScript((prev) => {
                            const nextScenes = [...prev.scenes];
                            const targetScene = { ...nextScenes[sIdx] };
                            const nextLines = [...targetScene.lines];
                            nextLines[lIdx] = { ...nextLines[lIdx], text: nextVal };
                            targetScene.lines = nextLines;
                            nextScenes[sIdx] = targetScene;
                            return { ...prev, scenes: nextScenes };
                          });
                        }}
                      />
                      {pron && pron.source !== "same" && (
                        <div className="px-2.5 pb-1 text-[11.5px] text-[var(--muted)]">
                          注音：{pron.resolved_spoken}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </Card>
    </div>
  );
}
