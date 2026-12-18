import React, { useCallback, useEffect, useState } from "react";
import { FolderOpen, HardDrive, RefreshCw, Trash2 } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { newsApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type { DiskSummary, RuntimeSettings } from "../../lib/types";
import { Button, Field, StatusPill, Subcard } from "../ui/Primitives";
import {
  Disclosure,
  FieldLabelWithEnv,
  SectionCard,
  SectionHeader,
  SectionSaveBar,
} from "./SettingsPrimitives";
import type { RuntimeDraft, RuntimeKey } from "./types";

export function EnvStorageSection({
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
  const { channels, currentChannel, confirm, notice } = useStudio();

  const [inspectCh, setInspectCh] = useState(currentChannel || "ai");
  const [disk, setDisk] = useState<DiskSummary | null>(null);
  const [loadingDisk, setLoadingDisk] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const loadDisk = useCallback(async (chId: string) => {
    setLoadingDisk(true);
    try {
      const data = await newsApi<DiskSummary>("maintenance/disk", chId);
      setDisk(data);
    } finally {
      setLoadingDisk(false);
    }
  }, []);

  useEffect(() => {
    void loadDisk(inspectCh).catch((e) => {
      if (e instanceof Error) notice(e.message);
    });
  }, [inspectCh, loadDisk, notice]);

  const update = <K extends keyof RuntimeDraft>(key: K, value: RuntimeDraft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const inspectMeta = channels.find((c) => c.id === inspectCh);
  const inspectLabel = inspectMeta?.label || inspectCh;

  const handleCleanup = async () => {
    const ok = await confirm({
      title: `确认清理「${inspectLabel}」旧缓存？`,
      description:
        "将为该频道每期保留最近 2 个成片版本，清理旧成片、过期草稿快照与无引用配音；若全部频道空闲，还会清理临时目录与轮转大日志。",
      confirmLabel: "开始清理",
      destructive: true,
    });
    if (!ok) return;
    setCleaning(true);
    try {
      const res = await newsApi<{
        summary: DiskSummary;
        removed_renders: number;
        removed_audio: number;
        freed_human: string;
      }>("maintenance/cleanup", inspectCh, {
        method: "POST",
        body: { keep_renders: 2, prune_audio: true },
      });
      setDisk(res.summary);
      notice(
        `清理完成：删除 ${res.removed_renders} 个旧成片、${res.removed_audio} 段无引用配音，释放 ${res.freed_human}`,
      );
    } catch (err) {
      notice(err instanceof Error ? err.message : "清理失败");
    } finally {
      setCleaning(false);
    }
  };

  // Visual proportional breakdown segments
  const segments = disk
    ? [
        {
          id: "renders",
          label: `${inspectLabel} 成片`,
          bytes: disk.renders_bytes || 0,
          human: disk.renders_human,
          sub: `${disk.render_versions} 个版本`,
          color: "bg-[#007aff]",
        },
        {
          id: "audio",
          label: "配音缓存",
          bytes: disk.audio_bytes || 0,
          human: disk.audio_human,
          sub: `${disk.audio_files} 段语音`,
          color: "bg-[#af52de]",
        },
        {
          id: "hf",
          label: "本地模型权重",
          bytes: disk.hf_cache_bytes || 0,
          human: disk.hf_cache_human || "0 B",
          sub: "HuggingFace / MLX",
          color: "bg-[#ff9500]",
        },
        {
          id: "cache",
          label: "运行与日志缓存",
          bytes: disk.cache_bytes || 0,
          human: disk.cache_human,
          sub: `日志 ${disk.logs_human}`,
          color: "bg-[#0f766e]",
        },
      ]
    : [];

  const totalUsedBytes = segments.reduce((sum, s) => sum + s.bytes, 0);
  const dirsCustomized = Boolean(draft.output_dir.trim() || draft.cache_dir.trim());

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={HardDrive}
        tone="slate"
        title="存储与清理"
        description="直观查看各频道成片、配音、本地模型权重与运行缓存占用，安全清理历史冗余文件。"
        actions={
          <Button
            size="sm"
            variant="secondary"
            pill
            disabled={loadingDisk}
            onClick={() => void loadDisk(inspectCh)}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loadingDisk && "animate-spin")} />
            刷新统计
          </Button>
        }
      />

      <SectionSaveBar
        dirtyKeys={dirtyKeys}
        saving={saving}
        onReset={onReset}
        onSave={onSave}
        label="保存目录设置"
      />

      {/* Disk Usage & Cleanup Card */}
      <SectionCard
        title="磁盘空间分析与旧缓存清理"
        description={
          disk?.all_output_human
            ? `全频道输出总计 ${disk.all_output_human} · 当前磁盘剩余 ${disk.volume_free_human}`
            : "选择下方任意频道查看该频道缓存明细并执行安全清理。"
        }
        icon={HardDrive}
        tone="slate"
        headerActions={
          <Button
            size="sm"
            variant="danger"
            pill
            disabled={cleaning}
            onClick={() => void handleCleanup()}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {cleaning ? "清理中…" : `清理「${inspectLabel}」旧缓存`}
          </Button>
        }
      >
        <div className="space-y-4">
          {/* In-page Channel Switcher */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11.5px] font-semibold text-[var(--muted)]">
              查看频道：
            </span>
            {channels.map((ch) => {
              const active = ch.id === inspectCh;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setInspectCh(ch.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-semibold transition",
                    active
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                      : "border-[var(--edge)] bg-[var(--surface-sub)]/70 text-[var(--ink-2)] hover:bg-[var(--surface-hover)]",
                  )}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ background: ch.accent || "#007aff" }}
                  />
                  <span>{ch.label}</span>
                </button>
              );
            })}
          </div>

          {disk ? (
            <>
              {/* macOS-style Segmented Storage Bar */}
              <div className="space-y-2.5 rounded-[13px] border border-[var(--edge)] bg-[var(--surface-sub)]/55 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[var(--ink)]">
                    「{inspectLabel}」与全局权重占用分布
                  </span>
                  <span className="font-mono text-[12px] text-[var(--muted)]">
                    卷可用空间 <strong className="text-[var(--ink)]">{disk.volume_free_human}</strong>
                  </span>
                </div>

                <div className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--seg-track)]">
                  {totalUsedBytes > 0 ? (
                    segments.map((seg) => {
                      const pct = (seg.bytes / totalUsedBytes) * 100;
                      if (pct < 0.8 && seg.bytes === 0) return null;
                      return (
                        <div
                          key={seg.id}
                          title={`${seg.label}: ${seg.human}`}
                          className={cn("h-full transition-all duration-300", seg.color)}
                          style={{ width: `${Math.max(pct, seg.bytes > 0 ? 2 : 0)}%` }}
                        />
                      );
                    })
                  ) : (
                    <div className="h-full w-full bg-transparent" />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5 text-[11.5px] text-[var(--muted)]">
                  {segments.map((seg) => (
                    <span key={seg.id} className="inline-flex items-center gap-1.5">
                      <span className={cn("h-2.5 w-2.5 rounded-[3px]", seg.color)} />
                      <span>{seg.label}</span>
                      <span className="font-mono font-semibold text-[var(--ink-2)]">
                        {seg.human}
                      </span>
                    </span>
                  ))}
                </div>
              </div>

              {/* Numeric Metric Tiles */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <Subcard className="p-3.5">
                  <div className="text-[11px] font-medium text-[var(--muted)]">磁盘剩余</div>
                  <div className="mt-1 text-[18px] font-bold text-[var(--ink)] tabular-nums">
                    {disk.volume_free_human}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]">当前卷可用</div>
                </Subcard>
                {segments.map((seg) => (
                  <Subcard key={seg.id} className="p-3.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--muted)]">
                      <span className={cn("h-2 w-2 rounded-full", seg.color)} />
                      <span className="truncate">{seg.label}</span>
                    </div>
                    <div className="mt-1 text-[18px] font-bold text-[var(--ink)] tabular-nums">
                      {seg.human}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]">
                      {seg.sub}
                    </div>
                  </Subcard>
                ))}
              </div>
            </>
          ) : (
            <div className="p-6 text-center text-[12.5px] text-[var(--muted)]">
              正在扫描磁盘占用…
            </div>
          )}
        </div>
      </SectionCard>

      {/* Output & Cache Directory Overrides */}
      <Disclosure
        title={
          <span className="inline-flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-[var(--muted)]" />
            自定义输出与缓存目录路径
          </span>
        }
        subtitle={`当前输出：${rt.effective_output_dir} · 缓存：${rt.effective_cache_dir}`}
        badge={
          dirsCustomized ? (
            <StatusPill tone="working">已自定义</StatusPill>
          ) : (
            <StatusPill tone="neutral">默认目录</StatusPill>
          )
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={
              <FieldLabelWithEnv
                label="输出根目录"
                envKey="STUDIO_OUTPUT_DIR"
                restartRequired
              />
            }
            hint="所有频道生成的视频、字幕、封面与脚本存放位置。"
          >
            <input
              value={draft.output_dir}
              onChange={(e) => update("output_dir", e.target.value)}
              placeholder={rt.effective_output_dir}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>

          <Field
            label={
              <FieldLabelWithEnv
                label="运行缓存目录"
                envKey="STUDIO_CACHE_DIR"
                restartRequired
              />
            }
            hint="存放临时音频、浏览器档案、Cookies 与日志文件。"
          >
            <input
              value={draft.cache_dir}
              onChange={(e) => update("cache_dir", e.target.value)}
              placeholder={rt.effective_cache_dir}
              className="apple-input w-full font-mono text-[12px]"
            />
          </Field>
        </div>
      </Disclosure>
    </div>
  );
}
