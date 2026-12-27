import { useCallback, useEffect, useRef, useState } from "react";
import {
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Play,
  Plus,
  Radar,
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
import { cn, formatPadTwo } from "../../lib/format";
import type { ExplainerJob, ExplainerMediaAsset, ExplainerSubtab } from "../../lib/types";
import { StudioWorkHeader, type StudioMoreMenuItem } from "../shared/StudioWorkHeader";
import { Button, Card, SegmentedControl, SlideDrawer } from "../ui/Primitives";
import { ExplainerAdvancedDrawer } from "./ExplainerAdvancedDrawer";
import { ExplainerDirector } from "./ExplainerDirector";
import { ExplainerMediaLibrary } from "./ExplainerMediaLibrary";
import { ExplainerOutline } from "./ExplainerOutline";
import { ExplainerPendingWorkspace } from "./ExplainerPendingWorkspace";
import { ExplainerStage } from "./ExplainerStage";
import { ExplainerVoiceCover } from "./ExplainerVoiceCover";

const EMPTY_SERIES_STARTERS: Record<
  "counterintuitive" | "oss_alt" | "github_repo" | "general",
  Array<{ tag: string; title: string; subtitle: string; prompt: string; repoUrl?: string }>
> = {
  counterintuitive: [
    {
      tag: "AI 体感破案",
      title: "为什么 AI 越聊越傻？",
      subtitle: "拆解长对话上下文腐烂与 U 型注意力盲区",
      prompt:
        "为什么 AI 越聊越傻？从日常长对话翻车体感破案，拆解上下文腐烂与注意力稀释，给出 3 条实用避坑直觉",
    },
    {
      tag: "国民手机痛点",
      title: "微信为何轻松占掉 80G 空间？",
      subtitle: "拆解聊天软件重复文件缓存与本地存储黑洞",
      prompt:
        "为什么微信轻轻松松占掉手机 80G 空间？拆解聊天软件的重复文件缓存与本地存储黑洞",
    },
    {
      tag: "B站原生共鸣",
      title: "同样 1080P 为何有的糊成马赛克？",
      subtitle: "拆解码率、动态压缩与电影原盘的画质真相",
      prompt:
        "为什么同样是 1080P，有的视频糊成马赛克，电影原盘却清晰到离谱？拆解码率与视频压缩真相",
    },
  ],
  oss_alt: [
    {
      tag: "单品平替 · 局域网秒传",
      title: "LocalSend 平替网盘与隔空投送",
      subtitle: "全平台免费无广告，大文件局域网直传不压缩",
      repoUrl: "https://github.com/localsend/localsend",
      prompt:
        "重点对比微信压缩画质与网盘限速充会员痛点，讲清全平台免费无广告局域网秒传体验",
    },
    {
      tag: "单品平替 · PDF 会员终结者",
      title: "Stirling-PDF 平替收费 PDF 软件",
      subtitle: "本地免费部署全能 PDF 工具箱，告别年费会员",
      repoUrl: "https://github.com/Stirling-Tools/Stirling-PDF",
      prompt:
        "重点对比收费 PDF 软件年费会员痛点，展示本地免费隐私安全的全能 PDF 平替方案",
    },
    {
      tag: "高收藏合集",
      title: "5 个平替收费软件的开源神器",
      subtitle: "覆盖 PDF、传文件、远控、录屏与下载的抄作业清单",
      repoUrl: "",
      prompt:
        "告别高价会员和流氓弹窗！盘点 5 款真正免费无广告的 GitHub 开源平替神器（覆盖 PDF、传文件、远控、录屏、下载），给出一张可直接抄作业的对比清单",
    },
  ],
  github_repo: [
    {
      tag: "Rust 提速百倍",
      title: "3 分钟拆解 astral-sh/uv",
      subtitle: "Rust 重写 Python 包管理器的性能真相",
      repoUrl: "https://github.com/astral-sh/uv",
      prompt: "重点讲清 Rust 实现为何比 pip 快 10-100 倍以及与 poetry/conda 的取舍",
    },
    {
      tag: "AI 浏览器代理",
      title: "3 分钟拆解 browser-use",
      subtitle: "DOM 抽取与视觉驱动自动操控浏览器",
      repoUrl: "https://github.com/browser-use/browser-use",
      prompt: "拆解 AI Agent 如何通过 DOM 抽取与视觉驱动自动化操作浏览器",
    },
    {
      tag: "AI 视频工坊",
      title: "3 分钟拆解 mistbit/cuestudio",
      subtitle: "词级音画强制对齐与 Remotion 分镜增量缓存",
      repoUrl: "https://github.com/mistbit/cuestudio",
      prompt: "重点讲清音画强制对齐与 Remotion 分镜增量缓存流水线",
    },
  ],
  general: [
    {
      tag: "大模型原理",
      title: "KV Cache 为何提速 10 倍？",
      subtitle: "结合显存开销与重复计算直观讲清缓存机制",
      prompt: "KV Cache 为什么能让大模型推理速度提升 10 倍？结合显存与重复计算讲清楚",
    },
    {
      tag: "Transformer 核心",
      title: "注意力计算为何除以 √d_k？",
      subtitle: "从梯度消失反直觉现象推导缩放点积原理",
      prompt: "为什么 Transformer 注意力计算要除以 √d_k？用反直觉现象切入再拆解原理",
    },
    {
      tag: "大模型现象",
      title: "大模型为何一本正经胡说八道？",
      subtitle: "从自回归概率采样原理解释幻觉来源",
      prompt: "大模型为什么会一本正经地胡说八道？从自回归概率采样原理解释幻觉",
    },
  ],
};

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
    stageVisible,
    toggleStageVisible,
    setExplainerAdvancedOpen,
    setExplainerCreateOpen,
    triggerExplainerPrompt,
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
  const [saving, setSaving] = useState(false);
  const [autoCasting, setAutoCasting] = useState(false);
  const [mediaPickerSceneId, setMediaPickerSceneId] = useState<string | null>(null);
  const [mediaCountOverride, setMediaCountOverride] = useState<number | null>(null);
  const [topicDrawerOpen, setTopicDrawerOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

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

  const speakerDisplayName = (speakerId: string) => {
    const all = [
      ...(explainerMeta?.volc_speakers || []),
      ...(explainerMeta?.mlx_speakers || []),
      ...(explainerMeta?.edge_speakers || []),
      ...(explainerMeta?.openai_speakers || []),
      ...(explainerMeta?.http_speakers || []),
    ];
    return all.find((s) => s.id === speakerId)?.name || speakerId;
  };

  const triggerBuild = useCallback(
    async ({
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
    },
    [
      explainerCurrentId,
      explainerDetail?.episode?.assets?.video_url,
      explainerDirty,
      explainerScript,
      notice,
      saveExplainerScript,
      trackExplainerJob,
    ],
  );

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

  const moreItems: StudioMoreMenuItem[] = explainerScript
    ? [
        {
          id: "advanced",
          label: "高级分镜与 JSON 精修",
          icon: <Sliders className="h-3.5 w-3.5 text-[var(--accent-text)]" />,
          onClick: () => setExplainerAdvancedOpen(true),
        },
        {
          id: "create-blank",
          label: "新建空白剧集",
          icon: <Plus className="h-3.5 w-3.5 text-[var(--muted)]" />,
          onClick: () => setExplainerCreateOpen(true),
        },
        {
          id: "check",
          label: "静态预检脚本",
          icon: <ShieldCheck className="h-3.5 w-3.5 text-[var(--muted)]" />,
          onClick: () => void runExplainerCheck(true),
        },
        {
          id: "audio-only",
          label: "仅合成配音与时间轴",
          icon: <Volume2 className="h-3.5 w-3.5 text-[var(--muted)]" />,
          onClick: () => void triggerBuild({ skipRender: true }),
        },
        {
          id: "force-render",
          label: "强制全量重渲",
          icon: <RefreshCw className="h-3.5 w-3.5 text-[var(--muted)]" />,
          onClick: () => void triggerBuild({ force: true }),
        },
        {
          id: "delete",
          label: "删除本集",
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          dividerBefore: true,
          onClick: () =>
            void deleteExplainerEpisode(explainerScript.episode_id, {
              title: explainerScript.title,
              episodeNumber: explainerScript.episode_number,
            }),
        },
      ]
    : [];

  return (
    <div className="space-y-4 pb-24">
      {explainerScript ? (
        <>
          {/* Unified Single-Row Episode Header (matches NewsWorkspaceView) */}
          <StudioWorkHeader
            mobileSelectors={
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
            }
            badge={`EP${explainerScript.episode_number}`}
            title={explainerScript.title}
            meta={
              <>
                <span className="shrink-0 text-[12px] text-[var(--muted)] tabular-nums">
                  {durStr} · {speakerDisplayName(explainerScript.default_speaker)}
                </span>
                {activeExplainerSeries.editorial_preset === "counterintuitive" && (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[#ff3b30]/12 px-2 py-0.5 text-[10.5px] font-semibold text-[#ff3b30]">
                    反直觉破案
                  </span>
                )}
                {activeExplainerSeries.editorial_preset === "oss_alt" && (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-[#34c759]/14 px-2 py-0.5 text-[10.5px] font-semibold text-[#1f9d45] dark:text-[#4ade80]">
                    开源平替
                  </span>
                )}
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
              </>
            }
            actions={
              <>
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
              </>
            }
            stageVisible={stageVisible}
            onToggleStage={toggleStageVisible}
            moreItems={moreItems}
          />

          {/* Balanced Hero-Stage 2-Column Workspace (matches NewsWorkspaceView) */}
          <div
            className={cn(
              "grid grid-cols-1 gap-6 pb-8 lg:items-start",
              stageVisible &&
                "lg:grid-cols-[minmax(0,1fr)_minmax(350px,42%)] xl:grid-cols-[minmax(0,1fr)_minmax(420px,44%)]",
            )}
          >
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

            {stageVisible && (
              <ExplainerStage
                videoRef={videoRef}
                onBuild={() => void triggerBuild()}
                onOpenMedia={() => setExplainerSubtab("media")}
              />
            )}
          </div>

          {/* Floating Centered Bottom AI Command Bar */}
          <ExplainerDirector
            topicDrawerOpen={topicDrawerOpen}
            onTopicDrawerOpenChange={setTopicDrawerOpen}
          />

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
          <ExplainerDirector
            topicDrawerOpen={topicDrawerOpen}
            onTopicDrawerOpenChange={setTopicDrawerOpen}
          />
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
                : activeExplainerSeries.editorial_preset === "oss_alt"
                  ? "在下方粘贴单个开源项目链接，或输入要平替的收费软件合集主题，AI 导演将生成高收藏开源平替成片。"
                  : activeExplainerSeries.editorial_preset === "counterintuitive"
                    ? "在下方输入日常科技痛点或反常识现象，AI 导演将以「黄金前 5 秒破案」节奏生成高点击科普成片。"
                    : "在下方输入科普主题，AI 导演将自动生成分镜剧本并渲染成片。"}
            </p>
            <div className="mt-5 grid gap-2.5 text-left sm:grid-cols-3">
              {(
                EMPTY_SERIES_STARTERS[
                  activeExplainerSeries.kind === "github_repo"
                    ? "github_repo"
                    : activeExplainerSeries.editorial_preset === "oss_alt"
                      ? "oss_alt"
                      : activeExplainerSeries.editorial_preset === "counterintuitive"
                        ? "counterintuitive"
                        : "general"
                ]
              ).map((starter) => (
                <button
                  key={starter.title}
                  type="button"
                  onClick={() =>
                    triggerExplainerPrompt({
                      mode: "new",
                      text: starter.prompt,
                      repoUrl: starter.repoUrl,
                    })
                  }
                  className="group flex flex-col justify-between gap-1.5 rounded-[12px] border border-[var(--edge)] bg-[var(--surface-sub)]/70 p-3 transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/35"
                >
                  <div className="space-y-1">
                    <span className="inline-block rounded-full bg-[var(--surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--muted)] group-hover:text-[var(--accent-text)]">
                      {starter.tag}
                    </span>
                    <div className="text-[13px] font-bold text-[var(--ink)]">
                      {starter.title}
                    </div>
                    <p className="line-clamp-2 text-[11.5px] leading-snug text-[var(--muted)]">
                      {starter.subtitle}
                    </p>
                  </div>
                  <span className="pt-1 text-[11px] font-semibold text-[var(--accent-text)]">
                    一键填入导演条 →
                  </span>
                </button>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Button
                variant="primary"
                pill
                onClick={() => setTopicDrawerOpen(true)}
              >
                <Radar className="h-3.5 w-3.5" />
                AI 热点推荐选题
              </Button>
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
          <ExplainerDirector
            topicDrawerOpen={topicDrawerOpen}
            onTopicDrawerOpenChange={setTopicDrawerOpen}
          />
        </div>
      )}
    </div>
  );
}
