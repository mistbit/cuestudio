import { useEffect, useRef, useState } from "react";
import {
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi } from "../../lib/api";
import { formatExplainerJobBadge } from "../../lib/explainer";
import { formatPadTwo } from "../../lib/format";
import type { ExplainerJob, ExplainerMediaAsset, ExplainerSubtab } from "../../lib/types";
import { Button, Card, SegmentedControl, SlideDrawer } from "../ui/Primitives";
import { ExplainerAdvancedDrawer } from "./ExplainerAdvancedDrawer";
import { ExplainerDirector } from "./ExplainerDirector";
import { ExplainerMediaLibrary } from "./ExplainerMediaLibrary";
import { ExplainerOutline } from "./ExplainerOutline";
import { ExplainerPendingWorkspace } from "./ExplainerPendingWorkspace";
import { ExplainerStage } from "./ExplainerStage";
import { ExplainerVoiceCover } from "./ExplainerVoiceCover";

export function ExplainerView() {
  const {
    explainerMeta,
    explainerSeries,
    activeExplainerSeries,
    explainerSeriesItems,
    explainerSidebarItems,
    explainerCurrentId,
    explainerDetail,
    explainerScript,
    explainerDirty,
    explainerSubtab,
    setExplainerSubtab,
    setExplainerAdvancedOpen,
    setExplainerCreateOpen,
    setExplainerBiliOpen,
    updateExplainerScript,
    switchExplainerSeries,
    selectExplainerEpisode,
    deleteExplainerEpisode,
    saveExplainerScript,
    runExplainerCheck,
    trackExplainerJob,
    registerDirtyHandler,
    notice,
  } = useStudio();

  const [expandedScenes, setExpandedScenes] = useState<Set<string>>(new Set());
  const [moreOpen, setMoreOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [autoCasting, setAutoCasting] = useState(false);
  const [mediaPickerSceneId, setMediaPickerSceneId] = useState<string | null>(null);
  const [mediaCountOverride, setMediaCountOverride] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMediaPickerSceneId(null);
    setMediaCountOverride(null);
  }, [explainerCurrentId]);

  useEffect(() => {
    if (explainerScript?.scenes?.length && expandedScenes.size === 0) {
      setExpandedScenes(new Set([explainerScript.scenes[0].id]));
    }
  }, [explainerScript?.episode_id]);

  useEffect(() => {
    registerDirtyHandler({
      isDirty: () => explainerDirty,
      title: "放弃未保存的科普脚本？",
      description: "当前科普剧集脚本存在尚未保存的修改，切换离开后这些改动将会丢失。",
    });
    return () => registerDirtyHandler(null);
  }, [explainerDirty, registerDirtyHandler]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (explainerDirty && !saving) {
          setSaving(true);
          void saveExplainerScript(true).finally(() => setSaving(false));
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [explainerDirty, saveExplainerScript, saving]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [moreOpen]);

  const speakerDisplayName = (speakerId: string) => {
    const all = [
      ...(explainerMeta?.volc_speakers || []),
      ...(explainerMeta?.mlx_speakers || []),
    ];
    return all.find((s) => s.id === speakerId)?.name || speakerId;
  };

  const triggerBuild = async ({
    scenes = null,
    force = false,
    skipRender = false,
  }: {
    scenes?: string[] | null;
    force?: boolean;
    skipRender?: boolean;
  } = {}) => {
    if (!explainerCurrentId || !explainerScript) return;
    try {
      if (explainerDirty) await saveExplainerScript(false);
      const job = await explainerApi<ExplainerJob>(
        `episodes/${encodeURIComponent(explainerCurrentId)}/build`,
        {
          method: "POST",
          body: {
            scenes,
            force,
            skip_render: skipRender,
            verify_frames: true,
          },
        },
      );
      const alreadyRendered = Boolean(explainerDetail?.episode?.assets?.video_url);
      trackExplainerJob(job);
      notice(
        scenes?.length
          ? `开始快速渲染分镜：${scenes.join(", ")}`
          : skipRender
            ? "开始合成配音与时间轴"
            : force
              ? "开始强制全量重新渲染"
              : alreadyRendered
                ? "开始增量渲染成片"
                : "开始配音并渲染成片",
      );
    } catch (err) {
      notice(err instanceof Error ? err.message : "启动渲染任务失败");
    }
  };

  const handleAutoCastEpisode = async () => {
    if (!explainerCurrentId || !explainerScript || autoCasting) return;
    setAutoCasting(true);
    try {
      if (explainerDirty) await saveExplainerScript(false);
      const res = await explainerApi<{ matched_count?: number }>(
        `episodes/${encodeURIComponent(explainerCurrentId)}/media/auto-cast`,
        { method: "POST", body: { max_scenes: 2 } },
      );
      await selectExplainerEpisode(explainerCurrentId);
      setMediaCountOverride(null);
      const count = Number(res?.matched_count || 0);
      notice(
        count > 0
          ? `已为 ${count} 幕自动配入真实素材（可在分镜条切换备选或重搜）`
          : "未找到高契合度外部素材，可在素材库手动搜索或截图",
      );
    } catch (err) {
      notice(err instanceof Error ? err.message : "AI 自动配素材失败");
    } finally {
      setAutoCasting(false);
    }
  };

  const summary = explainerDetail?.episode;
  const mediaCount =
    mediaCountOverride ?? summary?.assets?.media_count ?? 0;

  const pickerSceneIndex = mediaPickerSceneId && explainerScript
    ? explainerScript.scenes.findIndex((s) => s.id === mediaPickerSceneId)
    : -1;
  const pickerScene =
    pickerSceneIndex >= 0 && explainerScript
      ? explainerScript.scenes[pickerSceneIndex]
      : null;

  const applyAssetToScene = (sceneId: string, asset: ExplainerMediaAsset) => {
    if (!explainerScript) return;
    const isVideo = asset.kind === "video";
    updateExplainerScript((prev) => ({
      ...prev,
      scenes: prev.scenes.map((sc) => {
        if (sc.id !== sceneId) return sc;
        const nextProps: Record<string, unknown> = { ...(sc.props || {}) };
        if (isVideo) {
          nextProps.videoFile = asset.studio_rel;
          nextProps.imageFile = "";
          if (asset.duration_sec > 0) {
            nextProps.videoDurationSec = asset.duration_sec;
          }
          if (!nextProps.layout || nextProps.layout === "split") {
            nextProps.layout = "full";
          }
        } else {
          nextProps.imageFile = asset.studio_rel;
          nextProps.videoFile = "";
          if (!nextProps.layout) {
            nextProps.layout = "split";
          }
        }
        if (asset.source_url) {
          nextProps.browserUrl = asset.source_url;
        } else if (!nextProps.browserUrl) {
          nextProps.browserUrl = "local://studio-media";
        }
        if (asset.attribution || asset.license) {
          nextProps.sourceLabel = asset.attribution || asset.license;
        }
        if (asset.title && (!nextProps.caption || String(nextProps.caption).includes("总览"))) {
          nextProps.caption = asset.title;
        }
        if (!nextProps.badge) {
          nextProps.badge = isVideo ? "MOTION CAPTURE · 实景动态" : "VISUAL EVIDENCE · 实拍画面";
        }
        if (!nextProps.calloutTitle) {
          nextProps.calloutTitle = sc.title || "核心画面拆解";
        }
        if (!nextProps.calloutBody) {
          nextProps.calloutBody = asset.title || "结合真实网页与外部素材直观展示工程细节。";
        }
        if (!Array.isArray(nextProps.fallbackBullets) || nextProps.fallbackBullets.length === 0) {
          nextProps.fallbackBullets = [sc.title || "关键特征直观呈现", "音画节奏同步对照解释"];
        }
        return {
          ...sc,
          component: "MediaShowcaseScene",
          props: nextProps,
        };
      }),
    }));
    setMediaPickerSceneId(null);
    notice(`已将「${asset.title || asset.filename}」绑定到分镜（点击右上角「保存」或直接渲染生效）`);
  };
  const assets = summary?.assets;
  const latestBili = assets?.latest_bilibili || null;
  const hasVideo = Boolean(assets?.video_url);
  const durStr = summary?.duration_sec != null ? `${summary.duration_sec}s` : "未对齐";
  const currentPendingItem = !explainerScript
    ? explainerSidebarItems.find(
        (item) => item.episode_id === explainerCurrentId && item.is_pending,
      ) || null
    : null;

  return (
    <div className="space-y-4 pb-24">
      {explainerScript ? (
        <>
          {/* Clean Single-Row Episode Header */}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
              <div className="grid w-full grid-cols-2 gap-2 lg:hidden">
                <select
                  value={activeExplainerSeries.id}
                  onChange={(e) => void switchExplainerSeries(e.target.value)}
                  aria-label="选择科普栏目"
                  className="apple-input h-9 w-full truncate py-1.5 text-[12.5px] font-semibold"
                >
                  {explainerSeries.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
                <select
                  value={explainerCurrentId}
                  onChange={(e) => void selectExplainerEpisode(e.target.value)}
                  aria-label="选择科普剧集"
                  className="apple-input h-9 w-full truncate py-1.5 text-[12.5px] font-semibold"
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
              </div>

              <div className="hidden min-w-0 max-w-full items-center gap-2 lg:flex">
                <span className="shrink-0 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--accent-text)]">
                  EP{explainerScript.episode_number}
                </span>
                <h2 className="min-w-0 truncate text-[17px] font-bold tracking-[-0.018em] text-[var(--ink)]">
                  {explainerScript.title}
                </h2>
              </div>
              <span className="shrink-0 text-[12px] text-[var(--muted)] tabular-nums">
                {durStr} · {speakerDisplayName(explainerScript.default_speaker)}
              </span>
              {explainerScript.source_repo?.url && (
                <a
                  href={explainerScript.source_repo.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink-2)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                >
                  <span>{explainerScript.source_repo.full_name}</span>
                  <span>
                    · ★{" "}
                    {explainerScript.source_repo.stars >= 1000
                      ? `${(explainerScript.source_repo.stars / 1000).toFixed(1).replace(/\.0$/, "")}k`
                      : explainerScript.source_repo.stars}
                  </span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
              {latestBili?.url && (
                <a
                  href={latestBili.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 font-mono text-[11.5px] font-semibold text-[var(--accent-text)] hover:underline"
                >
                  {latestBili.bvid || "已投稿"}
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {explainerDirty && (
                <Button
                  size="sm"
                  variant={hasVideo ? "primary" : "secondary"}
                  pill
                  disabled={saving}
                  onClick={() => {
                    setSaving(true);
                    void saveExplainerScript(true).finally(() => setSaving(false));
                  }}
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? "保存中…" : "保存修改"}
                </Button>
              )}

              <Button
                size="sm"
                variant={hasVideo ? "secondary" : "primary"}
                pill
                onClick={() => void triggerBuild()}
              >
                <Play className="h-3.5 w-3.5" />
                {hasVideo ? "增量渲染" : "生成成片"}
              </Button>

              <Button
                size="sm"
                variant="bili"
                pill
                disabled={!hasVideo}
                onClick={() => setExplainerBiliOpen(true)}
              >
                <Upload className="h-3.5 w-3.5" />
                投稿 B 站
              </Button>

              <div className="relative" ref={moreRef}>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setMoreOpen((v) => !v)}
                  aria-expanded={moreOpen}
                  aria-label="更多剧集操作"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
                {moreOpen && (
                  <div className="apple-card apple-fade absolute right-0 z-30 mt-1.5 w-56 overflow-hidden py-1 shadow-lg">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        setExplainerAdvancedOpen(true);
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                    >
                      <Sliders className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                      高级分镜与 JSON 精修
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        setExplainerCreateOpen(true);
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                    >
                      <Plus className="h-3.5 w-3.5 text-[var(--muted)]" />
                      新建空白剧集
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        void runExplainerCheck(true);
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                    >
                      <ShieldCheck className="h-3.5 w-3.5 text-[var(--muted)]" />
                      静态预检脚本
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        void triggerBuild({ skipRender: true });
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                    >
                      <Volume2 className="h-3.5 w-3.5 text-[var(--muted)]" />
                      仅合成配音与时间轴
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        void triggerBuild({ force: true });
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--surface-hover)]"
                    >
                      <RefreshCw className="h-3.5 w-3.5 text-[var(--muted)]" />
                      强制全量重渲
                    </button>
                    <div className="my-1 border-t border-[var(--edge)]" />
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        void deleteExplainerEpisode(explainerScript.episode_id, {
                          title: explainerScript.title,
                          episodeNumber: explainerScript.episode_number,
                        });
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--red)] hover:bg-[var(--red-soft)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      删除本集
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Balanced Hero-Stage 2-Column Workspace */}
          <div className="grid grid-cols-1 gap-6 pb-8 lg:grid-cols-[minmax(0,1fr)_minmax(360px,44%)] xl:grid-cols-[minmax(0,1fr)_minmax(440px,48%)] lg:items-start">
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl<ExplainerSubtab>
                  value={explainerSubtab}
                  onChange={setExplainerSubtab}
                  ariaLabel="科普剧本工作区切换"
                  options={[
                    { value: "outline", label: "剧本" },
                    {
                      value: "media",
                      label: mediaCount > 0 ? `素材库 (${mediaCount})` : "素材库",
                    },
                    { value: "voice", label: "音色与封面" },
                  ]}
                />

                <Button
                  size="sm"
                  variant="secondary"
                  pill
                  disabled={autoCasting}
                  onClick={() => void handleAutoCastEpisode()}
                  title="AI 自动识别适合配真实论文或实景图的分镜，并智能选片配入"
                >
                  {autoCasting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-text)]" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                  )}
                  {autoCasting ? "AI 匹配中…" : "AI 一键配素材"}
                </Button>
              </div>

              {explainerSubtab === "outline" ? (
                <ExplainerOutline
                  onPreviewScene={(sid) => void triggerBuild({ scenes: [sid] })}
                  onOpenMediaPicker={(sid) => setMediaPickerSceneId(sid)}
                  onOpenAdvancedScene={(sid) => {
                    setExpandedScenes(new Set([sid]));
                    setExplainerAdvancedOpen(true);
                  }}
                  onJumpVideoTime={(sec) => {
                    if (videoRef.current) {
                      videoRef.current.currentTime = sec;
                      void videoRef.current.play().catch(() => {});
                    }
                  }}
                />
              ) : explainerSubtab === "media" ? (
                <ExplainerMediaLibrary
                  episodeId={explainerScript.episode_id}
                  scenes={explainerScript.scenes}
                  onApplyAsset={applyAssetToScene}
                  onAssetsChanged={setMediaCountOverride}
                />
              ) : (
                <ExplainerVoiceCover />
              )}
            </div>

            <ExplainerStage
              videoRef={videoRef}
              onBuild={() => void triggerBuild()}
              onOpenMedia={() => setExplainerSubtab("media")}
            />
          </div>

          {/* Floating Centered Bottom AI Command Bar */}
          <ExplainerDirector />

          <ExplainerAdvancedDrawer
            expandedScenes={expandedScenes}
            setExpandedScenes={setExpandedScenes}
          />

          <SlideDrawer
            open={Boolean(mediaPickerSceneId)}
            onClose={() => setMediaPickerSceneId(null)}
            title={
              <span className="flex items-center gap-2">
                <ImageIcon className="h-4 w-4 text-[var(--accent-text)]" />
                <span>为分镜配置真实素材 / 网页录屏</span>
              </span>
            }
            subtitle={
              pickerScene
                ? `第 ${formatPadTwo(pickerSceneIndex + 1)} 幕 · ${pickerScene.title || pickerScene.id}`
                : ""
            }
            width="xl"
          >
            {mediaPickerSceneId && (
              <ExplainerMediaLibrary
                episodeId={explainerScript.episode_id}
                scenes={explainerScript.scenes}
                targetSceneId={mediaPickerSceneId}
                targetSceneLabel={
                  pickerScene
                    ? `第 ${formatPadTwo(pickerSceneIndex + 1)} 幕「${pickerScene.title || pickerScene.id}」`
                    : ""
                }
                onApplyAsset={applyAssetToScene}
                onAssetsChanged={setMediaCountOverride}
              />
            )}
          </SlideDrawer>
        </>
      ) : currentPendingItem ? (
        <>
          <ExplainerPendingWorkspace item={currentPendingItem} />
          <ExplainerDirector />
        </>
      ) : (
        <div className="mx-auto max-w-[820px] space-y-6 pb-8">
          <Card className="p-8 text-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-3 py-1 text-[12px] font-semibold text-[var(--ink-2)]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ background: activeExplainerSeries.accent || "#007aff" }}
              />
              <span>{activeExplainerSeries.title}</span>
            </div>
            <div className="mt-3 text-[16px] font-bold text-[var(--ink)]">
              「{activeExplainerSeries.title}」还没有剧集
            </div>
            <p className="mt-1.5 text-[13px] text-[var(--muted)]">
              {activeExplainerSeries.kind === "github_repo"
                ? "在下方粘贴 GitHub 仓库链接，AI 导演将自动采编并渲染 3 分钟开源拆解成片。"
                : "在下方输入科普主题，AI 导演将自动生成分镜剧本并渲染成片。"}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <Button
                variant="secondary"
                pill
                onClick={() => setExplainerCreateOpen(true)}
              >
                <Plus className="h-3.5 w-3.5" />
                新建空白剧集
              </Button>
            </div>
          </Card>
          <ExplainerDirector />
        </div>
      )}
    </div>
  );
}
