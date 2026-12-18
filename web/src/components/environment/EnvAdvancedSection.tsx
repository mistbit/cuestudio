import React from "react";
import { Cpu, Globe, Network, SlidersHorizontal, Terminal } from "lucide-react";
import { cn } from "../../lib/format";
import type { RuntimeSettings } from "../../lib/types";
import { Field, SegmentedControl, StatusPill } from "../ui/Primitives";
import {
  Disclosure,
  FieldLabelWithEnv,
  NumberInput,
  SectionCard,
  SectionHeader,
  SectionSaveBar,
} from "./SettingsPrimitives";
import type { RuntimeDraft, RuntimeKey } from "./types";

export function EnvAdvancedSection({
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

  const workerCustomized =
    draft.capture_timeout_ms !== 12000 ||
    draft.capture_skip_hosts.trim().length > 0 ||
    draft.worker_idle_seconds !== 240 ||
    draft.task_timeout_seconds !== 1800;

  const binsCustomizedCount = [
    draft.ffmpeg_bin,
    draft.ffprobe_bin,
    draft.biliup_bin,
    draft.biliup_cookies,
    draft.sources_config,
    draft.channels_config,
  ].filter((v) => v.trim().length > 0).length;

  const webCustomized =
    draft.ui_host.trim().length > 0 ||
    draft.ui_port !== 8740 ||
    draft.allowed_hosts.trim().length > 0;

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={SlidersHorizontal}
        tone="slate"
        title="网络与高级运维"
        description="配置网络代理、视频硬件编码加速，以及低频的截图/Worker 超时、外部程序路径和 Web 服务监听参数。"
        badge={<StatusPill tone="working">双工坊共享</StatusPill>}
      />

      <SectionSaveBar
        dirtyKeys={dirtyKeys}
        saving={saving}
        onReset={onReset}
        onSave={onSave}
        label="保存系统配置"
      />

      {/* Network Proxy (High-frequency practical card) */}
      <SectionCard
        title="网络代理"
        description="访问海外资讯源、YouTube OAuth、GitHub 或模型接口受限时，可在此填写本机代理地址。"
        icon={Network}
        tone="blue"
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={<FieldLabelWithEnv label="HTTP 代理" envKey="HTTP_PROXY" />}>
            <input
              value={draft.http_proxy}
              onChange={(e) => update("http_proxy", e.target.value)}
              placeholder="http://127.0.0.1:7890"
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field label={<FieldLabelWithEnv label="HTTPS 代理" envKey="HTTPS_PROXY" />}>
            <input
              value={draft.https_proxy}
              onChange={(e) => update("https_proxy", e.target.value)}
              placeholder="http://127.0.0.1:7890"
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field label={<FieldLabelWithEnv label="免代理列表" envKey="NO_PROXY" />}>
            <input
              value={draft.no_proxy}
              onChange={(e) => update("no_proxy", e.target.value)}
              placeholder="localhost,127.0.0.1"
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>
        </div>
      </SectionCard>

      {/* Video Encoder & Hardware Acceleration */}
      <SectionCard
        title="视频渲染编码器"
        description={
          rt.videotoolbox_available
            ? "已检测到 Apple VideoToolbox 硬件编码加速，推荐保持 auto 或 videotoolbox。"
            : "当前环境未检测到 VideoToolbox，系统将自动使用 libx264 软件编码。"
        }
        icon={Cpu}
        tone="indigo"
        badge={
          <StatusPill tone={rt.videotoolbox_available ? "ready" : "neutral"}>
            {rt.videotoolbox_available ? "支持硬件加速" : "软件编码"}
          </StatusPill>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={<FieldLabelWithEnv label="编码模式" envKey="STUDIO_VIDEO_ENCODER" />}>
            <SegmentedControl<"auto" | "videotoolbox" | "libx264">
              value={draft.video_encoder}
              onChange={(v) => update("video_encoder", v)}
              className="w-full justify-between"
              options={[
                { value: "auto", label: "自动优先硬件" },
                { value: "videotoolbox", label: "VideoToolbox" },
                { value: "libx264", label: "libx264 软件" },
              ]}
            />
          </Field>

          <Field
            label={
              <span className="flex items-center justify-between gap-2">
                <span>VideoToolbox 画质参数</span>
                <span className="font-mono text-[11.5px] font-bold text-[var(--accent-text)]">
                  {draft.vt_quality} / 100
                </span>
              </span>
            }
            hint="建议 70–82；越高画质越细腻但导出文件体积更大。"
          >
            <div className="flex items-center gap-3 pt-1">
              <input
                type="range"
                min={30}
                max={100}
                step={1}
                disabled={draft.video_encoder === "libx264"}
                value={draft.vt_quality}
                onChange={(e) => update("vt_quality", Number(e.target.value))}
                className={cn(
                  "h-1.5 flex-1 cursor-pointer accent-[var(--accent)]",
                  draft.video_encoder === "libx264" && "opacity-40",
                )}
              />
              <NumberInput
                min={30}
                max={100}
                fallback={76}
                disabled={draft.video_encoder === "libx264"}
                value={draft.vt_quality}
                onChange={(n) => update("vt_quality", n)}
                className="w-18 py-1 text-center text-[12px]"
              />
            </div>
          </Field>
        </div>
      </SectionCard>

      {/* Collapsible 1: Capture & Worker Timeouts */}
      <Disclosure
        title="网页截图与后台 Worker 调优"
        subtitle="调整网页证据截图超时、跳过域名、Worker 空闲保活及单任务超时上限。"
        badge={
          <StatusPill tone={workerCustomized ? "working" : "neutral"}>
            {workerCustomized ? "已自定义" : "默认参数"}
          </StatusPill>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={<FieldLabelWithEnv label="截图超时 (毫秒)" envKey="STUDIO_CAPTURE_TIMEOUT_MS" />}
            hint="范围 3000 – 120000，默认 12000。"
          >
            <NumberInput
              min={3000}
              max={120000}
              fallback={12000}
              value={draft.capture_timeout_ms}
              onChange={(n) => update("capture_timeout_ms", n)}
            />
          </Field>

          <Field
            label={<FieldLabelWithEnv label="截图跳过域名" envKey="STUDIO_CAPTURE_SKIP_HOSTS" />}
            hint="逗号分隔容易卡住无头浏览器的域名。"
          >
            <input
              value={draft.capture_skip_hosts}
              onChange={(e) => update("capture_skip_hosts", e.target.value)}
              placeholder="例如：example.com, paywall.org"
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field
            label={
              <FieldLabelWithEnv
                label="后台 Worker 空闲保活 (秒)"
                envKey="STUDIO_WORKER_IDLE_SECONDS"
              />
            }
            hint="范围 0 – 3600；设为 0 表示任务结束后立即释放常驻进程。"
          >
            <NumberInput
              min={0}
              max={3600}
              fallback={240}
              value={draft.worker_idle_seconds}
              onChange={(n) => update("worker_idle_seconds", n)}
            />
          </Field>

          <Field
            label={
              <FieldLabelWithEnv label="单任务最大超时 (秒)" envKey="STUDIO_TASK_TIMEOUT_SECONDS" />
            }
            hint="范围 60 – 14400，默认 1800（30 分钟）。"
          >
            <NumberInput
              min={60}
              max={14400}
              fallback={1800}
              value={draft.task_timeout_seconds}
              onChange={(n) => update("task_timeout_seconds", n)}
            />
          </Field>
        </div>
      </Disclosure>

      {/* Collapsible 2: Binaries & Custom Config Paths */}
      <Disclosure
        title={
          <span className="inline-flex items-center gap-2">
            <Terminal className="h-4 w-4 text-[var(--muted)]" />
            外部程序路径与配置文件位置
          </span>
        }
        subtitle="自定义 FFmpeg、FFprobe、biliup 可执行文件及信源/频道 JSON 路径。"
        badge={
          <StatusPill tone={binsCustomizedCount > 0 ? "working" : "neutral"}>
            {binsCustomizedCount > 0 ? `已覆盖 ${binsCustomizedCount} 项` : "自动探测"}
          </StatusPill>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={<FieldLabelWithEnv label="FFmpeg 路径" envKey="OVD_FFMPEG_BIN" />}>
            <input
              value={draft.ffmpeg_bin}
              onChange={(e) => update("ffmpeg_bin", e.target.value)}
              placeholder={rt.ffmpeg_bin_effective}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field label={<FieldLabelWithEnv label="FFprobe 路径" envKey="OVD_FFPROBE_BIN" />}>
            <input
              value={draft.ffprobe_bin}
              onChange={(e) => update("ffprobe_bin", e.target.value)}
              placeholder={rt.ffprobe_bin_effective}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field label={<FieldLabelWithEnv label="biliup 路径" envKey="BILIUP_BIN" />}>
            <input
              value={draft.biliup_bin}
              onChange={(e) => update("biliup_bin", e.target.value)}
              placeholder={rt.biliup_bin_effective}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field label={<FieldLabelWithEnv label="B 站 Cookies 路径" envKey="BILIUP_COOKIES" />}>
            <input
              value={draft.biliup_cookies}
              onChange={(e) => update("biliup_cookies", e.target.value)}
              placeholder={rt.biliup_cookies_effective}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field
            label={<FieldLabelWithEnv label="信源配置文件路径" envKey="STUDIO_SOURCES_CONFIG" />}
          >
            <input
              value={draft.sources_config}
              onChange={(e) => update("sources_config", e.target.value)}
              placeholder={rt.effective_sources_config}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field
            label={
              <FieldLabelWithEnv label="自定义频道配置文件路径" envKey="STUDIO_CHANNELS_CONFIG" />
            }
          >
            <input
              value={draft.channels_config}
              onChange={(e) => update("channels_config", e.target.value)}
              placeholder={rt.effective_channels_config}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>
        </div>
      </Disclosure>

      {/* Collapsible 3: Web UI Network Listener */}
      <Disclosure
        title={
          <span className="inline-flex items-center gap-2">
            <Globe className="h-4 w-4 text-[var(--muted)]" />
            Web 服务监听与局域网访问白名单
          </span>
        }
        subtitle={`当前监听 ${rt.ui_host_effective}:${rt.ui_port} · 更改后需重启服务生效`}
        badge={
          <StatusPill tone={webCustomized ? "dirty" : "neutral"}>
            {webCustomized ? "已自定义 · 需重启" : "仅本机默认"}
          </StatusPill>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={
              <FieldLabelWithEnv
                label="Web 绑定地址"
                envKey="STUDIO_UI_HOST"
                restartRequired
              />
            }
          >
            <input
              value={draft.ui_host}
              onChange={(e) => update("ui_host", e.target.value)}
              placeholder={rt.ui_host_effective}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field
            label={
              <FieldLabelWithEnv
                label="Web 监听端口"
                envKey="STUDIO_UI_PORT"
                restartRequired
              />
            }
          >
            <NumberInput
              min={1024}
              max={65535}
              fallback={8740}
              value={draft.ui_port}
              onChange={(n) => update("ui_port", n)}
            />
          </Field>

          <Field
            label={
              <FieldLabelWithEnv
                label="允许访问域名 / IP 白名单"
                envKey="STUDIO_ALLOWED_HOSTS"
                restartRequired
              />
            }
            hint="逗号分隔，例如 nas.local, 192.168.1.50 或 *（默认仅限本机访问）。"
            className="sm:col-span-2"
          >
            <input
              value={draft.allowed_hosts}
              onChange={(e) => update("allowed_hosts", e.target.value)}
              placeholder="留空仅限本机 127.0.0.1 / localhost"
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>
        </div>
      </Disclosure>
    </div>
  );
}
