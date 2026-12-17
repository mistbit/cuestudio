import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { CountUpNumber, ImpactStamp } from "../components/MotionPrimitives";
import { NOTEBOOK_THEME } from "../theme";
import type { TimelineScene } from "../types";

interface RankingBarItem {
  label: string;
  sublabel?: string;
  value: number;
  displayValue?: string;
  badge?: string;
  highlight?: boolean;
  tone?: "gold" | "emerald" | "blue" | "coral" | "slate";
}

interface SideMetricCard {
  title?: string;
  label?: string;
  value: string;
  detail?: string;
  note?: string;
}

interface BalanceBarItem {
  label: string;
  value: number;
}

interface ThreeDMetricProps {
  badge?: string;
  mode?: "paradox" | "balance" | "ranking";
  title?: string;
  subtitle?: string;
  formula?: string;
  stampText?: string;
  fixStampText?: string;
  // Ranking mode props (Leaderboards & general metric comparisons)
  bars?: RankingBarItem[];
  sideCards?: SideMetricCard[];
  unitLabel?: string;
  // Balance mode props
  beforeBars?: BalanceBarItem[];
  afterBars?: BalanceBarItem[];
  beforeTitle?: string;
  afterTitle?: string;
  // Paradox mode props
  totalLabel?: string;
  totalValue?: number;
  totalDecimals?: number;
  totalSuffix?: string;
  activeLabel?: string;
  activeValue?: number;
  activeDecimals?: number;
  activeSuffix?: string;
  activeBarPct?: number;
  activeTag?: string;
}

const RANK_PALETTES = {
  gold: { top: "#FFE082", left: "#E09A32", right: "#A96E1C", text: "#FFE08A" },
  emerald: { top: "#6BE6B3", left: "#2B9A71", right: "#1D6D50", text: "#7CE8B5" },
  blue: { top: "#78B9FF", left: "#3772C8", right: "#244D8E", text: "#9CC9FF" },
  coral: { top: "#FF8570", left: "#D64D3B", right: "#9F3224", text: "#FF9887" },
  slate: { top: "#6A7C8E", left: "#445362", right: "#2E3945", text: "#DCE2E8" },
};

function truncateLabel(text: string, maxChars: number): string {
  const s = (text || "").trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 1))}…`;
}

interface PillarSpec {
  gx: number;
  gz: number;
  height: number;
  topColor: string;
  leftColor: string;
  rightColor: string;
  glow?: string;
  label?: string;
  valueText?: string;
  active?: boolean;
  overheat?: boolean;
}

/**
 * Pure Isometric / Pseudo-Perspective 3D Pillar renderer with painter's-algorithm depth sorting,
 * soft cast floor shadows, glowing crowns, and zero headless-WebGL flakiness.
 */
function renderIsoPillar(
  p: PillarSpec,
  originX: number,
  originY: number,
  tileW: number,
  tileH: number,
  pillarW: number,
  orbitShiftX: number,
  idx: number
) {
  const isoX = originX + (p.gx - p.gz) * tileW + orbitShiftX * (p.gx + p.gz - 3) * 0.4;
  const isoY = originY + (p.gx + p.gz) * tileH;
  const w = pillarW;
  const d = pillarW * 0.54;
  const h = Math.max(8, p.height);

  // Base diamond vertices
  const bTop = [isoX, isoY - d];
  const bRight = [isoX + w, isoY];
  const bBot = [isoX, isoY + d];
  const bLeft = [isoX - w, isoY];

  // Top diamond vertices shifted upward by h
  const tTop = [isoX, isoY - d - h];
  const tRight = [isoX + w, isoY - h];
  const tBot = [isoX, isoY + d - h];
  const tLeft = [isoX - w, isoY - h];

  // Ground cast shadow shifted to lower-right
  const shDx = h * 0.36;
  const shDy = h * 0.16;
  const shadowPoly = `${bRight[0]},${bRight[1]} ${bRight[0] + shDx},${bRight[1] + shDy} ${bBot[0] + shDx},${bBot[1] + shDy} ${bBot[0]},${bBot[1]}`;

  return (
    <g key={idx}>
      {/* Ground Shadow */}
      <polygon points={shadowPoly} fill="rgba(0, 0, 0, 0.34)" />

      {/* Active / Overheat Floor Energy Halo */}
      {p.active || p.overheat ? (
        <ellipse
          cx={isoX}
          cy={isoY}
          rx={w * 1.48}
          ry={d * 1.65}
          fill="none"
          stroke={p.overheat ? "#FF5C4D" : "#F5C156"}
          strokeWidth="3"
          strokeDasharray={p.overheat ? "8 6" : undefined}
          opacity={0.78}
        />
      ) : null}

      {/* Left Face */}
      <polygon
        points={`${tLeft[0]},${tLeft[1]} ${tBot[0]},${tBot[1]} ${bBot[0]},${bBot[1]} ${bLeft[0]},${bLeft[1]}`}
        fill={p.leftColor}
        stroke="rgba(255,255,255,0.08)"
        strokeWidth="1"
      />
      {/* Right Face */}
      <polygon
        points={`${tBot[0]},${tBot[1]} ${tRight[0]},${tRight[1]} ${bRight[0]},${bRight[1]} ${bBot[0]},${bBot[1]}`}
        fill={p.rightColor}
        stroke="rgba(255,255,255,0.06)"
        strokeWidth="1"
      />
      {/* Top Crown Face */}
      <polygon
        points={`${tTop[0]},${tTop[1]} ${tRight[0]},${tRight[1]} ${tBot[0]},${tBot[1]} ${tLeft[0]},${tLeft[1]}`}
        fill={p.topColor}
        stroke={p.active || p.overheat ? "rgba(255,255,255,0.65)" : "rgba(255,255,255,0.16)"}
        strokeWidth={p.active || p.overheat ? "2" : "1"}
      />

      {/* Glowing architectural windows on active/tall pillars */}
      {p.active && h > 90 ? (
        <g opacity={0.85}>
          {[0.22, 0.45, 0.68].map((ratio, k) => {
            const wy = isoY - h * ratio;
            return (
              <line
                key={k}
                x1={isoX - w * 0.65}
                y1={wy + d * 0.28}
                x2={isoX - w * 0.18}
                y2={wy + d * 0.62}
                stroke="#FFF7D6"
                strokeWidth="4"
                strokeLinecap="round"
              />
            );
          })}
        </g>
      ) : null}

      {/* Floating Value & Label above Pillar */}
      {p.valueText ? (
        <text
          x={isoX}
          y={tTop[1] - 18}
          textAnchor="middle"
          fill={p.overheat ? "#FF8070" : p.active ? "#FFE08A" : "#DCE2E8"}
          fontFamily={NOTEBOOK_THEME.fonts.mono}
          fontSize="26"
          fontWeight="800"
        >
          {p.valueText}
        </text>
      ) : null}

      {p.label ? (
        <text
          x={isoX}
          y={bBot[1] + 56}
          textAnchor="middle"
          fill={p.overheat ? "#FF8070" : p.active ? "#FFE08A" : "rgba(230,236,242,0.82)"}
          fontFamily={NOTEBOOK_THEME.fonts.sans}
          fontSize="22"
          fontWeight="700"
        >
          {p.label}
        </text>
      ) : null}
    </g>
  );
}

export const ThreeDMetricScene: React.FC<{ scene: TimelineScene }> = ({
  scene,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = (scene.props || {}) as ThreeDMetricProps;
  const mode = p.mode || (Array.isArray(p.bars) && p.bars.length > 0 ? "ranking" : "paradox");

  const headSpr = spring({ frame, fps, config: NOTEBOOK_THEME.springs.gentle });
  const orbitShift = Math.sin(frame * 0.028) * 18;

  if (mode === "ranking") {
    const rawBars: RankingBarItem[] =
      Array.isArray(p.bars) && p.bars.length > 0
        ? p.bars.slice(0, 7)
        : [
            { label: "Top 1", value: 96, displayValue: "96", highlight: true, badge: "#1" },
            { label: "Top 2", value: 89, displayValue: "89", badge: "#2" },
            { label: "Top 3", value: 82, displayValue: "82", badge: "#3" },
            { label: "Top 4", value: 75, displayValue: "75" },
            { label: "Top 5", value: 68, displayValue: "68" },
          ];
    const sideCards = Array.isArray(p.sideCards) ? p.sideCards.slice(0, 3) : [];
    const hasSide = sideCards.length > 0;
    const values = rawBars.map((b) => (Number.isFinite(b.value) ? b.value : 0));
    const maxVal = Math.max(1e-6, ...values);
    const minVal = Math.min(...values);
    // Keep visual height contrast crisp even for tightly clustered leaderboards (e.g. Elo 1420..1490)
    const floorVal =
      minVal > 0 && minVal / maxVal > 0.65
        ? Math.max(0, minVal - Math.max((maxVal - minVal) * 0.45, maxVal * 0.04))
        : 0;
    const span = Math.max(1e-6, maxVal - floorVal);

    const svgW = hasSide ? 1180 : 1720;
    const svgH = 710;
    const n = rawBars.length;
    const padL = hasSide ? 115 : 155;
    const padR = hasSide ? 115 : 155;
    const stepX = n > 1 ? (svgW - padL - padR) / (n - 1) : 0;
    const pillarW = Math.min(64, Math.max(38, Math.round(stepX * 0.34)));
    const baseY = 545;
    const stampF =
      scene.cues.stamp_verdict ??
      scene.cues.emphasis ??
      Math.round(scene.duration_frames * 0.58);

    return (
      <AbsoluteFill style={{ padding: "84px 72px 136px", boxSizing: "border-box" }}>
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: 28,
            opacity: headSpr,
            transform: `translateY(${interpolate(headSpr, [0, 1], [16, 0])}px)`,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 16,
                fontWeight: 700,
                color: "#F0B95A",
                letterSpacing: "0.14em",
                marginBottom: 6,
              }}
            >
              {p.badge || "3D RANKING · 实时榜单对比"}
            </div>
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.serif,
                fontSize: (p.title || "").length > 18 ? 42 : 48,
                fontWeight: 800,
                color: "#F6F2E8",
                lineHeight: 1.18,
              }}
            >
              {p.title || "核心指标排名对比"}
            </div>
            {p.subtitle ? (
              <div
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.sans,
                  fontSize: 20,
                  color: "rgba(220, 226, 234, 0.78)",
                  marginTop: 6,
                }}
              >
                {p.subtitle}
              </div>
            ) : null}
          </div>

          {p.unitLabel || p.formula ? (
            <div
              style={{
                flexShrink: 0,
                padding: "10px 20px",
                borderRadius: 12,
                background: "rgba(255, 255, 255, 0.06)",
                border: "1.5px solid rgba(240, 185, 90, 0.42)",
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 18,
                fontWeight: 700,
                color: "#FFE39A",
              }}
            >
              {p.unitLabel || p.formula}
            </div>
          ) : null}
        </div>

        {/* Body: 3D Isometric Ranking Towers + Optional Side Cards */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: hasSide ? "1.52fr 0.62fr" : "1fr",
            gap: 32,
            height: 710,
            marginTop: 12,
            alignItems: "center",
          }}
        >
          <div style={{ position: "relative", width: "100%", height: "100%" }}>
            <svg
              width={svgW}
              height={svgH}
              viewBox={`0 0 ${svgW} ${svgH}`}
              style={{ width: "100%", height: "100%", overflow: "visible" }}
            >
              {/* Subtle Isometric Floor Platform Lines */}
              <g opacity={0.18} stroke="#B8C5D0" strokeWidth="1.2">
                {[0, 1, 2, 3, 4].map((row) => {
                  const yLine = baseY - 120 + row * 48;
                  return (
                    <line
                      key={row}
                      x1={48}
                      y1={yLine + 24}
                      x2={svgW - 48}
                      y2={yLine - 34}
                      strokeDasharray={row === 2 ? undefined : "6 8"}
                    />
                  );
                })}
              </g>

              {rawBars.map((bar, idx) => {
                const spr = spring({
                  frame: Math.max(0, frame - (8 + idx * 7)),
                  fps,
                  config: { damping: 14, stiffness: 130, mass: 0.85 },
                });
                const norm = Math.max(0, Math.min(1, (bar.value - floorVal) / span));
                const targetH = 72 + norm * 285;
                const h = Math.max(12, targetH * spr);
                const isoX =
                  (n === 1 ? svgW / 2 : padL + idx * stepX) +
                  orbitShift * ((idx - (n - 1) / 2) * 0.22);
                const isoY = baseY - idx * 14;
                const w = pillarW;
                const d = pillarW * 0.52;

                const paletteKey: keyof typeof RANK_PALETTES =
                  bar.tone ||
                  (idx === 0 || bar.highlight
                    ? "gold"
                    : idx === 1
                      ? "emerald"
                      : idx === 2
                        ? "blue"
                        : "slate");
                const pal = RANK_PALETTES[paletteKey];
                const isTop = idx === 0 || Boolean(bar.highlight);

                const bRight = [isoX + w, isoY];
                const bBot = [isoX, isoY + d];
                const bLeft = [isoX - w, isoY];
                const tTop = [isoX, isoY - d - h];
                const tRight = [isoX + w, isoY - h];
                const tBot = [isoX, isoY + d - h];
                const tLeft = [isoX - w, isoY - h];
                const shDx = h * 0.28;
                const shDy = h * 0.13;
                const shadowPoly = `${bRight[0]},${bRight[1]} ${bRight[0] + shDx},${bRight[1] + shDy} ${bBot[0] + shDx},${bBot[1] + shDy} ${bBot[0]},${bBot[1]}`;
                const valLabel = bar.displayValue || String(bar.value);
                const maxNameLen = n >= 6 ? 12 : 15;
                const shortName = truncateLabel(bar.label, maxNameLen);
                const shortSub = bar.sublabel ? truncateLabel(bar.sublabel, maxNameLen) : "";

                return (
                  <g key={idx}>
                    <polygon points={shadowPoly} fill="rgba(0, 0, 0, 0.34)" />
                    {isTop ? (
                      <ellipse
                        cx={isoX}
                        cy={isoY}
                        rx={w * 1.42}
                        ry={d * 1.6}
                        fill="none"
                        stroke={pal.top}
                        strokeWidth="2.8"
                        opacity={0.72 * spr}
                      />
                    ) : null}

                    {/* Left, Right, Top Faces */}
                    <polygon
                      points={`${tLeft[0]},${tLeft[1]} ${tBot[0]},${tBot[1]} ${bBot[0]},${bBot[1]} ${bLeft[0]},${bLeft[1]}`}
                      fill={pal.left}
                      stroke="rgba(255,255,255,0.08)"
                      strokeWidth="1"
                    />
                    <polygon
                      points={`${tBot[0]},${tBot[1]} ${tRight[0]},${tRight[1]} ${bRight[0]},${bRight[1]} ${bBot[0]},${bBot[1]}`}
                      fill={pal.right}
                      stroke="rgba(255,255,255,0.06)"
                      strokeWidth="1"
                    />
                    <polygon
                      points={`${tTop[0]},${tTop[1]} ${tRight[0]},${tRight[1]} ${tBot[0]},${tBot[1]} ${tLeft[0]},${tLeft[1]}`}
                      fill={pal.top}
                      stroke={isTop ? "rgba(255,255,255,0.7)" : "rgba(255,255,255,0.18)"}
                      strokeWidth={isTop ? "2" : "1"}
                    />

                    {/* Architectural light bars on #1/#2 */}
                    {isTop && h > 95 ? (
                      <g opacity={0.82}>
                        {[0.24, 0.48, 0.72].map((ratio, k) => {
                          const wy = isoY - h * ratio;
                          return (
                            <line
                              key={k}
                              x1={isoX - w * 0.62}
                              y1={wy + d * 0.28}
                              x2={isoX - w * 0.18}
                              y2={wy + d * 0.6}
                              stroke="#FFF7D6"
                              strokeWidth="3.5"
                              strokeLinecap="round"
                            />
                          );
                        })}
                      </g>
                    ) : null}

                    {/* Optional Badge pill above value (e.g. #1 / 开源 / NEW) */}
                    {bar.badge ? (
                      <g opacity={spr}>
                        <rect
                          x={isoX - 42}
                          y={tTop[1] - 78}
                          width={84}
                          height={26}
                          rx={13}
                          fill={isTop ? "rgba(240, 185, 90, 0.24)" : "rgba(255,255,255,0.10)"}
                          stroke={isTop ? "#FFE082" : "rgba(255,255,255,0.28)"}
                          strokeWidth="1.5"
                        />
                        <text
                          x={isoX}
                          y={tTop[1] - 60}
                          textAnchor="middle"
                          fill={isTop ? "#FFE08A" : "#DCE2E8"}
                          fontFamily={NOTEBOOK_THEME.fonts.mono}
                          fontSize="14"
                          fontWeight="800"
                        >
                          {truncateLabel(bar.badge, 8)}
                        </text>
                      </g>
                    ) : null}

                    {/* Floating Score / Metric Value */}
                    <text
                      x={isoX}
                      y={tTop[1] - 20}
                      textAnchor="middle"
                      fill={pal.text}
                      fontFamily={NOTEBOOK_THEME.fonts.mono}
                      fontSize={n >= 6 ? "22" : "25"}
                      fontWeight="800"
                      opacity={spr}
                    >
                      {valLabel}
                    </text>

                    {/* Base Label + Sublabel */}
                    <text
                      x={isoX}
                      y={bBot[1] + 44}
                      textAnchor="middle"
                      fill={isTop ? "#FFE08A" : "#EFF3F7"}
                      fontFamily={NOTEBOOK_THEME.fonts.sans}
                      fontSize={n >= 6 ? "18" : "20"}
                      fontWeight="700"
                    >
                      {shortName}
                    </text>
                    {shortSub ? (
                      <text
                        x={isoX}
                        y={bBot[1] + 70}
                        textAnchor="middle"
                        fill="rgba(188, 200, 212, 0.72)"
                        fontFamily={NOTEBOOK_THEME.fonts.mono}
                        fontSize="14"
                        fontWeight="600"
                      >
                        {shortSub}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Right Side Insights / Summary Metric Cards */}
          {hasSide ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
              {sideCards.map((card, i) => {
                const cSpr = spring({
                  frame: Math.max(0, frame - (20 + i * 14)),
                  fps,
                  config: { damping: 16, stiffness: 140 },
                });
                const accent = i === 0 ? "#F0B95A" : i === 1 ? "#67E2AE" : "#78B9FF";
                const cardTitle = card.title || card.label || "";
                const cardDetail = card.detail || card.note || "";
                return (
                  <div
                    key={i}
                    style={{
                      padding: "20px 22px",
                      borderRadius: 16,
                      background: "rgba(255, 255, 255, 0.055)",
                      border: "1.5px solid rgba(255, 255, 255, 0.12)",
                      borderLeft: `5px solid ${accent}`,
                      opacity: cSpr,
                      transform: `translateX(${interpolate(cSpr, [0, 1], [26, 0])}px)`,
                    }}
                  >
                    {cardTitle ? (
                      <div
                        style={{
                          fontFamily: NOTEBOOK_THEME.fonts.mono,
                          fontSize: 16,
                          fontWeight: 700,
                          color: "rgba(218, 226, 236, 0.86)",
                          letterSpacing: "0.05em",
                          marginBottom: 6,
                        }}
                      >
                        {cardTitle}
                      </div>
                    ) : null}
                    <div
                      style={{
                        fontFamily: NOTEBOOK_THEME.fonts.mono,
                        fontSize: 34,
                        fontWeight: 800,
                        color: accent,
                        lineHeight: 1.15,
                        marginBottom: cardDetail ? 8 : 0,
                      }}
                    >
                      {card.value}
                    </div>
                    {cardDetail ? (
                      <div
                        style={{
                          fontFamily: NOTEBOOK_THEME.fonts.sans,
                          fontSize: 17,
                          color: "rgba(232, 238, 244, 0.86)",
                          lineHeight: 1.42,
                        }}
                      >
                        {cardDetail}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {p.stampText ? (
                <div style={{ marginTop: 8, alignSelf: "flex-start" }}>
                  <ImpactStamp
                    text={p.stampText}
                    startFrame={stampF}
                    color="#F2B84B"
                    bg="rgba(242, 184, 75, 0.12)"
                    rotateDeg={-4}
                    fontSize={24}
                  />
                </div>
              ) : null}
            </div>
          ) : p.stampText ? (
            <div style={{ position: "absolute", right: 90, top: 205 }}>
              <ImpactStamp
                text={p.stampText}
                startFrame={stampF}
                color="#F2B84B"
                bg="rgba(242, 184, 75, 0.12)"
                rotateDeg={-5}
                fontSize={26}
              />
            </div>
          ) : null}
        </div>
      </AbsoluteFill>
    );
  }

  if (mode === "balance") {
    const peakF = scene.cues.dist_peak ?? Math.round(scene.duration_frames * 0.28);
    const fixF = scene.cues.balance_fix ?? Math.round(scene.duration_frames * 0.56);

    const collapseProg = spring({
      frame: Math.max(0, frame - 8),
      fps,
      config: { damping: 14, stiffness: 120 },
    });
    const fixProg = spring({
      frame: Math.max(0, frame - fixF),
      fps,
      config: { damping: 16, stiffness: 90 },
    });

    const hasCustomBefore = Array.isArray(p.beforeBars) && p.beforeBars.length > 0;
    const hasCustomAfter = Array.isArray(p.afterBars) && p.afterBars.length > 0;
    const labels = hasCustomBefore
      ? p.beforeBars!.slice(0, 6).map((b) => b.label)
      : ["专家 1", "专家 2", "专家 3", "专家 4", "专家 5"];
    const basePct = hasCustomBefore
      ? p.beforeBars!.slice(0, labels.length).map((b) => b.value)
      : [62, 21, 9, 5, 3];
    const fixedPct = hasCustomAfter
      ? labels.map((_, i) => p.afterBars![i]?.value ?? basePct[i])
      : [22, 21, 20, 19, 18];
    const maxPct = Math.max(62, ...basePct, ...fixedPct);
    const heightScale = 310 / Math.max(1, maxPct);

    // Traffic rebalance wave expanding ring radius
    const waveR = interpolate(frame, [fixF, fixF + 38], [0, 720], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    const waveOp = interpolate(frame, [fixF, fixF + 10, fixF + 38], [0, 0.75, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

    const pillars: PillarSpec[] = labels.map((label, idx) => {
      const pct =
        (basePct[idx] * (1 - fixProg) + fixedPct[idx] * fixProg) * collapseProg;
      const isOverheat = idx === 0 && fixProg < 0.45 && frame >= peakF - 12;
      const isBalanced = fixProg >= 0.45;
      const isCold = idx >= 3 && !isBalanced;
      const height = Math.max(20, pct * heightScale);

      return {
        gx: idx * 1.45,
        gz: 0.2,
        height,
        topColor: isOverheat
          ? "#FF7A66"
          : isBalanced
            ? "#5CE0A8"
            : isCold
              ? "#435362"
              : "#E8BA62",
        leftColor: isOverheat
          ? "#D64535"
          : isBalanced
            ? "#2A8F69"
            : isCold
              ? "#2E3A46"
              : "#B88636",
        rightColor: isOverheat
          ? "#A32D22"
          : isBalanced
            ? "#1D6B4E"
            : isCold
              ? "#222B34"
              : "#8B6222",
        label,
        valueText: `${Math.round(pct)}%`,
        active: isBalanced,
        overheat: isOverheat,
      };
    });

    const resolvedBalanceTitle =
      p.title ||
      (fixProg > 0.45
        ? p.afterTitle || "辅助损失：把流量拉回长尾专家"
        : p.beforeTitle || "路由塌缩：热门专家被挤爆");

    return (
      <AbsoluteFill style={{ padding: "88px 72px 136px", boxSizing: "border-box" }}>
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            opacity: headSpr,
            transform: `translateY(${interpolate(headSpr, [0, 1], [16, 0])}px)`,
          }}
        >
          <div>
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 16,
                fontWeight: 700,
                color: fixProg > 0.45 ? "#67E2AE" : "#FF826E",
                letterSpacing: "0.14em",
                marginBottom: 8,
              }}
            >
              {p.badge || "3D LOAD BALANCING · 路由塌缩与再调度"}
            </div>
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.serif,
                fontSize: 50,
                fontWeight: 800,
                color: "#F5F1E6",
              }}
            >
              {resolvedBalanceTitle}
            </div>
          </div>

          {p.formula ? (
            <div
              style={{
                padding: "12px 22px",
                borderRadius: 12,
                background: "rgba(255, 255, 255, 0.06)",
                border: `1.5px solid ${fixProg > 0.45 ? "rgba(103, 226, 174, 0.55)" : "rgba(255,255,255,0.16)"}`,
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 22,
                fontWeight: 700,
                color: "#FFE39A",
              }}
            >
              {p.formula}
            </div>
          ) : null}
        </div>

        {/* 3D Isometric Stage */}
        <svg
          width="1776"
          height="740"
          viewBox="0 0 1776 740"
          style={{ width: "100%", height: "100%", overflow: "visible" }}
        >
          {/* Isometric Floor Grid */}
          <g opacity={0.18} stroke="#B8C5D0" strokeWidth="1.2">
            {[-2, -1, 0, 1, 2, 3, 4, 5, 6].map((i) => (
              <line
                key={`g1-${i}`}
                x1={320 + i * 155}
                y1={560 - i * 42}
                x2={640 + i * 155}
                y2={680 - i * 42}
              />
            ))}
          </g>

          {/* Expanding Rebalance Traffic Wave */}
          {waveOp > 0.01 ? (
            <ellipse
              cx={860}
              cy={515}
              rx={waveR}
              ry={waveR * 0.34}
              fill="none"
              stroke="#67E2AE"
              strokeWidth="5"
              opacity={waveOp}
            />
          ) : null}

          {/* Sorted 3D Towers */}
          {pillars.map((pil, idx) =>
            renderIsoPillar(pil, 360, 488, 165, 32, 68, orbitShift, idx)
          )}
        </svg>

        {/* Phase Stamps */}
        {frame >= peakF && fixProg < 0.35 ? (
          <div style={{ position: "absolute", top: 280, left: 500 }}>
            <ImpactStamp
              text={p.stampText || "路由塌缩 · OVERLOAD"}
              startFrame={peakF}
              color="#FF6B57"
              bg="rgba(26, 20, 22, 0.90)"
              rotateDeg={-7}
              fontSize={28}
            />
          </div>
        ) : null}

        {frame >= fixF + 14 ? (
          <div style={{ position: "absolute", top: 230, right: 160 }}>
            <ImpactStamp
              text={p.fixStampText || "负载均衡 ✓"}
              startFrame={fixF + 14}
              color="#67E2AE"
              bg="rgba(16, 32, 26, 0.90)"
              rotateDeg={-5}
              fontSize={30}
            />
          </div>
        ) : null}
      </AbsoluteFill>
    );
  }

  // MODE A: "paradox" — 4x4 = 16 Isometric 3D Parameter Pillars, ONLY 2 Active!
  const activeSet = new Set(["0,2", "2,1"]);
  const stampF = scene.cues.bug_num ?? scene.cues.phase_2 ?? Math.round(scene.duration_frames * 0.45);
  const gridPillars: PillarSpec[] = [];
  const heights = [
    [175, 220, 150, 190],
    [205, 275, 165, 230],
    [160, 185, 260, 195],
    [140, 210, 175, 155],
  ];

  for (let gx = 0; gx < 4; gx += 1) {
    for (let gz = 0; gz < 4; gz += 1) {
      const idx = gx * 4 + gz;
      const spr = spring({
        frame: Math.max(0, frame - idx * 2),
        fps,
        config: { damping: 15, stiffness: 140 },
      });
      const isAct = activeSet.has(`${gx},${gz}`);
      const pulse = isAct ? 1 + Math.sin(frame * 0.14) * 0.04 : 1;
      gridPillars.push({
        gx,
        gz,
        height: heights[gx][gz] * spr * pulse,
        topColor: isAct ? "#FFE082" : "#566370",
        leftColor: isAct ? "#E09A32" : "#38434F",
        rightColor: isAct ? "#A96E1C" : "#27303A",
        active: isAct,
        valueText: isAct ? (p.activeTag || "ACTIVE") : undefined,
      });
    }
  }
  // Painter's algorithm sort: back-to-front by (gx + gz)
  gridPillars.sort((a, b) => a.gx + a.gz - (b.gx + b.gz));

  const totalLabel = p.totalLabel || "总参数规模";
  const totalValue = typeof p.totalValue === "number" ? p.totalValue : 1.8;
  const totalDecimals = typeof p.totalDecimals === "number" ? p.totalDecimals : 1;
  const totalSuffix = p.totalSuffix ?? "T";
  const activeLabel = p.activeLabel || "单次前向激活";
  const activeValue = typeof p.activeValue === "number" ? p.activeValue : 25;
  const activeDecimals = typeof p.activeDecimals === "number" ? p.activeDecimals : 0;
  const activeSuffix = p.activeSuffix ?? "B (1.4%)";
  const activeBarPct = Math.max(6, Math.min(100, p.activeBarPct ?? 14));

  return (
    <AbsoluteFill style={{ padding: "86px 76px 136px", boxSizing: "border-box" }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1.25fr 0.85fr",
          gap: 36,
          height: "100%",
          alignItems: "center",
        }}
      >
        {/* Left: 3D Isometric 16-Expert Skyscraper Matrix */}
        <div style={{ position: "relative", height: "100%", display: "flex", alignItems: "center" }}>
          <svg
            width="1020"
            height="760"
            viewBox="0 0 1020 760"
            style={{ width: "100%", height: "100%", overflow: "visible" }}
          >
            {/* Base Glowing Platform */}
            <polygon
              points="510,210 920,425 510,640 100,425"
              fill="rgba(255,255,255,0.03)"
              stroke="rgba(240, 185, 90, 0.36)"
              strokeWidth="2.5"
              strokeDasharray="10 8"
            />
            {gridPillars.map((pil, idx) =>
              renderIsoPillar(pil, 510, 320, 96, 52, 42, orbitShift, idx)
            )}
          </svg>
        </div>

        {/* Right: Bold Editorial Metric Breakdown */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 24,
            opacity: headSpr,
            transform: `translateX(${interpolate(headSpr, [0, 1], [32, 0])}px)`,
          }}
        >
          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.mono,
              fontSize: 16,
              fontWeight: 700,
              color: "#F0B95A",
              letterSpacing: "0.14em",
            }}
          >
            {p.badge || "3D CAPACITY VS COMPUTE"}
          </div>

          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.serif,
              fontSize: 54,
              fontWeight: 800,
              color: "#F6F2E8",
              lineHeight: 1.2,
            }}
          >
            {p.title || "参数容量与算力彻底脱钩"}
          </div>

          {/* Big Comparison Metric Bars */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 18,
              padding: "24px 26px",
              borderRadius: 18,
              background: "rgba(255, 255, 255, 0.05)",
              border: "1.5px solid rgba(255, 255, 255, 0.12)",
            }}
          >
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                <span style={{ color: "#C5CDD6", fontSize: 20, fontWeight: 600 }}>{totalLabel}</span>
                <span style={{ color: "#F6F2E8", fontFamily: NOTEBOOK_THEME.fonts.mono, fontSize: 28, fontWeight: 800 }}>
                  <CountUpNumber
                    to={totalValue}
                    decimals={totalDecimals}
                    suffix={totalSuffix}
                    startFrame={8}
                    durationFrames={24}
                  />
                </span>
              </div>
              <div style={{ height: 14, borderRadius: 99, background: "rgba(255,255,255,0.1)", overflow: "hidden" }}>
                <div
                  style={{
                    width: `${interpolate(frame, [8, 32], [0, 100], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })}%`,
                    height: "100%",
                    background: "linear-gradient(90deg, #6B7B8C, #9AA9B8)",
                  }}
                />
              </div>
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                <span style={{ color: "#FFE08A", fontSize: 20, fontWeight: 700 }}>{activeLabel}</span>
                <span style={{ color: "#FFE08A", fontFamily: NOTEBOOK_THEME.fonts.mono, fontSize: 28, fontWeight: 800 }}>
                  <CountUpNumber
                    to={activeValue}
                    decimals={activeDecimals}
                    suffix={activeSuffix}
                    startFrame={24}
                    durationFrames={24}
                  />
                </span>
              </div>
              <div style={{ height: 14, borderRadius: 99, background: "rgba(255,255,255,0.1)", overflow: "hidden" }}>
                <div
                  style={{
                    width: `${interpolate(frame, [24, 48], [0, activeBarPct], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })}%`,
                    height: "100%",
                    background: "linear-gradient(90deg, #F0A93B, #FFE082)",
                    boxShadow: "0 0 14px rgba(240, 185, 90, 0.8)",
                  }}
                />
              </div>
            </div>
          </div>

          <div style={{ marginTop: 6 }}>
            <ImpactStamp
              text={p.stampText || "参数 ≠ 算力"}
              startFrame={stampF}
              color="#F2B84B"
              bg="rgba(242, 184, 75, 0.10)"
              rotateDeg={-4}
              fontSize={32}
            />
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};
