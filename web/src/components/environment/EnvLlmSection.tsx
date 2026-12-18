import React, { useState } from "react";
import { Check, Sparkles, Wifi } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { rootApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type { LlmPreset, RuntimeSettings } from "../../lib/types";
import { Button, Field, SegmentedControl, StatusPill, Subcard } from "../ui/Primitives";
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

interface ProbeModelItem {
  id: string;
  label?: string;
}

export function EnvLlmSection({
  rt,
  draft,
  setDraft,
  dirtyKeys,
  saving,
  onSave,
  onReset,
}: {
  rt: RuntimeSettings;
  draft: RuntimeDraft;
  setDraft: React.Dispatch<React.SetStateAction<RuntimeDraft | null>>;
  dirtyKeys: RuntimeKey[];
  saving: boolean;
  onSave: () => void;
  onReset: () => void;
}) {
  const { notice } = useStudio();

  const [probingLlm, setProbingLlm] = useState(false);
  const [llmStatusMsg, setLlmStatusMsg] = useState("");
  const [llmStatusTone, setLlmStatusTone] = useState<"neutral" | "ready" | "dirty" | "error">(
    rt.llm_ready ? "ready" : "neutral",
  );
  const [probedModels, setProbedModels] = useState<ProbeModelItem[]>([]);

  const update = <K extends keyof RuntimeDraft>(key: K, value: RuntimeDraft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const applyPreset = (p: LlmPreset) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        llm_provider: p.provider || "openai",
        llm_base_url: p.base_url || prev.llm_base_url,
        llm_model: p.default_model || prev.llm_model,
        clear_llm_api_key: false,
      };
    });
  };

  const isLocalUrl = (url: string) =>
    /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(url.trim());

  const handleTestLlm = async () => {
    setProbingLlm(true);
    setLlmStatusTone("neutral");
    setLlmStatusMsg("正在测试连通并拉取模型列表…");
    try {
      const base = draft.llm_base_url.trim().replace(/\/+$/, "");
      const key = draft.llm_api_key.trim();
      const model = draft.llm_model.trim();
      const res = await rootApi<{
        ok: boolean;
        error?: string;
        provider: string;
        checked_model: string;
        model_available?: boolean;
        models: ProbeModelItem[];
      }>("settings/llm/test", {
        method: "POST",
        body: {
          provider: draft.llm_provider,
          ...(base ? { base_url: base } : {}),
          ...(key ? { api_key: key } : {}),
          ...(model ? { model } : {}),
        },
      });

      if (!res.ok) {
        setLlmStatusTone("error");
        setLlmStatusMsg("连接失败：" + (res.error || "不可达"));
        return;
      }

      setProbedModels(res.models || []);
      if (res.model_available === false) {
        setLlmStatusTone("dirty");
        setLlmStatusMsg(
          `连通正常（${res.provider} · 共 ${res.models.length} 个模型），但「${res.checked_model}」不在返回列表中，请从下方选择`,
        );
      } else {
        setLlmStatusTone("ready");
        setLlmStatusMsg(
          `连通正常（${res.provider}），模型「${res.checked_model}」可用（共 ${res.models.length} 个模型）`,
        );
      }
      notice(res.model_available === false ? "网关已连通，请核对模型名称" : "大模型连通性测试通过");
    } catch (err) {
      setLlmStatusTone("error");
      setLlmStatusMsg(`连接失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setProbingLlm(false);
    }
  };

  const advancedCustomized =
    draft.llm_reasoning_effort !== "off" || draft.llm_max_tokens !== 4096;

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={Sparkles}
        tone="indigo"
        title="写稿大模型 (LLM)"
        description="统一驱动「资讯简报」新闻精选写稿与「科普动画」脚本分镜编排，支持云端网关与本地 Ollama。"
        badge={
          <>
            <StatusPill tone="working">双工坊共享</StatusPill>
            <StatusPill tone={rt.llm_ready ? "ready" : "dirty"}>
              {rt.llm_ready ? "已就绪" : "待配置"}
            </StatusPill>
          </>
        }
        actions={
          <Button
            size="sm"
            variant="secondary"
            pill
            disabled={probingLlm}
            onClick={() => void handleTestLlm()}
          >
            <Wifi className={cn("h-3.5 w-3.5", probingLlm && "animate-pulse")} />
            {probingLlm ? "探测中…" : "测试连通并拉取模型"}
          </Button>
        }
      />

      <SectionSaveBar
        dirtyKeys={dirtyKeys}
        saving={saving}
        onReset={onReset}
        onSave={onSave}
        label="保存大模型配置"
      />

      {/* Core Connection Card */}
      <SectionCard
        title="模型网关与连接凭据"
        description="选择常用预设可自动填入接口协议、Base URL 与推荐默认模型。"
      >
        <div className="space-y-5">
          {/* Presets */}
          {rt.llm_presets?.length > 0 && (
            <div>
              <div className="mb-2 text-[11.5px] font-semibold text-[var(--muted)]">
                常用网关预设
              </div>
              <div className="flex flex-wrap gap-2">
                {rt.llm_presets.map((p) => {
                  const active =
                    draft.llm_provider === p.provider &&
                    draft.llm_base_url.trim().replace(/\/+$/, "") ===
                      (p.base_url || "").trim().replace(/\/+$/, "");
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPreset(p)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-semibold transition",
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] shadow-[0_1px_4px_rgba(0,122,255,0.14)]"
                          : "border-[var(--edge)] bg-[var(--surface-sub)]/80 text-[var(--ink-2)] hover:border-[var(--edge-strong)] hover:bg-[var(--surface-hover)]",
                      )}
                    >
                      {active && <Check className="h-3 w-3 shrink-0" />}
                      <span>{p.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Protocol & Key */}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={<FieldLabelWithEnv label="接口协议" envKey="LLM_PROVIDER" />}>
              <SegmentedControl<"openai" | "anthropic" | "gemini">
                value={draft.llm_provider}
                onChange={(v) => update("llm_provider", v)}
                className="w-full justify-between"
                options={[
                  { value: "openai", label: "OpenAI 兼容" },
                  { value: "anthropic", label: "Anthropic" },
                  { value: "gemini", label: "Gemini" },
                ]}
              />
            </Field>

            <SecretField
              label="API Key"
              envKey="LLM_API_KEY"
              value={draft.llm_api_key}
              configured={rt.llm_key_configured}
              cleared={draft.clear_llm_api_key}
              placeholder={
                isLocalUrl(draft.llm_base_url)
                  ? "本地端点可留空"
                  : "输入 sk- 或供应商 API Key"
              }
              onChange={(v) => update("llm_api_key", v)}
              onToggleClear={(c) => update("clear_llm_api_key", c)}
            />
          </div>

          {/* Base URL & Model */}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={<FieldLabelWithEnv label="网关地址" envKey="LLM_BASE_URL" />}>
              <input
                type="url"
                value={draft.llm_base_url}
                onChange={(e) => update("llm_base_url", e.target.value)}
                placeholder="https://api.openai.com/v1"
                className="apple-input w-full font-mono text-[12.5px]"
              />
            </Field>

            <Field label={<FieldLabelWithEnv label="写稿模型名称" envKey="LLM_MODEL" />}>
              <div className="space-y-2">
                <input
                  list="cue-llm-model-list"
                  value={draft.llm_model}
                  onChange={(e) => update("llm_model", e.target.value)}
                  placeholder="例如：gpt-4o / claude-sonnet-4 / gemini-2.5-pro"
                  className="apple-input w-full font-mono text-[12.5px]"
                />
                <datalist id="cue-llm-model-list">
                  {probedModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label || m.id}
                    </option>
                  ))}
                </datalist>
                {probedModels.length > 0 && (
                  <select
                    value={
                      probedModels.some((m) => m.id === draft.llm_model) ? draft.llm_model : ""
                    }
                    onChange={(e) => {
                      if (e.target.value) update("llm_model", e.target.value);
                    }}
                    className="apple-input w-full text-[12px]"
                  >
                    <option value="">从 {probedModels.length} 个已拉取模型中快速选择…</option>
                    {probedModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </Field>
          </div>

          {/* Test Result Banner */}
          {llmStatusMsg && (
            <Subcard
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[12.5px]",
                llmStatusTone === "ready" && "border-[var(--green)]/25 bg-[var(--green-soft)]/50",
                llmStatusTone === "error" && "border-[var(--red)]/25 bg-[var(--red-soft)]/50",
                llmStatusTone === "dirty" && "border-[var(--amber)]/30 bg-[var(--amber-soft)]/50",
              )}
            >
              <span className="min-w-0 flex-1 break-words text-[var(--ink-2)]">
                {llmStatusMsg}
              </span>
              <StatusPill tone={llmStatusTone}>
                {llmStatusTone === "ready"
                  ? "连通正常"
                  : llmStatusTone === "error"
                    ? "连接异常"
                    : llmStatusTone === "dirty"
                      ? "需核对模型"
                      : "检测中"}
              </StatusPill>
            </Subcard>
          )}

          {/* Collapsible Advanced Generation Params */}
          <Disclosure
            title="进阶生成参数"
            subtitle="控制思考链深度与单次最大输出 Token 数，默认配置已适合绝大多数模型。"
            badge={
              <StatusPill tone={advancedCustomized ? "working" : "neutral"}>
                推理: {draft.llm_reasoning_effort} · 上限: {draft.llm_max_tokens}
              </StatusPill>
            }
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={<FieldLabelWithEnv label="推理深度" envKey="LLM_REASONING_EFFORT" />}
                hint="仅对支持 reasoning_effort 的推理模型生效；关闭可显著加快出稿速度。"
              >
                <select
                  value={draft.llm_reasoning_effort}
                  onChange={(e) =>
                    update(
                      "llm_reasoning_effort",
                      e.target.value as "off" | "low" | "medium" | "high",
                    )
                  }
                  className="apple-input w-full"
                >
                  <option value="off">off（关闭推理，更快出稿）</option>
                  <option value="low">low（轻量思考）</option>
                  <option value="medium">medium（均衡思考）</option>
                  <option value="high">high（深度思考）</option>
                </select>
              </Field>

              <Field
                label={<FieldLabelWithEnv label="单次输出上限 (Tokens)" envKey="LLM_MAX_TOKENS" />}
                hint="范围 1024 – 32768；长科普分镜建议 ≥ 4096。"
              >
                <NumberInput
                  min={1024}
                  max={32768}
                  fallback={4096}
                  value={draft.llm_max_tokens}
                  onChange={(n) => update("llm_max_tokens", n)}
                />
              </Field>
            </div>
          </Disclosure>
        </div>
      </SectionCard>
    </div>
  );
}
