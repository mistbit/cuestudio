import React, { useEffect, useState } from "react";
import { Calendar, Check, FileText, Loader2, Sparkles, Trash2 } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { cn, dateLabel, shanghaiToday } from "../../lib/format";
import { formatNewsTaskBadge, isNewsTaskLive, resolveTaskEditionId } from "../../lib/news";
import { Button, Field, SlideDrawer, StatusPill, Subcard } from "../ui/Primitives";

export function EditionDrawer() {
  const {
    editionDrawerOpen,
    setEditionDrawerOpen,
    activeChannel,
    library,
    newsSidebarItems,
    tasks,
    pendingNewsTaskId,
    selectPendingNewsTask,
    deleteNewsEdition,
    deleteNewsTask,
    edition,
    reloadEdition,
    launchNewsJob,
    notice,
  } = useStudio();

  const [day, setDay] = useState(shanghaiToday());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (editionDrawerOpen) {
      setDay(shanghaiToday());
    }
  }, [editionDrawerOpen]);

  const handlePrepare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!day || busy) return;
    setBusy(true);
    try {
      await launchNewsJob({ kind: "prepare", day });
      setEditionDrawerOpen(false);
      notice(`已开始拉取 ${day} 期稿件`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "启动拉取失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSelectEdition = async (eid: string) => {
    try {
      await reloadEdition(eid, false);
      setEditionDrawerOpen(false);
    } catch (err) {
      notice(err instanceof Error ? err.message : "切换期号失败");
    }
  };

  const pendingItems = newsSidebarItems.filter((i) => i.is_pending);
  const busyEditionIds = new Set<string>();
  const busyPendingDays = new Set<string>();
  for (const t of tasks) {
    if (!isNewsTaskLive(t)) continue;
    const eid = resolveTaskEditionId(t);
    if (eid) {
      busyEditionIds.add(eid);
    } else if ((t.kind === "prepare" || t.kind === "daily") && t.day) {
      busyPendingDays.add(t.day);
    }
  }

  return (
    <SlideDrawer
      open={editionDrawerOpen}
      onClose={() => setEditionDrawerOpen(false)}
      title="期号库与新期准备"
      subtitle={`${activeChannel.label} · 切换历史期号或按日期抓取生成新稿`}
      width="sm"
    >
      <div className="space-y-5">
        <Subcard className="p-4">
          <div className="mb-3 flex items-center gap-2 text-[13px] font-bold text-[var(--ink)]">
            <Sparkles className="h-4 w-4 text-[var(--accent-text)]" />
            <span>准备指定日期的新期稿件</span>
          </div>
          <form onSubmit={handlePrepare} className="space-y-3">
            <Field label="目标日期（Asia/Shanghai）">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <input
                    type="date"
                    value={day}
                    onChange={(e) => setDay(e.target.value)}
                    className="apple-input w-full"
                    required
                  />
                </div>
                <Button type="submit" variant="primary" disabled={busy || !day}>
                  {busy ? "启动中…" : "拉取并编撰"}
                </Button>
              </div>
            </Field>
            <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
              抓取该日资讯源与配图，由大模型自动筛选排序并编写中文播报词，可在审阅台修改后再渲染成片。
            </p>
          </form>
        </Subcard>

        {pendingItems.length > 0 && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[var(--muted)]">
                正在准备的新期（{pendingItems.length}）
              </span>
            </div>
            <div className="space-y-1.5">
              {pendingItems.map((item) => {
                const task = item.active_task || item.failed_task;
                if (!task) return null;
                const active = pendingNewsTaskId === task.id;
                const isLive = Boolean(item.active_task);
                return (
                  <div key={item.key} className="group relative flex items-center">
                    <button
                      type="button"
                      onClick={async () => {
                        await selectPendingNewsTask(task.id);
                        setEditionDrawerOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between rounded-[12px] border px-3.5 py-2.5 text-left transition",
                        !isLive && "pr-11",
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-[var(--edge)] bg-[var(--surface-sub)] hover:bg-[var(--surface-hover)]",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        {isLive ? (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent-text)]" />
                        ) : (
                          <Calendar className="h-4 w-4 shrink-0 text-[var(--red)]" />
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-semibold text-[var(--ink)]">
                            {item.date ? dateLabel(item.date) : "新一期资讯"}
                          </div>
                          <div className="truncate text-[11px] text-[var(--muted)]">
                            {isLive ? "后台任务执行中，完成后自动归档" : task.error || "执行失败，点击查看日志"}
                          </div>
                        </div>
                      </div>
                      <StatusPill tone={isLive ? "working" : "error"}>
                        {formatNewsTaskBadge(task)}
                      </StatusPill>
                    </button>
                    {!isLive && (
                      <button
                        type="button"
                        title="删除失败任务"
                        aria-label={`删除失败任务 ${item.date || task.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void deleteNewsTask(task.id);
                        }}
                        className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] transition hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[var(--muted)]">
              已存档期号（{library.length}）
            </span>
          </div>
          {!library.length ? (
            <Subcard className="p-6 text-center text-[13px] text-[var(--muted)]">
              当前频道暂无历史期号，请上方选择日期准备第一期。
            </Subcard>
          ) : (
            <div className="space-y-1.5">
              {library.map((item) => {
                const active = !pendingNewsTaskId && edition?.id === item.id;
                const isBusy =
                  busyEditionIds.has(item.id) || busyPendingDays.has(item.date);
                return (
                  <div key={item.id} className="group relative flex items-center">
                    <button
                      type="button"
                      onClick={() => handleSelectEdition(item.id)}
                      className={cn(
                        "flex w-full items-center justify-between rounded-[12px] border px-3.5 py-2.5 text-left transition",
                        !isBusy && "group-hover:pr-11 group-focus-within:pr-11",
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-[var(--edge)] bg-[var(--surface-sub)] hover:bg-[var(--surface-hover)]",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Calendar
                          className={cn(
                            "h-4 w-4 shrink-0",
                            active ? "text-[var(--accent-text)]" : "text-[var(--muted)]",
                          )}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-semibold text-[var(--ink)]">
                            {dateLabel(item.date)}
                          </div>
                          <div className="truncate font-mono text-[11px] text-[var(--muted)] tabular-nums">
                            {item.id}
                          </div>
                        </div>
                      </div>
                      {active ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[11px] font-semibold text-white">
                          <Check className="h-3 w-3" />
                          当前
                        </span>
                      ) : (
                        <FileText className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                      )}
                    </button>
                    {!isBusy && (
                      <button
                        type="button"
                        title="删除期号"
                        aria-label={`删除期号 ${item.date}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void deleteNewsEdition(item.id, { date: item.date });
                        }}
                        className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </SlideDrawer>
  );
}
