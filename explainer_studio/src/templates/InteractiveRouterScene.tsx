import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { ImpactStamp } from "../components/MotionPrimitives";
import { NOTEBOOK_THEME } from "../theme";
import type { TimelineScene } from "../types";

interface InteractiveRouterProps {
  badge?: string;
  title?: string;
  tokenLabel?: string;
  inputEyebrow?: string;
  routerEyebrow?: string;
  routerTitle?: string;
  routerFormula?: string;
  experts?: string[];
  itemSuffix?: string;
  scores?: number[];
  activeIndices?: number[];
  phaseLabels?: string[];
  outputEyebrow?: string;
  outputTitle?: string;
  outputFormula?: string;
  warnText?: string;
}

const DEFAULT_EXPERTS = ["代码", "数学", "逻辑", "多语", "推理", "常识", "结构", "创意"];
const DEFAULT_SCORES = [0.06, 0.54, 0.04, 0.02, 0.31, 0.01, 0.01, 0.01];

export const InteractiveRouterScene: React.FC<{ scene: TimelineScene }> = ({
  scene,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = (scene.props || {}) as InteractiveRouterProps;

  const experts =
    Array.isArray(p.experts) && p.experts.length > 0 ? p.experts.slice(0, 8) : DEFAULT_EXPERTS;
  const scores =
    Array.isArray(p.scores) && p.scores.length === experts.length
      ? p.scores
      : DEFAULT_SCORES.slice(0, experts.length);
  const activeSet = new Set(
    Array.isArray(p.activeIndices) && p.activeIndices.length > 0 ? p.activeIndices : [1, 4]
  );
  const phaseLabels =
    Array.isArray(p.phaseLabels) && p.phaseLabels.length >= 3
      ? p.phaseLabels.slice(0, 3)
      : ["01 打分", "02 Top-K 锁定", "03 加权合并"];
  const itemSuffix = p.itemSuffix !== undefined ? p.itemSuffix : "专家";
  const warnText = p.warnText !== undefined ? p.warnText : "⚠ 热点专家易过载";

  const step1F = scene.cues.step_1 ?? 24;
  const step2F = scene.cues.step_2 ?? Math.round(scene.duration_frames * 0.32);
  const step3F = scene.cues.step_3 ?? Math.round(scene.duration_frames * 0.62);
  const warnF = scene.cues.warn_collapse ?? Math.round(scene.duration_frames * 0.85);

  const headSpr = spring({ frame, fps, config: NOTEBOOK_THEME.springs.gentle });
  const scoreSpr = spring({
    frame: Math.max(0, frame - step1F),
    fps,
    config: { damping: 16, stiffness: 120 },
  });
  const topKSpr = spring({
    frame: Math.max(0, frame - step2F),
    fps,
    config: { damping: 14, stiffness: 170 },
  });
  const mergeSpr = spring({
    frame: Math.max(0, frame - step3F),
    fps,
    config: { damping: 14, stiffness: 150 },
  });

  // Animated traveling token orb position from left input -> Router box
  const orbCycle = (frame % 70) / 70;
  const orbX = interpolate(orbCycle, [0, 0.55, 1], [115, 435, 435], {
    extrapolateRight: "clamp",
  });
  const orbOp = interpolate(orbCycle, [0, 0.12, 0.5, 0.62], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Coordinates for clean 1920x1080 flow:
  // Token Input (x=150) -> Router Machine (x=470..710, cy=520) -> 8 Experts (x=960..1360) -> Merge Output (x=1660, cy=520)
  const routerRightX = 695;
  const routerCy = 520;
  const expertLeftX = 940;
  const expertRightX = 1350;
  const expertStartY = 200;
  const expertGapY = 86;
  const mergeLeftX = 1560;
  const mergeCy = 520;

  return (
    <AbsoluteFill style={{ padding: "84px 68px 136px", boxSizing: "border-box" }}>
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 16,
          opacity: headSpr,
        }}
      >
        <div>
          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.mono,
              fontSize: 15,
              fontWeight: 700,
              color: "#F0B95A",
              letterSpacing: "0.14em",
              marginBottom: 6,
            }}
          >
            {p.badge || "MECHANISM · GATING ROUTER"}
          </div>
          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.serif,
              fontSize: 44,
              fontWeight: 800,
              color: "#F6F1E6",
            }}
          >
            {p.title || "门控路由器：每次只激活 Top-2 专家"}
          </div>
        </div>

        {/* 3 Live Phase Indicator Pills */}
        <div style={{ display: "flex", gap: 12 }}>
          {[
            { label: phaseLabels[0], on: frame >= step1F },
            { label: phaseLabels[1], on: frame >= step2F },
            { label: phaseLabels[2], on: frame >= step3F },
          ].map((pill, i) => (
            <div
              key={i}
              style={{
                padding: "8px 16px",
                borderRadius: 999,
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 16,
                fontWeight: 700,
                background: pill.on ? "rgba(240, 185, 90, 0.20)" : "rgba(255,255,255,0.05)",
                border: `1.5px solid ${pill.on ? "#F0B95A" : "rgba(255,255,255,0.14)"}`,
                color: pill.on ? "#FFE296" : "rgba(255,255,255,0.45)",
              }}
            >
              {pill.label}
            </div>
          ))}
        </div>
      </div>

      {/* Main SVG + Overlay Flow Diagram */}
      <svg
        width="1920"
        height="1080"
        viewBox="0 0 1920 1080"
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        <defs>
          <filter id="router-glow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="6" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Input Fiber Line: Token -> Router */}
        <line
          x1={140}
          y1={routerCy}
          x2={455}
          y2={routerCy}
          stroke="rgba(125, 185, 255, 0.35)"
          strokeWidth="4"
          strokeDasharray="10 8"
        />
        {/* Animated Glowing Token Orb */}
        <g opacity={orbOp} filter="url(#router-glow)">
          <circle cx={orbX} cy={routerCy} r={18} fill="#76B4FF" />
          <circle cx={orbX} cy={routerCy} r={8} fill="#FFFFFF" />
        </g>

        {/* Routing Bezier Curves: Router -> 8 Experts */}
        {experts.map((_, idx) => {
          const ey = expertStartY + idx * expertGapY + 32;
          const isAct = activeSet.has(idx);
          const dimmed = topKSpr > 0.2 && !isAct;
          const stroke = isAct && topKSpr > 0.15 ? "#F4C152" : "#7B8C9C";
          const sw = isAct && topKSpr > 0.15 ? 4.5 : 2;
          const op = dimmed ? interpolate(topKSpr, [0.2, 1], [0.55, 0.12]) : 0.25 + scoreSpr * 0.7;
          const d = `M ${routerRightX} ${routerCy} C ${routerRightX + 120} ${routerCy}, ${expertLeftX - 120} ${ey}, ${expertLeftX} ${ey}`;
          return (
            <g key={`in-${idx}`}>
              <path
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={sw}
                opacity={op}
                filter={isAct && topKSpr > 0.4 ? "url(#router-glow)" : undefined}
              />
              {/* Traveling golden pulse packet along active curves */}
              {isAct && topKSpr > 0.3 ? (
                <circle
                  cx={routerRightX + ((frame * 9 + idx * 45) % (expertLeftX - routerRightX))}
                  cy={
                    routerCy +
                    (ey - routerCy) *
                      Math.pow(
                        ((frame * 9 + idx * 45) % (expertLeftX - routerRightX)) /
                          (expertLeftX - routerRightX),
                        1.1
                      )
                  }
                  r={7}
                  fill="#FFF2B8"
                  filter="url(#router-glow)"
                />
              ) : null}
            </g>
          );
        })}

        {/* Active Output Curves: Top-K Experts -> Weighted Merge Output */}
        {experts.map((_, idx) => {
          if (!activeSet.has(idx)) return null;
          const ey = expertStartY + idx * expertGapY + 32;
          const d = `M ${expertRightX} ${ey} C ${expertRightX + 100} ${ey}, ${mergeLeftX - 100} ${mergeCy}, ${mergeLeftX} ${mergeCy}`;
          return (
            <path
              key={`out-${idx}`}
              d={d}
              fill="none"
              stroke="#67E2AE"
              strokeWidth="4.5"
              strokeDasharray="460"
              strokeDashoffset={460 * (1 - mergeSpr)}
              opacity={0.92}
              filter="url(#router-glow)"
            />
          );
        })}
      </svg>

      {/* Left: Input Token Pill */}
      <div
        style={{
          position: "absolute",
          left: 68,
          top: routerCy - 52,
          width: 175,
          padding: "16px 18px",
          borderRadius: 16,
          background: "rgba(118, 180, 255, 0.14)",
          border: "2px solid rgba(118, 180, 255, 0.55)",
          textAlign: "center",
        }}
      >
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 13,
            color: "#9CC9FF",
            marginBottom: 4,
          }}
        >
          {p.inputEyebrow || "INPUT TOKEN"}
        </div>
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 28,
            fontWeight: 800,
            color: "#FFFFFF",
          }}
        >
          {p.tokenLabel || "向量 x"}
        </div>
      </div>

      {/* Center-Left: Gating Router Machine Box */}
      <div
        style={{
          position: "absolute",
          left: 445,
          top: routerCy - 110,
          width: 250,
          height: 220,
          borderRadius: 24,
          background: "linear-gradient(160deg, #27333E 0%, #1A232B 100%)",
          border: `3px solid ${frame >= step1F ? "#F0B95A" : "rgba(255,255,255,0.24)"}`,
          boxShadow:
            frame >= step1F
              ? "0 0 42px rgba(240, 185, 90, 0.28), 0 18px 40px rgba(0,0,0,0.45)"
              : "0 18px 40px rgba(0,0,0,0.4)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          transform: `scale(${(1 + Math.sin(frame * 0.14) * 0.018).toFixed(3)})`,
        }}
      >
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 14,
            fontWeight: 700,
            color: "#F0B95A",
            letterSpacing: "0.1em",
          }}
        >
          {p.routerEyebrow || "GATING ROUTER"}
        </div>
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.serif,
            fontSize: 34,
            fontWeight: 800,
            color: "#FAF6EE",
          }}
        >
          {p.routerTitle || "门控路由器"}
        </div>
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 17,
            color: "#9DC6FF",
            padding: "5px 12px",
            borderRadius: 8,
            background: "rgba(0,0,0,0.32)",
          }}
        >
          {p.routerFormula || "softmax(W · x)"}
        </div>
      </div>

      {/* Middle-Right: 8 Expert Score Cards */}
      {experts.map((name, idx) => {
        const y = expertStartY + idx * expertGapY;
        const isAct = activeSet.has(idx);
        const sc = scores[idx] ?? 0.05;
        const dimmed = topKSpr > 0.25 && !isAct;
        const barW = Math.min(100, Math.round(sc * 155 * scoreSpr));
        const isWarn = idx === 1 && frame >= warnF;

        return (
          <div
            key={idx}
            style={{
              position: "absolute",
              left: expertLeftX,
              top: y,
              width: expertRightX - expertLeftX,
              height: 64,
              borderRadius: 14,
              padding: "0 18px",
              boxSizing: "border-box",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 14,
              background: isWarn
                ? "rgba(220, 68, 52, 0.24)"
                : isAct && topKSpr > 0.2
                  ? "rgba(240, 185, 90, 0.18)"
                  : "rgba(255, 255, 255, 0.05)",
              border: `2px solid ${
                isWarn
                  ? "#FF6854"
                  : isAct && topKSpr > 0.2
                    ? "#F4C152"
                    : "rgba(255, 255, 255, 0.14)"
              }`,
              boxShadow:
                isAct && topKSpr > 0.3
                  ? "0 0 24px rgba(244, 193, 82, 0.25)"
                  : "none",
              opacity: dimmed ? interpolate(topKSpr, [0.25, 1], [0.9, 0.28]) : 1,
              transform: `scale(${isAct && topKSpr > 0.2 ? 1.04 : 1})`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 112 }}>
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 14,
                  fontWeight: 800,
                  color: isAct ? "#FFE08A" : "#8FA0B0",
                }}
              >
                E{idx + 1}
              </span>
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.sans,
                  fontSize: 21,
                  fontWeight: 700,
                  color: "#F5F1E6",
                }}
              >
                {name}
                {itemSuffix}
              </span>
            </div>

            {/* Score Meter */}
            <div
              style={{
                flex: 1,
                height: 10,
                borderRadius: 99,
                background: "rgba(255,255,255,0.10)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${barW}%`,
                  height: "100%",
                  borderRadius: 99,
                  background: isAct ? "#F4C152" : "#6F8294",
                }}
              />
            </div>

            <div
              style={{
                minWidth: 74,
                textAlign: "right",
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 18,
                fontWeight: 800,
                color: isAct ? "#FFE08A" : "#8FA0B0",
              }}
            >
              {dimmed ? "SKIP" : `${Math.round(sc * 100 * scoreSpr)}%`}
            </div>
          </div>
        );
      })}

      {/* Far Right: Weighted Merge Output Collector */}
      <div
        style={{
          position: "absolute",
          left: mergeLeftX,
          top: mergeCy - 115,
          width: 288,
          padding: "24px 24px",
          borderRadius: 22,
          background: "linear-gradient(160deg, rgba(42, 123, 98, 0.28) 0%, rgba(20, 34, 32, 0.92) 100%)",
          border: `2.5px solid ${mergeSpr > 0.3 ? "#67E2AE" : "rgba(255,255,255,0.16)"}`,
          boxShadow: mergeSpr > 0.3 ? "0 0 36px rgba(103, 226, 174, 0.25)" : "none",
          opacity: 0.22 + mergeSpr * 0.78,
          transform: `scale(${interpolate(mergeSpr, [0, 1], [0.92, 1]).toFixed(3)})`,
        }}
      >
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 13,
            fontWeight: 700,
            color: "#67E2AE",
            letterSpacing: "0.1em",
            marginBottom: 8,
          }}
        >
          {p.outputEyebrow || "WEIGHTED MERGE"}
        </div>
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.serif,
            fontSize: 30,
            fontWeight: 800,
            color: "#FAF6EE",
            marginBottom: 12,
          }}
        >
          {p.outputTitle || "加权合并输出"}
        </div>
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 18,
            fontWeight: 700,
            color: "#FFE39A",
            padding: "10px 14px",
            borderRadius: 10,
            background: "rgba(0,0,0,0.34)",
          }}
        >
          {p.outputFormula || "y = 0.54·E₂ + 0.31·E₅"}
        </div>
      </div>

      {/* Warning Stamp hinting at Load Imbalance */}
      {warnText && frame >= warnF ? (
        <div style={{ position: "absolute", left: 430, bottom: 160 }}>
          <ImpactStamp
            text={warnText}
            startFrame={warnF}
            color="#FF6B57"
            bg="rgba(26, 20, 22, 0.92)"
            rotateDeg={-5}
            fontSize={24}
          />
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
