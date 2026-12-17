import {
  AlertTriangle,
  CheckCircle2,
  Play,
  Settings,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type { BatchPreflightResult } from "../../lib/types";
import { Button, Modal, StatusPill, Subcard } from "../ui/Primitives";
import { BILI_MODE_LABELS } from "./batchHelpers";

export function BatchPreflightModal({
  open,
  title,
  preflight,
  launching,
  onClose,
  onLaunch,
  onGoSettings,
}: {
  open: boolean;
  title: string;
  preflight: BatchPreflightResult | null;
  launching: boolean;
  onClose: () => void;
  onLaunch?: () => void;
  onGoSettings: () => void;
}) {
  if (!open || !preflight) return null;

  return (
    <Modal open={open} onClose={onClose} title={title} maxWidth="max-w-[600px]">
      <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5">
        {/* Summary Banner */}
        <Subcard
          className={
            preflight.ok
              ? "border-[var(--green)]/30 bg-[var(--green-soft)] p-3.5"
              : "border-[var(--red)]/35 bg-[var(--red-soft)] p-3.5"
          }
        >
          <div className="flex items-start gap-2.5">
            {preflight.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--green)]" />
            ) : (
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--red)]" />
            )}
            <div className="min-w-0 flex-1 text-[13px] text-[var(--ink)]">
              <div className="font-semibold">
                {preflight.ok
                  ? `预检通过：共 ${preflight.enabled_count} 条串行任务已就绪`
                  : `预检发现 ${preflight.blockers.length} 项阻塞问题，暂无法启动`}
              </div>
              {preflight.public_publish_count > 0 && preflight.ok && (
                <div className="mt-0.5 text-[12px] text-[var(--ink-2)]">
                  其中 {preflight.public_publish_count} 条任务完成后将直接以「立即公开」模式发布到 B 站。
                </div>
              )}
            </div>
          </div>
        </Subcard>

        {/* Blockers */}
        {preflight.blockers.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[var(--red)]">
                阻塞项（需先处理）
              </span>
              <Button size="sm" variant="secondary" pill onClick={onGoSettings}>
                <Settings className="h-3.5 w-3.5" />
                <span>前往设置与环境</span>
              </Button>
            </div>
            {preflight.blockers.map((b, i) => (
              <div
                key={`${b.code}-${i}`}
                className="flex items-start gap-2 rounded-[10px] border border-[var(--red)]/25 bg-[var(--red-soft)] px-3 py-2 text-[12.5px] text-[var(--ink)]"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--red)]" />
                <span>{b.message}</span>
              </div>
            ))}
          </div>
        )}

        {/* Warnings */}
        {preflight.warnings.length > 0 && (
          <div className="space-y-2">
            <div className="text-[12px] font-semibold text-[var(--amber)]">
              执行提示
            </div>
            {preflight.warnings.map((w, i) => (
              <div
                key={`${w.code}-${i}`}
                className="flex items-start gap-2 rounded-[10px] border border-[var(--amber)]/25 bg-[var(--amber-soft)] px-3 py-2 text-[12.5px] text-[var(--ink)]"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--amber)]" />
                <span>{w.message}</span>
              </div>
            ))}
          </div>
        )}

        {/* Environment Checks */}
        {preflight.checks.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[12px] font-semibold text-[var(--muted)]">
              环境与平台就绪状态
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {preflight.checks.map((c, i) => (
                <div
                  key={`${c.label}-${i}`}
                  className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--edge)] bg-[var(--surface-sub)] px-3 py-2"
                >
                  <span className="text-[12.5px] font-semibold text-[var(--ink)]">
                    {c.label}
                  </span>
                  <StatusPill
                    tone={
                      c.status === "ok"
                        ? "ready"
                        : c.status === "warn"
                          ? "dirty"
                          : "error"
                    }
                  >
                    {c.detail}
                  </StatusPill>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Resolved Execution Plan Preview */}
        {preflight.resolved_items.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[12px] font-semibold text-[var(--muted)]">
              串行执行顺序预览
            </div>
            <div className="space-y-1.5">
              {preflight.resolved_items.map((it, idx) => (
                <div
                  key={it.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--edge)] bg-[var(--surface-sub)] px-3 py-2 text-[12.5px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--ink)]">
                      <span className="font-[var(--mono)] text-[11px] text-[var(--muted)]">
                        #{idx + 1}
                      </span>
                      <span className={it.enabled ? "" : "line-through opacity-50"}>
                        {it.label}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                      {it.resolved_day ? `日期 ${it.resolved_day} · ` : ""}
                      {it.steps.join(" → ")}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!it.enabled ? (
                      <StatusPill tone="neutral">已禁用</StatusPill>
                    ) : it.bilibili_mode ? (
                      <StatusPill
                        tone={it.bilibili_mode === "public" ? "working" : "neutral"}
                      >
                        B站 · {BILI_MODE_LABELS[it.bilibili_mode]}
                        {it.scheduled_time_text ? ` (${it.scheduled_time_text})` : ""}
                      </StatusPill>
                    ) : (
                      <StatusPill tone="neutral">仅本地产出</StatusPill>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-[var(--edge)] bg-[var(--surface-elevated)] px-5 py-3.5">
        <Button variant="secondary" pill onClick={onClose}>
          关闭
        </Button>
        {onLaunch && (
          <Button
            variant="primary"
            pill
            disabled={!preflight.ok || launching}
            onClick={onLaunch}
          >
            <Play className="h-3.5 w-3.5" />
            <span>{launching ? "启动中…" : "确认并立即串行执行"}</span>
          </Button>
        )}
      </div>
    </Modal>
  );
}
