import React, { useEffect, useRef, useState } from "react";
import { MoreHorizontal, PanelRightClose, PanelRightOpen } from "lucide-react";
import { cn } from "../../lib/format";
import { Button } from "../ui/Primitives";

export interface StudioMoreMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
}

export function StudioWorkHeader({
  mobileSelectors,
  badge,
  title,
  meta,
  actions,
  moreItems = [],
  stageVisible,
  onToggleStage,
}: {
  mobileSelectors?: React.ReactNode;
  badge: string;
  title: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  moreItems?: StudioMoreMenuItem[];
  stageVisible?: boolean;
  onToggleStage?: () => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [moreOpen]);

  return (
    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
        {mobileSelectors}

        <div className="hidden min-w-0 max-w-full items-center gap-2 lg:flex">
          <span className="shrink-0 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--accent-text)] tabular-nums">
            {badge}
          </span>
          <h2 className="min-w-0 truncate text-[17px] font-bold tracking-[-0.018em] text-[var(--ink)]">
            {title}
          </h2>
        </div>

        {meta}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {actions}

        {onToggleStage && (
          <Button
            size="sm"
            variant="secondary"
            onClick={onToggleStage}
            title={stageVisible ? "收起右侧预览舞台（全宽专注编辑）" : "展开右侧预览舞台"}
            aria-label={stageVisible ? "收起右侧预览舞台" : "展开右侧预览舞台"}
            className="hidden lg:inline-flex"
          >
            {stageVisible ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
          </Button>
        )}

        {moreItems.length > 0 && (
          <div className="relative" ref={moreRef}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              aria-label="更多操作"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>

            {moreOpen && (
              <div className="apple-card apple-fade absolute right-0 z-30 mt-1.5 w-56 overflow-hidden py-1 shadow-lg">
                {moreItems.map((item) => (
                  <React.Fragment key={item.id}>
                    {item.dividerBefore && (
                      <div className="my-1 border-t border-[var(--edge)]" />
                    )}
                    <button
                      type="button"
                      disabled={item.disabled}
                      onClick={() => {
                        setMoreOpen(false);
                        item.onClick();
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 px-3.5 py-2 text-left text-[12.5px] font-medium transition disabled:opacity-45",
                        item.danger
                          ? "text-[var(--red)] hover:bg-[var(--red-soft)]"
                          : "text-[var(--ink)] hover:bg-[var(--surface-hover)]",
                      )}
                    >
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </button>
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
