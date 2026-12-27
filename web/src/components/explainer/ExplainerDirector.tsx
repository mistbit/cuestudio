import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderPlus, GitBranch, Paperclip, Radar, Settings2, Sparkles, X } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi, explainerUploadMedia } from "../../lib/api";
import {
  extractEpisodeNumber,
  formatExplainerJobBadge,
  isExplainerJobLive,
} from "../../lib/explainer";
import { cn } from "../../lib/format";
import type {
  ExplainerDetail,
  ExplainerEditorialPreset,
  ExplainerJob,
  ExplainerTopicItem,
} from "../../lib/types";
import { Button, Switch } from "../ui/Primitives";
import { ExplainerTopicDrawer } from "./ExplainerTopicDrawer";

const AUTO_BUILD_STORAGE_KEY = "cuestudio_explainer_auto_build";

const RESERVED_GH_OWNERS = new Set([
  "trending",
  "topics",
  "explore",
  "search",
  "settings",
  "marketplace",
  "sponsors",
  "orgs",
  "organizations",
  "features",
  "pricing",
  "login",
  "signup",
  "issues",
  "pulls",
  "notifications",
  "collections",
  "events",
  "about",
]);

function parseGithubRepoInput(
  raw: string,
): { owner: string; repo: string; fullName: string; url: string } | null {
  const text = raw.trim();
  if (!text) return null;

  const shorthand = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(text);
  if (shorthand) {
    const owner = shorthand[1];
    const repo = shorthand[2].replace(/\.git$/i, "");
    if (owner && repo && !RESERVED_GH_OWNERS.has(owner.toLowerCase())) {
      return {
        owner,
        repo,
        fullName: `${owner}/${repo}`,
        url: `https://github.com/${owner}/${repo}`,
      };
    }
  }

  const re = /(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const owner = m[1];
    const repo = m[2].replace(/\.git$/i, "");
    if (!owner || !repo || RESERVED_GH_OWNERS.has(owner.toLowerCase())) continue;
    return {
      owner,
      repo,
      fullName: `${owner}/${repo}`,
      url: `https://github.com/${owner}/${repo}`,
    };
  }
  return null;
}

const QUICK_CHIPS = {
  revise: [
    {
      label: "精简台词加快节奏",
      prompt: "把整体台词节奏压得更紧凑有力，减少铺垫，每句控制在 25 字以内",
    },
    {
      label: "加柱状图对比",
      prompt: "新增一幕概率柱状图对比，直观展示模型预测候选分布差异",
    },
    {
      label: "加 3 条总结卡",
      prompt: "在结尾增加一组 3 条核心工程直觉总结卡片，方便观众截图收藏",
    },
  ],
  general: [
    {
      label: "Transformer ÷√d_k",
      prompt: "为什么 Transformer 注意力计算要除以 √d_k？用反直觉现象切入再拆解原理",
    },
    {
      label: "KV Cache 10倍提速",
      prompt: "KV Cache 为什么能让大模型推理速度提升 10 倍？结合显存与重复计算讲清楚",
    },
    {
      label: "大模型幻觉原理",
      prompt: "大模型为什么会一本正经地胡说八道？从自回归概率采样原理解释幻觉",
    },
  ],
  counterintuitive: [
    {
      label: "为什么 AI 越聊越傻",
      prompt: "为什么 AI 越聊越傻？从日常长对话翻车体感破案，拆解上下文腐烂与注意力稀释，给出 3 条实用避坑直觉",
    },
    {
      label: "微信占 80G 存储黑洞",
      prompt: "为什么微信轻轻松松占掉手机 80G 空间？拆解聊天软件的重复文件缓存与本地存储黑洞",
    },
    {
      label: "B站 1080P 为何发糊",
      prompt: "为什么同样是 1080P，有的视频糊成马赛克，电影原盘却清晰到离谱？拆解码率与视频压缩真相",
    },
    {
      label: "AI 为何一本正经胡说",
      prompt: "大模型为什么总喜欢一本正经胡说八道？不是它爱撒谎，是自回归预测和训练奖励逼着它编",
    },
  ],
  oss_alt: [
    {
      label: "LocalSend 平替传文件",
      repoUrl: "https://github.com/localsend/localsend",
      prompt: "重点对比微信压缩画质与网盘限速充会员痛点，讲清全平台免费无广告局域网秒传体验",
    },
    {
      label: "Stirling-PDF 平替付费 PDF",
      repoUrl: "https://github.com/Stirling-Tools/Stirling-PDF",
      prompt: "重点对比收费 PDF 软件年费会员痛点，展示本地免费隐私安全的全能 PDF 平替方案",
    },
    {
      label: "RustDesk 平替商业远控",
      repoUrl: "https://github.com/rustdesk/rustdesk",
      prompt: "重点对比商业远程桌面限速与广告弹窗痛点，讲清免费开源、隐私安全与自建中继优势",
    },
    {
      label: "5 个平替收费软件合集",
      repoUrl: "",
      prompt: "告别高价会员和流氓弹窗！盘点 5 款真正免费无广告的 GitHub 开源平替神器（覆盖 PDF、传文件、远控、录屏、下载），给出一张可直接抄作业的对比清单",
    },
  ],
  github: [
    {
      label: "astral-sh/uv",
      repoUrl: "https://github.com/astral-sh/uv",
      prompt: "重点讲清 Rust 实现为何比 pip 快 10-100 倍以及与 poetry/conda 的取舍",
    },
    {
      label: "mistbit/cuestudio",
      repoUrl: "https://github.com/mistbit/cuestudio",
      prompt: "重点讲清音画强制对齐与 Remotion 分镜增量缓存流水线",
    },
    {
      label: "browser-use/browser-use",
      repoUrl: "https://github.com/browser-use/browser-use",
      prompt: "拆解 AI Agent 如何通过 DOM 抽取与视觉驱动自动化操作浏览器",
    },
  ],
};

function formatDurShort(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = sec / 60;
  return Number.isInteger(mins) ? `${mins}m` : `${mins.toFixed(1)}m`;
}

interface ExplainerDirectorProps {
  topicDrawerOpen?: boolean;
  onTopicDrawerOpenChange?: (open: boolean) => void;
}

export function ExplainerDirector({
  topicDrawerOpen,
  onTopicDrawerOpenChange,
}: ExplainerDirectorProps = {}) {
  const {
    explainerMeta,
    activeExplainerSeries,
    explainerDetail,
    explainerScript,
    explainerDirty,
    explainerCurrentId,
    explainerJobs,
    explainerSidebarItems,
    explainerPromptIntent,
    saveExplainerScript,
    selectExplainerEpisode,
    loadExplainerOverview,
    trackExplainerJob,
    setExplainerSubtab,
    setExplainerCreateOpen,
    navigateToView,
    notice,
  } = useStudio();

  const [promptMode, setPromptMode] = useState<"new" | "revise">(() =>
    explainerScript ? "revise" : "new",
  );
  const [promptText, setPromptText] = useState("");
  const [repoInput, setRepoInput] = useState("");
  const [durationSec, setDurationSec] = useState(
    () => activeExplainerSeries.default_duration_sec || 180,
  );
  const [speaker, setSpeaker] = useState("");
  const [visualStyle, setVisualStyle] = useState<"studio" | "classic">(
    () => activeExplainerSeries.default_visual_style || "studio",
  );
  const [studioCharacter, setStudioCharacter] = useState(
    () => activeExplainerSeries.default_studio_character || "momo",
  );
  const [studioMascot, setStudioMascot] = useState(
    () => activeExplainerSeries.default_studio_mascot !== false,
  );
  const [studioTransitions, setStudioTransitions] = useState(
    () => activeExplainerSeries.default_studio_transitions !== false,
  );
  const [editorialPreset, setEditorialPreset] = useState<ExplainerEditorialPreset>(
    () => activeExplainerSeries.editorial_preset || "default",
  );
  const [autoBuild, setAutoBuildState] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(AUTO_BUILD_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [autoSourceMedia, setAutoSourceMedia] = useState(true);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const setAutoBuild = useCallback((next: boolean) => {
    setAutoBuildState(next);
    try {
      window.localStorage.setItem(AUTO_BUILD_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage failures
    }
  }, []);
  const [focused, setFocused] = useState(false);
  const [optsOpen, setOptsOpen] = useState(false);
  const [internalTopicOpen, setInternalTopicOpen] = useState(false);
  const topicOpen = topicDrawerOpen ?? internalTopicOpen;
  const setTopicOpen = useCallback(
    (next: boolean) => {
      if (onTopicDrawerOpenChange) {
        onTopicDrawerOpenChange(next);
      } else {
        setInternalTopicOpen(next);
      }
    },
    [onTopicDrawerOpenChange],
  );

  const dockRef = useRef<HTMLDivElement | null>(null);
  const repoInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const initializedRef = useRef(false);

  const speakers = explainerMeta?.volc_speakers || [];
  const studioCharacters = explainerMeta?.studio_characters?.length
    ? explainerMeta.studio_characters
    : [
        {
          id: "momo",
          label: "Momo · 暖阳书桌主播（内置）",
          description: "",
          has_host: true,
          has_chibi: true,
        },
      ];

  useEffect(() => {
    if (!initializedRef.current && explainerScript) {
      initializedRef.current = true;
      setPromptMode("revise");
    } else if (!explainerScript) {
      setPromptMode("new");
    }
  }, [explainerScript]);

  useEffect(() => {
    setRepoInput("");
    setDurationSec(activeExplainerSeries.default_duration_sec || 180);
    setVisualStyle(activeExplainerSeries.default_visual_style || "studio");
    setStudioCharacter(activeExplainerSeries.default_studio_character || "momo");
    setStudioMascot(activeExplainerSeries.default_studio_mascot !== false);
    setStudioTransitions(activeExplainerSeries.default_studio_transitions !== false);
    setEditorialPreset(activeExplainerSeries.editorial_preset || "default");
  }, [
    activeExplainerSeries.id,
    activeExplainerSeries.editorial_preset,
    activeExplainerSeries.default_duration_sec,
    activeExplainerSeries.default_visual_style,
    activeExplainerSeries.default_studio_character,
    activeExplainerSeries.default_studio_mascot,
    activeExplainerSeries.default_studio_transitions,
  ]);

  useEffect(() => {
    if (!speaker && explainerScript?.default_speaker) {
      setSpeaker(explainerScript.default_speaker);
    } else if (!speaker && speakers.length) {
      setSpeaker(speakers[0].id);
    }
  }, [explainerScript?.default_speaker, speaker, speakers]);

  // Auto-resize floating prompt textarea smoothly across edits and container resizes
  const syncPromptHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(120, Math.max(26, el.scrollHeight))}px`;
  }, []);

  useLayoutEffect(() => {
    syncPromptHeight();
  }, [promptText, syncPromptHeight]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncPromptHeight());
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncPromptHeight]);

  // Outside click closes popover & blurs suggestion strip
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setOptsOpen(false);
        setFocused(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, []);

  useEffect(() => {
    if (!explainerPromptIntent) return;
    const nextMode =
      explainerPromptIntent.mode === "revise" && explainerScript ? "revise" : "new";
    setPromptMode(nextMode);
    if (explainerPromptIntent.text !== undefined) {
      setPromptText(explainerPromptIntent.text);
    }
    if (explainerPromptIntent.repoUrl !== undefined) {
      setRepoInput(explainerPromptIntent.repoUrl);
    }
    setFocused(true);
    window.requestAnimationFrame(() => {
      if (nextMode === "new" && activeExplainerSeries.kind === "github_repo") {
        repoInputRef.current?.focus();
      } else {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          const len = ta.value.length;
          ta.setSelectionRange(len, len);
        }
      }
    });
  }, [activeExplainerSeries.kind, explainerPromptIntent, explainerScript]);

  const isRevise = promptMode === "revise" && Boolean(explainerScript);
  const isDraftStub = Boolean(
    isRevise &&
      explainerScript &&
      (/^草稿\s*/i.test(explainerScript.title || "") ||
        ((explainerScript.scenes?.length || 0) <= 1 &&
          (explainerScript.scenes?.[0]?.title || "") === "开场引入")),
  );
  const stagedAssetsCount = explainerDetail?.episode?.assets?.media_count || 0;
  const hasVideo = Boolean(explainerDetail?.episode?.assets?.video_url);
  const demoteSubmit =
    isRevise && !isDraftStub && !hasVideo && !promptText.trim() && !focused;
  const isGithubMode = !isRevise && activeExplainerSeries.kind === "github_repo";
  const activePreset: ExplainerEditorialPreset = editorialPreset || "default";
  const isOptionalGithubMode = !isRevise && !isGithubMode && activePreset === "oss_alt";
  const showRepoBar = isGithubMode || isOptionalGithubMode;
  const parsedRepo = useMemo(
    () => (showRepoBar ? parseGithubRepoInput(repoInput) : null),
    [showRepoBar, repoInput],
  );

  const handleAppendPendingFiles = useCallback(
    (incoming: FileList | File[]) => {
      const list = Array.from(incoming || []).filter((f) => f.size > 0);
      if (!list.length) return;
      setPendingFiles((prev) => [...prev, ...list]);
      setFocused(true);
      notice(`已附加 ${list.length} 份素材（发送指令后自动入库并纳入 AI 编排）`);
    },
    [notice],
  );

  const llm = explainerMeta?.llm;
  const rawModel = llm?.model || llm?.provider || "";
  const shortModel = rawModel.split("/").pop() || rawModel;
  const liveAiJobs = explainerJobs.filter(
    (j) => isExplainerJobLive(j) && j.kind === "ai_generate",
  );
  const liveAiJob =
    liveAiJobs.find((j) => j.episode_id === explainerCurrentId) ||
    liveAiJobs[0] ||
    null;

  const handleGenerate = async () => {
    const cleanPrompt = promptText.trim();
    const cleanRepoInput = repoInput.trim();
    if (isGithubMode) {
      if (!parsedRepo) {
        notice("请先粘贴有效的 GitHub 仓库链接（如 https://github.com/astral-sh/uv）");
        setFocused(true);
        repoInputRef.current?.focus();
        return;
      }
    } else if (isOptionalGithubMode && cleanRepoInput && !parsedRepo) {
      notice("GitHub 仓库链接格式有误（如 https://github.com/localsend/localsend），或留空改用主题合集");
      setFocused(true);
      repoInputRef.current?.focus();
      return;
    } else if (!parsedRepo && cleanPrompt.length < 2) {
      notice(isRevise ? "请输入修改指令" : "请先输入描述视频主题的提示词");
      setFocused(true);
      textareaRef.current?.focus();
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setOptsOpen(false);
    try {
      if (isRevise && explainerDirty) {
        await saveExplainerScript(false);
      }

      let targetEpisodeId: string | null = isRevise ? explainerScript?.episode_id || null : null;
      let overwriteDraft = isDraftStub;

      if (!isRevise && pendingFiles.length > 0) {
        const maxEpNum = explainerSidebarItems.reduce(
          (acc, it) => Math.max(acc, Number(it.episode_number || 0)),
          0,
        );
        const nextNum = maxEpNum + 1;
        const padNum = String(nextNum).padStart(2, "0");
        const suffix = Math.random().toString(36).slice(2, 6);
        const draftId = `${activeExplainerSeries.kind === "github_repo" ? "gh" : "ep"}${padNum}-draft-${suffix}`;
        const created = await explainerApi<ExplainerDetail>("episodes", {
          method: "POST",
          body: {
            episode_id: draftId,
            episode_number: padNum,
            series_title: activeExplainerSeries.title,
            title: `草稿 EP${padNum}`,
          },
        });
        const uploadedEpisodeId: string = created.episode?.episode_id || draftId;
        targetEpisodeId = uploadedEpisodeId;
        for (const f of pendingFiles) {
          await explainerUploadMedia(uploadedEpisodeId, f, {
            filename: f.name || `clipboard-${Date.now()}.png`,
          });
        }
        setPendingFiles([]);
        overwriteDraft = true;
        void loadExplainerOverview(uploadedEpisodeId);
      } else if (isRevise && targetEpisodeId && pendingFiles.length > 0) {
        const existingEpisodeId: string = targetEpisodeId;
        for (const f of pendingFiles) {
          await explainerUploadMedia(existingEpisodeId, f, {
            filename: f.name || `clipboard-${Date.now()}.png`,
          });
        }
        setPendingFiles([]);
      }

      const effectiveNewFlow = !isRevise || isDraftStub;
      const hasBoundRepo = Boolean(showRepoBar && parsedRepo);
      const job = await explainerApi<ExplainerJob>("generate", {
        method: "POST",
        body: {
          prompt: hasBoundRepo ? cleanPrompt || parsedRepo!.url : cleanPrompt,
          mode: effectiveNewFlow ? "new" : "revise",
          episode_id: targetEpisodeId,
          repo_url: hasBoundRepo ? parsedRepo!.url : null,
          series_id: effectiveNewFlow ? activeExplainerSeries.id : undefined,
          series_title: effectiveNewFlow ? activeExplainerSeries.title : undefined,
          editorial_preset: effectiveNewFlow ? activePreset : undefined,
          target_duration_sec: durationSec,
          speaker: speaker || null,
          visual_style: effectiveNewFlow ? visualStyle : undefined,
          studio_character: effectiveNewFlow ? studioCharacter : undefined,
          studio_mascot: effectiveNewFlow ? studioMascot : undefined,
          studio_transitions: effectiveNewFlow ? studioTransitions : undefined,
          auto_source_media: autoSourceMedia,
          overwrite_draft: overwriteDraft,
          auto_build: autoBuild,
        },
      });
      setPromptText("");
      if (showRepoBar) setRepoInput("");
      setFocused(false);
      trackExplainerJob(job, { focusEpisode: effectiveNewFlow });
      const epNum = extractEpisodeNumber(job.episode_id, job.episode_number);
      if (!isRevise && explainerDirty) {
        notice(`已创建 EP${epNum} 后台任务（左侧剧集列表可查看），当前脚本有未保存改动`);
      } else if (effectiveNewFlow) {
        notice(
          autoBuild
            ? `已启动 EP${epNum}（${activeExplainerSeries.title}）AI 配料并渲染成片`
            : `已启动 EP${epNum}（${activeExplainerSeries.title}）AI 编排剧本`,
        );
      } else {
        notice(
          autoBuild
            ? `已启动 EP${epNum} 改写与增量渲染`
            : `已启动 EP${epNum} 剧本改写`,
        );
      }
    } catch (err) {
      notice(err instanceof Error ? err.message : "启动 AI 导演失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelectTopic = useCallback(
    (topic: ExplainerTopicItem) => {
      const willShowRepoBar =
        activeExplainerSeries.kind === "github_repo" || activePreset === "oss_alt";
      setPromptMode("new");
      if (topic.repo_url && willShowRepoBar) {
        setRepoInput(topic.repo_url);
        setPromptText(topic.prompt);
      } else if (topic.repo_url) {
        setRepoInput("");
        setPromptText(
          topic.prompt.includes(topic.repo_url)
            ? topic.prompt
            : `${topic.prompt}\n参考仓库：${topic.repo_url}`,
        );
      } else {
        if (willShowRepoBar) setRepoInput("");
        setPromptText(topic.prompt);
      }
      if (topic.recommended_duration_sec) {
        setDurationSec(topic.recommended_duration_sec);
      }
      setTopicOpen(false);
      setFocused(true);
      notice(`已填入选题「${topic.title}」（已切换为新建一集，可直接微调或发送）`);
      window.requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          const len = ta.value.length;
          ta.setSelectionRange(len, len);
        }
      });
    },
    [activeExplainerSeries.kind, activePreset, notice, setTopicOpen],
  );

  const handleDirectGenerateTopic = useCallback(
    async (topic: ExplainerTopicItem) => {
      try {
        const parsedTopicRepo = topic.repo_url ? parseGithubRepoInput(topic.repo_url) : null;
        const job = await explainerApi<ExplainerJob>("generate", {
          method: "POST",
          body: {
            prompt: topic.prompt || topic.title,
            mode: "new",
            repo_url: parsedTopicRepo ? parsedTopicRepo.url : null,
            series_id: activeExplainerSeries.id,
            series_title: activeExplainerSeries.title,
            editorial_preset: activePreset,
            target_duration_sec: topic.recommended_duration_sec || durationSec,
            speaker: speaker || null,
            visual_style: visualStyle,
            studio_character: studioCharacter,
            studio_mascot: studioMascot,
            studio_transitions: studioTransitions,
            auto_source_media: autoSourceMedia,
            auto_build: autoBuild,
          },
        });
        setTopicOpen(false);
        trackExplainerJob(job, { focusEpisode: true });
        const epNum = extractEpisodeNumber(job.episode_id, job.episode_number);
        notice(
          autoBuild
            ? `已根据推荐选题启动 EP${epNum}（${activeExplainerSeries.title}）AI 配料并渲染成片`
            : `已根据推荐选题启动 EP${epNum}（${activeExplainerSeries.title}）AI 编排剧本`,
        );
      } catch (err) {
        notice(err instanceof Error ? err.message : "启动选题生成失败");
      }
    },
    [
      activeExplainerSeries.id,
      activeExplainerSeries.title,
      activePreset,
      autoBuild,
      autoSourceMedia,
      durationSec,
      notice,
      setTopicOpen,
      speaker,
      studioCharacter,
      studioMascot,
      studioTransitions,
      trackExplainerJob,
      visualStyle,
    ],
  );

  const showQuickChips =
    focused && (showRepoBar ? !repoInput.trim() && !promptText.trim() : !promptText.trim());

  return (
    <div
      ref={dockRef}
      id="exp-prompt-hero"
      className="sticky bottom-4 z-20 mx-auto mt-5 w-full max-w-[760px]"
    >
      {/* Floating Settings Popover (opens upwards above bar) */}
      {optsOpen && (
        <div className="apple-card apple-fade absolute right-0 bottom-full mb-2 w-72 space-y-3 p-3.5 shadow-xl">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-semibold text-[var(--ink)]">生成参数</span>
            {llm?.ready ? (
              <span
                title={rawModel}
                className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--muted)]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--green-dot)]" />
                <span className="max-w-[140px] truncate">{shortModel}</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => navigateToView("environment", { envTab: "llm" })}
                className="text-[11px] font-semibold text-[var(--amber)] hover:underline"
              >
                配置模型 Key →
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="text-[var(--muted)]">目标时长</span>
            <select
              value={durationSec}
              onChange={(e) => setDurationSec(Number(e.target.value))}
              aria-label="目标时长"
              className="apple-input w-36 py-1 text-[12px]"
            >
              <option value={45}>45 秒（速览）</option>
              <option value={60}>1 分钟（精简）</option>
              <option value={120}>2 分钟（标准）</option>
              <option value={180}>3 分钟（深度）</option>
              <option value={240}>4 分钟（专题）</option>
              <option value={300}>5 分钟（完整）</option>
              <option value={420}>7 分钟（长视频）</option>
            </select>
          </div>

          {!isRevise && (
            <>
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--muted)]">叙事策略</span>
                <select
                  value={editorialPreset}
                  onChange={(e) =>
                    setEditorialPreset(e.target.value as ExplainerEditorialPreset)
                  }
                  aria-label="叙事策略"
                  className="apple-input w-36 py-1 text-[12px]"
                >
                  <option value="default">标准深度科普</option>
                  <option value="counterintuitive">反直觉破案向</option>
                  <option value="oss_alt">开源平替省钱向</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[var(--muted)]">画面风格</span>
                <select
                  value={visualStyle}
                  onChange={(e) => {
                    const next = e.target.value as "studio" | "classic";
                    setVisualStyle(next);
                    if (next === "classic") {
                      setStudioMascot(false);
                      setStudioTransitions(false);
                    } else {
                      setStudioMascot(true);
                      setStudioTransitions(true);
                    }
                  }}
                  aria-label="画面风格"
                  className="apple-input w-36 py-1 text-[12px]"
                >
                  <option value="studio">精装动漫演播室</option>
                  <option value="classic">经典暖白手记</option>
                </select>
              </div>

              {visualStyle === "studio" && (
                <>
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="text-[var(--muted)]">主播角色包</span>
                    <select
                      value={studioCharacter}
                      onChange={(e) => setStudioCharacter(e.target.value || "momo")}
                      aria-label="主播角色包"
                      className="apple-input w-36 py-1 text-[12px]"
                    >
                      {studioCharacters.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <label className="flex cursor-pointer items-center justify-between text-[12px]">
                    <span className="text-[var(--muted)]">角落 Q 版贴纸</span>
                    <Switch checked={studioMascot} onChange={setStudioMascot} />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between text-[12px]">
                    <span className="text-[var(--muted)]">平滑画面转场</span>
                    <Switch checked={studioTransitions} onChange={setStudioTransitions} />
                  </label>
                </>
              )}
            </>
          )}

          {!isRevise && speakers.length > 0 && (
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="text-[var(--muted)]">配音音色</span>
              <select
                value={speaker}
                onChange={(e) => setSpeaker(e.target.value)}
                aria-label="配音音色"
                className="apple-input w-32 py-1 text-[12px]"
              >
                {speakers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <label className="flex cursor-pointer items-center justify-between gap-2 text-[12px]">
            <div>
              <div className="text-[var(--ink-2)]">AI 自动搜配素材</div>
              <div className="text-[10.5px] text-[var(--muted)]">
                无指定图时检索开源库、arXiv 与网页截图
              </div>
            </div>
            <Switch checked={autoSourceMedia} onChange={setAutoSourceMedia} />
          </label>

          <label className="flex cursor-pointer items-center justify-between text-[12px]">
            <span className="text-[var(--muted)]">生成后自动渲染成片</span>
            <Switch checked={autoBuild} onChange={setAutoBuild} />
          </label>
        </div>
      )}

      {/* Floating Glass Pill Dock */}
      <div
        className={cn(
          "apple-glass rounded-[20px] border transition-shadow",
          focused
            ? "border-[var(--accent)] shadow-[0_14px_44px_rgba(0,122,255,0.14)]"
            : "border-[var(--edge-strong)] shadow-[0_12px_36px_rgba(0,0,0,0.12)] dark:shadow-[0_16px_44px_rgba(0,0,0,0.5)]",
        )}
      >
        {/* Active AI job progress line */}
        {liveAiJob && (
          <div className="flex items-center gap-2 border-b border-[var(--edge)] px-4 py-1.5 text-[11.5px]">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" />
            <span className="shrink-0 font-semibold text-[var(--accent-text)]">
              EP{extractEpisodeNumber(liveAiJob.episode_id, liveAiJob.episode_number)} ·{" "}
              {formatExplainerJobBadge(liveAiJob)}
            </span>
            {liveAiJob.logs?.length ? (
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--muted)]">
                {liveAiJob.logs[liveAiJob.logs.length - 1]}
              </span>
            ) : null}
            {liveAiJob.episode_id !== explainerCurrentId && (
              <button
                type="button"
                onClick={() => void selectExplainerEpisode(liveAiJob.episode_id)}
                className="ml-auto shrink-0 font-semibold text-[var(--accent-text)] hover:underline"
              >
                查看
              </button>
            )}
          </div>
        )}

        {/* Pre-staged media visibility & pending attachments bar */}
        {((isRevise && stagedAssetsCount > 0) || pendingFiles.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--edge)] bg-[var(--surface-sub)]/45 px-3.5 py-1.5 text-[11px]">
            {isRevise && stagedAssetsCount > 0 && (
              <button
                type="button"
                onClick={() => setExplainerSubtab("media")}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-medium text-[var(--accent-text)] transition hover:brightness-95"
                title="查看或编辑本集前置素材与 AI 用途备注"
              >
                <Sparkles className="h-3 w-3" />
                <span>已备 {stagedAssetsCount} 份素材（AI 可见）</span>
              </button>
            )}
            {isDraftStub && (
              <span className="rounded-full bg-[var(--amber-soft)] px-2 py-0.5 font-medium text-[var(--amber)]">
                草稿模式 · 将基于素材整集规划
              </span>
            )}
            {pendingFiles.map((file, idx) => (
              <span
                key={`${file.name}-${idx}`}
                className="inline-flex max-w-[190px] items-center gap-1 rounded-full border border-[var(--edge)] bg-[var(--surface)] px-2 py-0.5 text-[var(--ink-2)]"
              >
                <Paperclip className="h-3 w-3 shrink-0 text-[var(--muted)]" />
                <span className="truncate font-mono text-[10.5px]">{file.name}</span>
                <button
                  type="button"
                  aria-label={`移除附件 ${file.name}`}
                  onClick={() =>
                    setPendingFiles((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="ml-0.5 text-[var(--muted)] hover:text-[var(--red)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Explicit or optional GitHub URL bar when active series is github_repo or oss_alt */}
        {showRepoBar && (
          <div className="flex items-center gap-2 border-b border-[var(--edge)] bg-[var(--surface-sub)]/60 px-3.5 py-2">
            <GitBranch
              className={cn(
                "h-3.5 w-3.5 shrink-0",
                isOptionalGithubMode ? "text-[#34c759]" : "text-[#ff9500]",
              )}
            />
            <input
              ref={repoInputRef}
              type="text"
              value={repoInput}
              onFocus={() => setFocused(true)}
              onChange={(e) => setRepoInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleGenerate();
                }
              }}
              placeholder={
                isOptionalGithubMode
                  ? "可选：粘贴单个 GitHub 仓库做单品平替拆解，留空则按下方主题生成平替合集"
                  : "粘贴 GitHub 仓库链接（如 https://github.com/astral-sh/uv）"
              }
              aria-label="GitHub 仓库链接"
              className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-[var(--ink)] placeholder:font-sans placeholder:text-[var(--muted)] focus:outline-none"
            />
            {parsedRepo ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--green-soft)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--green)]">
                ✓ {parsedRepo.fullName}
              </span>
            ) : (
              <span className="shrink-0 text-[10.5px] font-medium text-[var(--muted)]">
                {isOptionalGithubMode ? "单品链接可选" : activeExplainerSeries.title}
              </span>
            )}
          </div>
        )}

        {/* Suggestion chips when focused & empty */}
        {showQuickChips && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--edge)] px-3.5 py-2">
            {isGithubMode
              ? QUICK_CHIPS.github.map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    onClick={() => {
                      setRepoInput(c.repoUrl);
                      setPromptText(c.prompt);
                      textareaRef.current?.focus();
                    }}
                    className="rounded-full border border-[var(--edge)] bg-[var(--surface)]/80 px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-2)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                  >
                    {c.label}
                  </button>
                ))
              : !isRevise && activePreset === "oss_alt"
                ? QUICK_CHIPS.oss_alt.map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      onClick={() => {
                        setRepoInput(c.repoUrl);
                        setPromptText(c.prompt);
                        textareaRef.current?.focus();
                      }}
                      className="rounded-full border border-[var(--edge)] bg-[var(--surface)]/80 px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                    >
                      {c.label}
                    </button>
                  ))
                : (isRevise
                    ? QUICK_CHIPS.revise
                    : activePreset === "counterintuitive"
                      ? QUICK_CHIPS.counterintuitive
                      : QUICK_CHIPS.general
                  ).map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    onClick={() => {
                      setPromptText(c.prompt);
                      textareaRef.current?.focus();
                    }}
                    className="rounded-full border border-[var(--edge)] bg-[var(--surface)]/80 px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                  >
                    {c.label}
                  </button>
                ))}
            <button
              type="button"
              onClick={() => {
                if (isRevise && explainerScript) {
                  setExplainerSubtab("media");
                } else {
                  setExplainerCreateOpen(true);
                }
              }}
              className="ml-auto inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--edge-strong)] bg-[var(--surface-sub)]/70 px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)] transition hover:border-[var(--accent)]"
            >
              <FolderPlus className="h-3 w-3" />
              <span>先去备素材…</span>
            </button>
          </div>
        )}

        {/* Two-Row Spacious Composer */}
        <div className="space-y-1">
          <div className="px-3.5 pt-2.5 pb-0.5">
            <textarea
              ref={textareaRef}
              rows={1}
              value={promptText}
              onFocus={() => setFocused(true)}
              onChange={(e) => setPromptText(e.target.value)}
              onPaste={(e) => {
                const items = e.clipboardData?.items;
                if (!items) return;
                const pasted: File[] = [];
                for (let i = 0; i < items.length; i++) {
                  const it = items[i];
                  if (it.kind === "file" && it.type.startsWith("image/")) {
                    const blob = it.getAsFile();
                    if (blob) {
                      const ext = it.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
                      pasted.push(
                        new File([blob], `clipboard-${Date.now()}.${ext}`, { type: it.type }),
                      );
                    }
                  }
                }
                if (pasted.length > 0) {
                  e.preventDefault();
                  handleAppendPendingFiles(pasted);
                }
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (
                  ((e.metaKey || e.ctrlKey) && e.key === "Enter") ||
                  (e.key === "Enter" && !e.shiftKey)
                ) {
                  e.preventDefault();
                  void handleGenerate();
                }
              }}
              placeholder={
                isDraftStub
                  ? "本集已准备草稿，输入科普主题并按 Enter，AI 将围绕已备素材整集生成…"
                  : isRevise
                    ? "告诉 AI 怎么微调这一集剧本…（支持 ⌘V 贴图，Enter 发送）"
                    : isGithubMode
                      ? "补充讲解侧重点（可选，如：重点讲架构原理与选型对比）…"
                      : activePreset === "oss_alt"
                        ? "输入要平替的收费软件/痛点主题，或上方粘贴单个 GitHub 仓库链接（Enter 发送）…"
                        : activePreset === "counterintuitive"
                          ? "输入反常识现象或日常科技痛点（如：为什么 AI 越聊越傻？Enter 发送）…"
                          : `在「${activeExplainerSeries.title}」新建一集：输入主题或 ⌘V 贴图（Enter 发送）…`
              }
              className="w-full resize-none overflow-hidden border-0 bg-transparent text-[13px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <div
                role="tablist"
                aria-label="AI 导演模式"
                className="inline-flex shrink-0 items-center rounded-full bg-[var(--seg-track)] p-0.5 text-[11.5px]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isRevise}
                  disabled={!explainerScript}
                  onClick={() => explainerScript && setPromptMode("revise")}
                  className={cn(
                    "rounded-full px-2.5 py-1 transition disabled:opacity-40",
                    isRevise
                      ? "bg-[var(--seg-active)] font-semibold text-[var(--ink)] shadow-xs"
                      : "text-[var(--muted)] hover:text-[var(--ink)]",
                  )}
                >
                  改当前集
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={!isRevise}
                  onClick={() => setPromptMode("new")}
                  className={cn(
                    "rounded-full px-2.5 py-1 transition",
                    !isRevise
                      ? "bg-[var(--seg-active)] font-semibold text-[var(--ink)] shadow-xs"
                      : "text-[var(--muted)] hover:text-[var(--ink)]",
                  )}
                >
                  新建一集
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,video/mp4,video/webm,video/quicktime,.mov,.mp4,.webm"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    handleAppendPendingFiles(e.target.files);
                    e.target.value = "";
                  }
                }}
              />
              <button
                type="button"
                aria-label="附加前置图片或视频素材"
                title="附加本地图片/视频（或直接 ⌘V 粘贴截图）"
                onClick={() => fileInputRef.current?.click()}
                className={cn(
                  "relative inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                  pendingFiles.length > 0 &&
                    "bg-[var(--accent-soft)] text-[var(--accent-text)]",
                )}
              >
                <Paperclip className="h-3.5 w-3.5" />
                {pendingFiles.length > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[9.5px] font-bold text-white">
                    {pendingFiles.length}
                  </span>
                )}
              </button>

              <div
                role="group"
                aria-label="生成流程模式"
                className="inline-flex shrink-0 items-center rounded-full bg-[var(--seg-track)] p-0.5 text-[11px]"
              >
                <button
                  type="button"
                  aria-pressed={!autoBuild}
                  onClick={() => setAutoBuild(false)}
                  className={cn(
                    "rounded-full px-2 py-1 transition",
                    !autoBuild
                      ? "bg-[var(--seg-active)] font-semibold text-[var(--ink)] shadow-xs"
                      : "text-[var(--muted)] hover:text-[var(--ink)]",
                  )}
                >
                  先出剧本
                </button>
                <button
                  type="button"
                  aria-pressed={autoBuild}
                  onClick={() => setAutoBuild(true)}
                  className={cn(
                    "rounded-full px-2 py-1 transition",
                    autoBuild
                      ? "bg-[var(--seg-active)] font-semibold text-[var(--ink)] shadow-xs"
                      : "text-[var(--muted)] hover:text-[var(--ink)]",
                  )}
                >
                  直接出片
                </button>
              </div>

              {!isRevise && activePreset !== "default" && (
                <button
                  type="button"
                  onClick={() => setOptsOpen(true)}
                  title="点击切换本集 B 站叙事策略"
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold transition",
                    activePreset === "counterintuitive"
                      ? "bg-[#ff3b30]/12 text-[#ff3b30] hover:bg-[#ff3b30]/18"
                      : "bg-[#34c759]/14 text-[#1f9d45] hover:bg-[#34c759]/22 dark:text-[#4ade80]",
                  )}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      background:
                        activePreset === "counterintuitive" ? "#ff3b30" : "#34c759",
                    }}
                  />
                  <span>
                    {activePreset === "counterintuitive" ? "反直觉破案" : "开源平替"}
                  </span>
                </button>
              )}

              <button
                type="button"
                id="exp-topic-radar-btn"
                onClick={() => {
                  setOptsOpen(false);
                  setTopicOpen(true);
                }}
                title="结合实时热点分析，让 AI 推荐爆款选题并评分"
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full border border-[var(--edge)] bg-[var(--surface)]/85 px-2.5 text-[11px] font-semibold text-[var(--accent-text)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]",
                  topicOpen && "border-[var(--accent)] bg-[var(--accent-soft)]",
                )}
              >
                <Radar className="h-3.5 w-3.5" />
                <span>AI 选题</span>
              </button>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-label="生成参数设置"
                title="时长 / 音色 / AI 搜素材 / 模型参数"
                onClick={() => setOptsOpen((v) => !v)}
                className={cn(
                  "inline-flex h-8 items-center justify-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium tabular-nums text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]",
                  optsOpen && "bg-[var(--accent-soft)] text-[var(--accent-text)]",
                )}
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>{formatDurShort(durationSec)}</span>
              </button>

              <Button
                size="sm"
                variant={demoteSubmit ? "secondary" : "primary"}
                pill
                disabled={submitting}
                onClick={handleGenerate}
                className="h-8 px-3.5"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {isDraftStub
                    ? autoBuild
                      ? "按素材出片"
                      : "按素材出稿"
                    : isRevise
                      ? autoBuild
                        ? "改写并出片"
                        : "改写脚本"
                      : autoBuild
                        ? "生成并出片"
                        : "生成脚本"}
                </span>
              </Button>
            </div>
          </div>
        </div>
      </div>

      <ExplainerTopicDrawer
        open={topicOpen}
        onClose={() => setTopicOpen(false)}
        series={activeExplainerSeries}
        llmReady={Boolean(llm?.ready)}
        llmModel={rawModel}
        autoBuild={autoBuild}
        onOpenLlmSettings={() => {
          setTopicOpen(false);
          navigateToView("environment", { envTab: "llm" });
        }}
        onSelectTopic={handleSelectTopic}
        onDirectGenerateTopic={handleDirectGenerateTopic}
        onNotice={notice}
      />
    </div>
  );
}
