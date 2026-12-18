import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Copy, Trash2 } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { rootApi } from "../../lib/api";
import { copyToClipboard } from "../../lib/format";
import type { ScheduleListResponse } from "../../lib/types";
import { Button, StatusPill } from "../ui/Primitives";
import { SectionCard, SectionHeader } from "./SettingsPrimitives";

export function EnvScheduleSection() {
  const { channels, notice } = useStudio();

  const [schedules, setSchedules] = useState<ScheduleListResponse | null>(null);
  const [schedTimes, setSchedTimes] = useState<Record<string, string>>({});
  const [schedModes, setSchedModes] = useState<Record<string, "prepare" | "daily">>({});
  const [busyCh, setBusyCh] = useState<string | null>(null);

  const loadSchedules = useCallback(async () => {
    const data = await rootApi<ScheduleListResponse>("maintenance/schedule");
    setSchedules(data);
    const tMap: Record<string, string> = {};
    const mMap: Record<string, "prepare" | "daily"> = {};
    for (const item of data.items || []) {
      tMap[item.channel] = item.time || "09:30";
      mMap[item.channel] = item.mode || "prepare";
    }
    setSchedTimes(tMap);
    setSchedModes(mMap);
  }, []);

  useEffect(() => {
    void loadSchedules().catch((e) => {
      if (e instanceof Error) notice(e.message);
    });
  }, [loadSchedules, notice]);

  const isDarwin = schedules?.platform === "darwin";
  const activeCount = (schedules?.items || []).filter((i) => i.loaded).length;

  const handleInstall = async (channel: string, label: string) => {
    setBusyCh(channel);
    try {
      const [hh, mm] = (schedTimes[channel] || "09:30").split(":").map(Number);
      const updated = await rootApi<ScheduleListResponse>("maintenance/schedule/install", {
        method: "POST",
        body: {
          channel,
          hour: Number.isFinite(hh) ? hh : 9,
          minute: Number.isFinite(mm) ? mm : 30,
          mode: schedModes[channel] || "prepare",
        },
      });
      setSchedules(updated);
      notice(`已更新「${label}」定时任务`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "更新定时任务失败");
    } finally {
      setBusyCh(null);
    }
  };

  const handleUninstall = async (channel: string, label: string) => {
    setBusyCh(channel);
    try {
      const updated = await rootApi<ScheduleListResponse>("maintenance/schedule/uninstall", {
        method: "POST",
        body: { channel },
      });
      setSchedules(updated);
      notice(`已卸载「${label}」定时任务`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "卸载定时任务失败");
    } finally {
      setBusyCh(null);
    }
  };

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={CalendarClock}
        tone="sky"
        title="定时排班"
        description={
          isDarwin
            ? "在 macOS 上可直接一键安装/更新 LaunchAgent 无人值守制片任务；亦支持复制 Cron 表达式。"
            : "按资讯频道生成每日备稿或全自动出片 Cron 命令，复制到系统 crontab 即可启用。"
        }
        badge={
          <>
            <StatusPill tone="neutral">资讯简报</StatusPill>
            <StatusPill tone={activeCount > 0 ? "ready" : "neutral"}>
              运行中 {activeCount} 项
            </StatusPill>
          </>
        }
      />

      <SectionCard
        title="按频道配置每日制片计划"
        description="「prepare」模式仅自动抓新闻、写稿并截图等待人工审校；「daily」模式将全自动合成并导出成片。"
      >
        <div className="divide-y divide-[var(--edge)] overflow-hidden rounded-[12px] border border-[var(--edge)] bg-[var(--surface-sub)]/45">
          {(schedules?.items || []).map((item) => {
            const chMeta = channels.find((c) => c.id === item.channel);
            const label = item.name || chMeta?.label || item.channel;
            const isBusy = busyCh === item.channel;

            return (
              <div
                key={item.channel}
                className="flex flex-col gap-3 px-4 py-3.5 transition hover:bg-[var(--surface-hover)] sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ background: chMeta?.accent || "#007aff" }}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-bold text-[var(--ink)]">{label}</span>
                      <StatusPill
                        tone={item.loaded ? "ready" : item.installed ? "dirty" : "neutral"}
                      >
                        {item.loaded ? "已启用" : item.installed ? "已安装未加载" : "未配置"}
                      </StatusPill>
                    </div>
                    {item.loaded && item.time && (
                      <div className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                        每日 {item.time} 执行 {item.mode === "daily" ? "全自动出片" : "备稿与截图"}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="time"
                    aria-label={`${label} 定时时间`}
                    value={schedTimes[item.channel] || "09:30"}
                    onChange={(e) =>
                      setSchedTimes((prev) => ({ ...prev, [item.channel]: e.target.value }))
                    }
                    className="apple-input w-28 py-1.5 text-[12px]"
                  />
                  <select
                    aria-label={`${label} 执行模式`}
                    value={schedModes[item.channel] || "prepare"}
                    onChange={(e) =>
                      setSchedModes((prev) => ({
                        ...prev,
                        [item.channel]: e.target.value as "prepare" | "daily",
                      }))
                    }
                    className="apple-input w-44 py-1.5 text-[12px]"
                  >
                    <option value="prepare">prepare（备稿+截图）</option>
                    <option value="daily">daily（全自动出片）</option>
                  </select>
                  <Button
                    size="sm"
                    variant={item.installed ? "secondary" : "primary"}
                    pill
                    disabled={!isDarwin || isBusy}
                    onClick={() => void handleInstall(item.channel, label)}
                  >
                    {isBusy ? "处理中…" : item.installed ? "更新计划" : "启用定时"}
                  </Button>
                  {item.installed && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isBusy}
                      className="text-[var(--red)] hover:bg-[var(--red-soft)]"
                      onClick={() => void handleUninstall(item.channel, label)}
                      title="卸载定时任务"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    title="复制 Cron / CLI 命令"
                    onClick={async () => {
                      await copyToClipboard(item.cron_line || item.install_cmd);
                      notice("已复制 Cron / CLI 命令");
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </SectionCard>
    </div>
  );
}
