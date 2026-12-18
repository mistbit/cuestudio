import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  AudioLines,
  Cloud,
  Cpu,
  Download,
  Globe,
  Mic,
  RotateCcw,
  Sparkles,
  StopCircle,
  Upload,
  Volume2,
  Zap,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { rootApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type { ModelDownloadStatus, ModelsStatus, RuntimeSettings } from "../../lib/types";
import { Button, Field, StatusPill, Subcard } from "../ui/Primitives";
import {
  Disclosure,
  FieldLabelWithEnv,
  NumberInput,
  SecretField,
  SectionCard,
  SectionHeader,
  SectionSaveBar,
} from "./SettingsPrimitives";
import type { RuntimeDraft, RuntimeKey } from "./types";

type TtsProviderId = RuntimeDraft["tts_provider"];

const PROVIDER_CARDS: {
  id: TtsProviderId;
  label: string;
  tag: string;
  desc: string;
  icon: typeof Cpu;
}[] = [
  {
    id: "mlx",
    label: "Apple MLX",
    tag: "本机离线",
    desc: "Apple Silicon 免费克隆声线",
    icon: Cpu,
  },
  {
    id: "volc",
    label: "火山豆包",
    tag: "云端拟人",
    desc: "Seed-TTS 2.0，双工坊共享",
    icon: Sparkles,
  },
  {
    id: "openai",
    label: "OpenAI 兼容",
    tag: "云端 API",
    desc: "OpenAI / 兼容语音接口",
    icon: Cloud,
  },
  {
    id: "edge",
    label: "Edge TTS",
    tag: "零配置",
    desc: "微软神经网络发音免 Key",
    icon: Zap,
  },
  {
    id: "http",
    label: "自定义 HTTP",
    tag: "自建服务",
    desc: "Fish / CosyVoice 等桥接",
    icon: Globe,
  },
];

export function EnvTtsSection({
  rt,
  draft,
  setDraft,
  dirtyKeys,
  saving,
  onSave,
  onReset,
  onRefAudioPersisted,
}: {
  rt: RuntimeSettings;
  draft: RuntimeDraft;
  setDraft: React.Dispatch<React.SetStateAction<RuntimeDraft | null>>;
  dirtyKeys: RuntimeKey[];
  saving: boolean;
  onSave: () => void;
  onReset: () => void;
  onRefAudioPersisted: (path: string) => void;
}) {
  const { refreshEnvCards, notice } = useStudio();

  // TTS & Volc test states
  const [probingTts, setProbingTts] = useState(false);
  const [ttsTestMsg, setTtsTestMsg] = useState(rt.tts_status_hint || "");
  const [ttsTestTone, setTtsTestTone] = useState<"neutral" | "ready" | "error">("neutral");

  const [probingVolc, setProbingVolc] = useState(false);
  const [volcTestMsg, setVolcTestMsg] = useState(
    rt.volc_tts_key_configured
      ? `已配置豆包语音（${rt.volc_tts_resource_id || "seed-tts-2.0"}），可用于科普动画与资讯配音`
      : "未配置豆包 API Key（科普动画可在单集音色设置切换本机 MLX）",
  );
  const [volcTestTone, setVolcTestTone] = useState<"neutral" | "ready" | "error">(
    rt.volc_tts_key_configured ? "ready" : "neutral",
  );

  // Local MLX models & ref audio state
  const [modelsStatus, setModelsStatus] = useState<ModelsStatus | null>(null);
  const [download, setDownload] = useState<ModelDownloadStatus | null>(null);
  const [refAudioVer, setRefAudioVer] = useState(Date.now());
  const [uploadingRef, setUploadingRef] = useState(false);
  const pollTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadModels = useCallback(async () => {
    const data = await rootApi<ModelsStatus>("models/status");
    setModelsStatus(data);
    setDownload(data.download);
    return data;
  }, []);

  const startPolling = useCallback(() => {
    stopPolling();
    pollTimerRef.current = window.setInterval(async () => {
      try {
        const st = await rootApi<ModelDownloadStatus & { models?: ModelsStatus["models"] }>(
          "models/download/status",
        );
        setDownload(st);
        if (st.models) {
          setModelsStatus((prev) => (prev ? { ...prev, models: st.models!, download: st } : prev));
        }
        if (st.state !== "downloading") {
          stopPolling();
          await loadModels();
          await refreshEnvCards();
          notice(st.state === "done" ? "本地模型下载完成" : st.message || "模型下载结束");
        }
      } catch {
        // ignore transient poll failures
      }
    }, 1500);
  }, [loadModels, notice, refreshEnvCards, stopPolling]);

  useEffect(() => {
    void loadModels()
      .then((data) => {
        if (data.download?.state === "downloading") startPolling();
      })
      .catch((e) => {
        if (e instanceof Error) notice(e.message);
      });
    return () => stopPolling();
  }, [loadModels, notice, startPolling, stopPolling]);

  const update = <K extends keyof RuntimeDraft>(key: K, value: RuntimeDraft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  // Keep status hint aligned when user switches provider tiles before testing/saving
  useEffect(() => {
    setTtsTestTone("neutral");
    setTtsTestMsg(draft.tts_provider === rt.tts_provider ? rt.tts_status_hint || "" : "");
  }, [draft.tts_provider, rt.tts_provider, rt.tts_status_hint]);

  const handleTestTts = async () => {
    setProbingTts(true);
    setTtsTestTone("neutral");
    setTtsTestMsg("正在检测语音合成引擎…");
    try {
      const isVolc = draft.tts_provider === "volc";
      const res = await rootApi<{
        ok?: boolean;
        ready?: boolean;
        detail?: string;
        error?: string;
        message?: string;
        hint?: string;
      }>("settings/tts/test", {
        method: "POST",
        body: isVolc
          ? {
              provider: "volc",
              base_url: draft.volc_tts_endpoint.trim(),
              ...(draft.volc_tts_api_key.trim() ? { api_key: draft.volc_tts_api_key.trim() } : {}),
              volc_resource_id: draft.volc_tts_resource_id.trim(),
              volc_zh_voice: draft.tts_volc_zh_voice.trim(),
              volc_speech_rate: draft.tts_volc_speech_rate,
              volc_context: draft.tts_volc_context.trim(),
            }
          : {
              provider: draft.tts_provider,
              base_url: draft.tts_base_url.trim(),
              ...(draft.tts_api_key.trim() ? { api_key: draft.tts_api_key.trim() } : {}),
              model: draft.tts_model.trim(),
              zh_voice: draft.tts_zh_voice.trim(),
              edge_zh_voice: draft.tts_edge_zh_voice.trim(),
            },
      });
      const ok = res.ok ?? res.ready ?? false;
      const msg =
        res.detail || res.error || res.message || res.hint || (ok ? "TTS 引擎连通正常" : "检测未通过");
      setTtsTestTone(ok ? "ready" : "error");
      setTtsTestMsg(msg);
      if (isVolc) {
        setVolcTestTone(ok ? "ready" : "error");
        setVolcTestMsg(msg);
      }
      notice(ok ? "语音合成检测通过" : msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "TTS 检测失败";
      setTtsTestTone("error");
      setTtsTestMsg(msg);
      notice(msg);
    } finally {
      setProbingTts(false);
    }
  };

  const handleTestVolcStandalone = async () => {
    setProbingVolc(true);
    setVolcTestTone("neutral");
    setVolcTestMsg("正在试合成测试句，校验火山引擎豆包语音连通性…");
    try {
      const res = await rootApi<{ ok?: boolean; detail?: string; error?: string }>(
        "settings/tts/test",
        {
          method: "POST",
          body: {
            provider: "volc",
            base_url: draft.volc_tts_endpoint.trim(),
            ...(draft.volc_tts_api_key.trim() ? { api_key: draft.volc_tts_api_key.trim() } : {}),
            volc_resource_id: draft.volc_tts_resource_id.trim(),
            volc_zh_voice: draft.tts_volc_zh_voice.trim(),
            volc_speech_rate: draft.tts_volc_speech_rate,
            volc_context: draft.tts_volc_context.trim(),
          },
        },
      );
      const ok = Boolean(res.ok);
      const msg = res.detail || res.error || (ok ? "火山豆包语音连通正常" : "豆包语音检测失败");
      setVolcTestTone(ok ? "ready" : "error");
      setVolcTestMsg(msg);
      notice(ok ? "火山豆包语音检测通过" : msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "豆包语音检测失败";
      setVolcTestTone("error");
      setVolcTestMsg(msg);
      notice(msg);
    } finally {
      setProbingVolc(false);
    }
  };

  const handleStartDownload = async (targetId: string) => {
    try {
      const st = await rootApi<ModelDownloadStatus>("models/download", {
        method: "POST",
        body: { target_id: targetId },
      });
      setDownload(st);
      if (st.state === "downloading") startPolling();
    } catch (err) {
      notice(err instanceof Error ? err.message : "启动模型下载失败");
    }
  };

  const handleCancelDownload = async () => {
    try {
      const res = await rootApi<ModelDownloadStatus>("models/download/cancel", {
        method: "POST",
      });
      setDownload(res);
      notice("已请求取消模型下载");
    } catch (err) {
      notice(err instanceof Error ? err.message : "取消下载失败");
    }
  };

  const handleUploadRefAudio = async (file: File) => {
    setUploadingRef(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取本地音频文件失败"));
        reader.readAsDataURL(file);
      });
      const res = await rootApi<{
        path: string;
        duration_sec: number;
        sample_rate: number;
        text_warning?: boolean;
      }>("models/ref-audio/upload", {
        method: "POST",
        body: { filename: file.name, data_base64: dataUrl },
      });
      // Backend already persisted STUDIO_ZH_REF_AUDIO to .env; sync draft & baseline to avoid phantom dirty state
      onRefAudioPersisted(res.path);
      setRefAudioVer(Date.now());
      await loadModels();
      await refreshEnvCards();
      notice(
        res.text_warning
          ? `已上传并生效（${res.duration_sec}s），请补充下方「参考台词文本」并保存`
          : `已上传并生效（${res.duration_sec}s · ${res.sample_rate}Hz）`,
      );
    } catch (err) {
      notice(err instanceof Error ? err.message : "上传参考音频失败");
    } finally {
      setUploadingRef(false);
    }
  };

  const isDownloading = download?.state === "downloading";
  const showRefTextWarn = Boolean(
    modelsStatus?.zh_ref_text_warning ||
      (draft.zh_ref_audio.trim() && !draft.zh_ref_text.trim()),
  );
  const speechRateMultiplier = Math.max(
    0.5,
    1 + (Number(draft.tts_volc_speech_rate) || 0) / 100,
  ).toFixed(2);

  const hfCustomizedCount = [
    draft.hf_endpoint,
    draft.hf_home,
    draft.zh_tts_revision,
    draft.en_tts_revision,
  ].filter((v) => v.trim().length > 0).length;

  const activeProviderMeta =
    PROVIDER_CARDS.find((p) => p.id === draft.tts_provider) || PROVIDER_CARDS[0];

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={AudioLines}
        tone="purple"
        title="语音合成与音色"
        description="一站式管理配音合成后端、本地 Apple Silicon 权重下载、克隆参考音色与火山豆包凭据。"
        badge={<StatusPill tone="working">双工坊共享</StatusPill>}
        actions={
          <Button
            size="sm"
            variant="secondary"
            pill
            disabled={probingTts}
            onClick={() => void handleTestTts()}
          >
            <Volume2 className="h-3.5 w-3.5" />
            {probingTts ? "检测中…" : `测试 ${activeProviderMeta.label}`}
          </Button>
        }
      />

      <SectionSaveBar
        dirtyKeys={dirtyKeys}
        saving={saving}
        onReset={onReset}
        onSave={onSave}
        label="保存语音配置"
      />

      {/* Dual-Studio Active Routing Overview */}
      <div className="grid gap-3 sm:grid-cols-2">
        <Subcard className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-[var(--muted)]">资讯简报工坊</div>
            <div className="mt-0.5 text-[13.5px] font-bold text-[var(--ink)]">
              当前引擎：{activeProviderMeta.label}
            </div>
          </div>
          <StatusPill tone={rt.tts_ready ? "ready" : "dirty"}>
            {rt.tts_ready ? "已就绪" : "待配置"}
          </StatusPill>
        </Subcard>
        <Subcard className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-[var(--muted)]">科普动画工坊</div>
            <div className="mt-0.5 text-[13.5px] font-bold text-[var(--ink)]">
              默认火山豆包（单集可切本机 MLX）
            </div>
          </div>
          <StatusPill tone={rt.volc_tts_key_configured ? "ready" : "neutral"}>
            {rt.volc_tts_key_configured ? "豆包已配置" : "可回退 MLX"}
          </StatusPill>
        </Subcard>
      </div>

      {/* Provider Selector Tile Grid */}
      <SectionCard
        title="选择默认配音后端"
        description="下方仅展示所选引擎所需的参数，减少无关项干扰。"
      >
        <div className="space-y-4">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            {PROVIDER_CARDS.map((p) => {
              const Icon = p.icon;
              const selected = draft.tts_provider === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => update("tts_provider", p.id)}
                  className={cn(
                    "flex flex-col justify-between gap-2 rounded-[13px] border p-3 text-left transition",
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]/70 shadow-[0_2px_10px_rgba(0,122,255,0.12)]"
                      : "border-[var(--edge)] bg-[var(--surface-sub)]/65 hover:border-[var(--edge-strong)] hover:bg-[var(--surface-hover)]",
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <Icon
                      className={cn(
                        "h-4 w-4",
                        selected ? "text-[var(--accent-text)]" : "text-[var(--muted)]",
                      )}
                    />
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-[1px] text-[10px] font-semibold",
                        selected
                          ? "bg-[var(--accent)] text-white"
                          : "bg-[var(--surface)] text-[var(--muted)]",
                      )}
                    >
                      {p.tag}
                    </span>
                  </div>
                  <div>
                    <div className="text-[13px] font-bold text-[var(--ink)]">{p.label}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[var(--muted)]">
                      {p.desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Dynamic Panel: Volcengine Seed-TTS (Unified credentials + voice controls!) */}
          {draft.tts_provider === "volc" && (
            <Subcard className="space-y-4 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[13.5px] font-bold text-[var(--ink)]">
                    火山引擎豆包语音 (Seed-TTS V3) 凭据与默认播报音色
                  </div>
                  <p className="text-[11.5px] text-[var(--muted)]">
                    此处凭据同时服务于「科普动画」与「资讯简报」双工坊，无需重复配置。
                  </p>
                </div>
                <StatusPill tone={rt.volc_tts_key_configured ? "ready" : "dirty"}>
                  {rt.volc_tts_key_configured ? "已配置 Key" : "未配置 Key"}
                </StatusPill>
              </div>

              <div className="grid gap-3.5 sm:grid-cols-3">
                <SecretField
                  label="豆包 API Key"
                  envKey="VOLC_TTS_API_KEY"
                  value={draft.volc_tts_api_key}
                  configured={rt.volc_tts_key_configured}
                  cleared={draft.clear_volc_tts_api_key}
                  placeholder="输入火山引擎 x-api-key"
                  onChange={(v) => update("volc_tts_api_key", v)}
                  onToggleClear={(c) => update("clear_volc_tts_api_key", c)}
                />
                <Field
                  label={<FieldLabelWithEnv label="Resource ID" envKey="VOLC_TTS_RESOURCE_ID" />}
                >
                  <input
                    list="cue-volc-resources"
                    value={draft.volc_tts_resource_id}
                    onChange={(e) => update("volc_tts_resource_id", e.target.value)}
                    placeholder="seed-tts-2.0"
                    className="apple-input w-full font-mono text-[12.5px]"
                  />
                </Field>
                <Field label={<FieldLabelWithEnv label="接口地址" envKey="VOLC_TTS_ENDPOINT" />}>
                  <input
                    type="url"
                    value={draft.volc_tts_endpoint}
                    onChange={(e) => update("volc_tts_endpoint", e.target.value)}
                    placeholder={rt.volc_tts_endpoint_effective}
                    className="apple-input w-full font-mono text-[12px]"
                  />
                </Field>
              </div>

              <div className="grid gap-3.5 border-t border-[var(--edge)] pt-3.5 sm:grid-cols-3">
                <Field label="资讯中文豆包音色">
                  <input
                    list="cue-volc-speakers"
                    value={draft.tts_volc_zh_voice}
                    onChange={(e) => update("tts_volc_zh_voice", e.target.value)}
                    className="apple-input w-full font-mono text-[12px]"
                  />
                </Field>
                <Field label="资讯英文豆包音色">
                  <input
                    list="cue-volc-speakers"
                    value={draft.tts_volc_en_voice}
                    onChange={(e) => update("tts_volc_en_voice", e.target.value)}
                    className="apple-input w-full font-mono text-[12px]"
                  />
                </Field>
                <Field
                  label={
                    <span className="flex items-center justify-between">
                      <span>播报语速</span>
                      <span className="font-mono text-[11.5px] font-bold text-[var(--accent-text)]">
                        {speechRateMultiplier}× ({draft.tts_volc_speech_rate})
                      </span>
                    </span>
                  }
                >
                  <div className="flex items-center gap-2.5 pt-1">
                    <input
                      type="range"
                      min={-50}
                      max={100}
                      step={5}
                      value={draft.tts_volc_speech_rate}
                      onChange={(e) => update("tts_volc_speech_rate", Number(e.target.value))}
                      className="h-1.5 flex-1 cursor-pointer accent-[var(--accent)]"
                    />
                    <NumberInput
                      min={-50}
                      max={100}
                      fallback={0}
                      value={draft.tts_volc_speech_rate}
                      onChange={(n) => update("tts_volc_speech_rate", n)}
                      className="w-18 py-1 text-center text-[12px]"
                    />
                  </div>
                </Field>
              </div>

              <Field label="豆包 2.0 资讯语气指令（可选，留空为默认播报腔）">
                <input
                  value={draft.tts_volc_context}
                  onChange={(e) => update("tts_volc_context", e.target.value)}
                  placeholder="例如：请用干脆清晰的科技新闻播报女声讲述。"
                  className="apple-input w-full text-[12.5px]"
                />
              </Field>
            </Subcard>
          )}

          {/* Dynamic Panel: OpenAI / Custom HTTP */}
          {(draft.tts_provider === "openai" || draft.tts_provider === "http") && (
            <Subcard className="grid gap-4 p-4 sm:grid-cols-2">
              <Field label={<FieldLabelWithEnv label="TTS 接口地址" envKey="STUDIO_TTS_BASE_URL" />}>
                <input
                  type="url"
                  value={draft.tts_base_url}
                  onChange={(e) => update("tts_base_url", e.target.value)}
                  placeholder="https://api.openai.com/v1"
                  className="apple-input w-full font-mono text-[12.5px]"
                />
              </Field>

              <SecretField
                label="TTS API Key"
                envKey="STUDIO_TTS_API_KEY"
                value={draft.tts_api_key}
                configured={rt.tts_key_configured}
                cleared={draft.clear_tts_api_key}
                placeholder="留空复用 OpenAI Key 或免 Key"
                onChange={(v) => update("tts_api_key", v)}
                onToggleClear={(c) => update("clear_tts_api_key", c)}
              />

              <Field label={<FieldLabelWithEnv label="TTS 模型" envKey="STUDIO_TTS_MODEL" />}>
                <input
                  value={draft.tts_model}
                  onChange={(e) => update("tts_model", e.target.value)}
                  placeholder="tts-1"
                  className="apple-input w-full font-mono text-[12.5px]"
                />
              </Field>

              <div className="grid grid-cols-2 gap-3">
                <Field label="中文音色">
                  <input
                    value={draft.tts_zh_voice}
                    onChange={(e) => update("tts_zh_voice", e.target.value)}
                    className="apple-input w-full font-mono text-[12.5px]"
                  />
                </Field>
                <Field label="英文音色">
                  <input
                    value={draft.tts_en_voice}
                    onChange={(e) => update("tts_en_voice", e.target.value)}
                    className="apple-input w-full font-mono text-[12.5px]"
                  />
                </Field>
              </div>
            </Subcard>
          )}

          {/* Dynamic Panel: Edge TTS */}
          {draft.tts_provider === "edge" && (
            <Subcard className="grid gap-4 p-4 sm:grid-cols-2">
              <Field label="Edge 中文发音人">
                <input
                  value={draft.tts_edge_zh_voice}
                  onChange={(e) => update("tts_edge_zh_voice", e.target.value)}
                  className="apple-input w-full font-mono text-[12.5px]"
                />
              </Field>
              <Field label="Edge 英文发音人">
                <input
                  value={draft.tts_edge_en_voice}
                  onChange={(e) => update("tts_edge_en_voice", e.target.value)}
                  className="apple-input w-full font-mono text-[12.5px]"
                />
              </Field>
            </Subcard>
          )}

          {/* Shared TTS Test Feedback */}
          {ttsTestMsg && (
            <div
              className={cn(
                "flex items-center justify-between gap-2 rounded-[11px] border px-3.5 py-2.5 text-[12px]",
                ttsTestTone === "ready"
                  ? "border-[var(--green)]/25 bg-[var(--green-soft)]/50"
                  : ttsTestTone === "error"
                    ? "border-[var(--red)]/25 bg-[var(--red-soft)]/50"
                    : "border-[var(--edge)] bg-[var(--surface-sub)]/75",
              )}
            >
              <span className="min-w-0 break-words text-[var(--ink-2)]">{ttsTestMsg}</span>
              {ttsTestTone !== "neutral" && (
                <StatusPill tone={ttsTestTone === "ready" ? "ready" : "error"}>
                  {ttsTestTone === "ready" ? "可用" : "失败"}
                </StatusPill>
              )}
            </div>
          )}
        </div>
      </SectionCard>

      {/* Secondary Shared Volcengine Credentials (shown when active News TTS is NOT volc, so Explainer can still configure it) */}
      {draft.tts_provider !== "volc" && (
        <Disclosure
          title="科普动画默认语音：火山引擎豆包凭据 (Seed-TTS V3)"
          subtitle={volcTestMsg}
          badge={
            <StatusPill tone={rt.volc_tts_key_configured ? "ready" : "neutral"}>
              {rt.volc_tts_key_configured ? "已配置" : "未配置"}
            </StatusPill>
          }
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] text-[var(--muted)]">
                即使资讯简报使用 {activeProviderMeta.label}，配置豆包 Key 后「科普动画工坊」仍可直接调用拟人语音。
              </p>
              <Button
                size="sm"
                variant="secondary"
                pill
                disabled={probingVolc}
                onClick={() => void handleTestVolcStandalone()}
              >
                {probingVolc ? "测试中…" : "测试豆包语音"}
              </Button>
            </div>
            <div className="grid gap-3.5 sm:grid-cols-3">
              <SecretField
                label="豆包 API Key"
                envKey="VOLC_TTS_API_KEY"
                value={draft.volc_tts_api_key}
                configured={rt.volc_tts_key_configured}
                cleared={draft.clear_volc_tts_api_key}
                placeholder="输入火山引擎 x-api-key"
                onChange={(v) => update("volc_tts_api_key", v)}
                onToggleClear={(c) => update("clear_volc_tts_api_key", c)}
              />
              <Field
                label={<FieldLabelWithEnv label="Resource ID" envKey="VOLC_TTS_RESOURCE_ID" />}
              >
                <input
                  list="cue-volc-resources"
                  value={draft.volc_tts_resource_id}
                  onChange={(e) => update("volc_tts_resource_id", e.target.value)}
                  placeholder="seed-tts-2.0"
                  className="apple-input w-full font-mono text-[12.5px]"
                />
              </Field>
              <Field label={<FieldLabelWithEnv label="接口地址" envKey="VOLC_TTS_ENDPOINT" />}>
                <input
                  type="url"
                  value={draft.volc_tts_endpoint}
                  onChange={(e) => update("volc_tts_endpoint", e.target.value)}
                  placeholder={rt.volc_tts_endpoint_effective}
                  className="apple-input w-full font-mono text-[12px]"
                />
              </Field>
            </div>
            {volcTestTone !== "neutral" && (
              <div
                className={cn(
                  "flex items-center justify-between gap-2 rounded-[10px] border px-3.5 py-2 text-[12px]",
                  volcTestTone === "ready"
                    ? "border-[var(--green)]/25 bg-[var(--green-soft)]/50"
                    : "border-[var(--red)]/25 bg-[var(--red-soft)]/50",
                )}
              >
                <span className="min-w-0 break-words text-[var(--ink-2)]">{volcTestMsg}</span>
                <StatusPill tone={volcTestTone === "ready" ? "ready" : "error"}>
                  {volcTestTone === "ready" ? "可用" : "失败"}
                </StatusPill>
              </div>
            )}
          </div>
        </Disclosure>
      )}

      {/* Local MLX Models & Voice Clone (Always prominent when MLX selected; collapsible otherwise) */}
      {draft.tts_provider === "mlx" ? (
        <>
          <LocalModelsCard
            modelsStatus={modelsStatus}
            download={download}
            isDownloading={isDownloading}
            draft={draft}
            hfCustomizedCount={hfCustomizedCount}
            update={update}
            onStartDownload={handleStartDownload}
            onCancelDownload={handleCancelDownload}
          />
          <VoiceCloneCard
            modelsStatus={modelsStatus}
            draft={draft}
            refAudioVer={refAudioVer}
            uploadingRef={uploadingRef}
            showRefTextWarn={showRefTextWarn}
            fileInputRef={fileInputRef}
            update={update}
            onUploadRefAudio={handleUploadRefAudio}
          />
        </>
      ) : (
        <Disclosure
          title="本地 MLX 模型权重与克隆音色（备用 / 字幕对齐）"
          subtitle="即使使用云端配音，本地 Forced Aligner 模型也可提供词级精确字幕时间轴。"
          badge={
            <StatusPill tone="neutral">
              已缓存 {(modelsStatus?.models || []).filter((m) => m.cached).length}/
              {(modelsStatus?.models || []).length || 3}
            </StatusPill>
          }
        >
          <div className="space-y-4">
            <LocalModelsCard
              embedded
              modelsStatus={modelsStatus}
              download={download}
              isDownloading={isDownloading}
              draft={draft}
              hfCustomizedCount={hfCustomizedCount}
              update={update}
              onStartDownload={handleStartDownload}
              onCancelDownload={handleCancelDownload}
            />
            <VoiceCloneCard
              embedded
              modelsStatus={modelsStatus}
              draft={draft}
              refAudioVer={refAudioVer}
              uploadingRef={uploadingRef}
              showRefTextWarn={showRefTextWarn}
              fileInputRef={fileInputRef}
              update={update}
              onUploadRefAudio={handleUploadRefAudio}
            />
          </div>
        </Disclosure>
      )}

      {/* Shared Datalists */}
      <datalist id="cue-volc-resources">
        <option value="seed-tts-2.0">豆包语音大模型 2.0</option>
        <option value="seed-tts-1.0">经典 1.0</option>
      </datalist>
      <datalist id="cue-volc-speakers">
        {(rt.volc_speakers || []).map((sp) => (
          <option key={sp.id} value={sp.id}>
            {sp.name}
          </option>
        ))}
      </datalist>
    </div>
  );
}

function LocalModelsCard({
  embedded,
  modelsStatus,
  download,
  isDownloading,
  draft,
  hfCustomizedCount,
  update,
  onStartDownload,
  onCancelDownload,
}: {
  embedded?: boolean;
  modelsStatus: ModelsStatus | null;
  download: ModelDownloadStatus | null;
  isDownloading: boolean;
  draft: RuntimeDraft;
  hfCustomizedCount: number;
  update: <K extends keyof RuntimeDraft>(key: K, value: RuntimeDraft[K]) => void;
  onStartDownload: (targetId: string) => void;
  onCancelDownload: () => void;
}) {
  const inner = (
    <div className="space-y-4">
      {download && download.state !== "idle" && (
        <Subcard className="flex flex-wrap items-center justify-between gap-3 border-[var(--accent)]/30 bg-[var(--accent-soft)]/70 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-1.5 text-[12.5px]">
            <div className="font-semibold text-[var(--ink)]">
              {download.message || download.state}
              {download.state === "downloading" && download.bytes_total > 0
                ? ` (${download.progress_pct || 0}% · ${download.bytes_downloaded_human || "0 B"} / ${download.bytes_total_human})`
                : download.state === "downloading" && download.total
                  ? ` (${download.completed || 0}/${download.total})`
                  : ""}
            </div>
            {isDownloading && (
              <div className="h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-white/50 dark:bg-black/30">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all"
                  style={{ width: `${Math.max(download.progress_pct || 0, 6)}%` }}
                />
              </div>
            )}
          </div>
          {isDownloading && (
            <Button size="sm" variant="danger" pill onClick={onCancelDownload}>
              <StopCircle className="h-3.5 w-3.5" />
              取消下载
            </Button>
          )}
        </Subcard>
      )}

      <div className="divide-y divide-[var(--edge)] overflow-hidden rounded-[12px] border border-[var(--edge)] bg-[var(--surface-sub)]/45">
        {(modelsStatus?.models || []).map((m) => (
          <div
            key={m.id}
            className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13.5px] font-bold text-[var(--ink)]">{m.label}</span>
                <StatusPill tone={m.cached ? "ready" : m.optional ? "neutral" : "dirty"}>
                  {m.cached
                    ? `已缓存 · ${m.size_human}`
                    : m.optional
                      ? "可选 · 未下载"
                      : "必需 · 未下载"}
                </StatusPill>
              </div>
              {m.description && (
                <p className="text-[12px] text-[var(--muted)]">{m.description}</p>
              )}
              <div className="truncate font-mono text-[11px] text-[var(--tertiary)]">
                {m.repo_id}
                {m.revision ? ` @ ${m.revision.slice(0, 10)}` : ""}
              </div>
            </div>
            <Button
              size="sm"
              variant={m.cached ? "ghost" : "secondary"}
              pill
              disabled={isDownloading}
              onClick={() => onStartDownload(m.id)}
            >
              <Download className="h-3.5 w-3.5" />
              {m.cached ? "校验更新" : "下载"}
            </Button>
          </div>
        ))}
      </div>

      {/* HuggingFace Mirror & Repo Overrides tucked in Disclosure */}
      <Disclosure
        title="HuggingFace 下载镜像与高级模型仓库覆盖"
        subtitle={
          modelsStatus?.hf_endpoint
            ? `当前镜像：${modelsStatus.hf_endpoint}`
            : "默认直连 huggingface.co；国内网络可一键切换 hf-mirror.com 加速下载。"
        }
        badge={
          hfCustomizedCount > 0 ? (
            <StatusPill tone="working">已自定义 {hfCustomizedCount} 项</StatusPill>
          ) : (
            <StatusPill tone="neutral">默认仓库</StatusPill>
          )
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field
              label={
                <span className="flex items-center justify-between gap-2">
                  <span>HuggingFace 下载镜像</span>
                  <button
                    type="button"
                    onClick={() =>
                      update(
                        "hf_endpoint",
                        draft.hf_endpoint === "https://hf-mirror.com"
                          ? ""
                          : "https://hf-mirror.com",
                      )
                    }
                    className="text-[11px] font-semibold text-[var(--accent-text)] hover:underline"
                  >
                    {draft.hf_endpoint === "https://hf-mirror.com"
                      ? "恢复官方源"
                      : "填入国内镜像 hf-mirror"}
                  </button>
                </span>
              }
            >
              <input
                type="url"
                value={draft.hf_endpoint}
                onChange={(e) => update("hf_endpoint", e.target.value)}
                placeholder="https://hf-mirror.com（留空直连官方源）"
                className="apple-input w-full font-mono text-[12.5px]"
              />
            </Field>
            <Field label={<FieldLabelWithEnv label="HF 缓存目录" envKey="HF_HOME" />}>
              <input
                value={draft.hf_home}
                onChange={(e) => update("hf_home", e.target.value)}
                placeholder={modelsStatus?.hf_cache_dir || "默认 .cache/hf"}
                className="apple-input w-full font-mono text-[12.5px]"
              />
            </Field>
          </div>

          <div className="grid gap-3 border-t border-[var(--edge)] pt-3 sm:grid-cols-2">
            <Field label="中文 TTS 模型 Repo ID">
              <input
                value={draft.zh_tts_model}
                onChange={(e) => update("zh_tts_model", e.target.value)}
                className="apple-input w-full font-mono text-[12px]"
              />
            </Field>
            <Field label="中文 TTS Revision">
              <input
                value={draft.zh_tts_revision}
                onChange={(e) => update("zh_tts_revision", e.target.value)}
                placeholder="留空使用默认版本"
                className="apple-input w-full font-mono text-[12px]"
              />
            </Field>
            <Field label="英文 TTS 模型 Repo ID">
              <input
                value={draft.en_tts_model}
                onChange={(e) => update("en_tts_model", e.target.value)}
                className="apple-input w-full font-mono text-[12px]"
              />
            </Field>
            <Field label="英文 TTS Revision">
              <input
                value={draft.en_tts_revision}
                onChange={(e) => update("en_tts_revision", e.target.value)}
                placeholder="留空使用默认版本"
                className="apple-input w-full font-mono text-[12px]"
              />
            </Field>
            <Field label="Forced Aligner 对齐模型" className="sm:col-span-2">
              <input
                value={draft.aligner_model}
                onChange={(e) => update("aligner_model", e.target.value)}
                className="apple-input w-full font-mono text-[12px]"
              />
            </Field>
          </div>
        </div>
      </Disclosure>
    </div>
  );

  if (embedded) {
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[13px] font-bold text-[var(--ink)]">本地 MLX / HuggingFace 模型</div>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={isDownloading}
              onClick={() => onStartDownload("required")}
            >
              <Download className="h-3.5 w-3.5" />
              下载必需
            </Button>
            <Button
              size="sm"
              variant="primary"
              pill
              disabled={isDownloading}
              onClick={() => onStartDownload("all")}
            >
              下载全部
            </Button>
          </div>
        </div>
        {inner}
      </div>
    );
  }

  return (
    <SectionCard
      title="本地语音与对齐模型 (Apple MLX)"
      description={`缓存目录：${modelsStatus?.hf_cache_dir || "默认"} · ${
        modelsStatus?.hf_endpoint ? `镜像 ${modelsStatus.hf_endpoint}` : "官方源 huggingface.co"
      }`}
      icon={Cpu}
      tone="blue"
      headerActions={
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={isDownloading}
            onClick={() => onStartDownload("required")}
          >
            <Download className="h-3.5 w-3.5" />
            下载必需
          </Button>
          <Button
            size="sm"
            variant="primary"
            pill
            disabled={isDownloading}
            onClick={() => onStartDownload("all")}
          >
            <Download className="h-3.5 w-3.5" />
            下载全部
          </Button>
        </>
      }
    >
      {inner}
    </SectionCard>
  );
}

function VoiceCloneCard({
  embedded,
  modelsStatus,
  draft,
  refAudioVer,
  uploadingRef,
  showRefTextWarn,
  fileInputRef,
  update,
  onUploadRefAudio,
}: {
  embedded?: boolean;
  modelsStatus: ModelsStatus | null;
  draft: RuntimeDraft;
  refAudioVer: number;
  uploadingRef: boolean;
  showRefTextWarn: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  update: <K extends keyof RuntimeDraft>(key: K, value: RuntimeDraft[K]) => void;
  onUploadRefAudio: (file: File) => void;
}) {
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <StatusPill tone={modelsStatus?.zh_ref_audio_info?.valid ? "ready" : "dirty"}>
        {modelsStatus?.zh_ref_audio_info?.valid
          ? `WAV 有效 · ${modelsStatus.zh_ref_audio_info.duration_sec}s · ${modelsStatus.zh_ref_audio_info.sample_rate}Hz`
          : modelsStatus?.zh_ref_audio_info?.error || "音频不可用"}
      </StatusPill>
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onUploadRefAudio(file);
        }}
      />
      <Button
        size="sm"
        variant="secondary"
        pill
        disabled={uploadingRef}
        onClick={() => fileInputRef.current?.click()}
      >
        <Upload className="h-3.5 w-3.5" />
        {uploadingRef ? "转码处理中…" : "上传新参考音"}
      </Button>
      {draft.zh_ref_audio && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            update("zh_ref_audio", "");
            update("zh_ref_text", "");
          }}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          恢复默认
        </Button>
      )}
    </div>
  );

  const body = (
    <div className="space-y-4">
      {modelsStatus?.zh_ref_audio_info?.valid && (
        <div className="rounded-[12px] border border-[var(--edge)] bg-[var(--surface-sub)]/70 p-2.5">
          <audio
            controls
            preload="none"
            src={`/api/models/ref-audio?v=${refAudioVer}`}
            className="h-9 w-full"
          />
        </div>
      )}

      {showRefTextWarn && (
        <Subcard className="flex items-start gap-2.5 border-[var(--amber)]/35 bg-[var(--amber-soft)]/75 p-3 text-[12px]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--amber)]" />
          <span>
            已指定自定义中文参考音频，请同时填写与音频逐字一致的「参考台词文本」并保存，否则克隆声线可能失真。
          </span>
        </Subcard>
      )}

      <div className="grid gap-3.5 sm:grid-cols-2">
        <Field label={<FieldLabelWithEnv label="自定义参考音频路径" envKey="STUDIO_ZH_REF_AUDIO" />}>
          <input
            value={draft.zh_ref_audio}
            onChange={(e) => update("zh_ref_audio", e.target.value)}
            placeholder="留空使用项目默认主播样本"
            className="apple-input w-full font-mono text-[12px]"
          />
        </Field>
        <Field label={<FieldLabelWithEnv label="参考台词文本" envKey="STUDIO_ZH_REF_TEXT" />}>
          <input
            value={draft.zh_ref_text}
            onChange={(e) => update("zh_ref_text", e.target.value)}
            placeholder="与参考音频逐字一致的转写文本"
            className="apple-input w-full"
          />
        </Field>
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div className="space-y-3 border-t border-[var(--edge)] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[13px] font-bold text-[var(--ink)]">中文克隆音色参考音频</div>
          {actions}
        </div>
        {body}
      </div>
    );
  }

  return (
    <SectionCard
      title="中文克隆音色参考音频 (Voice Clone)"
      description="用于本地 Qwen3-TTS 零样本克隆中文新闻主播声线（要求 1–60 秒清晰人声）。"
      icon={Mic}
      tone="purple"
      badge={<StatusPill tone="neutral">资讯简报</StatusPill>}
      headerActions={actions}
    >
      {body}
    </SectionCard>
  );
}
