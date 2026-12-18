import React, { useEffect, useState } from "react";
import { GitBranch, Sparkles, Trash2 } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type {
  ExplainerEditorialPreset,
  ExplainerSeries,
  ExplainerSeriesKind,
} from "../../lib/types";
import { Button, Field, Modal } from "../ui/Primitives";

const ACCENT_SWATCHES = [
  { color: "#007aff", label: "晴空蓝" },
  { color: "#ff9500", label: "琥珀橙" },
  { color: "#34c759", label: "翠绿" },
  { color: "#5856d6", label: "靛蓝" },
  { color: "#ff3b30", label: "朱红" },
  { color: "#0ea5e9", label: "天青" },
];

export function ExplainerSeriesModal() {
  const {
    explainerMeta,
    explainerSeriesModalOpen,
    editingExplainerSeries,
    closeExplainerSeriesModal,
    refreshExplainerSeries,
    switchExplainerSeries,
    confirm,
    notice,
  } = useStudio();

  const isEdit = Boolean(editingExplainerSeries);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<ExplainerSeriesKind>("general");
  const [editorialPreset, setEditorialPreset] = useState<ExplainerEditorialPreset>("default");
  const [accent, setAccent] = useState("#007aff");
  const [defaultDurationSec, setDefaultDurationSec] = useState(180);
  const [defaultVisualStyle, setDefaultVisualStyle] = useState<"studio" | "classic">("studio");
  const [defaultStudioCharacter, setDefaultStudioCharacter] = useState("momo");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);

  const studioCharacters = explainerMeta?.studio_characters?.length
    ? explainerMeta.studio_characters
    : [
        {
          id: "momo",
          label: "Momo · 暖阳书桌主播（内置）",
          description: "",
          has_host: true,
          has_chibi: true,
        },
      ];

  useEffect(() => {
    if (!explainerSeriesModalOpen) return;
    if (editingExplainerSeries) {
      setTitle(editingExplainerSeries.title);
      setKind(editingExplainerSeries.kind);
      setEditorialPreset(editingExplainerSeries.editorial_preset || "default");
      setAccent(editingExplainerSeries.accent || "#007aff");
      setDefaultDurationSec(editingExplainerSeries.default_duration_sec || 180);
      setDefaultVisualStyle(editingExplainerSeries.default_visual_style || "studio");
      setDefaultStudioCharacter(editingExplainerSeries.default_studio_character || "momo");
      setDescription(editingExplainerSeries.description || "");
    } else {
      setTitle("");
      setKind("general");
      setEditorialPreset("default");
      setAccent("#007aff");
      setDefaultDurationSec(180);
      setDefaultVisualStyle("studio");
      setDefaultStudioCharacter("momo");
      setDescription("");
    }
  }, [editingExplainerSeries, explainerSeriesModalOpen]);

  const canDelete = Boolean(
    editingExplainerSeries &&
      !editingExplainerSeries.builtin &&
      (editingExplainerSeries.episodes_count || 0) === 0 &&
      (editingExplainerSeries.active_jobs_count || 0) === 0,
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || busy) return;
    setBusy(true);
    try {
      if (editingExplainerSeries) {
        const res = await explainerApi<{
          series: ExplainerSeries;
          updated_episodes: number;
        }>(`series/${encodeURIComponent(editingExplainerSeries.id)}`, {
          method: "PUT",
          body: {
            title: cleanTitle,
            kind,
            editorial_preset: editorialPreset,
            accent,
            default_duration_sec: defaultDurationSec,
            default_visual_style: defaultVisualStyle,
            default_studio_character: defaultStudioCharacter,
            default_studio_mascot: defaultVisualStyle === "studio",
            default_studio_transitions: defaultVisualStyle === "studio",
            description: description.trim(),
          },
        });
        closeExplainerSeriesModal();
        await refreshExplainerSeries({ preferredSeriesId: res.series.id });
        notice(
          res.updated_episodes > 0
            ? `已更新栏目「${res.series.title}」并同步 ${res.updated_episodes} 集剧本`
            : `已更新栏目「${res.series.title}」`,
        );
      } else {
        const res = await explainerApi<{ series: ExplainerSeries }>("series", {
          method: "POST",
          body: {
            title: cleanTitle,
            kind,
            editorial_preset: editorialPreset,
            accent,
            default_duration_sec: defaultDurationSec,
            default_visual_style: defaultVisualStyle,
            default_studio_character: defaultStudioCharacter,
            default_studio_mascot: defaultVisualStyle === "studio",
            default_studio_transitions: defaultVisualStyle === "studio",
            description: description.trim(),
          },
        });
        closeExplainerSeriesModal();
        await refreshExplainerSeries({ preferredSeriesId: res.series.id });
        await switchExplainerSeries(res.series.id);
        notice(`已创建栏目「${res.series.title}」`);
      }
    } catch (err) {
      notice(err instanceof Error ? err.message : "保存栏目失败");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!editingExplainerSeries || !canDelete || busy) return;
    const ok = await confirm({
      title: `删除栏目「${editingExplainerSeries.title}」？`,
      description: "该栏目下暂无剧集，删除后可随时重新新建。",
      confirmLabel: "确认删除",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await explainerApi(`series/${encodeURIComponent(editingExplainerSeries.id)}`, {
        method: "DELETE",
      });
      closeExplainerSeriesModal();
      await refreshExplainerSeries({ preferredSeriesId: "ai-blackbox" });
      notice(`已删除栏目「${editingExplainerSeries.title}」`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "删除栏目失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={explainerSeriesModalOpen}
      onClose={closeExplainerSeriesModal}
      title={isEdit ? `编辑栏目 · ${editingExplainerSeries?.title}` : "新建科普栏目"}
      maxWidth="max-w-[500px]"
    >
      <form onSubmit={handleSubmit} className="space-y-4 p-5">
        <Field label="栏目名称">
          <input
            required
            maxLength={64}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：3分钟 GitHub 精选 / 深度原理手记"
            className="apple-input w-full"
          />
          {isEdit && title.trim() !== editingExplainerSeries?.title && (
            <p className="mt-1 text-[11.5px] text-[var(--muted)]">
              重命名会同步更新该栏目下所有剧集的系列名与封面角标。
            </p>
          )}
        </Field>

        <Field label="栏目类型与导演模式">
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setKind("general")}
              className={cn(
                "flex flex-col items-start gap-1 rounded-[12px] border p-3 text-left transition",
                kind === "general"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)]/70"
                  : "border-[var(--edge)] bg-[var(--surface-sub)] hover:bg-[var(--surface-hover)]",
              )}
            >
              <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[var(--ink)]">
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                通用科普动画
              </span>
              <span className="text-[11.5px] leading-snug text-[var(--muted)]">
                一句话主题提示词，拆解原理与技术演进
              </span>
            </button>

            <button
              type="button"
              onClick={() => setKind("github_repo")}
              className={cn(
                "flex flex-col items-start gap-1 rounded-[12px] border p-3 text-left transition",
                kind === "github_repo"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)]/70"
                  : "border-[var(--edge)] bg-[var(--surface-sub)] hover:bg-[var(--surface-hover)]",
              )}
            >
              <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[var(--ink)]">
                <GitBranch className="h-3.5 w-3.5 text-[#ff9500]" />
                GitHub 开源拆解
              </span>
              <span className="text-[11.5px] leading-snug text-[var(--muted)]">
                输入仓库链接，自动抓 README 与页面截图
              </span>
            </button>
          </div>
        </Field>

        <Field label="B 站叙事与爆款策略">
          <select
            value={editorialPreset}
            onChange={(e) => setEditorialPreset(e.target.value as ExplainerEditorialPreset)}
            className="apple-input w-full"
          >
            <option value="default">标准深度科普 / 工程拆解</option>
            <option value="counterintuitive">反直觉破案科普（日常痛点开篇 + 去学术词条 + 评论互动）</option>
            <option value="oss_alt">开源平替省钱向（戳收费痛点 + 商业版 PK + 抄作业清单）</option>
          </select>
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="栏目主题色">
            <div className="flex items-center gap-2 pt-1">
              {ACCENT_SWATCHES.map((sw) => (
                <button
                  key={sw.color}
                  type="button"
                  title={sw.label}
                  aria-label={sw.label}
                  onClick={() => setAccent(sw.color)}
                  className={cn(
                    "h-6 w-6 rounded-full transition",
                    accent.toLowerCase() === sw.color
                      ? "ring-2 ring-[var(--ink)] ring-offset-2 ring-offset-[var(--surface)]"
                      : "opacity-80 hover:opacity-100",
                  )}
                  style={{ background: sw.color }}
                />
              ))}
            </div>
          </Field>

          <Field label="默认目标时长">
            <select
              value={defaultDurationSec}
              onChange={(e) => setDefaultDurationSec(Number(e.target.value))}
              className="apple-input w-full"
            >
              <option value={60}>1 分钟（精简）</option>
              <option value={120}>2 分钟（标准）</option>
              <option value={180}>3 分钟（栏目推荐）</option>
              <option value={240}>4 分钟（专题）</option>
              <option value={300}>5 分钟（完整）</option>
              <option value={420}>7 分钟（长视频）</option>
            </select>
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="默认画面风格">
            <select
              value={defaultVisualStyle}
              onChange={(e) => setDefaultVisualStyle(e.target.value as "studio" | "classic")}
              className="apple-input w-full"
            >
              <option value="studio">精装动漫演播室（默认）</option>
              <option value="classic">经典暖白手记</option>
            </select>
          </Field>

          <Field label="默认主播角色包">
            <select
              value={defaultStudioCharacter}
              disabled={defaultVisualStyle !== "studio"}
              onChange={(e) => setDefaultStudioCharacter(e.target.value || "momo")}
              className="apple-input w-full disabled:opacity-50"
            >
              {studioCharacters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <Field label="栏目简介（可选）">
          <input
            maxLength={240}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="说明该栏目的定位或受众"
            className="apple-input w-full"
          />
        </Field>

        <div className="flex items-center justify-between gap-2 pt-2">
          <div>
            {canDelete && (
              <Button
                type="button"
                variant="ghost"
                pill
                disabled={busy}
                onClick={() => void handleDelete()}
                className="text-[var(--red)] hover:bg-[var(--red-soft)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除栏目
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button variant="secondary" pill onClick={closeExplainerSeriesModal}>
              取消
            </Button>
            <Button type="submit" variant="primary" pill disabled={busy}>
              {busy ? "保存中…" : isEdit ? "保存栏目" : "创建栏目"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
