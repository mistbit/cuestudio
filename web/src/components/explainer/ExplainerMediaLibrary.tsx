import {
  Camera,
  Check,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Video,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi, explainerUploadMedia } from "../../lib/api";
import type {
  ExplainerExtractedVideo,
  ExplainerMediaAsset,
  ExplainerMediaProviderInfo,
  ExplainerMediaSearchItem,
  ExplainerScene,
} from "../../lib/types";
import { cn, formatPadTwo } from "../../lib/format";
import {
  Button,
  Card,
  Field,
  SegmentedControl,
  StatusPill,
  Subcard,
} from "../ui/Primitives";

type MediaWorkbenchTab = "library" | "search" | "capture";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sourceBadgeLabel(source: string): string {
  switch (source) {
    case "openverse":
      return "Openverse";
    case "wikimedia":
      return "Wikimedia";
    case "nasa":
      return "NASA";
    case "archive":
      return "Archive";
    case "pexels":
      return "Pexels";
    case "pixabay":
      return "Pixabay";
    case "web_screenshot":
      return "网页截图";
    case "web_scroll":
      return "网页录屏";
    case "web_video":
      return "网页视频";
    case "video_clip":
      return "视频切片";
    case "github_capture":
      return "GitHub 采集";
    case "upload":
      return "本地上传";
    default:
      return source || "本地素材";
  }
}

export function ExplainerMediaLibrary({
  episodeId,
  scenes = [],
  targetSceneId = null,
  targetSceneLabel = "",
  onApplyAsset,
  onAssetsChanged,
}: {
  episodeId: string;
  scenes?: ExplainerScene[];
  targetSceneId?: string | null;
  targetSceneLabel?: string;
  onApplyAsset?: (sceneId: string, asset: ExplainerMediaAsset) => void;
  onAssetsChanged?: (count: number) => void;
}) {
  const { explainerMeta, notice, setLightbox } = useStudio();
  const [subMode, setSubMode] = useState<MediaWorkbenchTab>("library");

  // Library state
  const [assets, setAssets] = useState<ExplainerMediaAsset[]>([]);
  const [providers, setProviders] = useState<ExplainerMediaProviderInfo[]>(
    () => explainerMeta?.media_providers || [],
  );
  const [loadingList, setLoadingList] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);
  const [selectedSceneByAsset, setSelectedSceneByAsset] = useState<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Search state
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "image" | "video">("all");
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<ExplainerMediaSearchItem[]>([]);
  const [searchErrors, setSearchErrors] = useState<Record<string, string>>({});
  const [importingId, setImportingId] = useState<string | null>(null);

  // Capture & video clip state
  const [captureUrl, setCaptureUrl] = useState("");
  const [captureMode, setCaptureMode] = useState<
    "screenshot" | "scroll_video" | "extract_video" | "video_clip"
  >("screenshot");
  const [captureScrollSec, setCaptureScrollSec] = useState(5);
  const [captureSelector, setCaptureSelector] = useState("");
  const [captureTitle, setCaptureTitle] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [autoApplyCaptured, setAutoApplyCaptured] = useState(Boolean(targetSceneId));
  const [extractedVideos, setExtractedVideos] = useState<ExplainerExtractedVideo[]>([]);
  const [extractedPageTitle, setExtractedPageTitle] = useState("");
  const [importingVideoUrl, setImportingVideoUrl] = useState<string | null>(null);
  const [clipStartSec, setClipStartSec] = useState(0);
  const [clipEndSec, setClipEndSec] = useState(8);

  useEffect(() => {
    if (explainerMeta?.media_providers?.length && providers.length === 0) {
      setProviders(explainerMeta.media_providers);
    }
  }, [explainerMeta?.media_providers, providers.length]);

  useEffect(() => {
    setAutoApplyCaptured(Boolean(targetSceneId));
  }, [targetSceneId]);

  const defaultApplySceneId = useMemo(() => {
    if (targetSceneId) return targetSceneId;
    const mediaScene = scenes.find((s) => s.component === "MediaShowcaseScene");
    return (mediaScene || scenes[0])?.id || "";
  }, [targetSceneId, scenes]);

  const loadAssets = useCallback(async () => {
    if (!episodeId) return;
    setLoadingList(true);
    try {
      const res = await explainerApi<{
        items: ExplainerMediaAsset[];
        providers?: ExplainerMediaProviderInfo[];
      }>(`episodes/${encodeURIComponent(episodeId)}/media`);
      setAssets(res.items || []);
      onAssetsChanged?.((res.items || []).length);
      if (res.providers?.length) {
        setProviders(res.providers);
      }
    } catch (err) {
      notice(err instanceof Error ? err.message : "加载素材列表失败");
    } finally {
      setLoadingList(false);
    }
  }, [episodeId, notice, onAssetsChanged]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  const handleUploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files || []);
      if (!list.length || !episodeId) return;
      setUploading(true);
      let latestItems = assets;
      let latestUploaded: ExplainerMediaAsset | null = null;
      try {
        for (const file of list) {
          const res = await explainerUploadMedia(episodeId, file, {
            filename: file.name || "clipboard.png",
          });
          latestItems = res.items || [];
          latestUploaded = res.item;
        }
        setAssets(latestItems);
        onAssetsChanged?.(latestItems.length);
        if (latestUploaded) {
          notice(`已导入素材「${latestUploaded.title || latestUploaded.filename}」`);
          if (targetSceneId && list.length === 1 && onApplyAsset) {
            onApplyAsset(targetSceneId, latestUploaded);
          }
        }
      } catch (err) {
        notice(err instanceof Error ? err.message : "上传素材失败");
      } finally {
        setUploading(false);
      }
    },
    [assets, episodeId, notice, onApplyAsset, onAssetsChanged, targetSceneId],
  );

  // Support Cmd/Ctrl + V clipboard image paste while media workbench is open
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.kind === "file" && it.type.startsWith("image/")) {
          const blob = it.getAsFile();
          if (blob) {
            const ext = it.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
            imageFiles.push(new File([blob], `clipboard-${Date.now()}.${ext}`, { type: it.type }));
          }
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        setSubMode("library");
        void handleUploadFiles(imageFiles);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [handleUploadFiles]);

  const handleDelete = async (asset: ExplainerMediaAsset) => {
    setDeletingId(asset.id);
    try {
      const res = await explainerApi<{ items: ExplainerMediaAsset[] }>(
        `episodes/${encodeURIComponent(episodeId)}/media/${encodeURIComponent(asset.id)}`,
        { method: "DELETE" },
      );
      setAssets(res.items || []);
      onAssetsChanged?.((res.items || []).length);
      notice(`已删除素材「${asset.title || asset.filename}」`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeletingId(null);
    }
  };

  const handleSaveNote = async (asset: ExplainerMediaAsset) => {
    const nextNote = (noteDrafts[asset.id] ?? asset.note ?? "").trim();
    setSavingNoteId(asset.id);
    try {
      const res = await explainerApi<{
        item: ExplainerMediaAsset;
        items: ExplainerMediaAsset[];
      }>(`episodes/${encodeURIComponent(episodeId)}/media/${encodeURIComponent(asset.id)}`, {
        method: "PATCH",
        body: { note: nextNote },
      });
      setAssets(res.items || []);
      setNoteDrafts((prev) => ({
        ...prev,
        [asset.id]: res.item?.note ?? nextNote,
      }));
      notice("已保存素材 AI 用途备注");
    } catch (err) {
      notice(err instanceof Error ? err.message : "保存备注失败");
    } finally {
      setSavingNoteId(null);
    }
  };

  const handleSearch = async () => {
    const cleanQ = query.trim();
    if (!cleanQ) {
      notice("请输入要搜索的英文或中文关键词（如 attention mechanism / GPU cluster）");
      return;
    }
    setSearching(true);
    setSearchErrors({});
    try {
      const params = new URLSearchParams({
        q: cleanQ,
        kind: kindFilter,
        limit: "16",
      });
      if (selectedSources.length > 0) {
        params.set("sources", selectedSources.join(","));
      }
      const res = await explainerApi<{
        items: ExplainerMediaSearchItem[];
        providers?: ExplainerMediaProviderInfo[];
        errors?: Record<string, string>;
      }>(`media/search?${params.toString()}`);
      setSearchResults(res.items || []);
      setSearchErrors(res.errors || {});
      if (res.providers?.length) setProviders(res.providers);
      if ((res.items || []).length === 0) {
        notice("未找到匹配素材，建议改用英文技术词汇重试");
      }
    } catch (err) {
      notice(err instanceof Error ? err.message : "外部检索失败");
    } finally {
      setSearching(false);
    }
  };

  const handleImportSearchItem = async (
    item: ExplainerMediaSearchItem,
    applyImmediately: boolean,
  ) => {
    setImportingId(item.id);
    try {
      const res = await explainerApi<{
        item: ExplainerMediaAsset;
        items: ExplainerMediaAsset[];
      }>(`episodes/${encodeURIComponent(episodeId)}/media/import`, {
        method: "POST",
        body: {
          download_url: item.download_url,
          kind: item.kind === "video" ? "video" : "image",
          source: item.source,
          title: item.title,
          attribution: item.attribution,
          page_url: item.page_url,
          license_name: item.license,
        },
      });
      setAssets(res.items || []);
      onAssetsChanged?.((res.items || []).length);
      notice(`已下载入库：${res.item.title || res.item.filename}`);
      if (applyImmediately && targetSceneId && onApplyAsset) {
        onApplyAsset(targetSceneId, res.item);
      } else if (!targetSceneId) {
        setSubMode("library");
      }
    } catch (err) {
      notice(err instanceof Error ? err.message : "下载导入素材失败");
    } finally {
      setImportingId(null);
    }
  };

  const handleCapture = async () => {
    const cleanUrl = captureUrl.trim();
    if (!cleanUrl) {
      notice("请输入要采集的公网页面或视频 URL");
      return;
    }
    setCapturing(true);
    try {
      if (captureMode === "extract_video") {
        const res = await explainerApi<{
          page_url: string;
          page_title: string;
          videos: ExplainerExtractedVideo[];
        }>("media/extract-videos", {
          method: "POST",
          body: { url: cleanUrl },
        });
        setExtractedVideos(res.videos || []);
        setExtractedPageTitle(res.page_title || "");
        if ((res.videos || []).length === 0) {
          notice("该网页未检测到可直接导出的 <video> / MP4，可改用「平滑滚动录屏」");
        } else {
          notice(`已从页面识别 ${(res.videos || []).length} 个可导入视频`);
        }
        return;
      }

      if (captureMode === "video_clip") {
        const res = await explainerApi<{
          item: ExplainerMediaAsset;
          items: ExplainerMediaAsset[];
        }>(`episodes/${encodeURIComponent(episodeId)}/media/clip`, {
          method: "POST",
          body: {
            url: cleanUrl,
            start_sec: Math.max(0, clipStartSec),
            end_sec: Math.max(0, clipEndSec),
            title: captureTitle.trim(),
          },
        });
        setAssets(res.items || []);
        onAssetsChanged?.((res.items || []).length);
        notice(`已完成视频片段截取入库：${res.item.filename}`);
        if (autoApplyCaptured && targetSceneId && onApplyAsset) {
          onApplyAsset(targetSceneId, res.item);
        } else {
          setSubMode("library");
        }
        return;
      }

      const res = await explainerApi<{
        item: ExplainerMediaAsset;
        items: ExplainerMediaAsset[];
      }>(`episodes/${encodeURIComponent(episodeId)}/media/capture`, {
        method: "POST",
        body: {
          url: cleanUrl,
          mode: captureMode,
          scroll_sec: captureScrollSec,
          selector: captureSelector.trim(),
          title: captureTitle.trim(),
        },
      });
      setAssets(res.items || []);
      onAssetsChanged?.((res.items || []).length);
      notice(
        captureMode === "scroll_video"
          ? `已完成网页平滑录屏：${res.item.filename}`
          : `已完成网页截图：${res.item.filename}`,
      );
      if (autoApplyCaptured && targetSceneId && onApplyAsset) {
        onApplyAsset(targetSceneId, res.item);
      } else {
        setSubMode("library");
      }
    } catch (err) {
      notice(err instanceof Error ? err.message : "采集处理失败");
    } finally {
      setCapturing(false);
    }
  };

  const handleImportExtractedVideo = async (
    vid: ExplainerExtractedVideo,
    applyImmediately: boolean,
  ) => {
    setImportingVideoUrl(vid.url);
    try {
      const res = await explainerApi<{
        item: ExplainerMediaAsset;
        items: ExplainerMediaAsset[];
      }>(`episodes/${encodeURIComponent(episodeId)}/media/import`, {
        method: "POST",
        body: {
          download_url: vid.url,
          kind: "video",
          source: "web_video",
          title: vid.title || extractedPageTitle || "网页内嵌视频",
          attribution: `网页视频 · ${new URL(vid.page_url || vid.url).hostname}`,
          page_url: vid.page_url || captureUrl.trim(),
        },
      });
      setAssets(res.items || []);
      onAssetsChanged?.((res.items || []).length);
      notice(`已转码入库：${res.item.filename}`);
      if (applyImmediately && targetSceneId && onApplyAsset) {
        onApplyAsset(targetSceneId, res.item);
      } else if (!targetSceneId) {
        setSubMode("library");
      }
    } catch (err) {
      notice(err instanceof Error ? err.message : "导入网页视频失败");
    } finally {
      setImportingVideoUrl(null);
    }
  };

  const toggleSource = (id: string, configured: boolean) => {
    if (!configured) {
      notice(`请先在左侧「环境与维护 → 数据源与抓取」配置 ${id.toUpperCase()} API Key`);
      return;
    }
    setSelectedSources((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <SegmentedControl<MediaWorkbenchTab>
          value={subMode}
          onChange={setSubMode}
          ariaLabel="素材工作台模式切换"
          options={[
            { value: "library", label: `剧集素材 (${assets.length})` },
            { value: "search", label: "外部图/视频搜索" },
            { value: "capture", label: "网页采集 / 视频切片" },
          ]}
        />

        {targetSceneId && targetSceneLabel && (
          <StatusPill tone="working">
            <Layers className="h-3 w-3" />
            正在为 {targetSceneLabel} 选择素材
          </StatusPill>
        )}
      </div>

      {subMode === "library" && (
        <div className="space-y-4">
          {/* Upload / Paste Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) {
                void handleUploadFiles(e.dataTransfer.files);
              }
            }}
            className={cn(
              "flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-dashed px-4 py-3.5 transition",
              dragOver
                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                : "border-[var(--edge-strong)] bg-[var(--surface-sub)]/60",
            )}
          >
            <div className="min-w-0 space-y-0.5">
              <div className="text-[13px] font-semibold text-[var(--ink)]">
                上传图片 / 视频，或直接按 <kbd className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[11px] shadow-xs">⌘V</kbd> 粘贴剪贴板截图
              </div>
              <div className="text-[11.5px] text-[var(--muted)]">
                支持 PNG / JPG / WEBP / GIF 与 MP4 / WEBM / MOV（视频自动转为 30fps 静音 H.264 以便 Remotion 混排）
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,video/mp4,video/webm,video/quicktime,.mov,.mp4,.webm"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleUploadFiles(e.target.files);
                    e.target.value = "";
                  }
                }}
              />
              <Button
                size="sm"
                variant="primary"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {uploading ? "标准化入库中…" : "选择本地文件"}
              </Button>
            </div>
          </div>

          {/* Pre-staged Media AI Director Banner */}
          {assets.length > 0 && !targetSceneId && (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-[var(--edge)] bg-[var(--accent-soft)]/50 px-3.5 py-2.5 text-[12px] text-[var(--ink)]">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text)]" />
              <div className="min-w-0 leading-relaxed">
                <span className="font-semibold">
                  前置备料已就绪（{assets.length} 份素材）
                </span>
                <span className="text-[var(--muted)]">
                  ：在底部 AI 导演框输入主题点击「生成脚本」或「改写脚本」，AI 会自动读取每份素材的视觉摘要与下方用途备注，围绕它们编排分镜并绑定入镜。
                </span>
              </div>
            </div>
          )}

          {/* Asset Grid */}
          {loadingList && assets.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-[var(--muted)]">
              正在读取本集素材台账…
            </div>
          ) : assets.length === 0 ? (
            <Card className="p-8 text-center">
              <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface-sub)] text-[var(--muted)]">
                <ImageIcon className="h-5 w-5" />
              </div>
              <div className="text-[13.5px] font-semibold text-[var(--ink)]">
                本集还没有外部或采集素材
              </div>
              <p className="mt-1 text-[12px] text-[var(--muted)]">
                可以直接拖拽 / ⌘V 上传截图，或切换到「外部图库搜索」「网页截图 / 录屏」获取真实参考画面。
              </p>
              <div className="mt-4 flex justify-center gap-2">
                <Button size="sm" variant="secondary" onClick={() => setSubMode("search")}>
                  <Search className="h-3.5 w-3.5" />
                  搜索开源图库
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setSubMode("capture")}>
                  <Camera className="h-3.5 w-3.5" />
                  采集网页画面
                </Button>
              </div>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {assets.map((asset) => {
                const isVideo = asset.kind === "video";
                const boundSceneId = selectedSceneByAsset[asset.id] || defaultApplySceneId;
                return (
                  <Subcard key={asset.id} className="overflow-hidden p-0">
                    <div className="relative aspect-video bg-[var(--surface-sub)]">
                      {isVideo ? (
                        <video
                          src={asset.url}
                          controls
                          muted
                          playsInline
                          preload="metadata"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setLightbox({
                              url: asset.url,
                              title: asset.title || asset.filename,
                            })
                          }
                          className="block h-full w-full cursor-zoom-in overflow-hidden"
                          title="点击放大查看"
                        >
                          <img
                            src={asset.url}
                            alt={asset.title || asset.filename}
                            className="h-full w-full object-cover transition hover:scale-[1.02]"
                          />
                        </button>
                      )}
                      <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1.5">
                        <StatusPill tone={isVideo ? "dirty" : "ready"} className="shadow-xs">
                          {isVideo ? (
                            <Film className="h-3 w-3" />
                          ) : (
                            <ImageIcon className="h-3 w-3" />
                          )}
                          {isVideo
                            ? `视频 · ${asset.duration_sec ? `${asset.duration_sec}s` : "MP4"}`
                            : "图片"}
                        </StatusPill>
                        <StatusPill tone="neutral" className="bg-[var(--surface)]/90 backdrop-blur-xs">
                          {sourceBadgeLabel(asset.source)}
                        </StatusPill>
                      </div>
                    </div>

                    <div className="space-y-2.5 p-3">
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-[var(--ink)]">
                          {asset.title || asset.filename}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                          <span className="font-mono">{asset.filename}</span>
                          {asset.width > 0 && asset.height > 0 && (
                            <span>
                              {asset.width}×{asset.height}
                            </span>
                          )}
                          <span>{formatBytes(asset.size_bytes)}</span>
                        </div>
                        {asset.attribution && (
                          <div className="mt-1 truncate text-[11px] text-[var(--muted)]">
                            署名：{asset.attribution}
                          </div>
                        )}
                        {asset.vision_summary && (
                          <div
                            className="mt-1.5 flex items-start gap-1.5 rounded-[8px] bg-[var(--surface-sub)] px-2 py-1 text-[11px] leading-snug text-[var(--ink-soft)]"
                            title={asset.vision_summary}
                          >
                            <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-[var(--accent-text)]" />
                            <span className="line-clamp-2">{asset.vision_summary}</span>
                          </div>
                        )}
                        {(() => {
                          const savedNote = asset.note ?? "";
                          const draftNote = noteDrafts[asset.id] ?? savedNote;
                          const noteDirty = draftNote.trim() !== savedNote.trim();
                          return (
                            <div className="mt-2 flex items-center gap-1.5">
                              <input
                                type="text"
                                value={draftNote}
                                onChange={(e) =>
                                  setNoteDrafts((prev) => ({
                                    ...prev,
                                    [asset.id]: e.target.value,
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && noteDirty) {
                                    e.preventDefault();
                                    void handleSaveNote(asset);
                                  }
                                }}
                                placeholder="AI 用途备注（如：开场放左半屏对比）"
                                aria-label="AI 用途备注"
                                className="apple-input h-7 min-w-0 flex-1 px-2 text-[11.5px]"
                              />
                              {noteDirty && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={savingNoteId === asset.id}
                                  onClick={() => void handleSaveNote(asset)}
                                >
                                  {savingNoteId === asset.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    "保存"
                                  )}
                                </Button>
                              )}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--edge)] pt-2">
                        {onApplyAsset ? (
                          targetSceneId ? (
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => onApplyAsset(targetSceneId, asset)}
                            >
                              <Check className="h-3.5 w-3.5" />
                              用到此幕
                            </Button>
                          ) : scenes.length > 0 ? (
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <select
                                value={boundSceneId}
                                onChange={(e) =>
                                  setSelectedSceneByAsset((prev) => ({
                                    ...prev,
                                    [asset.id]: e.target.value,
                                  }))
                                }
                                aria-label="选择目标分镜"
                                className="apple-input h-7 min-w-0 flex-1 px-2 text-[11.5px]"
                              >
                                {scenes.map((sc, idx) => (
                                  <option key={sc.id} value={sc.id}>
                                    第 {formatPadTwo(idx + 1)} 幕 · {sc.title || sc.id}
                                  </option>
                                ))}
                              </select>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={!boundSceneId}
                                onClick={() => boundSceneId && onApplyAsset(boundSceneId, asset)}
                              >
                                配到此幕
                              </Button>
                            </div>
                          ) : null
                        ) : (
                          <span />
                        )}

                        <div className="flex items-center gap-1">
                          {asset.source_url && (
                            <a
                              href={asset.source_url}
                              target="_blank"
                              rel="noreferrer"
                              title="打开来源网页"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-[8px] text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={deletingId === asset.id}
                            onClick={() => void handleDelete(asset)}
                            title="删除此素材"
                            className="text-[var(--red)] hover:bg-[var(--red-soft)]"
                          >
                            {deletingId === asset.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </div>
                      </div>
                    </div>
                  </Subcard>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subMode === "search" && (
        <div className="space-y-3.5">
          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSearch();
                }}
                placeholder="输入关键词检索真实图片或视频（如 transformer chip / neural network / datacenter）"
                className="apple-input min-w-[220px] flex-1"
              />
              <select
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value as "all" | "image" | "video")}
                aria-label="素材类型筛选"
                className="apple-input w-28"
              >
                <option value="all">全部类型</option>
                <option value="image">仅图片</option>
                <option value="video">仅视频</option>
              </select>
              <Button
                size="md"
                variant="primary"
                disabled={searching}
                onClick={() => void handleSearch()}
              >
                {searching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {searching ? "检索中…" : "搜索素材"}
              </Button>
            </div>

            {/* Provider Chips */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
              <span className="text-[var(--muted)]">检索源：</span>
              {providers.map((p) => {
                const active = selectedSources.includes(p.id);
                const kindTag =
                  p.kind === "video" ? "视频" : p.kind === "both" ? "图文" : "图片";
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleSource(p.id, p.configured)}
                    title={p.note || p.label}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium transition",
                      !p.configured
                        ? "border-[var(--edge)] bg-[var(--surface-sub)]/60 text-[var(--muted)] opacity-60"
                        : active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                          : "border-[var(--edge-strong)] bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--surface-hover)]",
                    )}
                  >
                    <span>{p.label}</span>
                    <span className="text-[10px] opacity-75">{kindTag}</span>
                    <span className="text-[10px] opacity-80">
                      · {!p.requires_key ? "免Key" : p.configured ? "已配" : "需Key"}
                    </span>
                  </button>
                );
              })}
            </div>

            {Object.keys(searchErrors).length > 0 && (
              <div className="rounded-[10px] bg-[var(--amber-soft)] px-3 py-2 text-[11.5px] text-[var(--amber)]">
                部分渠道暂不可用：
                {Object.entries(searchErrors)
                  .map(([k, v]) => `${k} (${v})`)
                  .join("；")}
              </div>
            )}
          </Card>

          {searchResults.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {searchResults.map((item) => {
                const busy = importingId === item.id;
                return (
                  <Subcard key={item.id} className="overflow-hidden p-0">
                    <div className="relative aspect-video bg-[var(--surface-sub)]">
                      {item.thumb_url ? (
                        <img
                          src={item.thumb_url}
                          alt={item.title}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : null}
                      <div className="pointer-events-none absolute left-2 top-2 flex items-center gap-1.5">
                        <StatusPill tone={item.kind === "video" ? "dirty" : "indigo"}>
                          {item.kind === "video"
                            ? `视频 ${item.duration_sec ? `${Math.round(item.duration_sec)}s` : ""}`
                            : "图片"}
                        </StatusPill>
                        <StatusPill tone="neutral" className="bg-[var(--surface)]/90">
                          {sourceBadgeLabel(item.source)}
                        </StatusPill>
                      </div>
                    </div>
                    <div className="space-y-2 p-3">
                      <div className="truncate text-[13px] font-semibold text-[var(--ink)]">
                        {item.title}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--muted)]">
                        <span className="truncate">{item.attribution || item.license}</span>
                        {item.width > 0 && item.height > 0 && (
                          <span className="shrink-0">
                            {item.width}×{item.height}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--edge)] pt-2">
                        <div className="flex items-center gap-1.5">
                          {targetSceneId && onApplyAsset ? (
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={Boolean(importingId)}
                              onClick={() => void handleImportSearchItem(item, true)}
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5" />
                              )}
                              导入并用到此幕
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant={targetSceneId ? "secondary" : "primary"}
                            disabled={Boolean(importingId)}
                            onClick={() => void handleImportSearchItem(item, false)}
                          >
                            {busy && !targetSceneId ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Upload className="h-3.5 w-3.5" />
                            )}
                            导入素材库
                          </Button>
                        </div>

                        {item.page_url && (
                          <a
                            href={item.page_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)] hover:text-[var(--ink)]"
                          >
                            原页
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </Subcard>
                );
              })}
            </div>
          ) : (
            <Card className="p-6 text-center text-[12px] text-[var(--muted)]">
              Openverse、Wikimedia Commons（图片 + 开源视频）、NASA 影像库与 Internet Archive 均免 Key 即搜即用；在「环境与维护」填入 Pexels / Pixabay Key 后还可解锁更多高清商用图片与实拍 B-Roll 视频。
            </Card>
          )}
        </div>
      )}

      {subMode === "capture" && (
        <div className="space-y-3.5">
          <Card className="space-y-4 p-4">
            <Field label="公网页面或视频链接（URL）">
              <input
                type="url"
                value={captureUrl}
                onChange={(e) => setCaptureUrl(e.target.value)}
                placeholder={
                  captureMode === "video_clip"
                    ? "输入 YouTube / B 站技术演示链接，或直链 .mp4 / .webm 文件地址"
                    : captureMode === "extract_video"
                      ? "输入包含演示 <video> 的论文项目页或 GitHub Pages 链接"
                      : "https://arxiv.org/html/... 或 GitHub / 文档页面链接"
                }
                className="apple-input w-full"
              />
            </Field>

            <Field label="采集与导入模式">
              <SegmentedControl<"screenshot" | "scroll_video" | "extract_video" | "video_clip">
                value={captureMode}
                onChange={setCaptureMode}
                ariaLabel="网页采集与视频切片模式"
                options={[
                  { value: "screenshot", label: "网页截图" },
                  { value: "scroll_video", label: "滚动录屏" },
                  { value: "extract_video", label: "提取页面视频" },
                  { value: "video_clip", label: "视频链接切片" },
                ]}
              />
            </Field>

            {(captureMode === "screenshot" || captureMode === "scroll_video") && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {captureMode === "scroll_video" ? (
                  <Field label="录屏时长">
                    <select
                      value={captureScrollSec}
                      onChange={(e) => setCaptureScrollSec(Number(e.target.value))}
                      className="apple-input w-full"
                    >
                      <option value={3}>3 秒 · 快速扫览</option>
                      <option value={5}>5 秒 · 标准慢速滚动</option>
                      <option value={8}>8 秒 · 深度长文滚动</option>
                    </select>
                  </Field>
                ) : (
                  <Field label="聚焦元素 CSS 选择器（可选）">
                    <input
                      type="text"
                      value={captureSelector}
                      onChange={(e) => setCaptureSelector(e.target.value)}
                      placeholder="例如 .ltx_abstract, main h2, #results"
                      className="apple-input w-full font-mono text-[12px]"
                    />
                  </Field>
                )}

                <Field label="素材标题（可选）">
                  <input
                    type="text"
                    value={captureTitle}
                    onChange={(e) => setCaptureTitle(e.target.value)}
                    placeholder="留空则自动读取网页标题"
                    className="apple-input w-full"
                  />
                </Field>
              </div>
            )}

            {captureMode === "video_clip" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="开始时间（秒）">
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={clipStartSec}
                    onChange={(e) => setClipStartSec(Math.max(0, Number(e.target.value) || 0))}
                    className="apple-input w-full font-mono"
                  />
                </Field>
                <Field label="结束时间（秒）">
                  <input
                    type="number"
                    min={1}
                    step={0.5}
                    value={clipEndSec}
                    onChange={(e) => setClipEndSec(Math.max(0, Number(e.target.value) || 0))}
                    className="apple-input w-full font-mono"
                  />
                </Field>
                <Field label="素材标题（可选）">
                  <input
                    type="text"
                    value={captureTitle}
                    onChange={(e) => setCaptureTitle(e.target.value)}
                    placeholder="留空自动识别视频标题"
                    className="apple-input w-full"
                  />
                </Field>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--edge)] pt-3">
              {targetSceneId && captureMode !== "extract_video" ? (
                <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[var(--ink)]">
                  <input
                    type="checkbox"
                    checked={autoApplyCaptured}
                    onChange={(e) => setAutoApplyCaptured(e.target.checked)}
                  />
                  完成后自动应用到 {targetSceneLabel || "当前分镜"}
                </label>
              ) : (
                <span className="text-[11.5px] text-[var(--muted)]">
                  {captureMode === "scroll_video"
                    ? "无头浏览器逐帧平滑滚动并编码为 30fps 静音 MP4（约 6~15 秒）。"
                    : captureMode === "extract_video"
                      ? "自动嗅探静态页面或动态渲染 DOM 中的 <video> 与 MP4/WebM 资源。"
                      : captureMode === "video_clip"
                        ? explainerMeta?.yt_dlp_available === false
                          ? "支持直链 MP4/WebM 按区间静音裁切（安装 yt-dlp 可支持更多视频页）。"
                          : "已就绪 yt-dlp + FFmpeg，支持公开视频页及直链 MP4 精确区间裁切入库。"
                        : "自动隐藏常见 Cookie 横幅并输出 1440×900 高清浏览器截图。"}
                </span>
              )}

              <Button
                size="md"
                variant="primary"
                disabled={capturing}
                onClick={() => void handleCapture()}
              >
                {capturing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : captureMode === "scroll_video" ? (
                  <Film className="h-3.5 w-3.5" />
                ) : captureMode === "extract_video" ? (
                  <Video className="h-3.5 w-3.5" />
                ) : captureMode === "video_clip" ? (
                  <Scissors className="h-3.5 w-3.5" />
                ) : (
                  <Camera className="h-3.5 w-3.5" />
                )}
                {capturing
                  ? captureMode === "extract_video"
                    ? "探测页面视频中…"
                    : captureMode === "video_clip"
                      ? "截取转码片段中…"
                      : captureMode === "scroll_video"
                        ? "浏览器录制编码中…"
                        : "网页截图采集中…"
                  : captureMode === "extract_video"
                    ? "嗅探内嵌视频"
                    : captureMode === "video_clip"
                      ? "裁切并入库"
                      : captureMode === "scroll_video"
                        ? "开始网页录屏"
                        : "开始网页截图"}
              </Button>
            </div>
          </Card>

          {captureMode === "extract_video" && extractedVideos.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {extractedVideos.map((vid) => {
                const busy = importingVideoUrl === vid.url;
                return (
                  <Subcard key={vid.url} className="overflow-hidden p-0">
                    <div className="relative aspect-video bg-[var(--surface-sub)]">
                      <video
                        src={vid.url}
                        poster={vid.poster || undefined}
                        controls
                        muted
                        playsInline
                        preload="metadata"
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="space-y-2 p-3">
                      <div className="truncate text-[13px] font-semibold text-[var(--ink)]">
                        {vid.title || "网页视频"}
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-[var(--muted)]">
                        {vid.url}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--edge)] pt-2">
                        <div className="flex items-center gap-1.5">
                          {targetSceneId && onApplyAsset ? (
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={Boolean(importingVideoUrl)}
                              onClick={() => void handleImportExtractedVideo(vid, true)}
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5" />
                              )}
                              导入并用到此幕
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant={targetSceneId ? "secondary" : "primary"}
                            disabled={Boolean(importingVideoUrl)}
                            onClick={() => void handleImportExtractedVideo(vid, false)}
                          >
                            {busy && !targetSceneId ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Upload className="h-3.5 w-3.5" />
                            )}
                            导入素材库
                          </Button>
                        </div>
                      </div>
                    </div>
                  </Subcard>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
