import React, { useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, Eye, EyeOff, RotateCcw, Save } from "lucide-react";
import { cn } from "../../lib/format";
import { Button, Card, StatusPill } from "../ui/Primitives";
import { FIELD_LABELS, RESTART_REQUIRED_KEYS, type RuntimeKey } from "./types";

export type BadgeTone =
  | "blue"
  | "indigo"
  | "purple"
  | "teal"
  | "orange"
  | "pink"
  | "sky"
  | "emerald"
  | "slate"
  | "red";

const BADGE_STYLES: Record<BadgeTone, string> = {
  blue: "bg-gradient-to-br from-[#007aff]/16 to-[#007aff]/8 text-[#007aff] dark:text-[#409cff] ring-[#007aff]/15",
  indigo:
    "bg-gradient-to-br from-[#5856d6]/16 to-[#5856d6]/8 text-[#5856d6] dark:text-[#8f8dff] ring-[#5856d6]/15",
  purple:
    "bg-gradient-to-br from-[#af52de]/16 to-[#af52de]/8 text-[#9b3ec9] dark:text-[#c77dff] ring-[#af52de]/15",
  teal: "bg-gradient-to-br from-[#0f766e]/16 to-[#0f766e]/8 text-[#0f766e] dark:text-[#2dd4bf] ring-[#0f766e]/15",
  orange:
    "bg-gradient-to-br from-[#ff9500]/18 to-[#ff9500]/8 text-[#c25900] dark:text-[#ffaa33] ring-[#ff9500]/18",
  pink: "bg-gradient-to-br from-[#e54d7b]/16 to-[#e54d7b]/8 text-[#d43c6b] dark:text-[#fb7299] ring-[#e54d7b]/16",
  sky: "bg-gradient-to-br from-[#0ea5e9]/16 to-[#0ea5e9]/8 text-[#0284c7] dark:text-[#38bdf8] ring-[#0ea5e9]/16",
  emerald:
    "bg-gradient-to-br from-[#34c759]/18 to-[#34c759]/8 text-[#248a3d] dark:text-[#30d158] ring-[#34c759]/18",
  slate:
    "bg-gradient-to-br from-[#8e8e93]/18 to-[#8e8e93]/8 text-[#52525b] dark:text-[#a1a1aa] ring-[#8e8e93]/18",
  red: "bg-gradient-to-br from-[#ff3b30]/16 to-[#ff3b30]/8 text-[#d70015] dark:text-[#ff6961] ring-[#ff3b30]/16",
};

export function IconBadge({
  icon: Icon,
  tone = "blue",
  size = "md",
  className,
}: {
  icon: React.ComponentType<{ className?: string }>;
  tone?: BadgeTone;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const sizeCls = {
    sm: "h-6 w-6 rounded-[7px]",
    md: "h-8 w-8 rounded-[9px]",
    lg: "h-10 w-10 rounded-[12px]",
  }[size];
  const iconCls = {
    sm: "h-3.5 w-3.5",
    md: "h-4 w-4",
    lg: "h-5 w-5",
  }[size];

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center ring-1 ring-inset",
        BADGE_STYLES[tone],
        sizeCls,
        className,
      )}
    >
      <Icon className={iconCls} />
    </span>
  );
}

export function SectionHeader({
  icon,
  tone = "blue",
  title,
  description,
  badge,
  actions,
}: {
  icon: React.ComponentType<{ className?: string }>;
  tone?: BadgeTone;
  title: string;
  description: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 pb-1">
      <div className="flex min-w-0 items-start gap-3">
        <IconBadge icon={icon} tone={tone} size="lg" className="mt-0.5" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[19px] font-bold tracking-[-0.022em] text-[var(--ink)]">
              {title}
            </h2>
            {badge}
          </div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--muted)]">
            {description}
          </p>
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SectionCard({
  title,
  description,
  icon: Icon,
  tone,
  badge,
  headerActions,
  footer,
  className,
  bodyClassName,
  children,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  tone?: BadgeTone;
  badge?: React.ReactNode;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <Card className={cn("overflow-hidden", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--edge)] bg-[var(--surface-elevated)]/70 px-5 py-4">
        <div className="flex min-w-0 items-start gap-2.5">
          {Icon &&
            (tone ? (
              <IconBadge icon={Icon} tone={tone} size="sm" className="mt-0.5" />
            ) : (
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text)]" />
            ))}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[14.5px] font-bold tracking-[-0.015em] text-[var(--ink)]">
                {title}
              </h3>
              {badge}
            </div>
            {description && (
              <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--muted)]">
                {description}
              </p>
            )}
          </div>
        </div>
        {headerActions && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">{headerActions}</div>
        )}
      </div>

      <div className={cn("p-5", bodyClassName)}>{children}</div>

      {footer && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--edge)] bg-[var(--surface-elevated)]/55 px-5 py-3">
          {footer}
        </div>
      )}
    </Card>
  );
}

export function SecretField({
  label,
  envKey,
  value,
  configured,
  cleared,
  placeholder,
  configuredPlaceholder = "已配置（留空保持不变）",
  clearedPlaceholder = "保存后将清除已存储密钥",
  hint,
  onChange,
  onToggleClear,
  className,
}: {
  label: string;
  envKey?: string;
  value: string;
  configured: boolean;
  cleared: boolean;
  placeholder: string;
  configuredPlaceholder?: string;
  clearedPlaceholder?: string;
  hint?: React.ReactNode;
  onChange: (next: string) => void;
  onToggleClear: (clear: boolean) => void;
  className?: string;
}) {
  const [revealed, setRevealed] = useState(false);

  const effectivePlaceholder = cleared
    ? clearedPlaceholder
    : configured
      ? configuredPlaceholder
      : placeholder;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <label className="truncate text-[12px] font-semibold text-[var(--ink-2)]">
            {label}
          </label>
          {cleared ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--red-soft)] px-1.5 py-[1px] text-[10.5px] font-semibold text-[var(--red)]">
              待清除
            </span>
          ) : configured ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--green-soft)] px-1.5 py-[1px] text-[10.5px] font-semibold text-[var(--green)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--green-dot)]" />
              已配置
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {configured && !cleared && (
            <button
              type="button"
              onClick={() => {
                onChange("");
                onToggleClear(true);
              }}
              className="text-[11px] font-semibold text-[var(--red)] hover:underline"
            >
              清除密钥
            </button>
          )}
          {cleared && (
            <button
              type="button"
              onClick={() => onToggleClear(false)}
              className="text-[11px] font-semibold text-[var(--accent-text)] hover:underline"
            >
              撤销清除
            </button>
          )}
        </div>
      </div>

      <div className="relative">
        <input
          type={revealed ? "text" : "password"}
          value={value}
          disabled={cleared}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          placeholder={effectivePlaceholder}
          className={cn(
            "apple-input w-full pr-9 font-mono text-[12.5px]",
            cleared && "opacity-60 line-through",
          )}
        />
        {!cleared && value.length > 0 && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setRevealed((v) => !v)}
            aria-label={revealed ? "隐藏密钥" : "显示密钥"}
            className="absolute top-1/2 right-2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
          >
            {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>

      {(hint || envKey) && (
        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] leading-snug text-[var(--muted)]">
          {hint ? <span>{hint}</span> : <span />}
          {envKey && (
            <code className="rounded bg-[var(--surface-sub)] px-1.5 py-[1px] font-mono text-[10px] text-[var(--tertiary)]">
              {envKey}
            </code>
          )}
        </div>
      )}
    </div>
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step,
  fallback,
  placeholder,
  className,
  disabled,
}: {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  step?: number;
  fallback: number;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState<string>(String(value));

  useEffect(() => {
    setText(String(value));
  }, [value]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed === "-") {
      setText(String(fallback));
      onChange(fallback);
      return;
    }
    let num = Number(trimmed);
    if (!Number.isFinite(num)) {
      setText(String(fallback));
      onChange(fallback);
      return;
    }
    if (min !== undefined) num = Math.max(min, num);
    if (max !== undefined) num = Math.min(max, num);
    setText(String(num));
    onChange(num);
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        if (raw.trim() === "" || raw.trim() === "-") return;
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          onChange(parsed);
        }
      }}
      onBlur={(e) => commit(e.target.value)}
      className={cn("apple-input w-full font-mono tabular-nums", className)}
    />
  );
}

export function Disclosure({
  title,
  subtitle,
  badge,
  defaultOpen = false,
  className,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  badge?: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-[14px] border border-[var(--edge)] bg-[var(--surface-sub)]/45 transition",
        open && "border-[var(--edge-strong)] bg-[var(--surface-sub)]/65",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-[var(--surface-hover)]"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold text-[var(--ink)]">{title}</span>
            {badge}
          </div>
          {subtitle && (
            <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">{subtitle}</p>
          )}
        </div>
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 text-[var(--muted)] transition-transform duration-200",
            open && "rotate-180 text-[var(--ink)]",
          )}
        />
      </button>

      {open && (
        <div className="border-t border-[var(--edge)] bg-[var(--surface)]/75 p-4">
          {children}
        </div>
      )}
    </div>
  );
}

export function SectionSaveBar({
  dirtyKeys,
  saving,
  onReset,
  onSave,
  label = "保存本页设置",
}: {
  dirtyKeys: RuntimeKey[];
  saving: boolean;
  onReset: () => void;
  onSave: () => void;
  label?: string;
}) {
  if (!dirtyKeys.length) return null;

  const needsRestart = dirtyKeys.some((k) => RESTART_REQUIRED_KEYS.has(k));
  const summaryNames = dirtyKeys
    .slice(0, 3)
    .map((k) => FIELD_LABELS[k] || k)
    .join("、");
  const extraCount = dirtyKeys.length > 3 ? ` 等 ${dirtyKeys.length} 项` : "";

  return (
    <div className="apple-fade flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--accent)]/30 bg-[var(--accent-soft)]/75 px-4 py-3 shadow-[0_2px_12px_rgba(0,122,255,0.08)]">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
        <span className="text-[12.5px] font-semibold text-[var(--ink)]">
          已修改：{summaryNames}
          {extraCount}
        </span>
        {needsRestart && (
          <StatusPill tone="dirty">
            <AlertTriangle className="h-3 w-3" />
            保存后需重启生效
          </StatusPill>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button size="sm" variant="ghost" pill disabled={saving} onClick={onReset}>
          <RotateCcw className="h-3.5 w-3.5" />
          还原
        </Button>
        <Button size="sm" variant="primary" pill disabled={saving} onClick={onSave}>
          <Save className="h-3.5 w-3.5" />
          {saving ? "保存中…" : label}
        </Button>
      </div>
    </div>
  );
}

export function FieldLabelWithEnv({
  label,
  envKey,
  restartRequired,
}: {
  label: string;
  envKey?: string;
  restartRequired?: boolean;
}) {
  return (
    <span className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 text-[var(--ink-2)]">
        <span>{label}</span>
        {restartRequired && (
          <span className="rounded bg-[var(--amber-soft)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--amber)]">
            需重启
          </span>
        )}
      </span>
      {envKey && (
        <code className="rounded bg-[var(--surface-sub)] px-1.5 py-[1px] font-mono text-[10px] font-normal text-[var(--tertiary)]">
          {envKey}
        </code>
      )}
    </span>
  );
}
