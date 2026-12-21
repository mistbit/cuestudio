import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Copy,
  Download,
  ExternalLink,
  LogOut,
  QrCode,
  RefreshCw,
  UserCheck,
  Youtube,
} from "lucide-react";
import { useStudio } from "../../context/StudioContext";
import { newsApi, rootApi } from "../../lib/api";
import { copyToClipboard } from "../../lib/format";
import type { BilibiliStatus, RuntimeSettings, YouTubeStatus } from "../../lib/types";
import { Button, Field, StatusPill, Subcard } from "../ui/Primitives";
import {
  FieldLabelWithEnv,
  SecretField,
  SectionCard,
  SectionHeader,
  SectionSaveBar,
} from "./SettingsPrimitives";
import type { RuntimeDraft, RuntimeKey } from "./types";

export function EnvAccountsSection({
  rt,
  draft,
  setDraft,
  dirtyKeys,
  saving,
  refreshSignal = 0,
  onSave,
  onReset,
}: {
  rt: RuntimeSettings;
  draft: RuntimeDraft;
  setDraft: React.Dispatch<React.SetStateAction<RuntimeDraft | null>>;
  dirtyKeys: RuntimeKey[];
  saving: boolean;
  refreshSignal?: number;
  onSave: () => Promise<boolean>;
  onReset: () => void;
}) {
  const { currentChannel, refreshEnvCards, confirm, notice } = useStudio();

  const [bili, setBili] = useState<BilibiliStatus | null>(null);
  const [ytStatus, setYtStatus] = useState<YouTubeStatus | null>(null);
  const [ytAuthOpened, setYtAuthOpened] = useState(false);
  const [biliBusy, setBiliBusy] = useState(false);
  const [ytBusy, setYtBusy] = useState(false);

  const [qrOpen, setQrOpen] = useState(false);
  const [qrUrl, setQrUrl] = useState("");
  const [qrMsg, setQrMsg] = useState("");
  const qrTimerRef = useRef<number | null>(null);

  const stopQr = useCallback(() => {
    if (qrTimerRef.current !== null) {
      window.clearTimeout(qrTimerRef.current);
      qrTimerRef.current = null;
    }
  }, []);

  const loadAccounts = useCallback(async () => {
    const [bRes, yRes] = await Promise.allSettled([
      rootApi<BilibiliStatus>("bilibili/status"),
      rootApi<YouTubeStatus>("youtube/status"),
    ]);
    if (bRes.status === "fulfilled") setBili(bRes.value);
    if (yRes.status === "fulfilled") setYtStatus(yRes.value);
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts, refreshSignal]);

  useEffect(() => {
    return () => stopQr();
  }, [stopQr]);

  useEffect(() => {
    if (!ytAuthOpened) return;
    const onFocus = () => {
      void rootApi<YouTubeStatus>("youtube/status")
        .then((st) => {
          setYtStatus(st);
          if (st.connected) {
            setYtAuthOpened(false);
            void refreshEnvCards();
          }
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshEnvCards, ytAuthOpened]);

  const update = <K extends keyof RuntimeDraft>(key: K, value: RuntimeDraft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  // ---- Bilibili actions ----
  const handleStartQr = async () => {
    stopQr();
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
          stopQr();
          if (res.status) setBili(res.status);
          if (res.state === "done") {
            setQrOpen(false);
            await refreshEnvCards();
            notice("B 站扫码登录成功");
          } else {
            setQrUrl("");
            setQrMsg(res.message || "扫码未完成，请重试");
          }
        } catch (err) {
          stopQr();
          setQrMsg(err instanceof Error ? err.message : "检测扫码失败");
        }
      };
      qrTimerRef.current = window.setTimeout(poll, 1500);
    } catch (err) {
      setQrOpen(false);
      notice(err instanceof Error ? err.message : "获取二维码失败");
    }
  };

  const handleCancelQr = async () => {
    stopQr();
    setQrOpen(false);
    try {
      const res = await rootApi<{ status?: BilibiliStatus }>("bilibili/login/cancel", {
        method: "POST",
      });
      if (res.status) setBili(res.status);
    } catch {
      // ignore
    }
  };

  const handleInstallBiliup = async () => {
    setBiliBusy(true);
    try {
      const res = await rootApi<{ status: BilibiliStatus }>("bilibili/install", {
        method: "POST",
      });
      setBili(res.status);
      await refreshEnvCards();
      notice("biliup 安装完成");
    } catch (err) {
      notice(err instanceof Error ? err.message : "安装 biliup 失败");
    } finally {
      setBiliBusy(false);
    }
  };

  const handleRenewBili = async () => {
    setBiliBusy(true);
    try {
      const res = await rootApi<{ ok: boolean; status: BilibiliStatus; message?: string }>(
        "bilibili/renew",
        { method: "POST" },
      );
      if (res.status) setBili(res.status);
      await refreshEnvCards();
      notice(res.message || (res.ok ? "B 站登录态有效" : "登录态刷新失败"));
    } finally {
      setBiliBusy(false);
    }
  };

  const handleLogoutBili = async () => {
    const ok = await confirm({
      title: "确认退出 B 站登录？",
      description: `将清除保存在本地 ${bili?.cookies?.path || ".cache/bilibili/cookies.json"} 的投稿凭据。`,
      confirmLabel: "退出登录",
      destructive: true,
    });
    if (!ok) return;
    setBiliBusy(true);
    try {
      const res = await rootApi<{ status: BilibiliStatus }>("bilibili/logout", {
        method: "POST",
      });
      setBili(res.status);
      await refreshEnvCards();
      notice("已退出本地 B 站登录态");
    } finally {
      setBiliBusy(false);
    }
  };

  // ---- YouTube OAuth (1-step auto-save then launch!) ----
  const hasEffectiveYtCreds = Boolean(
    draft.youtube_client_id.trim() &&
      !draft.clear_youtube_client_secret &&
      (draft.youtube_client_secret.trim() || rt.youtube_client_secret_configured),
  );

  const handleStartYoutubeOAuth = async () => {
    if (!hasEffectiveYtCreds) {
      notice("请先填写 Google Client ID 与 Client Secret");
      return;
    }
    setYtBusy(true);
    try {
      // Automatically persist unsaved YouTube OAuth fields before launching Google consent page
      if (dirtyKeys.length > 0) {
        const saved = await onSave();
        if (!saved) return;
      }
      const res = await newsApi<{ url: string }>("youtube/oauth/start", currentChannel, {
        method: "POST",
      });
      setYtAuthOpened(true);
      window.open(res.url, "_blank", "noopener,noreferrer");
      notice("已打开 Google OAuth 授权页，授权完成后回到此页自动检测或点击「刷新状态」");
    } catch (err) {
      notice(err instanceof Error ? err.message : "启动 Google OAuth 失败");
    } finally {
      setYtBusy(false);
    }
  };

  const handleRefreshYoutube = async () => {
    setYtBusy(true);
    try {
      let st = await rootApi<YouTubeStatus>("youtube/status");
      if (st.connected) {
        try {
          st = await rootApi<YouTubeStatus>("youtube/oauth/refresh", {
            method: "POST",
          });
        } catch (err) {
          setYtStatus({
            ...st,
            message: err instanceof Error ? err.message : "校验 YouTube 授权状态失败",
          });
          await refreshEnvCards();
          notice(err instanceof Error ? err.message : "校验 YouTube 授权状态失败");
          return;
        }
      }
      setYtStatus(st);
      if (st.connected) setYtAuthOpened(false);
      await refreshEnvCards();
      const chLabel = st.channel?.title || st.channel?.handle;
      notice(
        st.connected
          ? st.message || (chLabel ? `YouTube 已连接：${chLabel}` : "YouTube 账号已连接")
          : st.message || "尚未完成 YouTube 授权",
      );
    } finally {
      setYtBusy(false);
    }
  };

  const handleDisconnectYoutube = async () => {
    const ok = await confirm({
      title: "确认断开 YouTube 授权？",
      description: "将移除本地缓存的 Google OAuth 刷新令牌，需重新授权后才可上传。",
      confirmLabel: "断开授权",
      destructive: true,
    });
    if (!ok) return;
    setYtBusy(true);
    try {
      const st = await newsApi<YouTubeStatus>("youtube/oauth/disconnect", currentChannel, {
        method: "POST",
      });
      setYtStatus(st);
      await refreshEnvCards();
      notice("已断开 YouTube 账号连接");
    } finally {
      setYtBusy(false);
    }
  };

  const effectiveRedirectUri =
    draft.youtube_redirect_uri.trim() || rt.youtube_redirect_uri_effective;

  return (
    <div className="space-y-5">
      <SectionHeader
        icon={UserCheck}
        tone="pink"
        title="发布账号"
        description="统一管理 B 站扫码投稿凭据与 YouTube Studio OAuth 授权连接。"
      />

      <SectionSaveBar
        dirtyKeys={dirtyKeys}
        saving={saving}
        onReset={onReset}
        onSave={() => void onSave()}
        label="保存 OAuth 配置"
      />

      {/* Bilibili Account Card */}
      <SectionCard
        title="哔哩哔哩 (Bilibili) 投稿账号"
        description={`全局共享凭据：${bili?.cookies?.path || ".cache/bilibili/cookies.json"}${
          bili?.binary?.version ? ` · biliup ${bili.binary.version}` : ""
        }`}
        icon={UserCheck}
        tone="pink"
        badge={<StatusPill tone="working">双工坊共享</StatusPill>}
        headerActions={
          <StatusPill
            tone={
              bili?.ready
                ? "ready"
                : bili?.binary?.runnable === false
                  ? "error"
                  : "dirty"
            }
          >
            {bili
              ? bili.ready
                ? bili.cookies?.mid_masked
                  ? `已登录 ${bili.cookies.mid_masked}`
                  : "已就绪"
                : !bili.binary?.installed
                  ? "未安装 biliup"
                  : bili.binary?.runnable === false
                    ? "biliup 异常"
                    : "未登录"
              : "检测中…"}
          </StatusPill>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {(!bili?.binary?.installed || bili?.binary?.runnable === false) && (
              <Button
                size="sm"
                variant="primary"
                pill
                disabled={biliBusy}
                onClick={handleInstallBiliup}
              >
                <Download className="h-3.5 w-3.5" />
                {bili?.binary?.installed ? "重新安装 biliup" : "一键安装 biliup"}
              </Button>
            )}
            {bili?.binary?.installed && bili?.binary?.runnable !== false && (
              <Button size="sm" variant="bili" pill disabled={biliBusy} onClick={handleStartQr}>
                <QrCode className="h-3.5 w-3.5" />
                {bili?.ready ? "重新扫码登录" : "扫码登录 B 站"}
              </Button>
            )}
            {bili?.cookies?.exists && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  pill
                  disabled={biliBusy}
                  onClick={handleRenewBili}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  验证 / 续期
                </Button>
                <Button size="sm" variant="ghost" disabled={biliBusy} onClick={handleLogoutBili}>
                  <LogOut className="h-3.5 w-3.5" />
                  退出登录
                </Button>
              </>
            )}
          </div>

          {qrOpen && (
            <Subcard className="apple-fade flex flex-col items-center gap-3 p-5 text-center">
              {qrUrl && (
                <img
                  src={qrUrl}
                  alt="B 站登录二维码"
                  className="h-44 w-44 rounded-[12px] border border-[var(--edge)] bg-white p-2 shadow-sm"
                />
              )}
              <p className="text-[12.5px] font-medium text-[var(--ink)]">{qrMsg}</p>
              <Button size="sm" variant="secondary" pill onClick={handleCancelQr}>
                取消扫码
              </Button>
            </Subcard>
          )}
        </div>
      </SectionCard>

      {/* YouTube Account & OAuth Card */}
      <SectionCard
        title="YouTube Studio 上传账号 (Google OAuth)"
        description="用于英文资讯简报一键私密上传到 YouTube Studio；填写凭据后可直接一步发起授权。"
        icon={Youtube}
        tone="red"
        badge={<StatusPill tone="neutral">资讯简报</StatusPill>}
        headerActions={
          <StatusPill
            tone={
              ytStatus?.connected
                ? "ready"
                : ytStatus?.configured
                  ? "dirty"
                  : "neutral"
            }
          >
            {ytStatus
              ? ytStatus.connected
                ? ytStatus.channel?.title
                  ? `已连接 · ${ytStatus.channel.title}`
                  : "已授权连接"
                : ytStatus.configured
                  ? "待授权登录"
                  : "未配置 OAuth"
              : "检测中…"}
          </StatusPill>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label={
                <FieldLabelWithEnv label="Google Client ID" envKey="STUDIO_YOUTUBE_CLIENT_ID" />
              }
            >
              <input
                value={draft.youtube_client_id}
                onChange={(e) => update("youtube_client_id", e.target.value)}
                placeholder="123456.apps.googleusercontent.com"
                className="apple-input w-full font-mono text-[12px]"
              />
            </Field>

            <SecretField
              label="Google Client Secret"
              envKey="STUDIO_YOUTUBE_CLIENT_SECRET"
              value={draft.youtube_client_secret}
              configured={rt.youtube_client_secret_configured}
              cleared={draft.clear_youtube_client_secret}
              placeholder="GOCSPX-..."
              onChange={(v) => update("youtube_client_secret", v)}
              onToggleClear={(c) => update("clear_youtube_client_secret", c)}
            />

            <Field
              label={
                <span className="flex items-center justify-between gap-2">
                  <span>OAuth 回调地址</span>
                  {effectiveRedirectUri && (
                    <button
                      type="button"
                      onClick={async () => {
                        await copyToClipboard(effectiveRedirectUri);
                        notice("已复制 OAuth 回调地址");
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-text)] hover:underline"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  )}
                </span>
              }
            >
              <input
                type="url"
                value={draft.youtube_redirect_uri}
                onChange={(e) => update("youtube_redirect_uri", e.target.value)}
                placeholder={rt.youtube_redirect_uri_effective}
                className="apple-input w-full font-mono text-[12px]"
              />
            </Field>
          </div>

          {ytStatus?.connected && (
            <Subcard className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12px]">
              <div className="flex min-w-0 items-center gap-2.5">
                {ytStatus.channel?.thumbnail_url && (
                  <img
                    src={ytStatus.channel.thumbnail_url}
                    alt=""
                    className="h-7 w-7 shrink-0 rounded-full border border-[var(--edge)] object-cover"
                    referrerPolicy="no-referrer"
                  />
                )}
                <div className="min-w-0">
                  <div className="truncate font-semibold text-[var(--ink)]">
                    {ytStatus.channel?.title || "已连接 Google 账号"}
                    {ytStatus.channel?.handle && (
                      <span className="ml-1.5 font-mono text-[11px] font-normal text-[var(--muted)]">
                        {ytStatus.channel.handle}
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[11.5px] text-[var(--muted)]">
                    {ytStatus.message ||
                      (ytStatus.channel?.id
                        ? `频道 ID：${ytStatus.channel.id}`
                        : "未读取频道名称，可点「刷新状态」或重新授权以显示频道信息。")}
                  </div>
                </div>
              </div>
            </Subcard>
          )}

          {!ytStatus?.connected && ytStatus?.message && ytStatus.configured && (
            <div className="rounded-[10px] border border-[var(--amber)]/30 bg-[var(--amber-soft)] px-3 py-2 text-[12px] text-[var(--ink-2)]">
              {ytStatus.message}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--edge)] pt-3">
            <Button
              size="sm"
              variant="primary"
              pill
              disabled={ytBusy || saving || !hasEffectiveYtCreds}
              onClick={() => void handleStartYoutubeOAuth()}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {dirtyKeys.length > 0
                ? "保存并授权连接 YouTube"
                : ytStatus?.connected
                  ? "重新授权 Google 账号"
                  : "授权连接 YouTube"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              pill
              disabled={ytBusy}
              onClick={handleRefreshYoutube}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新状态
            </Button>
            {ytStatus?.connected && (
              <Button
                size="sm"
                variant="ghost"
                disabled={ytBusy}
                onClick={handleDisconnectYoutube}
              >
                <LogOut className="h-3.5 w-3.5" />
                断开授权
              </Button>
            )}
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
