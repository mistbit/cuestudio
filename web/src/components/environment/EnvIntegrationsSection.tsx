import React from "react";
import { Image, KeyRound, MessageSquare, Trophy } from "lucide-react";
import type { RuntimeSettings } from "../../lib/types";
import { Field, StatusPill } from "../ui/Primitives";
import {
  FieldLabelWithEnv,
  SecretField,
  SectionCard,
  SectionHeader,
  SectionSaveBar,
} from "./SettingsPrimitives";
import type { RuntimeDraft, RuntimeKey } from "./types";

export function EnvIntegrationsSection({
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
  const update = <K extends keyof RuntimeDraft>(key: K, value: RuntimeDraft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const configuredCount = [
    rt.x_bearer_configured,
    rt.twitterapi_io_key_configured,
    rt.github_token_configured,
    rt.openrouter_api_key_configured,
    rt.artificial_analysis_api_key_configured,
    rt.pexels_api_key_configured,
    rt.pixabay_api_key_configured,
  ].filter(Boolean).length;

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={KeyRound}
        tone="orange"
        title="第三方数据与素材 API"
        description="全部为可选增强密钥；不填亦可零 Key 使用公开 RSS、开源榜及 Openverse / Wikimedia / NASA 免版权素材。"
        badge={<StatusPill tone="neutral">已配置 {configuredCount}/7 项</StatusPill>}
      />

      <SectionSaveBar
        dirtyKeys={dirtyKeys}
        saving={saving}
        onReset={onReset}
        onSave={onSave}
        label="保存 API 凭据"
      />

      {/* X / Twitter */}
      <SectionCard
        title="X / Twitter 前沿一手动态"
        description="配置官方 Bearer Token 或第三方 twitterapi.io 密钥后，抓取器可自动追踪重点 AI 研究者与实验室动态。"
        icon={MessageSquare}
        tone="sky"
        badge={<StatusPill tone="working">资讯简报</StatusPill>}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={<FieldLabelWithEnv label="数据源提供方" envKey="X_PROVIDER" />}>
            <select
              value={draft.x_provider}
              onChange={(e) =>
                update("x_provider", e.target.value as "auto" | "official" | "twitterapi-io")
              }
              className="apple-input w-full"
            >
              <option value="auto">auto（自动优先可用凭据）</option>
              <option value="official">official（X API v2 官方接口）</option>
              <option value="twitterapi-io">twitterapi.io（第三方高性价比接口）</option>
            </select>
          </Field>

          <Field
            label={<FieldLabelWithEnv label="跟踪账号 Handle" envKey="STUDIO_X_ACCOUNTS" />}
            hint="逗号分隔，留空使用内置 AI 重点观察名单。"
          >
            <input
              value={draft.x_accounts}
              onChange={(e) => update("x_accounts", e.target.value)}
              placeholder="OpenAI, AnthropicAI, karpathy"
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <SecretField
            label="X Bearer Token"
            envKey="X_BEARER_TOKEN"
            value={draft.x_bearer_token}
            configured={rt.x_bearer_configured}
            cleared={draft.clear_x_bearer_token}
            placeholder="输入 X API v2 Bearer Token"
            onChange={(v) => update("x_bearer_token", v)}
            onToggleClear={(c) => update("clear_x_bearer_token", c)}
          />

          <SecretField
            label="twitterapi.io Key"
            envKey="TWITTERAPI_IO_KEY"
            value={draft.twitterapi_io_key}
            configured={rt.twitterapi_io_key_configured}
            cleared={draft.clear_twitterapi_io_key}
            placeholder="输入 twitterapi.io API Key"
            onChange={(v) => update("twitterapi_io_key", v)}
            onToggleClear={(c) => update("clear_twitterapi_io_key", c)}
          />
        </div>
      </SectionCard>

      {/* Open Source & Leaderboard APIs */}
      <SectionCard
        title="开源项目与大模型周榜接口"
        description="提升 GitHub 抓取速率配额，并解锁 OpenRouter 与 Artificial Analysis 实时排行数据。"
        icon={Trophy}
        tone="orange"
        badge={<StatusPill tone="working">双工坊共享</StatusPill>}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <SecretField
            label="GitHub Token"
            envKey="GITHUB_TOKEN"
            value={draft.github_token}
            configured={rt.github_token_configured}
            cleared={draft.clear_github_token}
            placeholder="ghp_..."
            hint="大幅提升 GitHub API 限额"
            onChange={(v) => update("github_token", v)}
            onToggleClear={(c) => update("clear_github_token", c)}
          />

          <SecretField
            label="OpenRouter Key"
            envKey="OPENROUTER_API_KEY"
            value={draft.openrouter_api_key}
            configured={rt.openrouter_api_key_configured}
            cleared={draft.clear_openrouter_api_key}
            placeholder="sk-or-..."
            hint="补充模型周榜与热度数据"
            onChange={(v) => update("openrouter_api_key", v)}
            onToggleClear={(c) => update("clear_openrouter_api_key", c)}
          />

          <SecretField
            label="Artificial Analysis Key"
            envKey="ARTIFICIAL_ANALYSIS_API_KEY"
            value={draft.artificial_analysis_api_key}
            configured={rt.artificial_analysis_api_key_configured}
            cleared={draft.clear_artificial_analysis_api_key}
            placeholder="可选密钥"
            hint="拉取 AA 速度/性价比评测榜"
            onChange={(v) => update("artificial_analysis_api_key", v)}
            onToggleClear={(c) => update("clear_artificial_analysis_api_key", c)}
          />
        </div>
      </SectionCard>

      {/* Stock Media APIs */}
      <SectionCard
        title="高清免版权图库与实拍视频素材"
        description="用于科普动画分镜自动配图与 B-roll 实拍镜头检索，免费注册即可获取 API Key。"
        icon={Image}
        tone="indigo"
        badge={<StatusPill tone="indigo">科普素材库</StatusPill>}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <SecretField
            label="Pexels API Key"
            envKey="PEXELS_API_KEY"
            value={draft.pexels_api_key}
            configured={rt.pexels_api_key_configured}
            cleared={draft.clear_pexels_api_key}
            placeholder="解锁 Pexels 高清摄影与实拍视频"
            onChange={(v) => update("pexels_api_key", v)}
            onToggleClear={(c) => update("clear_pexels_api_key", c)}
          />

          <SecretField
            label="Pixabay API Key"
            envKey="PIXABAY_API_KEY"
            value={draft.pixabay_api_key}
            configured={rt.pixabay_api_key_configured}
            cleared={draft.clear_pixabay_api_key}
            placeholder="解锁 Pixabay 矢量插画与视频素材"
            onChange={(v) => update("pixabay_api_key", v)}
            onToggleClear={(c) => update("clear_pixabay_api_key", c)}
          />
        </div>
      </SectionCard>
    </div>
  );
}
