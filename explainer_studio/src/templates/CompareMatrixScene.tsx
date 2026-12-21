import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { HighlighterSweep, NoteStamp } from "../components/HandDrawn";
import { NoteCard, StatusPill } from "../components/NotebookPrimitives";
import { NOTEBOOK_THEME } from "../theme";
import { useStudioLang } from "../language";
import type { TimelineScene } from "../types";

export interface CompareRowItem {
  cue?: string;
  dimension: string;
  left: string;
  right: string;
  winner?: "left" | "right" | "tie" | string;
}

interface CompareMatrixProps {
  badge?: string;
  leftLabel?: string;
  rightLabel?: string;
  rows?: CompareRowItem[];
  caveatTitle?: string;
  caveatPoints?: string[];
}

const DEFAULT_ROWS: CompareRowItem[] = [
  {
    cue: "row_1",
    dimension: "部署复杂度",
    left: "单命令本地启动",
    right: "多组件手工配置",
    winner: "left",
  },
  {
    cue: "row_2",
    dimension: "源码可定制性",
    left: "全流程透明可改",
    right: "受限于托管能力",
    winner: "left",
  },
  {
    cue: "row_3",
    dimension: "社区生态积淀",
    left: "高速迭代期",
    right: "长期插件最全",
    winner: "right",
  },
];

export const CompareMatrixScene: React.FC<{ scene: TimelineScene }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const isEn = useStudioLang() === "en";
  const p = (scene.props || {}) as CompareMatrixProps;

  const badge = p.badge || (isEn ? "COMPARE" : "COMPARE · 选型对比");
  const leftLabel = p.leftLabel || (isEn ? "This Approach" : "本项目方案");
  const rightLabel = p.rightLabel || (isEn ? "Baseline" : "传统方案");
  const rows = Array.isArray(p.rows) && p.rows.length > 0 ? p.rows.slice(0, 4) : DEFAULT_ROWS;
  const caveatTitle = p.caveatTitle || (isEn ? "Trade-offs & Limits" : "真实局限与注意事项");
  const caveatPoints =
    Array.isArray(p.caveatPoints) && p.caveatPoints.length > 0
      ? p.caveatPoints.slice(0, 3)
      : [
          isEn
            ? "Pin versions and run regression checks before production rollout."
            : "版本迭代较快，接入生产前建议固定版本号并跑完回归检查",
        ];

  const cueVals = Object.values(scene.cues || {}).sort((a, b) => a - b);
  const rowTriggers = rows.map((row, idx) => {
    if (row.cue && typeof scene.cues[row.cue] === "number") return scene.cues[row.cue];
    if (typeof cueVals[idx] === "number") return cueVals[idx];
    return 10 + idx * 24;
  });
  const caveatF =
    scene.cues.caveat_show ??
    cueVals[cueVals.length - 1] ??
    Math.max(...rowTriggers, 24) + 24;

  const headSpr = spring({ frame, fps, config: NOTEBOOK_THEME.springs.gentle });
  const caveatSpr = spring({
    frame: Math.max(0, frame - caveatF),
    fps,
    config: NOTEBOOK_THEME.springs.snappy,
  });

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        gap: 20,
        padding: "14px 8px",
        boxSizing: "border-box",
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 18,
          opacity: headSpr,
          transform: `translateY(${interpolate(headSpr, [0, 1], [10, 0])}px)`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <StatusPill tone="blue">{badge}</StatusPill>
          <h2
            style={{
              margin: 0,
              fontFamily: NOTEBOOK_THEME.fonts.serif,
              fontSize: 34,
              fontWeight: 700,
              color: NOTEBOOK_THEME.colors.ink,
            }}
          >
            {scene.title || (isEn ? "Side-by-Side Comparison" : "横向对比与真实工程边界")}
          </h2>
        </div>
        <NoteStamp text="HONEST REVIEW" startFrame={caveatF} rotateDeg={-2.5} />
      </div>

      {/* Comparison Matrix Card */}
      <NoteCard
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          gap: 14,
          padding: "22px 28px",
        }}
      >
        {/* Table Column Titles */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "260px 1fr 1fr",
            gap: 18,
            padding: "0 16px 10px",
            borderBottom: `1.5px solid ${NOTEBOOK_THEME.colors.border}`,
          }}
        >
          <span
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.mono,
              fontSize: 16,
              fontWeight: 700,
              color: NOTEBOOK_THEME.colors.muted,
            }}
          >
            COMPARISON DIMENSION
          </span>
          <span
            style={{
              fontSize: 22,
              fontWeight: 800,
              color: NOTEBOOK_THEME.colors.blue,
            }}
          >
            ✓ {leftLabel}
          </span>
          <span
            style={{
              fontSize: 22,
              fontWeight: 700,
              color: NOTEBOOK_THEME.colors.inkSoft,
            }}
          >
            {rightLabel}
          </span>
        </div>

        {/* Rows */}
        {rows.map((row, idx) => {
          const trig = rowTriggers[idx];
          const active = frame >= trig;
          const spr = spring({
            frame: Math.max(0, frame - trig),
            fps,
            config: NOTEBOOK_THEME.springs.snappy,
          });
          const leftWins = row.winner === "left";
          const rightWins = row.winner === "right";
          return (
            <div
              key={`${row.dimension}-${idx}`}
              style={{
                display: "grid",
                gridTemplateColumns: "260px 1fr 1fr",
                gap: 18,
                alignItems: "center",
                padding: "14px 16px",
                borderRadius: 14,
                background: NOTEBOOK_THEME.colors.paper,
                border: `1.5px solid ${
                  active ? NOTEBOOK_THEME.colors.borderStrong : NOTEBOOK_THEME.colors.border
                }`,
                opacity: active ? spr : 0.25,
                transform: `translateY(${interpolate(spr, [0, 1], [12, 0])}px)`,
              }}
            >
              <div
                style={{
                  fontSize: 21,
                  fontWeight: 700,
                  color: NOTEBOOK_THEME.colors.ink,
                }}
              >
                {row.dimension}
              </div>

              <div
                style={{
                  padding: "10px 16px",
                  borderRadius: 10,
                  background: leftWins ? NOTEBOOK_THEME.colors.greenSoft : NOTEBOOK_THEME.colors.card,
                  border: `1.5px solid ${
                    leftWins ? NOTEBOOK_THEME.colors.greenBorder : NOTEBOOK_THEME.colors.border
                  }`,
                  fontSize: 21,
                  fontWeight: leftWins ? 700 : 500,
                  color: leftWins ? NOTEBOOK_THEME.colors.green : NOTEBOOK_THEME.colors.ink,
                }}
              >
                {leftWins ? "✓ " : ""}
                {row.left}
              </div>

              <div
                style={{
                  padding: "10px 16px",
                  borderRadius: 10,
                  background: rightWins ? NOTEBOOK_THEME.colors.blueSoft : NOTEBOOK_THEME.colors.card,
                  border: `1.5px solid ${
                    rightWins ? NOTEBOOK_THEME.colors.blueBorder : NOTEBOOK_THEME.colors.border
                  }`,
                  fontSize: 21,
                  fontWeight: rightWins ? 700 : 500,
                  color: rightWins ? NOTEBOOK_THEME.colors.blue : NOTEBOOK_THEME.colors.inkSoft,
                }}
              >
                {rightWins ? "✓ " : ""}
                {row.right}
              </div>
            </div>
          );
        })}
      </NoteCard>

      {/* Bottom Caveats Box (auto-reserves right clearance when bottom-right chibi mascot is enabled) */}
      <NoteCard
        warm
        tone="amber"
        style={{
          padding: "18px 26px",
          marginRight:
            scene.mascot?.enabled &&
            (!scene.mascot.position ||
              scene.mascot.position === "bottom_right" ||
              scene.mascot.position === "bottom-right")
              ? 210
              : 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 24,
          opacity: frame >= caveatF ? caveatSpr : 0.3,
          transform: `translateY(${interpolate(caveatSpr, [0, 1], [12, 0])}px)`,
        }}
      >
        <div style={{ flexShrink: 0 }}>
          <StatusPill tone="amber" style={{ marginBottom: 6 }}>
            {isEn ? "REAL TALK" : "工程实话"}
          </StatusPill>
          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.serif,
              fontSize: 24,
              fontWeight: 700,
              color: NOTEBOOK_THEME.colors.ink,
            }}
          >
            <HighlighterSweep startFrame={caveatF} durationFrames={14}>
              {caveatTitle}
            </HighlighterSweep>
          </div>
        </div>

        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {caveatPoints.map((pt, idx) => (
            <div
              key={`cav-${idx}`}
              style={{
                fontSize: 20,
                fontWeight: 600,
                color: NOTEBOOK_THEME.colors.inkSoft,
                lineHeight: 1.4,
              }}
            >
              ! {pt}
            </div>
          ))}
        </div>
      </NoteCard>
    </div>
  );
};
