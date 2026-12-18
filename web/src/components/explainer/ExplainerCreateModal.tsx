import React, { useEffect, useState } from "react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi } from "../../lib/api";
import { formatPadTwo } from "../../lib/format";
import type { ExplainerDetail } from "../../lib/types";
import { Button, Field, Modal } from "../ui/Primitives";

export function ExplainerCreateModal() {
  const {
    explainerCreateOpen,
    setExplainerCreateOpen,
    explainerSeries,
    activeExplainerSeries,
    explainerSidebarItems,
    setExplainerSubtab,
    loadExplainerOverview,
    notice,
  } = useStudio();

  const [episodeId, setEpisodeId] = useState("");
  const [episodeNumber, setEpisodeNumber] = useState("02");
  const [seriesTitle, setSeriesTitle] = useState(activeExplainerSeries.title || "AI 黑盒手记");
  const [title, setTitle] = useState("");
  const [busyMode, setBusyMode] = useState<"media" | "outline" | null>(null);

  const computeNextSlotForSeries = (targetTitle: string) => {
    const selectedSeries = explainerSeries.find((s) => s.title === targetTitle);
    const inSeries = explainerSidebarItems.filter(
      (item) => (item.series_title || "").trim() === targetTitle.trim(),
    );
    const maxNum = inSeries.reduce((acc, item) => {
      const n = parseInt(item.episode_number, 10);
      return Number.isNaN(n) ? acc : Math.max(acc, n);
    }, 0);
    const nextNum = inSeries.length === 0 ? 1 : Math.max(maxNum + 1, inSeries.length + 1);
    const padded = formatPadTwo(nextNum);
    const prefix = selectedSeries?.kind === "github_repo" ? "gh" : "ep";
    return { padded, defaultId: `${prefix}${padded}-topic` };
  };

  useEffect(() => {
    if (!explainerCreateOpen) return;
    const initTitle = activeExplainerSeries.title || "AI 黑盒手记";
    const { padded, defaultId } = computeNextSlotForSeries(initTitle);
    setSeriesTitle(initTitle);
    setEpisodeNumber(padded);
    setEpisodeId(defaultId);
    setTitle("");
  }, [explainerCreateOpen, activeExplainerSeries.title]);

  const createDraftEpisode = async (targetTab: "media" | "outline") => {
    if (!episodeId.trim() || busyMode) return;
    const effTitle = title.trim() || `草稿 EP${episodeNumber.trim() || "02"}（等待 AI 编剧）`;
    setBusyMode(targetTab);
    try {
      const created = await explainerApi<ExplainerDetail>("episodes", {
        method: "POST",
        body: {
          episode_id: episodeId.trim(),
          episode_number: episodeNumber.trim() || "02",
          series_title: seriesTitle.trim() || "AI 黑盒手记",
          title: effTitle,
        },
      });
      setExplainerCreateOpen(false);
      await loadExplainerOverview(created.episode.episode_id);
      setExplainerSubtab(targetTab);
      notice(
        targetTab === "media"
          ? `已创建草稿 ${created.episode.episode_id}，请先上传或采集素材，再在下方让 AI 围绕素材生成剧本`
          : `已创建空白剧集 ${created.episode.episode_id}`,
      );
    } catch (err) {
      notice(err instanceof Error ? err.message : "创建剧集失败");
    } finally {
      setBusyMode(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await createDraftEpisode("media");
  };

  return (
    <Modal
      open={explainerCreateOpen}
      onClose={() => setExplainerCreateOpen(false)}
      title="新建空白科普剧集"
      maxWidth="max-w-[480px]"
    >
      <form onSubmit={handleSubmit} className="space-y-4 p-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="剧集 ID（英文 / 数字）">
            <input
              required
              pattern="[A-Za-z0-9][A-Za-z0-9._-]*"
              value={episodeId}
              onChange={(e) => setEpisodeId(e.target.value)}
              placeholder="ep02-attention"
              className="apple-input w-full font-mono"
            />
          </Field>
          <Field label="期号">
            <input
              required
              value={episodeNumber}
              onChange={(e) => setEpisodeNumber(e.target.value)}
              className="apple-input w-full font-mono"
            />
          </Field>
        </div>

        <Field label="所属栏目">
          <select
            value={seriesTitle}
            onChange={(e) => {
              const nextTitle = e.target.value;
              setSeriesTitle(nextTitle);
              const { padded, defaultId } = computeNextSlotForSeries(nextTitle);
              setEpisodeNumber(padded);
              setEpisodeId(defaultId);
            }}
            className="apple-input w-full"
          >
            {explainerSeries.map((s) => (
              <option key={s.id} value={s.title}>
                {s.title}
              </option>
            ))}
          </select>
        </Field>

        <Field label="剧集主标题（仅备料可留空，后续让 AI 自动拟定）">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={
              seriesTitle.includes("反直觉")
                ? "例如：为什么 AI 越聊越傻？（留空将生成备料草稿）"
                : seriesTitle.includes("平替")
                  ? "例如：告别付费 PDF 会员！3 款免费开源平替（留空将生成备料草稿）"
                  : "例如：1 分钟看懂 Self-Attention（留空将生成备料草稿）"
            }
            className="apple-input w-full"
          />
        </Field>

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button
            variant="secondary"
            pill
            onClick={() => setExplainerCreateOpen(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="secondary"
            pill
            disabled={Boolean(busyMode)}
            onClick={() => void createDraftEpisode("outline")}
          >
            {busyMode === "outline" ? "创建中…" : "创建空白剧本"}
          </Button>
          <Button type="submit" variant="primary" pill disabled={Boolean(busyMode)}>
            {busyMode === "media" ? "创建中…" : "创建并先备素材"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
