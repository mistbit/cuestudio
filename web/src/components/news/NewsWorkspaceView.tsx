import { useMemo } from "react";
import {
  Calendar,
  Clapperboard,
  ExternalLink,
  Film,
  Globe,
  Mic,
  Play,
  Radio,
  RefreshCw,
  Sliders,
  Trash2,
  Upload,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { cn, dateLabel } from "../../lib/format";
import {
  formatNewsTaskBadge,
  resolveTaskEditionId,
  shortDateBadge,
  shortEditionSuffix,
} from "../../lib/news";
import type { BilibiliPublishReceipt, NewsSubtab, TargetProfile } from "../../lib/types";
import { StudioWorkHeader, type StudioMoreMenuItem } from "../shared/StudioWorkHeader";
import { Button, Card, SegmentedControl } from "../ui/Primitives";
import { NewsEditView } from "./NewsEditView";
import { NewsPendingWorkspace } from "./NewsPendingWorkspace";
import { NewsPublishPack } from "./NewsPublishPack";
import { NewsStage } from "./NewsStage";
import { ProgramView } from "./ProgramView";

export function NewsWorkspaceView() {
  const {
    channels,
    currentChannel,
    activeChannel,
    switchChannel,
    newsSidebarItems,
    pendingNewsTaskId,
    selectPendingNewsTask,
    deleteNewsEdition,
    edition,
    reloadEdition,
    targets,
    selectedTarget,
    tasks,
    currentLang,
    newsSubtab,
    switchNewsSubtab,
    stageVisible,
    toggleStageVisible,
    hasUnsavedLang,
    setEditionDrawerOpen,
    setProduceDrawerOpen,
    setCoverageDrawerOpen,
    setBiliNewsDrawerOpen,
    setYoutubeDrawerOpen,
    openNewsChannelModal,
    navigateToView,
    launchNewsJob,
    notice,
  } = useStudio();

  const profile: TargetProfile | undefined = useMemo(
    () => targets.find((t) => t.id === selectedTarget) || targets[0],
    [selectedTarget, targets],
  );
  const delivery = profile ? edition?.deliveries?.[profile.id] : undefined;
  const film = delivery?.film || null;

  const readyFilms = useMemo(
    () => (edition ? targets.filter((t) => Boolean(edition.deliveries?.[t.id]?.film)).length : 0),
    [edition, targets],
  );

  const staleTargets = useMemo(() => {
    if (!edition) return [];
    return targets.filter((t) => {
      const d = edition.deliveries?.[t.id];
      return Boolean(d?.film && (!d.film.current || hasUnsavedLang(t.lang)));
    });
  }, [edition, hasUnsavedLang, targets]);

  const biliReceipt = edition?.deliveries?.bilibili?.published as BilibiliPublishReceipt | null;
  const activeStoriesCount = edition
    ? edition.stories.filter((s) => !s.excluded).length
    : 0;

  const isCurrentEditionBusy = useMemo(() => {
    if (!edition) return false;
    return tasks.some((t) => {
      if (t.state !== "queued" && t.state !== "running") return false;
      const eid = resolveTaskEditionId(t);
      if (eid) return eid === edition.id;
      return (t.kind === "prepare" || t.kind === "daily") && t.day === edition.date;
    });
  }, [edition, tasks]);

  const isTargetBusy = useMemo(() => {
    if (!edition || !profile) return false;
    return tasks.some((t) => {
      if (t.state !== "queued" && t.state !== "running") return false;
      const eid = t.edition || (typeof t.result?.edition === "string" ? t.result.edition : "");
      const sameDay = eid ? eid === edition.id : t.day === edition.date;
      return sameDay && (t.target === profile.id || t.targets?.includes(profile.id));
    });
  }, [edition, profile, tasks]);

  const moreItems: StudioMoreMenuItem[] = useMemo(() => {
    const items: StudioMoreMenuItem[] = [
      {
        id: "editions",
        label: "历史期号库 / 指定日期抓取",
        icon: <Calendar className="h-3.5 w-3.5 text-[var(--accent-text)]" />,
        onClick: () => setEditionDrawerOpen(true),
      },
      {
        id: "voice-all",
        label: `全期批量配音（${currentLang === "en" ? "英文" : "中文"}）`,
        icon: <Mic className="h-3.5 w-3.5 text-[var(--muted)]" />,
        disabled: !edition || edition.has_script === false,
        onClick: () => {
          if (!edition) return;
          void launchNewsJob({
            kind: "voice_all",
            edition: edition.id,
            lang: currentLang,
            version: edition.version,
          })
            .then(() => notice("已提交全期批量配音任务"))
            .catch((e) => notice(e instanceof Error ? e.message : "提交失败"));
        },
      },
    ];

    if (staleTargets.length > 0 && edition) {
      items.push({
        id: "rerender-stale",
        label: `重制全部过期版本 (${staleTargets.length})`,
        icon: <RefreshCw className="h-3.5 w-3.5 text-[var(--amber)]" />,
        onClick: () => {
          void launchNewsJob({
            kind: "daily",
            day: edition.date,
            edition: edition.id,
            targets: staleTargets.map((t) => t.id),
          })
            .then(() => notice(`已批量重制 ${staleTargets.length} 个过期版本`))
            .catch((e) => notice(e instanceof Error ? e.message : "提交失败"));
        },
      });
    }

    if (edition?.coverage) {
      items.push({
        id: "coverage",
        label: "查看本期信源覆盖详情",
        icon: <Radio className="h-3.5 w-3.5 text-[var(--muted)]" />,
        onClick: () => setCoverageDrawerOpen(true),
      });
    }

    items.push(
      {
        id: "channel-settings",
        label: `频道信息与快捷入口`,
        icon: <Sliders className="h-3.5 w-3.5 text-[var(--muted)]" />,
        dividerBefore: true,
        onClick: () => openNewsChannelModal(activeChannel),
      },
      {
        id: "sources-config",
        label: "配置频道新闻信源",
        icon: <Globe className="h-3.5 w-3.5 text-[var(--muted)]" />,
        onClick: () => void navigateToView("environment", { envTab: "sources" }),
      },
      {
        id: "delete-edition",
        label: "删除本期",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        dividerBefore: true,
        disabled: !edition || isCurrentEditionBusy,
        onClick: () => {
          if (edition) {
            void deleteNewsEdition(edition.id, { date: edition.date });
          }
        },
      },
    );

    return items;
  }, [
    activeChannel,
    currentLang,
    deleteNewsEdition,
    edition,
    isCurrentEditionBusy,
    launchNewsJob,
    navigateToView,
    notice,
    openNewsChannelModal,
    setCoverageDrawerOpen,
    setEditionDrawerOpen,
    staleTargets,
  ]);

  const activePendingItem = useMemo(() => {
    if (!pendingNewsTaskId) return null;
    return (
      newsSidebarItems.find(
        (item) =>
          item.is_pending &&
          (item.active_task?.id === pendingNewsTaskId ||
            item.failed_task?.id === pendingNewsTaskId),
      ) || null
    );
  }, [newsSidebarItems, pendingNewsTaskId]);

  if (activePendingItem) {
    return <NewsPendingWorkspace item={activePendingItem} />;
  }

  if (!edition) {
    return (
      <div className="mx-auto max-w-[820px] py-10">
        <Card className="p-8 text-center sm:p-12">
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--edge)] bg-[var(--surface-sub)] px-3 py-1 text-[12px] font-semibold text-[var(--ink-2)]">
            <span
              className="h-2 w-2 rounded-full"
              style={{ background: activeChannel.accent || "#007aff" }}
            />
            <span>{activeChannel.label}</span>
          </div>
          <div className="mx-auto mt-4 mb-3 flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--accent-soft)] text-[var(--accent-text)]">
            <Film className="h-6 w-6" />
          </div>
          <h2 className="text-[18px] font-bold tracking-tight text-[var(--ink)]">
            「{activeChannel.label}」还没有载入期号
          </h2>
          <p className="mx-auto mt-1.5 max-w-[460px] text-[13px] leading-relaxed text-[var(--muted)]">
            基于「{activeChannel.source_label}」自动准备口播稿与证据截图，随后可审阅微调并制作多平台横竖屏成片。
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2.5">
            <Button variant="primary" pill size="lg" onClick={() => setProduceDrawerOpen(true)}>
              <Clapperboard className="h-4 w-4" />
              一键自动制片
            </Button>
            <Button variant="secondary" pill size="lg" onClick={() => setEditionDrawerOpen(true)}>
              <Calendar className="h-4 w-4" />
              按日期拉取稿件
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-16">
      {/* Unified Single-Row Work Header (mirrors ExplainerView) */}
      <StudioWorkHeader
        mobileSelectors={
          <div className="grid w-full grid-cols-2 gap-2 lg:hidden">
            <select
              value={currentChannel}
              onChange={(e) => void switchChannel(e.target.value)}
              aria-label="选择资讯频道"
              className="apple-input h-9 w-full truncate py-1.5 text-[12.5px] font-semibold"
            >
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <select
              value={edition.id}
              onChange={(e) => {
                const val = e.target.value;
                if (val.startsWith("pending:")) {
                  void selectPendingNewsTask(val.slice("pending:".length));
                } else {
                  void reloadEdition(val, false);
                }
              }}
              aria-label="选择新闻期号"
              className="apple-input h-9 w-full truncate py-1.5 text-[12.5px] font-semibold"
            >
              {newsSidebarItems.map((item) => {
                const pendingTask = item.active_task || item.failed_task;
                return (
                  <option key={item.key} value={item.key}>
                    {item.date ? dateLabel(item.date) : "新期"}
                    {item.is_pending && pendingTask
                      ? ` (${formatNewsTaskBadge(pendingTask)})`
                      : shortEditionSuffix(item.edition_id)
                        ? ` · ${shortEditionSuffix(item.edition_id)}`
                        : ""}
                  </option>
                );
              })}
            </select>
          </div>
        }
        badge={shortDateBadge(edition.date)}
        title={`${activeChannel.label} · ${dateLabel(edition.date)}`}
        meta={
          <>
            <span className="shrink-0 text-[12px] text-[var(--muted)] tabular-nums">
              {activeStoriesCount} 条选题 · 成片 {readyFilms}/{targets.length}
            </span>
            {edition.coverage && (
              <button
                type="button"
                onClick={() => setCoverageDrawerOpen(true)}
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold transition hover:brightness-95",
                  edition.coverage.failed
                    ? "bg-[var(--amber-soft)] text-[var(--amber)]"
                    : "bg-[var(--green-soft)] text-[var(--green)]",
                )}
              >
                信源 {edition.coverage.ok}/{edition.coverage.total}
                {edition.coverage.failed ? ` (${edition.coverage.failed} 异常)` : ""}
              </button>
            )}
            {biliReceipt?.url && (
              <a
                href={biliReceipt.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1 font-mono text-[11.5px] font-semibold text-[var(--accent-text)] hover:underline"
              >
                {biliReceipt.bvid || "已投稿"}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </>
        }
        actions={
          <>
            <Button
              size="sm"
              variant={readyFilms > 0 ? "secondary" : "primary"}
              pill
              onClick={() => setProduceDrawerOpen(true)}
            >
              <Play className="h-3.5 w-3.5" />
              {readyFilms > 0 ? "制作成片" : "一键制片"}
            </Button>

            {profile?.id === "youtube" ? (
              <Button
                size="sm"
                variant="primary"
                pill
                disabled={!film || !film.current || hasUnsavedLang("en") || isTargetBusy}
                onClick={() => setYoutubeDrawerOpen(true)}
              >
                <Upload className="h-3.5 w-3.5" />
                上传 YouTube
              </Button>
            ) : (
              <Button
                size="sm"
                variant="bili"
                pill
                disabled={!edition.deliveries?.bilibili?.film || isTargetBusy}
                onClick={() => setBiliNewsDrawerOpen(true)}
              >
                <Upload className="h-3.5 w-3.5" />
                投稿 B 站
              </Button>
            )}
          </>
        }
        stageVisible={stageVisible}
        onToggleStage={toggleStageVisible}
        moreItems={moreItems}
      />

      {/* Balanced Hero-Stage 2-Column Workspace (matches ExplainerView) */}
      <div
        className={cn(
          "grid grid-cols-1 gap-6 lg:items-start",
          stageVisible &&
            "lg:grid-cols-[minmax(0,1fr)_minmax(350px,42%)] xl:grid-cols-[minmax(0,1fr)_minmax(420px,44%)]",
        )}
      >
        {/* Left Workbench */}
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl<NewsSubtab>
              value={newsSubtab}
              onChange={(next) => void switchNewsSubtab(next)}
              ariaLabel="资讯工作台分区切换"
              options={[
                {
                  value: "edit",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <span>稿件审阅 ({edition.stories.length})</span>
                      {hasUnsavedLang(currentLang) && (
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-[var(--amber)]"
                          title="有未保存草稿"
                        />
                      )}
                    </span>
                  ),
                },
                { value: "publish", label: "标题与简介" },
                { value: "program", label: "节目与视听" },
              ]}
            />

            {newsSubtab === "program" && (
              <Button
                size="sm"
                variant="secondary"
                pill
                onClick={() => void navigateToView("environment", { envTab: "sources" })}
              >
                <Globe className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                配置频道信源
              </Button>
            )}
          </div>

          {newsSubtab === "edit" ? (
            <NewsEditView compact={stageVisible} />
          ) : newsSubtab === "publish" ? (
            <NewsPublishPack />
          ) : (
            <ProgramView embedded />
          )}
        </div>

        {/* Right Sticky Delivery Stage */}
        {stageVisible && (
          <NewsStage onSwitchToEdit={() => void switchNewsSubtab("edit")} />
        )}
      </div>
    </div>
  );
}
