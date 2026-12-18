import React, { useEffect, useState } from "react";
import { Globe, Sliders, Trash2 } from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { rootApi } from "../../lib/api";
import { cn } from "../../lib/format";
import type { ChannelInfo } from "../../lib/types";
import { Button, Field, Modal, Subcard } from "../ui/Primitives";

const ACCENT_SWATCHES = [
  { color: "#007aff", label: "晴空蓝" },
  { color: "#0f766e", label: "青松绿" },
  { color: "#ff9500", label: "琥珀橙" },
  { color: "#5856d6", label: "靛蓝" },
  { color: "#34c759", label: "翠绿" },
  { color: "#ff3b30", label: "朱红" },
];

export function NewsChannelModal() {
  const {
    newsChannelModalOpen,
    editingNewsChannel,
    closeNewsChannelModal,
    view,
    channels,
    setChannels,
    currentChannel,
    switchChannel,
    navigateToView,
    confirm,
    notice,
  } = useStudio();

  const isEdit = Boolean(editingNewsChannel);
  const isBuiltin = Boolean(editingNewsChannel?.builtin);

  const [cid, setCid] = useState("");
  const [labelZh, setLabelZh] = useState("");
  const [accent, setAccent] = useState("#0f766e");
  const [sectionsText, setSectionsText] = useState("");
  const [scopeZh, setScopeZh] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!newsChannelModalOpen) return;
    if (editingNewsChannel) {
      setCid(editingNewsChannel.id);
      setLabelZh(editingNewsChannel.label || "");
      setAccent(editingNewsChannel.accent || "#007aff");
      setSectionsText((editingNewsChannel.sections || []).join(", "));
      setScopeZh(editingNewsChannel.scope || "");
    } else {
      setCid("");
      setLabelZh("");
      setAccent("#0f766e");
      setSectionsText("核心发布, 行业动态, 精选观察");
      setScopeZh("");
    }
  }, [editingNewsChannel, newsChannelModalOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || isBuiltin) return;
    const cleanId = (editingNewsChannel?.id || cid).trim().toLowerCase();
    const cleanLabel = labelZh.trim();
    const sections = sectionsText
      .split(/[,，/、]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!isEdit && !/^[a-z][a-z0-9_-]{1,23}$/.test(cleanId)) {
      notice("频道 ID 须为 2–24 位小写字母/数字/-/_，且以字母开头");
      return;
    }
    if (!cleanLabel || !sections.length) {
      notice("请填写频道名称及至少一个栏目版块");
      return;
    }

    setBusy(true);
    try {
      const res = isEdit
        ? await rootApi<{ channel: ChannelInfo; channels: ChannelInfo[] }>(
            `channels/${encodeURIComponent(cleanId)}`,
            {
              method: "PUT",
              body: {
                label_zh: cleanLabel,
                accent: accent.trim() || "#0f766e",
                sections,
                scope_zh: scopeZh.trim(),
              },
            },
          )
        : await rootApi<{ channel: ChannelInfo; channels: ChannelInfo[] }>("channels", {
            method: "POST",
            body: {
              id: cleanId,
              label_zh: cleanLabel,
              accent: accent.trim() || "#0f766e",
              sections,
              scope_zh: scopeZh.trim(),
            },
          });

      setChannels(res.channels || channels);
      closeNewsChannelModal();
      if (view !== "environment") {
        await switchChannel(res.channel.id);
      }
      notice(
        isEdit
          ? `已更新频道「${cleanLabel}」`
          : `已创建频道「${cleanLabel}」，可直接配置 RSS / API 订阅`,
      );
    } catch (err) {
      notice(err instanceof Error ? err.message : "保存频道失败");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!editingNewsChannel || editingNewsChannel.builtin || busy) return;
    const targetId = editingNewsChannel.id;
    const ok = await confirm({
      title: `删除自定义频道「${editingNewsChannel.label}」？`,
      description:
        "将从配置移除该频道及其自定义信源映射（已生成的历史视频目录仍会保留在磁盘上）。",
      confirmLabel: "删除频道",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await rootApi<{ channels: ChannelInfo[] }>(
        `channels/${encodeURIComponent(targetId)}`,
        { method: "DELETE" },
      );
      setChannels(res.channels || channels);
      closeNewsChannelModal();
      if (currentChannel === targetId && view !== "environment") {
        await switchChannel("ai");
      }
      notice(`已删除频道「${editingNewsChannel.label}」`);
    } catch (err) {
      notice(err instanceof Error ? err.message : "删除频道失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={newsChannelModalOpen}
      onClose={closeNewsChannelModal}
      title={
        isEdit
          ? `${isBuiltin ? "频道概览与快捷入口" : "编辑资讯频道"} · ${editingNewsChannel?.label}`
          : "新建资讯频道"
      }
      maxWidth="max-w-[500px]"
    >
      {isBuiltin && editingNewsChannel ? (
        <div className="space-y-4 p-5">
          <Subcard className="space-y-2 p-4">
            <div className="flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: editingNewsChannel.accent || "#007aff" }}
              />
              <span className="text-[14px] font-bold text-[var(--ink)]">
                {editingNewsChannel.label}
              </span>
              <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted)]">
                {editingNewsChannel.id}
              </span>
            </div>
            <div className="text-[12px] text-[var(--muted)]">
              默认信源：{editingNewsChannel.source_label}
            </div>
            {editingNewsChannel.scope && (
              <p className="text-[12px] leading-relaxed text-[var(--ink-2)]">
                {editingNewsChannel.scope}
              </p>
            )}
          </Subcard>

          <p className="text-[12px] leading-relaxed text-[var(--muted)]">
            内置频道的基础标识由系统预设，您可以直接前往管理该频道的订阅信源，或调整该频道的片头片尾与视觉包装。
          </p>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <Button
              variant="secondary"
              onClick={async () => {
                closeNewsChannelModal();
                await switchChannel(editingNewsChannel.id);
                await navigateToView("film", { newsSubtab: "program" });
              }}
            >
              <Sliders className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              调整节目与视听
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                closeNewsChannelModal();
                await switchChannel(editingNewsChannel.id);
                await navigateToView("environment", { envTab: "sources" });
              }}
            >
              <Globe className="h-3.5 w-3.5" />
              配置频道信源
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="频道 ID（小写英文）">
              <input
                required
                disabled={isEdit}
                value={cid}
                onChange={(e) => setCid(e.target.value)}
                placeholder="robotics"
                className="apple-input w-full font-mono text-[12.5px]"
              />
            </Field>
            <Field label="频道名称">
              <input
                required
                maxLength={48}
                value={labelZh}
                onChange={(e) => setLabelZh(e.target.value)}
                placeholder="例如：具身智能快讯"
                className="apple-input w-full"
              />
            </Field>
          </div>

          <Field label="频道主题色">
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

          <Field label="栏目版块（逗号分隔）">
            <input
              required
              value={sectionsText}
              onChange={(e) => setSectionsText(e.target.value)}
              placeholder="核心发布, 科研前沿, 产业链"
              className="apple-input w-full"
            />
          </Field>

          <Field label="内容领域描述（用于引导写稿 Prompt，可选）">
            <input
              value={scopeZh}
              onChange={(e) => setScopeZh(e.target.value)}
              placeholder="聚焦人形机器人与具身大模型产业动态"
              className="apple-input w-full"
            />
          </Field>

          <div className="flex items-center justify-between gap-2 pt-2">
            <div className="flex items-center gap-1.5">
              {isEdit && !isBuiltin && (
                <Button
                  type="button"
                  variant="ghost"
                  pill
                  disabled={busy}
                  onClick={() => void handleDelete()}
                  className="text-[var(--red)] hover:bg-[var(--red-soft)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除频道
                </Button>
              )}
              {isEdit && editingNewsChannel && (
                <Button
                  type="button"
                  variant="ghost"
                  pill
                  onClick={async () => {
                    closeNewsChannelModal();
                    await switchChannel(editingNewsChannel.id);
                    await navigateToView("environment", { envTab: "sources" });
                  }}
                >
                  <Globe className="h-3.5 w-3.5" />
                  管理信源
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button variant="secondary" pill onClick={closeNewsChannelModal}>
                取消
              </Button>
              <Button type="submit" variant="primary" pill disabled={busy}>
                {busy ? "保存中…" : isEdit ? "保存频道" : "创建频道"}
              </Button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
