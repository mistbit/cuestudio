import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { normalizeEnvTab } from "../components/environment/types";
import { ApiError, batchApi, explainerApi, newsApi, rootApi } from "../lib/api";
import { dateLabel } from "../lib/format";
import {
  buildExplainerSidebarItems,
  type ExplainerSidebarItem,
  filterSidebarItemsBySeries,
  getActiveExplainerJob,
  isExplainerJobLive,
  isExplainerScriptReady,
} from "../lib/explainer";
import {
  buildNewsSidebarItems,
  isNewsTaskLive,
  type NewsSidebarItem,
  resolveTaskEditionId,
  shortEditionSuffix,
} from "../lib/news";
import {
  readPendingDrafts,
  readStoredChannel,
  readStoredExplainerSeries,
  readStoredTheme,
  readStoredWorkspace,
  writePendingDrafts,
  writeStoredChannel,
  writeStoredExplainerSeries,
  writeStoredTheme,
  writeStoredWorkspace,
} from "../lib/storage";
import type {
  BatchActiveCounts,
  BatchPlan,
  ChannelInfo,
  EditionData,
  EditionSummary,
  EnvCard,
  EnvTabId,
  ExplainerCheckReport,
  ExplainerDetail,
  ExplainerEpisodeSummary,
  ExplainerJob,
  ExplainerMeta,
  ExplainerScript,
  ExplainerSeries,
  ExplainerSubtab,
  LangCode,
  LibraryResponse,
  NewsSubtab,
  NewsViewId,
  TargetId,
  TargetProfile,
  TaskItem,
  TasksScope,
  ThemeMode,
  ViewId,
  WorkspaceId,
} from "../lib/types";

export const VIEW_LABELS: Record<ViewId, string> = {
  film: "资讯简报",
  edit: "稿件审阅",
  tasks: "任务中心",
  batch: "批量工作台",
  program: "节目与视听",
  explainer: "科普动画",
  environment: "设置与环境",
};

const CHANNEL_FALLBACK: ChannelInfo = {
  id: "ai",
  label: "AI 快讯",
  label_en: "AI Daily",
  scope: "",
  source_label: "何夕 2077 日报",
  source_kind: "hex2077",
  accent: "#007aff",
  douyin_tags: "#AI快讯 #科技资讯",
  sections: [],
  builtin: true,
};

const SERIES_FALLBACK: ExplainerSeries = {
  id: "ai-blackbox",
  title: "AI 黑盒手记",
  kind: "general",
  editorial_preset: "default",
  accent: "#007aff",
  description: "一句话生成 3–7 分钟硬核计算机与 AI 原理动画",
  default_duration_sec: 180,
  default_speaker: "",
  builtin: true,
  episodes_count: 0,
  active_jobs_count: 0,
};

function parseHash(hash: string): {
  view: ViewId;
  taskId: string | null;
  envTab: EnvTabId | null;
} {
  const clean = (hash || "").replace(/^#\/?/, "");
  if (clean.startsWith("tasks")) {
    const m = clean.match(/^tasks\/([0-9a-f]{32})$/);
    return { view: "tasks", taskId: m ? m[1] : null, envTab: null };
  }
  if (clean.startsWith("batch")) return { view: "batch", taskId: null, envTab: null };
  if (clean.startsWith("explainer")) return { view: "explainer", taskId: null, envTab: null };
  if (clean.startsWith("edit")) return { view: "edit", taskId: null, envTab: null };
  if (clean.startsWith("program")) return { view: "program", taskId: null, envTab: null };
  if (clean.startsWith("environment")) {
    const m = clean.match(/^environment\/([a-z_-]+)$/i);
    return {
      view: "environment",
      taskId: null,
      envTab: m ? normalizeEnvTab(m[1]) : "overview",
    };
  }
  return { view: "film", taskId: null, envTab: null };
}

function isNewsView(v: ViewId): v is NewsViewId {
  return v === "film" || v === "edit" || v === "program";
}

export interface ExplainerPromptIntent {
  mode: "new" | "revise";
  text?: string;
  repoUrl?: string;
  nonce: number;
}

export interface DirtyHandler {
  isDirty: () => boolean;
  title?: string;
  description?: string;
  save?: () => Promise<void>;
}

export interface ConfirmState {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
}

interface StudioContextValue {
  // Theme & Shell
  theme: ThemeMode;
  toggleTheme: () => void;
  workspace: WorkspaceId;
  view: ViewId;
  lastNewsView: NewsViewId;
  newsSubtab: NewsSubtab;
  setNewsSubtab: React.Dispatch<React.SetStateAction<NewsSubtab>>;
  switchNewsSubtab: (next: NewsSubtab) => Promise<void>;
  stageVisible: boolean;
  toggleStageVisible: () => void;
  tasksScope: TasksScope;
  setTasksScope: React.Dispatch<React.SetStateAction<TasksScope>>;
  selectedExplainerJobId: string | null;
  setSelectedExplainerJobId: React.Dispatch<React.SetStateAction<string | null>>;
  envTab: EnvTabId;
  setEnvTab: React.Dispatch<React.SetStateAction<EnvTabId>>;
  navigateToView: (
    next: ViewId,
    opts?: {
      taskId?: string | null;
      explainerJobId?: string | null;
      tasksScope?: TasksScope;
      newsSubtab?: NewsSubtab;
      envTab?: EnvTabId;
    },
  ) => Promise<boolean>;
  switchWorkspace: (
    next: WorkspaceId,
    opts?: {
      editionId?: string;
      newsSubtab?: NewsSubtab;
      episodeId?: string;
      subtab?: ExplainerSubtab;
    },
  ) => Promise<void>;

  // News Workspace State
  booting: boolean;
  channels: ChannelInfo[];
  channelActive: Record<string, number>;
  currentChannel: string;
  activeChannel: ChannelInfo;
  library: EditionSummary[];
  newsSidebarItems: NewsSidebarItem[];
  pendingNewsTaskId: string | null;
  selectPendingNewsTask: (taskId: string) => Promise<void>;
  dismissNewsTask: (taskId: string) => void;
  deleteNewsEdition: (
    editionId: string,
    opts?: { date?: string },
  ) => Promise<boolean>;
  deleteNewsTask: (
    taskId: string,
    opts?: { confirm?: boolean; label?: string },
  ) => Promise<boolean>;
  targets: TargetProfile[];
  edition: EditionData | null;
  currentLang: LangCode;
  selectedTarget: TargetId;
  setSelectedTarget: (t: TargetId) => void;
  selectedStoryIdx: number;
  setSelectedStoryIdx: (idx: number) => void;
  tasks: TaskItem[];
  selectedTaskId: string | null;
  setSelectedTaskId: (id: string | null) => void;
  pendingDrafts: Record<string, string>;
  draftKeyFor: (storyId: string, lang?: LangCode, editionId?: string) => string;
  getStoryDraft: (storyId: string) => string | undefined;
  setStoryDraft: (storyId: string, text: string | undefined) => void;
  hasUnsavedLang: (lang: LangCode) => boolean;
  switchChannel: (nextId: string) => Promise<void>;
  switchLang: (nextLang: LangCode) => Promise<void>;
  reloadEdition: (eid: string, retainSelection?: boolean) => Promise<void>;
  refreshAll: () => Promise<void>;
  refreshChannels: () => Promise<ChannelInfo[]>;
  syncNewsTasks: () => Promise<void>;
  syncExplainerJobs: () => Promise<void>;
  launchNewsJob: (
    payload: Record<string, unknown>,
    opts?: { openTasks?: boolean },
  ) => Promise<TaskItem>;
  setChannels: React.Dispatch<React.SetStateAction<ChannelInfo[]>>;
  newsChannelModalOpen: boolean;
  editingNewsChannel: ChannelInfo | null;
  openNewsChannelModal: (channel?: ChannelInfo | null) => void;
  closeNewsChannelModal: () => void;

  // Explainer Workspace State
  explainerMeta: ExplainerMeta | null;
  explainerSeries: ExplainerSeries[];
  currentExplainerSeriesId: string;
  activeExplainerSeries: ExplainerSeries;
  explainerSeriesItems: ExplainerSidebarItem[];
  explainerEpisodes: ExplainerEpisodeSummary[];
  explainerCurrentId: string;
  explainerDetail: ExplainerDetail | null;
  explainerScript: ExplainerScript | null;
  explainerCheck: ExplainerCheckReport | null;
  explainerDirty: boolean;
  explainerSubtab: ExplainerSubtab;
  setExplainerSubtab: (tab: ExplainerSubtab) => void;
  explainerActiveJob: ExplainerJob | null;
  explainerJobs: ExplainerJob[];
  explainerSidebarItems: ExplainerSidebarItem[];
  dismissExplainerJob: (jobId: string) => void;
  cancelExplainerJob: (jobId: string) => Promise<void>;
  deleteExplainerJob: (jobId: string) => Promise<boolean>;
  explainerPromptIntent: ExplainerPromptIntent | null;
  triggerExplainerPrompt: (opts: {
    mode: "new" | "revise";
    text?: string;
    repoUrl?: string;
  }) => void;
  explainerAdvancedOpen: boolean;
  setExplainerAdvancedOpen: React.Dispatch<React.SetStateAction<boolean>>;
  explainerCreateOpen: boolean;
  setExplainerCreateOpen: React.Dispatch<React.SetStateAction<boolean>>;
  explainerSeriesModalOpen: boolean;
  editingExplainerSeries: ExplainerSeries | null;
  openExplainerSeriesModal: (series?: ExplainerSeries | null) => void;
  closeExplainerSeriesModal: () => void;
  explainerBiliOpen: boolean;
  setExplainerBiliOpen: React.Dispatch<React.SetStateAction<boolean>>;
  loadExplainerOverview: (preferredId?: string | null) => Promise<void>;
  switchExplainerSeries: (seriesId: string) => Promise<void>;
  refreshExplainerSeries: (opts?: {
    preferredSeriesId?: string | null;
    preferredEpisodeId?: string | null;
  }) => Promise<void>;
  selectExplainerEpisode: (episodeId: string) => Promise<void>;
  deleteExplainerEpisode: (
    episodeId: string,
    opts?: { title?: string; episodeNumber?: string },
  ) => Promise<boolean>;
  updateExplainerScript: (
    updater: (prev: ExplainerScript) => ExplainerScript,
    runCheck?: boolean,
  ) => void;
  saveExplainerScript: (showToast?: boolean) => Promise<void>;
  runExplainerCheck: (announce?: boolean) => Promise<void>;
  trackExplainerJob: (job: ExplainerJob, opts?: { focusEpisode?: boolean }) => void;

  // Global Environment & UI Overlays
  envCards: EnvCard[];
  envHealthy: boolean;
  refreshEnvCards: () => Promise<void>;
  globalTasksOpen: boolean;
  setGlobalTasksOpen: React.Dispatch<React.SetStateAction<boolean>>;
  logsOpen: boolean;
  setLogsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  shortcutsOpen: boolean;
  setShortcutsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  editionDrawerOpen: boolean;
  setEditionDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  produceDrawerOpen: boolean;
  setProduceDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  coverageDrawerOpen: boolean;
  setCoverageDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  biliNewsDrawerOpen: boolean;
  setBiliNewsDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  youtubeDrawerOpen: boolean;
  setYoutubeDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  mobileSidebarOpen: boolean;
  setMobileSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  lightbox: { url: string; title: string } | null;
  setLightbox: React.Dispatch<React.SetStateAction<{ url: string; title: string } | null>>;

  // Feedback, Guards & Shortcuts
  toastMessage: string | null;
  notice: (msg: string) => void;
  confirmState: ConfirmState;
  resolveConfirm: (accepted: boolean) => void;
  confirm: (opts: Omit<ConfirmState, "open">) => Promise<boolean>;
  registerDirtyHandler: (handler: DirtyHandler | null) => void;
  speechRate: number;
  setSpeechRate: React.Dispatch<React.SetStateAction<number>>;
  // Batch Studio summary state
  batchActiveCounts: BatchActiveCounts;
  batchPinnedPlans: BatchPlan[];
  syncBatchOverview: () => Promise<void>;
}

const StudioContext = createContext<StudioContextValue | null>(null);

export function StudioProvider({ children }: { children: React.ReactNode }) {
  const initialUrl = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const urlChannel = params.get("channel") || "";
    const parsed = parseHash(window.location.hash);
    const savedWs = readStoredWorkspace();
    const ws: WorkspaceId =
      parsed.view === "explainer"
        ? "explainer"
        : (parsed.view === "environment" || parsed.view === "tasks" || parsed.view === "batch") &&
            !urlChannel &&
            savedWs === "explainer"
          ? "explainer"
          : "news";
    const initialNewsSubtab: NewsSubtab =
      parsed.view === "edit"
        ? "edit"
        : parsed.view === "program"
          ? "program"
          : "edit";
    const normalizedView: ViewId = isNewsView(parsed.view) ? "film" : parsed.view;
    const lastNews: NewsViewId = "film";
    return {
      urlChannel,
      view: normalizedView,
      taskId: parsed.taskId,
      envTab: parsed.envTab || "overview",
      ws,
      lastNews,
      initialNewsSubtab,
    };
  }, []);

  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme());
  const [workspace, setWorkspace] = useState<WorkspaceId>(initialUrl.ws);
  const [view, setView] = useState<ViewId>(initialUrl.view);
  const [lastNewsView, setLastNewsView] = useState<NewsViewId>(initialUrl.lastNews);
  const [newsSubtab, setNewsSubtab] = useState<NewsSubtab>(initialUrl.initialNewsSubtab);
  const [stageVisible, setStageVisible] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("cuestudio_stage_visible") !== "0";
    } catch {
      return true;
    }
  });
  const toggleStageVisible = useCallback(() => {
    setStageVisible((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("cuestudio_stage_visible", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);
  const [tasksScope, setTasksScope] = useState<TasksScope>("all");
  const [selectedExplainerJobId, setSelectedExplainerJobId] = useState<string | null>(null);
  const [envTab, setEnvTab] = useState<EnvTabId>(initialUrl.envTab);
  const [newsChannelModalOpen, setNewsChannelModalOpen] = useState(false);
  const [editingNewsChannel, setEditingNewsChannel] = useState<ChannelInfo | null>(null);

  const [booting, setBooting] = useState(true);
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [channelActive, setChannelActive] = useState<Record<string, number>>({});
  const [currentChannel, setCurrentChannel] = useState<string>(
    initialUrl.urlChannel || readStoredChannel() || "ai",
  );
  const [library, setLibrary] = useState<EditionSummary[]>([]);
  const [targets, setTargets] = useState<TargetProfile[]>([]);
  const [edition, setEdition] = useState<EditionData | null>(null);
  const [currentLang, setCurrentLang] = useState<LangCode>("zh");
  const [selectedTarget, setSelectedTarget] = useState<TargetId>("bilibili");
  const [selectedStoryIdx, setSelectedStoryIdx] = useState<number>(0);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [pendingNewsTaskId, setPendingNewsTaskId] = useState<string | null>(null);
  const [dismissedNewsTaskIds, setDismissedNewsTaskIds] = useState<Set<string>>(() => new Set());
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialUrl.taskId);
  const [pendingDrafts, setPendingDrafts] = useState<Record<string, string>>(() =>
    readPendingDrafts(),
  );
  const [speechRate, setSpeechRate] = useState<number>(1);

  // Explainer state
  const [explainerMeta, setExplainerMeta] = useState<ExplainerMeta | null>(null);
  const [explainerSeries, setExplainerSeries] = useState<ExplainerSeries[]>([]);
  const [currentExplainerSeriesId, setCurrentExplainerSeriesId] = useState<string>(
    () => readStoredExplainerSeries() || "ai-blackbox",
  );
  const [explainerEpisodes, setExplainerEpisodes] = useState<ExplainerEpisodeSummary[]>([]);
  const [explainerCurrentId, setExplainerCurrentId] = useState<string>("");
  const [explainerDetail, setExplainerDetail] = useState<ExplainerDetail | null>(null);
  const [explainerScript, setExplainerScript] = useState<ExplainerScript | null>(null);
  const [explainerSavedJson, setExplainerSavedJson] = useState<string>("");
  const [explainerCheck, setExplainerCheck] = useState<ExplainerCheckReport | null>(null);
  const [explainerSubtab, setExplainerSubtab] = useState<ExplainerSubtab>("outline");
  const [explainerJobs, setExplainerJobs] = useState<ExplainerJob[]>([]);
  const [dismissedExpJobIds, setDismissedExpJobIds] = useState<Set<string>>(() => new Set());
  const [explainerPromptIntent, setExplainerPromptIntent] =
    useState<ExplainerPromptIntent | null>(null);
  const [explainerAdvancedOpen, setExplainerAdvancedOpen] = useState(false);
  const [explainerCreateOpen, setExplainerCreateOpen] = useState(false);
  const [explainerSeriesModalOpen, setExplainerSeriesModalOpen] = useState(false);
  const [editingExplainerSeries, setEditingExplainerSeries] =
    useState<ExplainerSeries | null>(null);
  const [explainerBiliOpen, setExplainerBiliOpen] = useState(false);

  // Global & Overlay states
  const [envCards, setEnvCards] = useState<EnvCard[]>([]);
  const [globalTasksOpen, setGlobalTasksOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [editionDrawerOpen, setEditionDrawerOpen] = useState(false);
  const [produceDrawerOpen, setProduceDrawerOpen] = useState(false);
  const [coverageDrawerOpen, setCoverageDrawerOpen] = useState(false);
  const [biliNewsDrawerOpen, setBiliNewsDrawerOpen] = useState(false);
  const [youtubeDrawerOpen, setYoutubeDrawerOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; title: string } | null>(null);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [confirmState, setConfirmState] = useState<ConfirmState>({
    open: false,
    title: "",
    description: "",
    confirmLabel: "确认",
    destructive: false,
  });
  const confirmResolveRef = useRef<((accepted: boolean) => void) | null>(null);
  const dirtyHandlerRef = useRef<DirtyHandler | null>(null);
  const editionSeqRef = useRef(0);
  const expCheckTimerRef = useRef<number | null>(null);
  const suppressHashRef = useRef(false);
  const explainerEpisodesRef = useRef<ExplainerEpisodeSummary[]>([]);
  const explainerSeriesRef = useRef<ExplainerSeries[]>([]);
  const currentExplainerSeriesIdRef = useRef<string>(currentExplainerSeriesId);
  const explainerCurrentIdRef = useRef<string>("");
  const explainerScriptRef = useRef<ExplainerScript | null>(null);
  const explainerDirtyRef = useRef<boolean>(false);
  const explainerJobsRef = useRef<ExplainerJob[]>([]);
  const dismissedExpJobIdsRef = useRef<Set<string>>(new Set());
  const pendingNewsTaskIdRef = useRef<string | null>(null);
  const currentChannelRef = useRef<string>(currentChannel);
  const libraryRef = useRef<EditionSummary[]>([]);
  const editionRef = useRef<EditionData | null>(null);
  const selectedTaskIdRef = useRef<string | null>(selectedTaskId);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const notice = useCallback((msg: string) => {
    if (!msg) return;
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToastMessage(msg);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 3600);
  }, []);

  const confirm = useCallback((opts: Omit<ConfirmState, "open">) => {
    return new Promise<boolean>((resolve) => {
      confirmResolveRef.current = resolve;
      setConfirmState({ ...opts, open: true });
    });
  }, []);

  const resolveConfirm = useCallback((accepted: boolean) => {
    setConfirmState((prev) => ({ ...prev, open: false }));
    const fn = confirmResolveRef.current;
    confirmResolveRef.current = null;
    fn?.(accepted);
  }, []);

  const registerDirtyHandler = useCallback((handler: DirtyHandler | null) => {
    dirtyHandlerRef.current = handler;
  }, []);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === currentChannel) || channels[0] || CHANNEL_FALLBACK,
    [channels, currentChannel],
  );

  const explainerDirty = useMemo(() => {
    if (!explainerScript || !explainerSavedJson) return false;
    return JSON.stringify(explainerScript) !== explainerSavedJson;
  }, [explainerScript, explainerSavedJson]);

  const activeExplainerSeries = useMemo(
    () =>
      explainerSeries.find((s) => s.id === currentExplainerSeriesId) ||
      explainerSeries[0] ||
      SERIES_FALLBACK,
    [currentExplainerSeriesId, explainerSeries],
  );

  explainerEpisodesRef.current = explainerEpisodes;
  explainerSeriesRef.current = explainerSeries;
  currentExplainerSeriesIdRef.current = currentExplainerSeriesId;
  explainerCurrentIdRef.current = explainerCurrentId;
  explainerScriptRef.current = explainerScript;
  explainerDirtyRef.current = explainerDirty;
  explainerJobsRef.current = explainerJobs;
  dismissedExpJobIdsRef.current = dismissedExpJobIds;

  const newsSidebarItems = useMemo(
    () => buildNewsSidebarItems(library, tasks, dismissedNewsTaskIds),
    [dismissedNewsTaskIds, library, tasks],
  );
  pendingNewsTaskIdRef.current = pendingNewsTaskId;
  currentChannelRef.current = currentChannel;
  libraryRef.current = library;
  editionRef.current = edition;
  selectedTaskIdRef.current = selectedTaskId;

  const explainerSidebarItems = useMemo(
    () =>
      buildExplainerSidebarItems(
        explainerEpisodes,
        explainerJobs,
        dismissedExpJobIds,
      ),
    [dismissedExpJobIds, explainerEpisodes, explainerJobs],
  );

  const explainerSeriesItems = useMemo(
    () => filterSidebarItemsBySeries(explainerSidebarItems, activeExplainerSeries.title),
    [activeExplainerSeries.title, explainerSidebarItems],
  );

  useEffect(() => {
    if (activeExplainerSeries?.id) {
      writeStoredExplainerSeries(activeExplainerSeries.id);
    }
  }, [activeExplainerSeries?.id]);

  const explainerActiveJob = useMemo(
    () => getActiveExplainerJob(explainerJobs, explainerCurrentId, dismissedExpJobIds),
    [dismissedExpJobIds, explainerCurrentId, explainerJobs],
  );

  const envHealthy = useMemo(() => {
    if (!envCards.length) return true;
    return envCards.filter((r) => !r.optional).every((r) => r.ready && !r.degraded);
  }, [envCards]);

  // Apply theme to DOM
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
    writeStoredTheme(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      notice(next === "dark" ? "已切换至深色模式" : "已切换至浅色模式");
      return next;
    });
  }, [notice]);

  // Sync body attributes, URL, and document title
  useEffect(() => {
    document.body.dataset.view = view;
    document.body.dataset.workspace = workspace;
    document.body.dataset.channel = activeChannel.id;
    writeStoredWorkspace(workspace);
    writeStoredChannel(currentChannel);

    const url = new URL(window.location.href);
    if (workspace === "news" && currentChannel && currentChannel !== "ai") {
      url.searchParams.set("channel", currentChannel);
    } else {
      url.searchParams.delete("channel");
    }
    const nextHash =
      view === "tasks"
        ? "#tasks" + (selectedTaskId ? "/" + selectedTaskId : "")
        : view === "environment"
          ? "#environment" + (envTab && envTab !== "overview" ? "/" + envTab : "")
          : view === "film"
            ? newsSubtab === "program"
              ? "#program"
              : newsSubtab === "publish"
                ? "#film"
                : ""
            : "#" + view;
    url.hash = nextHash;
    const targetUrl = url.pathname + url.search + url.hash;
    if (window.location.pathname + window.location.search + window.location.hash !== targetUrl) {
      suppressHashRef.current = true;
      window.history.replaceState(null, "", targetUrl);
      window.requestAnimationFrame(() => {
        suppressHashRef.current = false;
      });
    }

    if (view === "environment") {
      document.title = "CueStudio · 设置与环境";
    } else if (view === "tasks") {
      document.title = "CueStudio · 任务中心";
    } else if (view === "batch") {
      document.title = "CueStudio · 批量工作台";
    } else if (workspace === "explainer") {
      const currentItem = explainerSidebarItems.find(
        (i) => i.episode_id === explainerCurrentId,
      );
      const epNum = explainerScript?.episode_number || currentItem?.episode_number || "";
      const epTitle = explainerScript?.title || currentItem?.title || "";
      document.title = epNum
        ? `CueStudio · EP${epNum} ${epTitle}`
        : "CueStudio · 科普动画工坊";
    } else {
      document.title = `CueStudio · ${activeChannel.label}`;
    }
  }, [
    view,
    workspace,
    newsSubtab,
    envTab,
    activeChannel.id,
    activeChannel.label,
    currentChannel,
    selectedTaskId,
    explainerCurrentId,
    explainerSidebarItems,
    explainerScript?.episode_number,
    explainerScript?.title,
  ]);

  const guardUnsaved = useCallback(async () => {
    if (view === "explainer" && explainerDirty) {
      return confirm({
        title: "放弃未保存的科普脚本？",
        description: "当前科普剧集脚本存在尚未保存的修改，切换离开后这些改动将会丢失。",
        confirmLabel: "放弃并离开",
        destructive: true,
      });
    }
    const handler = dirtyHandlerRef.current;
    if (handler && handler.isDirty()) {
      return confirm({
        title: handler.title || "放弃未保存的更改？",
        description:
          handler.description || "当前页面存在尚未保存的配置修改，切换离开后这些改动将会丢失。",
        confirmLabel: "放弃并离开",
        destructive: true,
      });
    }
    return true;
  }, [confirm, explainerDirty, view]);

  const draftKeyFor = useCallback(
    (storyId: string, lang = currentLang, eid = edition?.id || "") =>
      `${currentChannel || "ai"}/${eid}/${lang}/${storyId}`,
    [currentChannel, currentLang, edition?.id],
  );

  const getStoryDraft = useCallback(
    (storyId: string) => {
      if (!edition) return undefined;
      return pendingDrafts[draftKeyFor(storyId)];
    },
    [draftKeyFor, edition, pendingDrafts],
  );

  const setStoryDraft = useCallback(
    (storyId: string, text: string | undefined) => {
      if (!edition) return;
      const key = draftKeyFor(storyId);
      setPendingDrafts((prev) => {
        const next = { ...prev };
        if (text === undefined) delete next[key];
        else next[key] = text;
        writePendingDrafts(next);
        return next;
      });
    },
    [draftKeyFor, edition],
  );

  const hasUnsavedLang = useCallback(
    (lang: LangCode) => {
      if (!edition) return false;
      const prefix = `${currentChannel || "ai"}/${edition.id}/${lang}/`;
      return Object.keys(pendingDrafts).some((k) => k.startsWith(prefix));
    },
    [currentChannel, edition, pendingDrafts],
  );

  const refreshEnvCards = useCallback(async () => {
    try {
      const cards = await rootApi<EnvCard[]>("environment");
      setEnvCards(cards);
    } catch {
      // Non-fatal background check
    }
  }, []);

  const loadEditionWithChannel = useCallback(
    async (
      eid: string,
      ch: string,
      lang: LangCode,
      retainSelection = false,
    ): Promise<EditionData | null> => {
      const seq = ++editionSeqRef.current;
      const data = await newsApi<EditionData>(`edition/${eid}?lang=${lang}`, ch);
      if (seq !== editionSeqRef.current) return null;
      setEdition(data);
      if (!retainSelection) {
        setSelectedStoryIdx(0);
      } else if (data.stories.length) {
        setSelectedStoryIdx((prev) => Math.min(prev, data.stories.length - 1));
      }
      return data;
    },
    [],
  );

  const reloadEdition = useCallback(
    async (eid: string, retainSelection = false) => {
      setPendingNewsTaskId(null);
      await loadEditionWithChannel(eid, currentChannel, currentLang, retainSelection);
    },
    [currentChannel, currentLang, loadEditionWithChannel],
  );

  const selectPendingNewsTask = useCallback(
    async (taskId: string) => {
      if (!taskId) return;
      if (view !== "film" && !(await guardUnsaved())) return;
      if (view === "film" && newsSubtab === "program" && !(await guardUnsaved())) return;
      setMobileSidebarOpen(false);
      setWorkspace("news");
      setView("film");
      setPendingNewsTaskId(taskId);
    },
    [guardUnsaved, newsSubtab, view],
  );

  const switchNewsSubtab = useCallback(
    async (next: NewsSubtab) => {
      if (next === newsSubtab) return;
      // Only ProgramView edits live in React state and would be lost on unmount;
      // NewsEditView drafts persist safely in localStorage.
      if (newsSubtab === "program" && !(await guardUnsaved())) return;
      setNewsSubtab(next);
    },
    [guardUnsaved, newsSubtab],
  );

  const dismissNewsTask = useCallback((taskId: string) => {
    setDismissedNewsTaskIds((prev) => {
      const next = new Set(prev);
      next.add(taskId);
      return next;
    });
    if (pendingNewsTaskIdRef.current === taskId) {
      setPendingNewsTaskId(null);
    }
  }, []);

  const deleteNewsEdition = useCallback(
    async (editionId: string, opts?: { date?: string }): Promise<boolean> => {
      const cleanId = String(editionId || "").trim();
      if (!cleanId) return false;
      const targetChannel = currentChannelRef.current;
      const curList = libraryRef.current;
      const matched = curList.find((e) => e.id === cleanId);
      const edDate = opts?.date || matched?.date || "";
      const sameDateCount = edDate
        ? curList.filter((e) => e.date === edDate).length
        : 0;
      const suffix = sameDateCount > 1 ? shortEditionSuffix(cleanId) : "";
      const displayLabel = edDate
        ? `${dateLabel(edDate)}${suffix ? ` · ${suffix}` : ""}`
        : cleanId;

      const ok = await confirm({
        title: `删除期号「${displayLabel}」？`,
        description:
          "将永久删除该期的稿件、证据截图、已渲染成片以及关联的任务记录，删除后无法恢复。",
        confirmLabel: "确认删除",
        destructive: true,
      });
      if (!ok) return false;

      const activeList = libraryRef.current;
      const wasCurrent = editionRef.current?.id === cleanId;
      let nextEditionId = editionRef.current?.id || "";
      if (wasCurrent) {
        const idx = activeList.findIndex((e) => e.id === cleanId);
        const neighbor =
          (idx >= 0 ? activeList[idx + 1] || activeList[idx - 1] : undefined) ||
          activeList.find((e) => e.id !== cleanId);
        nextEditionId = neighbor?.id || "";
      }

      try {
        const res = await newsApi<{
          deleted: string;
          removed_tasks?: string[];
          editions: EditionSummary[];
          tasks: TaskItem[];
        }>(`edition/${encodeURIComponent(cleanId)}`, targetChannel, {
          method: "DELETE",
        });

        // Purge localStorage drafts belonging to the deleted edition
        const draftPrefix = `${targetChannel || "ai"}/${cleanId}/`;
        setPendingDrafts((prev) => {
          const keys = Object.keys(prev);
          if (!keys.some((k) => k.startsWith(draftPrefix))) return prev;
          const next: Record<string, string> = {};
          for (const k of keys) {
            if (!k.startsWith(draftPrefix)) next[k] = prev[k];
          }
          writePendingDrafts(next);
          return next;
        });

        const removedSet = new Set(res.removed_tasks || []);
        if (
          selectedTaskIdRef.current &&
          removedSet.has(selectedTaskIdRef.current)
        ) {
          setSelectedTaskId(null);
        }
        if (
          pendingNewsTaskIdRef.current &&
          removedSet.has(pendingNewsTaskIdRef.current)
        ) {
          setPendingNewsTaskId(null);
        }

        if (currentChannelRef.current === targetChannel) {
          const nextEditions = res.editions || [];
          setLibrary(nextEditions);
          setTasks(res.tasks || []);

          if (wasCurrent) {
            const fallbackId =
              (nextEditionId && nextEditions.some((e) => e.id === nextEditionId)
                ? nextEditionId
                : nextEditions[0]?.id) || "";
            if (fallbackId) {
              await loadEditionWithChannel(
                fallbackId,
                targetChannel,
                currentLang,
                false,
              );
            } else {
              editionSeqRef.current += 1;
              setEdition(null);
              setSelectedStoryIdx(0);
              setCoverageDrawerOpen(false);
              setBiliNewsDrawerOpen(false);
              setYoutubeDrawerOpen(false);
            }
          }
        }

        notice(`已删除期号「${displayLabel}」`);
        return true;
      } catch (err) {
        notice(err instanceof Error ? err.message : "删除期号失败");
        return false;
      }
    },
    [confirm, currentLang, loadEditionWithChannel, notice],
  );

  const deleteNewsTask = useCallback(
    async (
      taskId: string,
      opts?: { confirm?: boolean; label?: string },
    ): Promise<boolean> => {
      const cleanId = String(taskId || "").trim();
      if (!cleanId) return false;
      if (opts?.confirm) {
        const ok = await confirm({
          title: opts.label ? `删除任务「${opts.label}」？` : "删除这条任务记录？",
          description:
            "仅删除该条任务队列记录，不会删除已生成的期号与成片文件。",
          confirmLabel: "确认删除",
          destructive: true,
        });
        if (!ok) return false;
      }

      const targetChannel = currentChannelRef.current;
      try {
        const res = await newsApi<{ deleted: string; tasks: TaskItem[] }>(
          `tasks/${encodeURIComponent(cleanId)}`,
          targetChannel,
          { method: "DELETE" },
        );
        if (currentChannelRef.current === targetChannel) {
          setTasks(res.tasks || []);
        }
        setDismissedNewsTaskIds((prev) => {
          if (!prev.has(cleanId)) return prev;
          const next = new Set(prev);
          next.delete(cleanId);
          return next;
        });
        if (pendingNewsTaskIdRef.current === cleanId) {
          setPendingNewsTaskId(null);
        }
        if (selectedTaskIdRef.current === cleanId) {
          setSelectedTaskId(null);
        }
        notice("已删除任务记录");
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          dismissNewsTask(cleanId);
          setTasks((prev) => prev.filter((t) => t.id !== cleanId));
          return true;
        }
        notice(err instanceof Error ? err.message : "删除任务失败");
        return false;
      }
    },
    [confirm, dismissNewsTask, notice],
  );

  const syncNewsTasksForChannel = useCallback(async (ch: string) => {
    const [taskList, activity] = await Promise.all([
      newsApi<TaskItem[]>("tasks", ch),
      rootApi<Record<string, number>>("channels/activity").catch(() => null),
    ]);
    setTasks((prev) =>
      JSON.stringify(prev) === JSON.stringify(taskList) ? prev : taskList,
    );
    if (activity) {
      setChannelActive((prev) =>
        JSON.stringify(prev) === JSON.stringify(activity) ? prev : activity,
      );
    }
    return taskList;
  }, []);

  const syncNewsTasks = useCallback(async () => {
    await syncNewsTasksForChannel(currentChannel);
  }, [currentChannel, syncNewsTasksForChannel]);

  const syncExplainerJobs = useCallback(async () => {
    try {
      const res = await explainerApi<{ jobs: ExplainerJob[] }>("jobs");
      const nextJobs = res.jobs || [];
      if (JSON.stringify(explainerJobsRef.current) !== JSON.stringify(nextJobs)) {
        explainerJobsRef.current = nextJobs;
        setExplainerJobs(nextJobs);
      }
    } catch {
      // non-fatal
    }
  }, []);

  const refreshChannels = useCallback(async () => {
    const list = await rootApi<ChannelInfo[]>("channels");
    if (Array.isArray(list) && list.length) {
      setChannels(list);
      return list;
    }
    return [];
  }, []);

  const openNewsChannelModal = useCallback((channel: ChannelInfo | null = null) => {
    setEditingNewsChannel(channel);
    setNewsChannelModalOpen(true);
  }, []);

  const closeNewsChannelModal = useCallback(() => {
    setNewsChannelModalOpen(false);
    setEditingNewsChannel(null);
  }, []);

  const loadExplainerEpisode = useCallback(
    async (episodeId: string, opts?: { preserveScript?: boolean }) => {
      const res = await explainerApi<ExplainerDetail>(
        `episodes/${encodeURIComponent(episodeId)}`,
      );
      setExplainerCurrentId(episodeId);
      setExplainerDetail(res);
      if (!opts?.preserveScript) {
        setExplainerScript(res.script);
        setExplainerSavedJson(JSON.stringify(res.script));
        setExplainerCheck(res.check);
      }
      setExplainerEpisodes((prev) => {
        const idx = prev.findIndex((e) => e.episode_id === res.episode.episode_id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = res.episode;
          return copy;
        }
        return [res.episode, ...prev];
      });
    },
    [],
  );

  const loadExplainerOverview = useCallback(
    async (preferredId?: string | null, preferredSeriesId?: string | null) => {
      const [meta, list] = await Promise.all([
        explainerApi<ExplainerMeta>("meta"),
        explainerApi<{
          episodes: ExplainerEpisodeSummary[];
          jobs: ExplainerJob[];
          series?: ExplainerSeries[];
        }>("episodes"),
      ]);
      setExplainerMeta(meta);
      const eps = list.episodes || [];
      const jobsList = list.jobs || [];
      const seriesList =
        list.series && list.series.length > 0 ? list.series : [SERIES_FALLBACK];
      setExplainerEpisodes(eps);
      setExplainerJobs(jobsList);
      setExplainerSeries(seriesList);

      const allSidebar = buildExplainerSidebarItems(
        eps,
        jobsList,
        dismissedExpJobIdsRef.current,
      );
      const epIds = new Set(eps.map((e) => e.episode_id));
      const pendingItems = allSidebar.filter((i) => i.is_pending);
      const pendingIds = new Set(pendingItems.map((i) => i.episode_id));
      const curId = explainerCurrentIdRef.current;

      // Resolve target series first
      let chosenSeries: ExplainerSeries | undefined;
      if (preferredSeriesId) {
        chosenSeries = seriesList.find((s) => s.id === preferredSeriesId);
      }
      if (!chosenSeries && preferredId) {
        const prefEp = eps.find((e) => e.episode_id === preferredId);
        const prefJob = jobsList.find((j) => j.episode_id === preferredId);
        const prefSeriesTitle = (prefEp?.series_title || prefJob?.series_title || "").trim();
        if (prefSeriesTitle) {
          chosenSeries = seriesList.find((s) => s.title.trim() === prefSeriesTitle);
        }
      }
      if (!chosenSeries) {
        chosenSeries = seriesList.find((s) => s.id === currentExplainerSeriesIdRef.current);
      }
      if (!chosenSeries) {
        const storedId = readStoredExplainerSeries();
        if (storedId) chosenSeries = seriesList.find((s) => s.id === storedId);
      }
      if (!chosenSeries) {
        chosenSeries = seriesList[0];
      }
      if (chosenSeries) {
        setCurrentExplainerSeriesId(chosenSeries.id);
        currentExplainerSeriesIdRef.current = chosenSeries.id;
      }

      const activeSeriesTitle = (chosenSeries?.title || "").trim();
      const seriesEps = activeSeriesTitle
        ? eps.filter((e) => (e.series_title || "").trim() === activeSeriesTitle)
        : eps;
      const seriesPending = activeSeriesTitle
        ? pendingItems.filter((i) => (i.series_title || "").trim() === activeSeriesTitle)
        : pendingItems;
      const seriesEpIds = new Set(seriesEps.map((e) => e.episode_id));
      const seriesPendingIds = new Set(seriesPending.map((i) => i.episode_id));

      let targetId = "";
      if (preferredId && (epIds.has(preferredId) || pendingIds.has(preferredId))) {
        targetId = preferredId;
      } else if (
        curId &&
        (seriesEpIds.has(curId) || seriesPendingIds.has(curId))
      ) {
        targetId = curId;
      } else if (seriesEps.length > 0) {
        targetId = seriesEps[0].episode_id;
      } else {
        const firstLivePending = seriesPending.find((i) => i.active_job);
        targetId = firstLivePending?.episode_id || seriesPending[0]?.episode_id || "";
      }

      if (targetId && epIds.has(targetId)) {
        await loadExplainerEpisode(targetId);
      } else if (targetId && pendingIds.has(targetId)) {
        setExplainerCurrentId(targetId);
        setExplainerDetail(null);
        setExplainerScript(null);
        setExplainerSavedJson("");
        setExplainerCheck(null);
        setExplainerSubtab("outline");
      } else {
        setExplainerCurrentId("");
        setExplainerDetail(null);
        setExplainerScript(null);
        setExplainerSavedJson("");
        setExplainerCheck(null);
      }
    },
    [loadExplainerEpisode],
  );

  const openExplainerSeriesModal = useCallback((series: ExplainerSeries | null = null) => {
    setEditingExplainerSeries(series);
    setExplainerSeriesModalOpen(true);
  }, []);

  const closeExplainerSeriesModal = useCallback(() => {
    setExplainerSeriesModalOpen(false);
    setEditingExplainerSeries(null);
  }, []);

  const refreshExplainerSeries = useCallback(
    async (opts?: { preferredSeriesId?: string | null; preferredEpisodeId?: string | null }) => {
      await loadExplainerOverview(
        opts?.preferredEpisodeId ?? null,
        opts?.preferredSeriesId ?? currentExplainerSeriesIdRef.current,
      );
    },
    [loadExplainerOverview],
  );

  const deleteExplainerEpisode = useCallback(
    async (
      episodeId: string,
      opts?: { title?: string; episodeNumber?: string },
    ): Promise<boolean> => {
      const cleanId = String(episodeId || "").trim();
      if (!cleanId) return false;
      const matched = explainerEpisodesRef.current.find(
        (ep) => ep.episode_id === cleanId,
      );
      const epNum = opts?.episodeNumber || matched?.episode_number || "";
      const epTitle = opts?.title || matched?.title || cleanId;
      const ok = await confirm({
        title: `删除剧集${epNum ? ` EP${epNum}` : ""}「${epTitle}」？`,
        description:
          "将永久删除该集的剧本 JSON、素材库以及已渲染的成片与缓存文件，删除后无法恢复。",
        confirmLabel: "确认删除",
        destructive: true,
      });
      if (!ok) return false;

      const activeSeriesTitle =
        explainerSeriesRef.current
          .find((s) => s.id === currentExplainerSeriesIdRef.current)
          ?.title?.trim() || "";
      const siblingEps = explainerEpisodesRef.current.filter((ep) =>
        activeSeriesTitle ? (ep.series_title || "").trim() === activeSeriesTitle : true,
      );
      let nextPreferredId = explainerCurrentId;
      if (explainerCurrentId === cleanId) {
        const idx = siblingEps.findIndex((ep) => ep.episode_id === cleanId);
        const neighbor =
          (idx >= 0 ? siblingEps[idx + 1] || siblingEps[idx - 1] : undefined) ||
          siblingEps.find((ep) => ep.episode_id !== cleanId);
        nextPreferredId = neighbor?.episode_id || "";
      }

      try {
        await explainerApi<{ deleted: string }>(
          `episodes/${encodeURIComponent(cleanId)}`,
          { method: "DELETE" },
        );
        await loadExplainerOverview(
          nextPreferredId || null,
          currentExplainerSeriesIdRef.current,
        );
        notice(`已删除剧集${epNum ? ` EP${epNum}` : ""}「${epTitle}」`);
        return true;
      } catch (err) {
        notice(err instanceof Error ? err.message : "删除剧集失败");
        return false;
      }
    },
    [confirm, explainerCurrentId, loadExplainerOverview, notice],
  );

  const saveExplainerScript = useCallback(
    async (showToast = true, scriptOverride?: ExplainerScript) => {
      const targetScript = scriptOverride || explainerScript;
      if (!targetScript || !targetScript.episode_id) return;
      const res = await explainerApi<ExplainerDetail>(
        `episodes/${encodeURIComponent(targetScript.episode_id)}`,
        { method: "PUT", body: targetScript },
      );
      setExplainerScript(res.script);
      setExplainerSavedJson(JSON.stringify(res.script));
      setExplainerDetail(res);
      setExplainerCheck(res.check);
      setExplainerEpisodes((prev) =>
        prev.map((e) => (e.episode_id === res.episode.episode_id ? res.episode : e)),
      );
      const matchedSeries = explainerSeriesRef.current.find(
        (s) => s.title.trim() === res.script.series_title.trim(),
      );
      if (matchedSeries && matchedSeries.id !== currentExplainerSeriesIdRef.current) {
        setCurrentExplainerSeriesId(matchedSeries.id);
        currentExplainerSeriesIdRef.current = matchedSeries.id;
      }
      if (showToast) notice("已保存科普脚本 JSON");
    },
    [explainerScript, notice],
  );

  const selectExplainerEpisode = useCallback(
    async (episodeId: string) => {
      if (!episodeId) return;
      const matchedEp = explainerEpisodesRef.current.find(
        (e) => e.episode_id === episodeId,
      );
      const matchedJob = explainerJobsRef.current.find(
        (j) => j.episode_id === episodeId,
      );
      const inPersisted = Boolean(matchedEp);
      const inJobs = Boolean(matchedJob);
      if (!inPersisted && !inJobs) return;
      const targetSeriesTitle = (matchedEp?.series_title || matchedJob?.series_title || "").trim();
      if (targetSeriesTitle) {
        const foundSeries = explainerSeriesRef.current.find(
          (s) => s.title.trim() === targetSeriesTitle,
        );
        if (foundSeries && foundSeries.id !== currentExplainerSeriesIdRef.current) {
          setCurrentExplainerSeriesId(foundSeries.id);
          currentExplainerSeriesIdRef.current = foundSeries.id;
        }
      }
      if (
        episodeId === explainerCurrentIdRef.current &&
        ((inPersisted && explainerScriptRef.current) || !inPersisted)
      ) {
        return;
      }
      if (explainerDirtyRef.current) {
        await saveExplainerScript(false);
      }
      if (inPersisted) {
        await loadExplainerEpisode(episodeId);
      } else {
        setExplainerCurrentId(episodeId);
        setExplainerDetail(null);
        setExplainerScript(null);
        setExplainerSavedJson("");
        setExplainerCheck(null);
        setExplainerSubtab("outline");
      }
    },
    [loadExplainerEpisode, saveExplainerScript],
  );

  const switchExplainerSeries = useCallback(
    async (seriesId: string) => {
      if (!seriesId) return;
      if (seriesId === currentExplainerSeriesIdRef.current && view === "explainer") {
        setMobileSidebarOpen(false);
        return;
      }
      if (!(await guardUnsaved())) return;
      setMobileSidebarOpen(false);
      setCurrentExplainerSeriesId(seriesId);
      currentExplainerSeriesIdRef.current = seriesId;
      writeStoredExplainerSeries(seriesId);

      if (view !== "explainer") {
        setWorkspace("explainer");
        setView("explainer");
        await loadExplainerOverview(null, seriesId);
        return;
      }

      const targetSeries = explainerSeriesRef.current.find((s) => s.id === seriesId);
      const title = (targetSeries?.title || "").trim();
      const items = filterSidebarItemsBySeries(
        buildExplainerSidebarItems(
          explainerEpisodesRef.current,
          explainerJobsRef.current,
          dismissedExpJobIdsRef.current,
        ),
        title,
      );
      const firstPersisted = items.find((i) => !i.is_pending && i.episode);
      const firstPending = items.find((i) => i.is_pending);
      if (firstPersisted) {
        await loadExplainerEpisode(firstPersisted.episode_id);
      } else if (firstPending) {
        setExplainerCurrentId(firstPending.episode_id);
        setExplainerDetail(null);
        setExplainerScript(null);
        setExplainerSavedJson("");
        setExplainerCheck(null);
        setExplainerSubtab("outline");
      } else {
        setExplainerCurrentId("");
        setExplainerDetail(null);
        setExplainerScript(null);
        setExplainerSavedJson("");
        setExplainerCheck(null);
      }
    },
    [guardUnsaved, loadExplainerEpisode, loadExplainerOverview, view],
  );

  const dismissExplainerJob = useCallback(
    (jobId: string) => {
      const nextDismissed = new Set(dismissedExpJobIdsRef.current);
      nextDismissed.add(jobId);
      dismissedExpJobIdsRef.current = nextDismissed;
      setDismissedExpJobIds(nextDismissed);

      const job = explainerJobsRef.current.find((j) => j.job_id === jobId);
      if (
        job &&
        job.episode_id === explainerCurrentIdRef.current &&
        !explainerEpisodesRef.current.some((e) => e.episode_id === job.episode_id)
      ) {
        const remaining = buildExplainerSidebarItems(
          explainerEpisodesRef.current,
          explainerJobsRef.current,
          nextDismissed,
        );
        const fallback = remaining[0];
        if (fallback?.episode) {
          void loadExplainerEpisode(fallback.episode_id);
        } else if (fallback) {
          setExplainerCurrentId(fallback.episode_id);
          setExplainerDetail(null);
          setExplainerScript(null);
          setExplainerSavedJson("");
          setExplainerCheck(null);
        } else {
          setExplainerCurrentId("");
          setExplainerDetail(null);
          setExplainerScript(null);
          setExplainerSavedJson("");
          setExplainerCheck(null);
        }
      }
    },
    [loadExplainerEpisode],
  );

  const runExplainerCheck = useCallback(
    async (announce = false, scriptToCheck?: ExplainerScript) => {
      const target = scriptToCheck || explainerScript;
      if (!target || !target.episode_id) return;
      try {
        const report = await explainerApi<ExplainerCheckReport>(
          `episodes/${encodeURIComponent(target.episode_id)}/check`,
          { method: "POST", body: { script: target } },
        );
        setExplainerCheck(report);
        if (announce) {
          notice(
            report.ok
              ? `预检通过：${report.scenes_checked} 分镜 / ${report.lines_checked} 句 / ${report.cues_checked} 节点`
              : `发现 ${report.errors.length} 处脚本问题`,
          );
        }
      } catch (err) {
        if (announce && err instanceof Error) notice(err.message);
      }
    },
    [explainerScript, notice],
  );

  const updateExplainerScript = useCallback(
    (updater: (prev: ExplainerScript) => ExplainerScript, runCheck = true) => {
      setExplainerScript((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (runCheck) {
          if (expCheckTimerRef.current) window.clearTimeout(expCheckTimerRef.current);
          expCheckTimerRef.current = window.setTimeout(() => {
            void runExplainerCheck(false, next);
          }, 260);
        }
        return next;
      });
    },
    [runExplainerCheck],
  );

  const trackExplainerJob = useCallback(
    (job: ExplainerJob, opts?: { focusEpisode?: boolean }) => {
      setDismissedExpJobIds((prev) => {
        if (!prev.has(job.job_id)) return prev;
        const next = new Set(prev);
        next.delete(job.job_id);
        dismissedExpJobIdsRef.current = next;
        return next;
      });
      setExplainerJobs((prev) => {
        const next = [job, ...prev.filter((j) => j.job_id !== job.job_id)];
        explainerJobsRef.current = next;
        return next;
      });
      if (opts?.focusEpisode && !explainerDirtyRef.current) {
        if (job.series_title) {
          const matchedSeries = explainerSeriesRef.current.find(
            (s) => s.title.trim() === job.series_title?.trim(),
          );
          if (matchedSeries && matchedSeries.id !== currentExplainerSeriesIdRef.current) {
            setCurrentExplainerSeriesId(matchedSeries.id);
            currentExplainerSeriesIdRef.current = matchedSeries.id;
          }
        }
        setExplainerCurrentId(job.episode_id);
        setExplainerSubtab("outline");
        const isPersisted = explainerEpisodesRef.current.some(
          (e) => e.episode_id === job.episode_id,
        );
        if (!isPersisted) {
          setExplainerDetail(null);
          setExplainerScript(null);
          setExplainerSavedJson("");
          setExplainerCheck(null);
        } else if (job.episode_id !== explainerCurrentIdRef.current) {
          void loadExplainerEpisode(job.episode_id);
        }
      }
    },
    [loadExplainerEpisode],
  );

  const triggerExplainerPrompt = useCallback(
    (opts: { mode: "new" | "revise"; text?: string; repoUrl?: string }) => {
      setExplainerPromptIntent({
        mode: opts.mode,
        text: opts.text,
        repoUrl: opts.repoUrl,
        nonce: Date.now() + Math.random(),
      });
    },
    [],
  );

  const navigateToView = useCallback(
    async (
      next: ViewId,
      opts?: {
        taskId?: string | null;
        explainerJobId?: string | null;
        tasksScope?: TasksScope;
        newsSubtab?: NewsSubtab;
        envTab?: EnvTabId;
      },
    ) => {
      const targetView: ViewId = isNewsView(next) ? "film" : next;
      const derivedNewsSubtab: NewsSubtab | undefined =
        opts?.newsSubtab ??
        (next === "edit"
          ? "edit"
          : next === "program"
            ? "program"
            : next === "film"
              ? undefined
              : undefined);

      const sameView =
        targetView === view &&
        !opts?.taskId &&
        !opts?.explainerJobId &&
        !opts?.tasksScope &&
        !opts?.envTab &&
        (!derivedNewsSubtab || derivedNewsSubtab === newsSubtab);
      if (sameView) {
        setMobileSidebarOpen(false);
        return true;
      }

      if (targetView !== view && !(await guardUnsaved())) return false;
      setMobileSidebarOpen(false);

      if (isNewsView(next)) {
        setWorkspace("news");
        setLastNewsView("film");
        if (derivedNewsSubtab) setNewsSubtab(derivedNewsSubtab);
      } else if (next === "explainer") {
        setWorkspace("explainer");
      }

      if (opts?.taskId !== undefined) setSelectedTaskId(opts.taskId);
      if (opts?.explainerJobId !== undefined) {
        setSelectedExplainerJobId(opts.explainerJobId);
      }
      if (opts?.tasksScope) setTasksScope(opts.tasksScope);
      if (opts?.envTab) setEnvTab(opts.envTab);

      setView(targetView);

      if (targetView === "explainer") {
        void loadExplainerOverview().catch((e) => {
          if (e instanceof Error) notice(e.message);
        });
      } else if (targetView === "tasks") {
        void Promise.all([syncNewsTasks(), syncExplainerJobs()]).catch(() => {});
      }
      return true;
    },
    [
      guardUnsaved,
      loadExplainerOverview,
      newsSubtab,
      notice,
      syncExplainerJobs,
      syncNewsTasks,
      view,
    ],
  );

  const switchWorkspace = useCallback(
    async (
      nextWs: WorkspaceId,
      opts?: {
        editionId?: string;
        newsSubtab?: NewsSubtab;
        episodeId?: string;
        subtab?: ExplainerSubtab;
      },
    ) => {
      if (nextWs === "explainer") {
        if (opts?.subtab) setExplainerSubtab(opts.subtab);
        if (view === "explainer") {
          if (opts?.episodeId) await selectExplainerEpisode(opts.episodeId);
          setMobileSidebarOpen(false);
          return;
        }
        if (!(await guardUnsaved())) return;
        setMobileSidebarOpen(false);
        setWorkspace("explainer");
        setView("explainer");
        await loadExplainerOverview(opts?.episodeId || null);
        return;
      }

      if (opts?.newsSubtab) setNewsSubtab(opts.newsSubtab);
      if (isNewsView(view)) {
        if (opts?.editionId) {
          setPendingNewsTaskId(null);
          if (opts.editionId !== edition?.id) {
            await reloadEdition(opts.editionId, false);
          }
        }
        setMobileSidebarOpen(false);
        return;
      }
      if (!(await guardUnsaved())) return;
      setMobileSidebarOpen(false);
      setWorkspace("news");
      setView("film");
      if (opts?.editionId) {
        setPendingNewsTaskId(null);
        if (opts.editionId !== edition?.id) {
          await reloadEdition(opts.editionId, false);
        }
      }
    },
    [
      edition?.id,
      guardUnsaved,
      loadExplainerOverview,
      reloadEdition,
      selectExplainerEpisode,
      view,
    ],
  );

  const switchChannel = useCallback(
    async (nextId: string) => {
      const inNews = isNewsView(view);
      if (nextId === currentChannel && inNews) {
        setMobileSidebarOpen(false);
        return;
      }
      if (!(await guardUnsaved())) return;
      setMobileSidebarOpen(false);
      if (nextId === currentChannel) {
        setWorkspace("news");
        setView(lastNewsView || "film");
        return;
      }
      setWorkspace("news");
      if (!inNews) setView(lastNewsView || "film");
      setCurrentChannel(nextId);
      setSelectedTaskId(null);
      setPendingNewsTaskId(null);
      const state = await newsApi<LibraryResponse>("library", nextId);
      setChannels(state.channels || []);
      setChannelActive(state.channel_active || {});
      setLibrary(state.editions || []);
      setTargets(state.targets || []);
      if (state.editions?.length) {
        await loadEditionWithChannel(state.editions[0].id, nextId, currentLang, false);
      } else {
        setEdition(null);
      }
      const nextTasks = await syncNewsTasksForChannel(nextId);
      if (!state.editions?.length) {
        const livePending = nextTasks.find(
          (t) =>
            isNewsTaskLive(t) &&
            (t.kind === "prepare" || t.kind === "daily") &&
            !resolveTaskEditionId(t),
        );
        if (livePending) setPendingNewsTaskId(livePending.id);
      }
      try {
        const p = await newsApi<{ speech_rate?: number }>("program", nextId);
        setSpeechRate(Number(p?.speech_rate) || 1);
      } catch {
        // ignore
      }
    },
    [
      currentChannel,
      currentLang,
      guardUnsaved,
      lastNewsView,
      loadEditionWithChannel,
      syncNewsTasksForChannel,
      view,
    ],
  );

  const switchLang = useCallback(
    async (nextLang: LangCode) => {
      if (nextLang === currentLang) return;
      setCurrentLang(nextLang);
      if (edition) {
        await loadEditionWithChannel(edition.id, currentChannel, nextLang, true);
      }
    },
    [currentChannel, currentLang, edition, loadEditionWithChannel],
  );

  const launchNewsJob = useCallback(
    async (payload: Record<string, unknown>, opts?: { openTasks?: boolean }) => {
      const task = await newsApi<TaskItem>("jobs", currentChannel, {
        method: "POST",
        body: payload,
      });
      setTasks((prev) => [task, ...prev.filter((t) => t.id !== task.id)]);
      setSelectedTaskId(task.id);

      const isNewPendingEdition =
        !payload.edition &&
        (payload.kind === "prepare" || payload.kind === "daily") &&
        !resolveTaskEditionId(task);

      if (opts?.openTasks) {
        setTasksScope("news");
        setView("tasks");
      } else {
        if (isNewPendingEdition) {
          setPendingNewsTaskId(task.id);
        }
        if (!isNewsView(view)) {
          setWorkspace("news");
          setView("film");
        }
      }
      void syncNewsTasks().catch(() => {});
      return task;
    },
    [currentChannel, syncNewsTasks, view],
  );

  const refreshAll = useCallback(async () => {
    const state = await newsApi<LibraryResponse>("library", currentChannel);
    setChannels(state.channels || []);
    setChannelActive(state.channel_active || {});
    setLibrary(state.editions || []);
    setTargets(state.targets || []);
    if (edition && state.editions.some((e) => e.id === edition.id)) {
      await loadEditionWithChannel(edition.id, currentChannel, currentLang, true);
    } else if (state.editions.length) {
      await loadEditionWithChannel(state.editions[0].id, currentChannel, currentLang, false);
    } else {
      setEdition(null);
    }
    await syncNewsTasks();
    if (view === "explainer") {
      await loadExplainerOverview();
    }
    await refreshEnvCards();
    notice("已刷新当前数据");
  }, [
    currentChannel,
    currentLang,
    edition,
    loadEditionWithChannel,
    loadExplainerOverview,
    notice,
    refreshEnvCards,
    syncNewsTasks,
    view,
  ]);

  // Initial Boot
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const storedCh = initialUrl.urlChannel ? "" : readStoredChannel();
        let lib = await newsApi<LibraryResponse>("library", initialUrl.urlChannel || "ai");
        let chosenCh = lib.channel || lib.default_channel || "ai";
        if (
          !initialUrl.urlChannel &&
          lib.default_channel === "ai" &&
          storedCh &&
          storedCh !== chosenCh &&
          lib.channels.some((c) => c.id === storedCh)
        ) {
          chosenCh = storedCh;
          lib = await newsApi<LibraryResponse>("library", chosenCh);
        }
        if (cancelled) return;
        setCurrentChannel(chosenCh);
        setChannels(lib.channels || []);
        setChannelActive(lib.channel_active || {});
        setLibrary(lib.editions || []);
        setTargets(lib.targets || []);

        if (lib.editions?.length) {
          await loadEditionWithChannel(lib.editions[0].id, chosenCh, "zh", false);
        }
        if (cancelled) return;
        const bootTasks = await syncNewsTasksForChannel(chosenCh);
        if (!cancelled && !lib.editions?.length) {
          const livePending = bootTasks.find(
            (t) =>
              isNewsTaskLive(t) &&
              (t.kind === "prepare" || t.kind === "daily") &&
              !resolveTaskEditionId(t),
          );
          if (livePending) setPendingNewsTaskId(livePending.id);
        }
        void refreshEnvCards();
        void newsApi<{ speech_rate?: number }>("program", chosenCh)
          .then((p) => {
            if (!cancelled) setSpeechRate(Number(p?.speech_rate) || 1);
          })
          .catch(() => {});

        if (initialUrl.view === "explainer") {
          await loadExplainerOverview();
        } else {
          void explainerApi<{
            episodes: ExplainerEpisodeSummary[];
            jobs: ExplainerJob[];
            series?: ExplainerSeries[];
          }>("episodes")
            .then((res) => {
              if (cancelled) return;
              const eps = res.episodes || [];
              const jobsList = res.jobs || [];
              const seriesList =
                res.series && res.series.length > 0 ? res.series : [SERIES_FALLBACK];
              setExplainerEpisodes(eps);
              setExplainerJobs(jobsList);
              setExplainerSeries(seriesList);
              if (!explainerCurrentIdRef.current) {
                const storedSeriesId = readStoredExplainerSeries();
                const chosen =
                  seriesList.find((s) => s.id === storedSeriesId) || seriesList[0];
                if (chosen) setCurrentExplainerSeriesId(chosen.id);
                const chosenTitle = (chosen?.title || "").trim();
                const inSeriesEp = eps.find(
                  (e) => (e.series_title || "").trim() === chosenTitle,
                );
                const liveJob = jobsList.find(isExplainerJobLive);
                const firstId =
                  inSeriesEp?.episode_id || eps[0]?.episode_id || liveJob?.episode_id || "";
                if (firstId) setExplainerCurrentId(firstId);
              }
            })
            .catch(() => {});
        }
      } catch (e) {
        if (e instanceof Error) notice(e.message);
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Boot runs once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Batch Studio lightweight global status
  const [batchActiveCounts, setBatchActiveCounts] = useState<BatchActiveCounts>({
    queued: 0,
    running: 0,
    paused: 0,
    total: 0,
  });
  const [batchPinnedPlans, setBatchPinnedPlans] = useState<BatchPlan[]>([]);

  const syncBatchOverview = useCallback(async () => {
    try {
      const res = await batchApi<{
        plans: BatchPlan[];
        active_counts: BatchActiveCounts;
      }>("plans");
      const nextCounts = res.active_counts || {
        queued: 0,
        running: 0,
        paused: 0,
        total: 0,
      };
      const nextPinned = (res.plans || []).filter((p) => p.pinned);
      setBatchActiveCounts((prev) =>
        JSON.stringify(prev) === JSON.stringify(nextCounts) ? prev : nextCounts,
      );
      setBatchPinnedPlans((prev) =>
        JSON.stringify(prev) === JSON.stringify(nextPinned) ? prev : nextPinned,
      );
    } catch {
      // ignore transient errors
    }
  }, []);

  const reconcileExplainerJobs = useCallback(
    async (nextJobs: ExplainerJob[]) => {
      const prevById = new Map(explainerJobsRef.current.map((j) => [j.job_id, j]));
      if (JSON.stringify(explainerJobsRef.current) !== JSON.stringify(nextJobs)) {
        explainerJobsRef.current = nextJobs;
        setExplainerJobs(nextJobs);
      }

      let shouldRefreshList = false;
      let loadTargetId: string | null = null;
      let loadPreserveScript = false;

      for (const job of nextJobs) {
        const prev = prevById.get(job.job_id);
        const wasLive = isExplainerJobLive(prev);
        const isLive = isExplainerJobLive(job);
        const isPersisted = explainerEpisodesRef.current.some(
          (e) => e.episode_id === job.episode_id,
        );
        const scriptJustReady =
          job.kind === "ai_generate" && isLive && isExplainerScriptReady(job);

        if (scriptJustReady && !isPersisted) {
          shouldRefreshList = true;
          if (
            explainerCurrentIdRef.current === job.episode_id &&
            !explainerScriptRef.current
          ) {
            loadTargetId = job.episode_id;
            loadPreserveScript = false;
          }
        }

        if (
          job.timeline_ready &&
          !prev?.timeline_ready &&
          isLive &&
          explainerCurrentIdRef.current === job.episode_id &&
          !explainerDirtyRef.current
        ) {
          shouldRefreshList = true;
          loadTargetId = job.episode_id;
          loadPreserveScript = false;
        }

        if (wasLive && job.state === "done") {
          const msg =
            job.kind === "audition"
              ? "音色试听对比已生成"
              : job.kind === "bilibili_publish"
                ? `B 站投稿完成：${job.result?.bvid || job.result?.aid || "已提交"}`
                : job.kind === "ai_generate"
                  ? `提示词创作完成：${job.result?.episode_id || job.episode_id}`
                  : "科普动画渲染与混音完成";
          notice(msg);
          shouldRefreshList = true;
          const targetId = job.result?.episode_id || job.episode_id;
          if (
            targetId === explainerCurrentIdRef.current ||
            !explainerCurrentIdRef.current
          ) {
            loadTargetId = targetId;
            loadPreserveScript =
              Boolean(explainerScriptRef.current) && explainerDirtyRef.current;
          }
        }

        if (wasLive && job.state === "failed") {
          notice(`科普任务失败：${job.error || "请展开日志查看原因"}`);
          if (isExplainerScriptReady(job) && !isPersisted) {
            shouldRefreshList = true;
            if (explainerCurrentIdRef.current === job.episode_id) {
              loadTargetId = job.episode_id;
              loadPreserveScript = false;
            }
          }
        }

        if (wasLive && job.state === "cancelled") {
          notice(`已取消科普任务：${job.episode_id}`);
          if (isExplainerScriptReady(job) && !isPersisted) {
            shouldRefreshList = true;
          }
        }
      }

      if (shouldRefreshList) {
        try {
          const list = await explainerApi<{
            episodes: ExplainerEpisodeSummary[];
            jobs: ExplainerJob[];
            series?: ExplainerSeries[];
          }>("episodes");
          if (mountedRef.current) {
            const nextEpisodes = list.episodes || [];
            explainerEpisodesRef.current = nextEpisodes;
            setExplainerEpisodes(nextEpisodes);
            if (list.series && list.series.length > 0) {
              setExplainerSeries(list.series);
            }
          }
        } catch {
          // Non-fatal
        }
      }

      if (
        loadTargetId &&
        mountedRef.current &&
        (!explainerCurrentIdRef.current ||
          explainerCurrentIdRef.current === loadTargetId)
      ) {
        try {
          await loadExplainerEpisode(loadTargetId, {
            preserveScript: loadPreserveScript,
          });
        } catch {
          // Mid-flight transient errors are retried on subsequent updates
        }
      }
    },
    [loadExplainerEpisode, notice],
  );

  const cancelExplainerJob = useCallback(
    async (jobId: string) => {
      try {
        const updated = await explainerApi<ExplainerJob>(
          `jobs/${encodeURIComponent(jobId)}/cancel`,
          { method: "POST" },
        );
        const merged = explainerJobsRef.current.some((j) => j.job_id === updated.job_id)
          ? explainerJobsRef.current.map((j) =>
              j.job_id === updated.job_id ? updated : j,
            )
          : [updated, ...explainerJobsRef.current];
        await reconcileExplainerJobs(merged);
      } catch (err) {
        notice(err instanceof Error ? err.message : "取消科普任务失败");
      }
    },
    [notice, reconcileExplainerJobs],
  );

  const deleteExplainerJob = useCallback(
    async (jobId: string): Promise<boolean> => {
      const ok = await confirm({
        title: "删除这条科普任务记录？",
        description: "仅移除任务历史记录，不会删除已生成的剧集剧本与成片文件。",
        confirmLabel: "删除记录",
        destructive: true,
      });
      if (!ok) return false;
      try {
        const res = await explainerApi<{ deleted: string; jobs: ExplainerJob[] }>(
          `jobs/${encodeURIComponent(jobId)}`,
          { method: "DELETE" },
        );
        const nextJobs = res.jobs || [];
        explainerJobsRef.current = nextJobs;
        setExplainerJobs(nextJobs);
        if (selectedExplainerJobId === jobId) {
          setSelectedExplainerJobId(null);
        }
        notice("已删除科普任务记录");
        return true;
      } catch (err) {
        notice(err instanceof Error ? err.message : "删除科普任务记录失败");
        return false;
      }
    },
    [confirm, notice, selectedExplainerJobId],
  );

  // Unified SSE stream (`/api/events`) replacing 3 independent polling loops,
  // with automatic pause on hidden tabs and graceful low-rate HTTP fallback.
  useEffect(() => {
    void syncBatchOverview();
  }, [syncBatchOverview]);

  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let fallbackTimer: number | null = null;
    let reconnectTimer: number | null = null;

    const clearTimers = () => {
      if (fallbackTimer) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const closeStream = () => {
      if (es) {
        es.close();
        es = null;
      }
    };

    const pollFallbackOnce = async () => {
      if (closed || document.hidden) return;
      try {
        const [, , expRes] = await Promise.all([
          syncNewsTasks(),
          syncBatchOverview(),
          explainerApi<{ jobs: ExplainerJob[] }>("jobs").catch(() => null),
        ]);
        if (!closed && expRes?.jobs) {
          await reconcileExplainerJobs(expRes.jobs);
        }
      } catch {
        // ignore transient network glitches
      }
    };

    const connect = () => {
      if (closed || document.hidden) return;
      clearTimers();
      closeStream();
      if (typeof EventSource === "undefined") {
        fallbackTimer = window.setTimeout(function tick() {
          void pollFallbackOnce().finally(() => {
            if (!closed && !document.hidden) {
              fallbackTimer = window.setTimeout(tick, 3500);
            }
          });
        }, 1500);
        return;
      }

      const streamUrl = `/api/events?channel=${encodeURIComponent(currentChannel || "ai")}`;
      const source = new EventSource(streamUrl);
      es = source;

      source.onmessage = (evt) => {
        if (closed || es !== source) return;
        try {
          const data = JSON.parse(evt.data) as {
            channel?: string;
            tasks?: TaskItem[];
            channel_active?: Record<string, number>;
            batch_active_counts?: BatchActiveCounts;
            batch_pinned_plans?: BatchPlan[];
            explainer_jobs?: ExplainerJob[];
          };
          if (
            Array.isArray(data.tasks) &&
            (!data.channel || data.channel === currentChannelRef.current)
          ) {
            const nextTasks = data.tasks;
            setTasks((prev) =>
              JSON.stringify(prev) === JSON.stringify(nextTasks) ? prev : nextTasks,
            );
          }
          if (data.channel_active) {
            const nextAct = data.channel_active;
            setChannelActive((prev) =>
              JSON.stringify(prev) === JSON.stringify(nextAct) ? prev : nextAct,
            );
          }
          if (data.batch_active_counts) {
            const nextCounts = data.batch_active_counts;
            setBatchActiveCounts((prev) =>
              JSON.stringify(prev) === JSON.stringify(nextCounts) ? prev : nextCounts,
            );
          }
          if (Array.isArray(data.batch_pinned_plans)) {
            const nextPlans = data.batch_pinned_plans;
            setBatchPinnedPlans((prev) =>
              JSON.stringify(prev) === JSON.stringify(nextPlans) ? prev : nextPlans,
            );
          }
          if (Array.isArray(data.explainer_jobs)) {
            void reconcileExplainerJobs(data.explainer_jobs);
          }
        } catch {
          // ignore malformed event frames
        }
      };

      source.onerror = () => {
        if (closed || es !== source) return;
        closeStream();
        void pollFallbackOnce();
        if (!closed && !document.hidden) {
          reconnectTimer = window.setTimeout(connect, 3200);
        }
      };
    };

    const onVisibility = () => {
      if (document.hidden) {
        clearTimers();
        closeStream();
      } else {
        connect();
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    connect();

    return () => {
      closed = true;
      clearTimers();
      closeStream();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [currentChannel, reconcileExplainerJobs, syncBatchOverview, syncNewsTasks]);

  // Refresh library & auto-graduate pending editions when any news task finishes or materializes an edition
  const prevNewsTaskStatesRef = useRef<Map<string, string>>(new Map());
  const materializedNewsEidsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const prevMap = prevNewsTaskStatesRef.current;
    const newlyFinished: TaskItem[] = [];
    const newlyMaterialized: TaskItem[] = [];
    const nextMap = new Map<string, string>();
    const persistedIds = new Set(library.map((e) => e.id));

    for (const t of tasks) {
      const key = `${currentChannel}:${t.id}`;
      const prevState = prevMap.get(key);
      nextMap.set(key, t.state);
      if (
        prevState &&
        (prevState === "queued" || prevState === "running") &&
        t.state === "done"
      ) {
        newlyFinished.push(t);
      } else if (isNewsTaskLive(t)) {
        const eid = resolveTaskEditionId(t);
        const matKey = `${currentChannel}:${eid}`;
        if (eid && !persistedIds.has(eid) && !materializedNewsEidsRef.current.has(matKey)) {
          materializedNewsEidsRef.current.add(matKey);
          newlyMaterialized.push(t);
        }
      }
    }
    prevNewsTaskStatesRef.current = nextMap;

    // If focused pending task was cancelled, leave pending view cleanly
    if (pendingNewsTaskIdRef.current) {
      const focused = tasks.find((t) => t.id === pendingNewsTaskIdRef.current);
      if (focused && focused.state === "cancelled") {
        setPendingNewsTaskId(null);
      }
    }

    if (newlyMaterialized.length > 0 && newlyFinished.length === 0) {
      const mat = newlyMaterialized[0];
      void (async () => {
        const lib = await newsApi<LibraryResponse>("library", currentChannel);
        const editions = lib.editions || [];
        setLibrary(editions);
        const eid = resolveTaskEditionId(mat);
        if (
          eid &&
          editions.some((e) => e.id === eid) &&
          pendingNewsTaskIdRef.current === mat.id
        ) {
          setPendingNewsTaskId(null);
          await loadEditionWithChannel(eid, currentChannel, currentLang, false);
        }
      })().catch(() => {});
    }

    if (newlyFinished.length > 0) {
      const done = newlyFinished[0];
      void (async () => {
        const lib = await newsApi<LibraryResponse>("library", currentChannel);
        const editions = lib.editions || [];
        setLibrary(editions);
        const explicitEid = resolveTaskEditionId(done);
        const targetEid =
          (explicitEid && editions.some((e) => e.id === explicitEid) ? explicitEid : "") ||
          (done.day ? editions.find((e) => e.date === done.day)?.id || "" : "") ||
          edition?.id ||
          editions[0]?.id ||
          "";

        const wasFocusedPending = pendingNewsTaskIdRef.current === done.id;
        if (wasFocusedPending || done.kind === "prepare" || !edition) {
          setPendingNewsTaskId(null);
          if (targetEid && editions.some((e) => e.id === targetEid)) {
            await loadEditionWithChannel(targetEid, currentChannel, currentLang, false);
          }
          if (done.kind === "prepare") {
            notice(`${done.day || "新"} 期稿件已拉取编撰完成`);
          } else if (wasFocusedPending && done.kind === "daily") {
            notice(`${done.day || "新"} 期全自动制片已完成`);
          }
        } else if (targetEid && targetEid === edition.id) {
          await loadEditionWithChannel(targetEid, currentChannel, currentLang, true);
        }
      })().catch(() => {});
    }
  }, [currentChannel, currentLang, edition, library, loadEditionWithChannel, notice, tasks]);

  // Keep Explainer job graduation handled cleanly by `reconcileExplainerJobs` via SSE above.

  // Hashchange listener
  useEffect(() => {
    const onHashChange = () => {
      if (suppressHashRef.current) return;
      const parsed = parseHash(window.location.hash);
      if (parsed.taskId) setSelectedTaskId(parsed.taskId);
      if (parsed.view === "environment" && parsed.envTab) {
        setEnvTab(parsed.envTab);
      }
      if (parsed.view !== view) {
        void navigateToView(parsed.view, {
          taskId: parsed.taskId,
          envTab: parsed.envTab || undefined,
        });
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [navigateToView, view]);

  // beforeunload guard
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const dirty =
        (view === "explainer" && explainerDirty) || Boolean(dirtyHandlerRef.current?.isDirty());
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [explainerDirty, view]);

  // Global keyboard shortcuts (⌘K, ⌘S, ?)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        if (view === "explainer" && explainerDirty) {
          e.preventDefault();
          void saveExplainerScript(true).catch((err) => {
            if (err instanceof Error) notice(err.message);
          });
          return;
        }
        const handler = dirtyHandlerRef.current;
        if (handler?.isDirty() && handler.save) {
          e.preventDefault();
          void handler.save().catch((err) => {
            if (err instanceof Error) notice(err.message);
          });
        }
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "?" || (e.key === "/" && e.shiftKey)) {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [explainerDirty, notice, saveExplainerScript, view]);

  const value: StudioContextValue = {
    theme,
    toggleTheme,
    workspace,
    view,
    lastNewsView,
    newsSubtab,
    setNewsSubtab,
    switchNewsSubtab,
    stageVisible,
    toggleStageVisible,
    tasksScope,
    setTasksScope,
    selectedExplainerJobId,
    setSelectedExplainerJobId,
    envTab,
    setEnvTab,
    navigateToView,
    switchWorkspace,
    booting,
    channels,
    channelActive,
    currentChannel,
    activeChannel,
    library,
    newsSidebarItems,
    pendingNewsTaskId,
    selectPendingNewsTask,
    dismissNewsTask,
    deleteNewsEdition,
    deleteNewsTask,
    targets,
    edition,
    currentLang,
    selectedTarget,
    setSelectedTarget,
    selectedStoryIdx,
    setSelectedStoryIdx,
    tasks,
    selectedTaskId,
    setSelectedTaskId,
    pendingDrafts,
    draftKeyFor,
    getStoryDraft,
    setStoryDraft,
    hasUnsavedLang,
    switchChannel,
    switchLang,
    reloadEdition,
    refreshAll,
    refreshChannels,
    syncNewsTasks,
    syncExplainerJobs,
    launchNewsJob,
    setChannels,
    newsChannelModalOpen,
    editingNewsChannel,
    openNewsChannelModal,
    closeNewsChannelModal,
    explainerMeta,
    explainerSeries,
    currentExplainerSeriesId,
    activeExplainerSeries,
    explainerSeriesItems,
    explainerEpisodes,
    explainerCurrentId,
    explainerDetail,
    explainerScript,
    explainerCheck,
    explainerDirty,
    explainerSubtab,
    setExplainerSubtab,
    explainerActiveJob,
    explainerJobs,
    explainerSidebarItems,
    dismissExplainerJob,
    cancelExplainerJob,
    deleteExplainerJob,
    explainerPromptIntent,
    triggerExplainerPrompt,
    explainerAdvancedOpen,
    setExplainerAdvancedOpen,
    explainerCreateOpen,
    setExplainerCreateOpen,
    explainerSeriesModalOpen,
    editingExplainerSeries,
    openExplainerSeriesModal,
    closeExplainerSeriesModal,
    explainerBiliOpen,
    setExplainerBiliOpen,
    loadExplainerOverview,
    switchExplainerSeries,
    refreshExplainerSeries,
    selectExplainerEpisode,
    deleteExplainerEpisode,
    updateExplainerScript,
    saveExplainerScript,
    runExplainerCheck,
    trackExplainerJob,
    envCards,
    envHealthy,
    refreshEnvCards,
    globalTasksOpen,
    setGlobalTasksOpen,
    logsOpen,
    setLogsOpen,
    commandPaletteOpen,
    setCommandPaletteOpen,
    shortcutsOpen,
    setShortcutsOpen,
    editionDrawerOpen,
    setEditionDrawerOpen,
    produceDrawerOpen,
    setProduceDrawerOpen,
    coverageDrawerOpen,
    setCoverageDrawerOpen,
    biliNewsDrawerOpen,
    setBiliNewsDrawerOpen,
    youtubeDrawerOpen,
    setYoutubeDrawerOpen,
    mobileSidebarOpen,
    setMobileSidebarOpen,
    lightbox,
    setLightbox,
    toastMessage,
    notice,
    confirmState,
    resolveConfirm,
    confirm,
    registerDirtyHandler,
    speechRate,
    setSpeechRate,
    batchActiveCounts,
    batchPinnedPlans,
    syncBatchOverview,
  };

  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>;
}

export function useStudio(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) throw new Error("useStudio must be used inside StudioProvider");
  return ctx;
}
