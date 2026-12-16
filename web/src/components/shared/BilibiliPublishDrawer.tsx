import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  QrCode,
  RefreshCw,
  Terminal,
  Upload,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { explainerApi, newsApi, rootApi } from "../../lib/api";
import { cn, copyToClipboard, defaultBiliDatetimeValue } from "../../lib/format";
import type {
  BilibiliPublishConfig,
  BilibiliPublishReceipt,
  BilibiliSeasonItem,
  BilibiliStatus,
  ExplainerBilibiliPreviewPayload,
  ExplainerBilibiliPreviewResponse,
  ExplainerJob,
} from "../../lib/types";
import {
  Button,
  Field,
  SegmentedControl,
  SlideDrawer,
  StatusPill,
  Subcard,
  Switch,
} from "../ui/Primitives";

const BILI_LINE_LABELS: Record<string, string> = {
  auto: "自动测速（推荐）",
  bda2: "百度 bda2",
  bldsa: "B 站自建 bldsa",
  tx: "腾讯 tx",
  txa: "腾讯 txa",
  alia: "阿里 alia",
  akbd: "akbd",
  estx: "estx",
};

function shortCookiesPath(raw?: string): string {
  const str = String(raw || "").trim();
  if (!str) return ".cache/bilibili/cookies.json";
  const marker = "/.cache/";
  const idx = str.indexOf(marker);
  if (idx >= 0) return str.slice(idx + 1);
  const parts = str.split("/").filter(Boolean);
  return parts.length > 2 ? "…/" + parts.slice(-2).join("/") : str;
}

export function BilibiliPublishDrawer({
  mode,
}: {
  mode: "news" | "explainer";
}) {
  const {
    biliNewsDrawerOpen,
    setBiliNewsDrawerOpen,
    explainerBiliOpen,
    setExplainerBiliOpen,
    currentChannel,
    activeChannel,
    edition,
    launchNewsJob,
    explainerCurrentId,
    explainerDetail,
    trackExplainerJob,
    refreshEnvCards,
    notice,
  } = useStudio();

  const open = mode === "news" ? biliNewsDrawerOpen : explainerBiliOpen;
  const onClose = useCallback(() => {
    if (mode === "news") setBiliNewsDrawerOpen(false);
    else setExplainerBiliOpen(false);
  }, [mode, setBiliNewsDrawerOpen, setExplainerBiliOpen]);

  const [status, setStatus] = useState<BilibiliStatus | null>(null);
  const [explainerPreview, setExplainerPreview] =
    useState<ExplainerBilibiliPreviewPayload | null>(null);
  const [history, setHistory] = useState<BilibiliPublishReceipt[]>([]);
  const [seasons, setSeasons] = useState<BilibiliSeasonItem[]>([]);
  const seasonsLoadedRef = useRef(false);
  const [loadingSeasons, setLoadingSeasons] = useState(false);
  const [error, setError] = useState("");
  const [dryRunOut, setDryRunOut] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  // QR login state
  const [qrOpen, setQrOpen] = useState(false);
  const [qrUrl, setQrUrl] = useState("");
  const [qrMsg, setQrMsg] = useState("");
  const qrTimerRef = useRef<number | null>(null);

  // Shared form fields
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [tid, setTid] = useState("231");
  const [includeChapters, setIncludeChapters] = useState(true);
  const [publishMode, setPublishMode] = useState<"only_self" | "scheduled" | "public">(
    "only_self",
  );
  const [scheduleVal, setScheduleVal] = useState(defaultBiliDatetimeValue());
  const [dynamicText, setDynamicText] = useState("");
  const [copyright, setCopyright] = useState<1 | 2>(1);
  const [source, setSource] = useState("");
  const [submitMode, setSubmitMode] = useState<"web" | "app" | "b-cut-android">("web");
  const [line, setLine] = useState("auto");
  const [limit, setLimit] = useState("3");
  const [tidV2, setTidV2] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [descMode, setDescMode] = useState<"long" | "short">("long");
  const [noReprint, setNoReprint] = useState(true);
  const [extraFields, setExtraFields] = useState("");
  const [forceDup, setForceDup] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [cliHintOpen, setCliHintOpen] = useState(false);

  const newsDelivery = edition?.deliveries?.bilibili;
  const newsFilm = newsDelivery?.film || null;

  const stopQrPolling = useCallback(() => {
    if (qrTimerRef.current !== null) {
      window.clearTimeout(qrTimerRef.current);
      qrTimerRef.current = null;
    }
  }, []);

  const loadSeasons = useCallback(
    async (silent = false) => {
      setLoadingSeasons(true);
      try {
        const res = await rootApi<{ items: BilibiliSeasonItem[] }>("bilibili/seasons");
        seasonsLoadedRef.current = true;
        setSeasons(res.items || []);
        if (!silent) {
          notice(
            res.items?.length
              ? `已加载 ${res.items.length} 个合集小节`
              : "当前账号下暂无合集小节",
          );
        }
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : "读取合集失败");
        }
      } finally {
        setLoadingSeasons(false);
      }
    },
    [notice],
  );

  const loadInitialData = useCallback(async () => {
    setError("");
    setDryRunOut("");
    setForceDup(false);

    if (mode === "news") {
      if (!edition || !newsFilm) return;
      const pack = newsDelivery?.publish;
      const rawDesc = pack?.description_long || pack?.description_short || "";
      setTitle(
        Array.from(
          pack?.selected ||
            pack?.titles?.[0]?.title ||
            `${edition.date} ${activeChannel.label}`,
        )
          .slice(0, 80)
          .join(""),
      );
      setDesc(Array.from(rawDesc).slice(0, 2000).join(""));
      setTagsText((pack?.tags || []).join(", "));
      setHistory(newsDelivery?.publish_history || []);
      setExplainerPreview(null);

      const st = await newsApi<BilibiliStatus>("bilibili/status", currentChannel);
      setStatus(st);
      const cfg = st.config || ({} as BilibiliPublishConfig);
      setTid(String(cfg.tid || 231));
      setIncludeChapters(cfg.include_chapters !== false);
      setPublishMode(cfg.publish_mode || "only_self");
      setScheduleVal(defaultBiliDatetimeValue());
      setDynamicText(cfg.dynamic_template || "");
      setCopyright(cfg.copyright === 2 ? 2 : 1);
      setSource(cfg.source || "");
      setSubmitMode((cfg.submit as "web" | "app" | "b-cut-android") || "web");
      setLine(cfg.line || "auto");
      setLimit(String(cfg.limit || 3));
      setTidV2(cfg.tid_v2 ? String(cfg.tid_v2) : "");
      setSectionId(cfg.section_id ? String(cfg.section_id) : "");
      setDescMode(cfg.desc_mode === "short" ? "short" : "long");
      setNoReprint(cfg.no_reprint !== false);
      setExtraFields(cfg.extra_fields || "");
      if (st.ready && !seasonsLoadedRef.current) {
        void loadSeasons(true);
      }
      return;
    }

    if (!explainerCurrentId) return;
    const data = await explainerApi<ExplainerBilibiliPreviewResponse>(
      `episodes/${encodeURIComponent(explainerCurrentId)}/bilibili/preview`,
    );
    setStatus(data.status);
    setExplainerPreview(data.preview);
    setHistory(data.history || []);
    const p = data.preview;
    const cfg = data.status?.config;
    if (p) {
      setTitle(p.title || "");
      setDesc(p.base_desc || p.desc || "");
      setTagsText((p.tags || []).join(", "));
      setTid(String(p.tid || cfg?.tid || 231));
      setIncludeChapters(p.include_chapters !== false);
      setPublishMode(p.publish_mode || "only_self");
      setScheduleVal(defaultBiliDatetimeValue());
      setDynamicText(p.dynamic || "");
      setCopyright(p.copyright === 2 ? 2 : 1);
      setSource(p.source || "");
      setSubmitMode(p.submit || "web");
      setLine(p.line || "auto");
      setLimit(String(p.limit || cfg?.limit || 3));
      setTidV2(p.tid_v2 ? String(p.tid_v2) : "");
      setNoReprint(p.no_reprint !== false);
      setSectionId(p.section_id ? String(p.section_id) : "");
      setExtraFields(p.extra_fields || "");
    }
    if (data.status?.ready && !seasonsLoadedRef.current) {
      void loadSeasons(true);
    }
  }, [
    activeChannel.label,
    currentChannel,
    edition,
    explainerCurrentId,
    loadSeasons,
    mode,
    newsDelivery?.publish,
    newsDelivery?.publish_history,
    newsFilm,
  ]);

  useEffect(() => {
    if (!open) {
      stopQrPolling();
      setQrOpen(false);
      return;
    }
    let cancelled = false;
    void loadInitialData().catch((err) => {
      if (!cancelled) {
        setError(err instanceof Error ? err.message : "读取 B 站投稿状态失败");
      }
    });
    return () => {
      cancelled = true;
      stopQrPolling();
    };
  }, [loadInitialData, open, stopQrPolling]);

  const handleRefreshStatus = async () => {
    setError("");
    try {
      if (status?.cookies?.exists) {
        const res = await rootApi<{ ok: boolean; status: BilibiliStatus; message?: string }>(
          "bilibili/renew",
          { method: "POST" },
        );
        setStatus(res.status);
        if (res.ok) notice(res.message || "登录态已刷新");
        else setError(res.message || "登录态刷新失败");
      } else {
        await loadInitialData();
      }
      await refreshEnvCards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "刷新状态失败");
    }
  };

  const handleInstallBiliup = async () => {
    setError("");
    setInstalling(true);
    try {
      const res = await rootApi<{ status: BilibiliStatus }>("bilibili/install", {
        method: "POST",
      });
      if (res.status) setStatus(res.status);
      await refreshEnvCards();
      notice("biliup 安装完成");
    } catch (err) {
      setError(err instanceof Error ? err.message : "安装 biliup 失败");
    } finally {
      setInstalling(false);
    }
  };

  const handleStartQr = async () => {
    stopQrPolling();
    setError("");
    setQrOpen(true);
    setQrUrl("");
    setQrMsg("正在向 B 站请求登录二维码…");
    try {
      const started = await rootApi<{ qr_data_url: string; message?: string }>(
        "bilibili/login/start",
        { method: "POST" },
      );
      setQrUrl(started.qr_data_url);
      setQrMsg(started.message || "请使用手机 B 站 App 扫码确认");

      const poll = async () => {
        try {
          const res = await rootApi<{
            state: string;
            status?: BilibiliStatus;
            message?: string;
          }>("bilibili/login/status");
          if (res.state === "waiting") {
            qrTimerRef.current = window.setTimeout(poll, 1500);
            return;
          }
          stopQrPolling();
          if (res.status) setStatus(res.status);
          if (res.state === "done") {
            setQrOpen(false);
            setQrUrl("");
            await refreshEnvCards();
            notice("B 站扫码登录成功");
            void loadSeasons(true);
            if (mode === "explainer") void loadInitialData();
          } else {
            setQrUrl("");
            setQrMsg(res.message || "扫码未完成，请重试");
          }
        } catch (err) {
          stopQrPolling();
          setQrUrl("");
          setQrMsg(err instanceof Error ? err.message : "检测扫码状态失败");
        }
      };
      qrTimerRef.current = window.setTimeout(poll, 1500);
    } catch (err) {
      setQrOpen(false);
      setError(err instanceof Error ? err.message : "请求登录二维码失败");
    }
  };

  const handleCancelQr = async () => {
    stopQrPolling();
    setQrOpen(false);
    setQrUrl("");
    setQrMsg("");
    try {
      const res = await rootApi<{ status?: BilibiliStatus }>("bilibili/login/cancel", {
        method: "POST",
      });
      if (res.status) setStatus(res.status);
    } catch {
      // ignore
    }
  };

  const readSharedFields = () => {
    const tidNum = Number(tid);
    if (!Number.isFinite(tidNum) || tidNum < 1) {
      throw new Error("请填写有效的分区 ID");
    }
    const tidV2Trim = tidV2.trim();
    const secTrim = sectionId.trim();
    return {
      tid: Math.trunc(tidNum),
      tid_v2: tidV2Trim ? Math.trunc(Number(tidV2Trim)) : null,
      copyright: copyright === 2 ? 2 : 1,
      source: source.trim(),
      submit: submitMode,
      line: line || "auto",
      limit: Math.min(8, Math.max(1, Number(limit) || 3)),
      publish_mode: publishMode,
      no_reprint: noReprint,
      include_chapters: includeChapters,
      desc_mode: descMode,
      section_id: secTrim ? Math.trunc(Number(secTrim)) : null,
      extra_fields: extraFields.trim(),
    };
  };

  const handleSaveConfig = async () => {
    setError("");
    setSavingConfig(true);
    try {
      const base = readSharedFields();
      if (mode === "news") {
        const saved = await newsApi<BilibiliPublishConfig>("bilibili/config", currentChannel, {
          method: "PUT",
          body: { ...base, dynamic_template: dynamicText.trim() },
        });
        setStatus((prev) => (prev ? { ...prev, config: saved } : prev));
        notice(`已保存为「${activeChannel.label}」B 站默认配置`);
      } else {
        await explainerApi("bilibili/config", {
          method: "PUT",
          body: {
            tid: base.tid,
            copyright: base.copyright,
            source: base.source,
            submit: base.submit,
            line: base.line,
            publish_mode: base.publish_mode,
            no_reprint: base.no_reprint,
            include_chapters: base.include_chapters,
            dynamic_template: dynamicText.trim(),
            section_id: base.section_id,
          },
        });
        notice("已保存为科普动画默认 B 站投稿配置");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存默认配置失败");
    } finally {
      setSavingConfig(false);
    }
  };

  const buildExplainerPayload = () => {
    const base = readSharedFields();
    const req: Record<string, unknown> = {
      title: title.trim(),
      desc: desc.trim(),
      tags: tagsText.trim(),
      tid: base.tid,
      publish_mode: base.publish_mode,
      include_chapters: base.include_chapters,
      dynamic: dynamicText.trim(),
      copyright: base.copyright,
      no_reprint: base.no_reprint,
      source: base.source,
      submit: base.submit,
      line: base.line,
      force: forceDup,
    };
    if (base.section_id) req.section_id = base.section_id;
    if (base.publish_mode === "scheduled") req.dtime = scheduleVal.trim();
    return req;
  };

  const handleDryRun = async () => {
    if (mode !== "explainer" || !explainerCurrentId) return;
    setError("");
    setSubmitting(true);
    try {
      const res = await explainerApi<{ command?: string[] }>(
        `episodes/${encodeURIComponent(explainerCurrentId)}/bilibili/publish`,
        {
          method: "POST",
          body: { ...buildExplainerPayload(), dry_run: true },
        },
      );
      setDryRunOut((res.command || []).join(" "));
    } catch (err) {
      setError(err instanceof Error ? err.message : "预演失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    try {
      const base = readSharedFields();
      if (mode === "news") {
        if (!edition) return;
        let dtime: number | null = null;
        if (base.publish_mode === "scheduled") {
          if (!scheduleVal) throw new Error("请选择定时发布时间");
          const ms = Date.parse(scheduleVal + ":00+08:00");
          if (Number.isNaN(ms)) throw new Error("定时发布时间格式无效");
          dtime = Math.floor(ms / 1000);
          if (dtime < Math.floor(Date.now() / 1000) + 4 * 3600 + 60) {
            throw new Error("定时发布时间必须晚于当前时间至少 4 小时");
          }
        }
        const tags = tagsText
          .split(/[,，\n]+/)
          .map((t) => t.trim().replace(/^#+/, "").trim())
          .filter(Boolean)
          .slice(0, 10);

        setSubmitting(true);
        await launchNewsJob({
          kind: "publish_bilibili",
          edition: edition.id,
          target: "bilibili",
          channel: currentChannel,
          publish: {
            ...base,
            title: title.trim(),
            desc: desc.trim(),
            tags: tags.length ? tags : null,
            dtime,
            dynamic: dynamicText.trim(),
            force: forceDup,
          },
        });
        onClose();
        notice("已提交 B 站投稿任务");
      } else {
        if (!explainerCurrentId) return;
        setSubmitting(true);
        const job = await explainerApi<ExplainerJob>(
          `episodes/${encodeURIComponent(explainerCurrentId)}/bilibili/publish`,
          {
            method: "POST",
            body: buildExplainerPayload(),
          },
        );
        trackExplainerJob(job);
        onClose();
        notice(`已开始上传 ${explainerCurrentId}.mp4 到 B 站`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "投稿提交失败");
    } finally {
      setSubmitting(false);
    }
  };

  // Duplicate guard calculation
  const newsPub = (newsDelivery?.published || null) as BilibiliPublishReceipt | null;
  const curNewsVer =
    newsFilm?.version || newsFilm?.url?.match(/\/film\/([a-f0-9]{24}|original)\//)?.[1];
  const dupReceipt: BilibiliPublishReceipt | null =
    mode === "news"
      ? newsPub && (!curNewsVer || !newsPub.render_version || newsPub.render_version === curNewsVer)
        ? newsPub
        : null
      : explainerPreview?.existing_receipt || null;

  const partitions = status?.partitions || [];
  const tidMatched = partitions.some((p) => String(p.tid) === tid.trim());
  const lines = status?.lines || ["auto", "bda2", "bldsa", "tx"];
  const seasonMatched = seasons.some((s) => String(s.section_id) === sectionId.trim());
  const chaptersHint =
    mode === "news"
      ? "在 B 站简介末尾写入时间轴锚点，观众点击即可空降对应新闻"
      : explainerDetail?.chapters_text
        ? "将在投稿简介末尾自动追加 00:00 章节看点"
        : "暂无时间轴章节";

  let authPillTone: "ready" | "dirty" | "error" = "dirty";
  let authPillText = "检测中…";
  let setupMsg = "";
  const runnable = status?.binary?.runnable !== false;

  if (status) {
    if (status.ready) {
      authPillTone = "ready";
      authPillText = status.cookies?.mid_masked
        ? `已登录 ${status.cookies.mid_masked}`
        : status.cookies?.uid_masked
          ? `已登录 ${status.cookies.uid_masked}`
          : "已就绪";
    } else if (!status.binary?.installed) {
      authPillTone = "dirty";
      authPillText = "未安装 biliup";
      setupMsg = "尚未检测到 biliup 上传工具，可直接一键下载安装，或使用终端命令：";
    } else if (!runnable) {
      authPillTone = "error";
      authPillText = "biliup 异常";
      setupMsg = "检测到 biliup 二进制但无法正常运行，请点击重新安装：";
    } else if (status.cookies?.expired) {
      authPillTone = "dirty";
      authPillText = "登录已过期";
      setupMsg = "B 站登录凭据已过期，请点击「重新检测」尝试续期，或重新扫码登录：";
    } else if (status.cookies?.exists && !status.cookies?.has_session) {
      authPillTone = "dirty";
      authPillText = "凭据异常";
      setupMsg = "本地 B 站登录凭据无效或损坏，请重新扫码登录：";
    } else {
      authPillTone = "dirty";
      authPillText = "未登录 B 站";
      setupMsg = `已安装 ${status.binary?.version || "biliup"}，点击「浏览器内扫码登录」即可完成账号授权：`;
    }
  }

  const canSubmit =
    Boolean(status?.ready) &&
    !submitting &&
    Boolean(title.trim()) &&
    (mode === "news" || Boolean(explainerPreview));

  return (
    <SlideDrawer
      open={open}
      onClose={onClose}
      title="投稿到 B 站"
      subtitle={
        mode === "news"
          ? `${activeChannel.label}${edition ? ` · ${edition.date}` : ""} · 凭据 ${shortCookiesPath(status?.cookies?.path)}`
          : `科普剧集 ${explainerCurrentId} · 凭据 ${shortCookiesPath(status?.cookies?.path)}`
      }
      badge={<StatusPill tone={authPillTone}>{authPillText}</StatusPill>}
      headerActions={
        <Button size="sm" variant="secondary" onClick={handleRefreshStatus}>
          <RefreshCw className="h-3.5 w-3.5" />
          重新检测
        </Button>
      }
      width="lg"
      footer={
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              pill
              onClick={handleSaveConfig}
              disabled={savingConfig || !status}
            >
              {savingConfig ? "保存中…" : "保存为默认配置"}
            </Button>
            {mode === "explainer" && (
              <Button
                size="sm"
                variant="ghost"
                pill
                disabled={!explainerPreview || submitting}
                onClick={handleDryRun}
              >
                <Terminal className="h-3.5 w-3.5" />
                预演命令
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" pill onClick={onClose}>
              取消
            </Button>
            <Button
              variant="bili"
              pill
              disabled={!canSubmit}
              onClick={handleSubmit}
            >
              <Upload className="h-3.5 w-3.5" />
              {submitting ? "提交中…" : "开始投稿"}
            </Button>
          </div>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-[12px] border border-[var(--red)]/30 bg-[var(--red-soft)] px-3.5 py-2.5 text-[12.5px] font-medium text-[var(--red)]">
            {error}
          </div>
        )}

        {status && !status.ready && (
          <Subcard className="space-y-3 border-[var(--amber)]/35 bg-[var(--amber-soft)] p-4">
            <div className="text-[12.5px] leading-relaxed text-[var(--ink)]">{setupMsg}</div>
            <div className="flex flex-wrap items-center gap-2">
              {(!status.binary?.installed || !runnable) && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={installing}
                  onClick={handleInstallBiliup}
                >
                  <Download className="h-3.5 w-3.5" />
                  {installing
                    ? "正在下载安装…"
                    : runnable
                      ? "一键安装 biliup"
                      : "重新安装 biliup"}
                </Button>
              )}
              {status.binary?.installed && runnable && (
                <Button variant="bili" size="sm" onClick={handleStartQr}>
                  <QrCode className="h-3.5 w-3.5" />
                  浏览器内扫码登录
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCliHintOpen((v) => !v)}
              >
                终端命令
              </Button>
            </div>

            {qrOpen && (
              <div className="flex flex-col items-center gap-2 rounded-[12px] border border-[var(--edge)] bg-[var(--surface)] p-4 text-center">
                {qrUrl && (
                  <img
                    src={qrUrl}
                    alt="B 站登录二维码"
                    className="h-44 w-44 rounded-[10px] border border-[var(--edge)] bg-white p-1.5"
                  />
                )}
                <p className="text-[12.5px] text-[var(--ink)]">{qrMsg}</p>
                <Button size="sm" variant="secondary" onClick={handleCancelQr}>
                  取消扫码
                </Button>
              </div>
            )}

            {cliHintOpen && (
              <div className="space-y-1.5 rounded-[10px] border border-[var(--edge)] bg-[var(--surface)] p-3 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono text-[var(--ink)]">./studio bilibili install</code>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await copyToClipboard("./studio bilibili install");
                      notice("已复制安装命令");
                    }}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono text-[var(--ink)]">./studio bilibili login</code>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await copyToClipboard("./studio bilibili login");
                      notice("已复制登录命令");
                    }}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            )}
          </Subcard>
        )}

        {dupReceipt && (
          <Subcard className="border-[var(--amber)]/40 bg-[var(--amber-soft)] p-3.5">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--amber)]" />
              <div className="space-y-2 text-[12.5px]">
                <div className="font-medium text-[var(--ink)]">
                  当前成片版本已投稿至 B 站（{dupReceipt.bvid || dupReceipt.aid || "已有记录"}
                  {dupReceipt.published_at ? ` · ${dupReceipt.published_at}` : ""}）。重复提交前请确认：
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-[var(--ink)]">
                  <input
                    type="checkbox"
                    checked={forceDup}
                    onChange={(e) => setForceDup(e.target.checked)}
                    className="h-4 w-4 accent-[var(--bili)]"
                  />
                  <span>忽略重复投稿保护，仍以新稿件提交</span>
                </label>
              </div>
            </div>
          </Subcard>
        )}

        <Field
          label={
            <span className="flex items-center justify-between">
              <span>稿件标题</span>
              <span className="font-mono text-[11px] tabular-nums">
                {Array.from(title).length} / 80
              </span>
            </span>
          }
        >
          <input
            type="text"
            maxLength={80}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="apple-input w-full"
            required
          />
        </Field>

        <Field
          label={
            <span className="flex items-center justify-between">
              <span>稿件简介</span>
              <span className="font-mono text-[11px] tabular-nums">
                {Array.from(desc).length} / 2000
              </span>
            </span>
          }
        >
          <textarea
            rows={4}
            maxLength={2000}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            className="apple-input w-full resize-y"
          />
        </Field>

        <div className="flex items-center justify-between rounded-[12px] border border-[var(--edge)] bg-[var(--surface-sub)] px-3.5 py-2.5">
          <div>
            <div className="text-[13px] font-semibold text-[var(--ink)]">
              自动附带分集章节时间戳
            </div>
            <div className="text-[11.5px] text-[var(--muted)]">{chaptersHint}</div>
          </div>
          <Switch checked={includeChapters} onChange={setIncludeChapters} />
        </div>

        <Field label="话题标签（逗号分隔，最多 10 个）">
          <input
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder={mode === "news" ? "AI快讯, 大模型, 科技前沿" : "大模型, 人工智能, 科普动画"}
            className="apple-input w-full"
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="投稿分区">
            <div className="flex gap-2">
              <select
                value={tidMatched ? tid.trim() : "custom"}
                onChange={(e) => {
                  if (e.target.value !== "custom") setTid(e.target.value);
                }}
                className="apple-input flex-1"
              >
                {partitions.map((p) => (
                  <option key={p.tid} value={String(p.tid)}>
                    {p.label} ({p.tid})
                  </option>
                ))}
                <option value="custom">自定义分区 ID…</option>
              </select>
              <input
                type="number"
                min={1}
                value={tid}
                onChange={(e) => setTid(e.target.value)}
                className="apple-input w-20 font-mono tabular-nums"
              />
            </div>
          </Field>

          <Field label="发布可见性">
            <SegmentedControl
              value={publishMode}
              onChange={setPublishMode}
              options={[
                { value: "only_self", label: "仅自己可见" },
                { value: "scheduled", label: "定时发布" },
                { value: "public", label: "立即公开" },
              ]}
            />
          </Field>
        </div>

        {publishMode === "scheduled" && (
          <Field label="定时发布时间（Asia/Shanghai，需晚于当前至少 4 小时）">
            <input
              type="datetime-local"
              value={scheduleVal}
              onChange={(e) => setScheduleVal(e.target.value)}
              className="apple-input w-full sm:w-72"
            />
          </Field>
        )}

        <Field label="空间动态文案（可选）">
          <input
            type="text"
            maxLength={233}
            value={dynamicText}
            onChange={(e) => setDynamicText(e.target.value)}
            placeholder={
              mode === "news"
                ? "今日科技热点速览，欢迎三连关注（支持 {title}）"
                : "留空则不自定义动态正文"
            }
            className="apple-input w-full"
          />
        </Field>

        <div className="rounded-[12px] border border-[var(--edge)]">
          <button
            type="button"
            onClick={() => setAdvOpen((v) => !v)}
            className="flex w-full items-center justify-between px-3.5 py-2.5 text-[12.5px] font-semibold text-[var(--ink)] hover:bg-[var(--surface-hover)]"
          >
            <span>高级参数（合集、线路、版权与投稿协议）</span>
            <ChevronDown
              className={cn("h-4 w-4 text-[var(--muted)] transition", advOpen && "rotate-180")}
            />
          </button>

          {advOpen && (
            <div className="space-y-3 border-t border-[var(--edge)] p-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="稿件类型">
                  <select
                    value={String(copyright)}
                    onChange={(e) => setCopyright(Number(e.target.value) === 2 ? 2 : 1)}
                    className="apple-input w-full"
                  >
                    <option value="1">1 · 自制原创</option>
                    <option value="2">2 · 转载</option>
                  </select>
                </Field>

                {copyright === 2 && (
                  <Field label="转载来源">
                    <input
                      type="text"
                      value={source}
                      onChange={(e) => setSource(e.target.value)}
                      placeholder="https://..."
                      className="apple-input w-full"
                    />
                  </Field>
                )}

                <Field label="上传线路">
                  <select
                    value={line}
                    onChange={(e) => setLine(e.target.value)}
                    className="apple-input w-full"
                  >
                    {lines.map((l) => (
                      <option key={l} value={l}>
                        {BILI_LINE_LABELS[l] || l}
                      </option>
                    ))}
                  </select>
                </Field>

                <Field label="投稿接口协议">
                  <select
                    value={submitMode}
                    onChange={(e) =>
                      setSubmitMode(e.target.value as "web" | "app" | "b-cut-android")
                    }
                    className="apple-input w-full"
                  >
                    <option value="web">web（网页端）</option>
                    <option value="app">app（客户端）</option>
                    <option value="b-cut-android">b-cut-android</option>
                  </select>
                </Field>

                {mode === "news" && (
                  <>
                    <Field label="并发分片数 (1-8)">
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={limit}
                        onChange={(e) => setLimit(e.target.value)}
                        className="apple-input w-full font-mono tabular-nums"
                      />
                    </Field>
                    <Field label="新版二级分区 ID (tid_v2，可选)">
                      <input
                        type="number"
                        min={1}
                        value={tidV2}
                        onChange={(e) => setTidV2(e.target.value)}
                        placeholder="留空按默认"
                        className="apple-input w-full font-mono tabular-nums"
                      />
                    </Field>
                  </>
                )}
              </div>

              <Field label="加入 B 站合集 / 小节">
                <div className="flex flex-wrap gap-2">
                  <select
                    value={seasonMatched ? sectionId.trim() : sectionId ? "custom" : ""}
                    onChange={(e) => {
                      if (e.target.value !== "custom") setSectionId(e.target.value);
                    }}
                    className="apple-input flex-1"
                  >
                    <option value="">不加入合集</option>
                    {seasons.map((s) => (
                      <option key={s.section_id} value={String(s.section_id)}>
                        {s.label || `${s.season_name} / ${s.section_name} (${s.section_id})`}
                      </option>
                    ))}
                    {sectionId && !seasonMatched && (
                      <option value="custom">自定义小节 ID ({sectionId})</option>
                    )}
                  </select>
                  <input
                    type="number"
                    min={1}
                    value={sectionId}
                    onChange={(e) => setSectionId(e.target.value)}
                    placeholder="section_id"
                    className="apple-input w-28 font-mono tabular-nums"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={loadingSeasons || !status?.ready}
                    onClick={() => void loadSeasons(false)}
                  >
                    {loadingSeasons ? "读取中…" : "读取合集"}
                  </Button>
                </div>
              </Field>

              {mode === "news" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="默认选用简介版本">
                    <select
                      value={descMode}
                      onChange={(e) =>
                        setDescMode(e.target.value === "short" ? "short" : "long")
                      }
                      className="apple-input w-full"
                    >
                      <option value="long">详细长简介</option>
                      <option value="short">精简短简介</option>
                    </select>
                  </Field>
                  <Field label="扩展透传字段 (JSON，可选)">
                    <input
                      value={extraFields}
                      onChange={(e) => setExtraFields(e.target.value)}
                      placeholder='{"human_type2": ...}'
                      className="apple-input w-full font-mono text-[12px]"
                    />
                  </Field>
                </div>
              )}

              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-medium text-[var(--ink)]">
                  声明未经授权禁止转载
                </span>
                <Switch checked={noReprint} onChange={setNoReprint} />
              </div>
            </div>
          )}
        </div>

        {history.length > 0 && (
          <Subcard className="space-y-1.5 p-3">
            <div className="text-[11.5px] font-semibold text-[var(--muted)]">
              历史投稿记录（{history.length}）
            </div>
            {history.map((h, i) => (
              <div key={i} className="flex items-center justify-between gap-2 text-[12px]">
                <span className="truncate">
                  {h.url ? (
                    <a
                      href={h.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[var(--accent-text)] hover:underline"
                    >
                      {h.bvid || h.aid}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    h.bvid || "已提交"
                  )}{" "}
                  · {h.title || ""}
                </span>
                <span className="shrink-0 text-[11px] text-[var(--muted)] tabular-nums">
                  {h.published_at || ""}
                </span>
              </div>
            ))}
          </Subcard>
        )}

        {dryRunOut && (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--log-bg)] p-3 font-mono text-[11px] text-[var(--log-ink)]">
            {dryRunOut}
          </pre>
        )}
      </form>
    </SlideDrawer>
  );
}
