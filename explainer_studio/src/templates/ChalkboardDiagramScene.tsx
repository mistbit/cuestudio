import React from "react";
import {
  AbsoluteFill,
  Img,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { ImpactStamp } from "../components/MotionPrimitives";
import { NOTEBOOK_THEME } from "../theme";
import { useStudioLang } from "../language";
import type { TimelineScene } from "../types";

type ChalkIconKind =
  | "overload"
  | "bolt"
  | "gear"
  | "brain"
  | "shield"
  | "rocket"
  | "layers"
  | "chart";

interface ChalkboardDiagramProps {
  leftTitle?: string;
  leftSubtitle?: string;
  leftBadge?: string;
  leftArt?: string;
  leftIcon?: ChalkIconKind;
  leftPoints?: string[];
  leftTag?: string;
  rightTitle?: string;
  rightSubtitle?: string;
  rightBadge?: string;
  rightArt?: string;
  rightIcon?: ChalkIconKind;
  rightPoints?: string[];
  rightTag?: string;
  bottomNote?: string;
  stampText?: string;
}

const ChalkSvgArt: React.FC<{
  icon: ChalkIconKind;
  accent: string;
  points: string[];
  frame: number;
  startFrame: number;
  chalkFont: string;
}> = ({ icon, accent, points, frame, startFrame, chalkFont }) => {
  const { fps } = useVideoConfig();
  const drawProg = interpolate(frame, [startFrame, startFrame + 24], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const pulse = 1 + Math.sin(frame * 0.08) * 0.025;

  const renderGlyph = () => {
    const stroke = accent;
    const sw = 4.2;
    switch (icon) {
      case "bolt":
        return (
          <path
            d="M 82 22 L 42 82 L 72 82 L 58 134 L 112 68 L 80 68 Z"
            fill="rgba(255, 224, 128, 0.14)"
            stroke={stroke}
            strokeWidth={sw}
            strokeLinejoin="round"
          />
        );
      case "gear":
        return (
          <g stroke={stroke} strokeWidth={sw} fill="none">
            <circle cx="78" cy="78" r="24" />
            <circle cx="78" cy="78" r="46" strokeDasharray="14 10" />
            <path d="M 78 18 L 78 30 M 78 126 L 78 138 M 18 78 L 30 78 M 126 78 L 138 78" strokeLinecap="round" />
          </g>
        );
      case "brain":
        return (
          <g stroke={stroke} strokeWidth={sw} fill="none" strokeLinecap="round">
            <path d="M 52 114 C 30 110 26 78 44 68 C 36 44 62 28 78 44 C 94 28 120 44 112 68 C 130 78 126 110 104 114 Z" fill="rgba(255,255,255,0.06)" />
            <line x1="78" y1="46" x2="78" y2="112" strokeDasharray="6 6" />
            <circle cx="58" cy="74" r="5" fill={stroke} />
            <circle cx="98" cy="74" r="5" fill={stroke} />
          </g>
        );
      case "shield":
        return (
          <g stroke={stroke} strokeWidth={sw} fill="none" strokeLinejoin="round">
            <path d="M 78 22 L 124 40 L 118 90 C 114 114 96 128 78 136 C 60 128 42 114 38 90 L 32 40 Z" fill="rgba(124,232,181,0.10)" />
            <path d="M 58 80 L 73 95 L 102 64" strokeLinecap="round" />
          </g>
        );
      case "rocket":
        return (
          <g stroke={stroke} strokeWidth={sw} fill="none" strokeLinejoin="round">
            <path d="M 78 20 C 102 42 106 78 96 106 L 60 106 C 50 78 54 42 78 20 Z" fill="rgba(255,224,128,0.12)" />
            <circle cx="78" cy="64" r="10" />
            <path d="M 60 92 L 40 112 L 58 112 M 96 92 L 116 112 L 98 112" />
            <path d="M 68 114 L 78 136 L 88 114" stroke="#FF8B73" />
          </g>
        );
      case "layers":
        return (
          <g stroke={stroke} strokeWidth={sw} fill="none" strokeLinejoin="round">
            <polygon points="78,28 130,52 78,76 26,52" fill="rgba(255,255,255,0.08)" />
            <polyline points="26,78 78,102 130,78" />
            <polyline points="26,104 78,128 130,104" />
          </g>
        );
      case "chart":
        return (
          <g stroke={stroke} strokeWidth={sw} fill="none" strokeLinecap="round" strokeLinejoin="round">
            <line x1="28" y1="124" x2="132" y2="124" />
            <rect x="40" y="88" width="18" height="36" rx="3" />
            <rect x="70" y="64" width="18" height="60" rx="3" />
            <rect x="100" y="36" width="18" height="88" rx="3" fill="rgba(124,232,181,0.22)" />
            <polyline points="38,76 76,52 110,24" stroke="#FFE59E" />
          </g>
        );
      case "overload":
      default:
        return (
          <g stroke={stroke} strokeWidth={sw} fill="none" strokeLinecap="round" strokeLinejoin="round">
            <rect x="34" y="42" width="88" height="72" rx="12" fill="rgba(255, 120, 90, 0.12)" />
            <path d="M 52 78 L 68 62 L 82 88 L 96 58 L 108 78" />
            <path d="M 78 22 L 78 34 M 44 26 L 52 36 M 112 26 L 104 36" stroke="#FFD166" />
          </g>
        );
    }
  };

  const dense = points.length >= 3;
  const iconDim = dense ? 108 : 144;

  return (
    <div
      style={{
        width: "94%",
        height: "94%",
        borderRadius: 22,
        border: `2.5px dashed ${accent}88`,
        background: "rgba(16, 34, 27, 0.62)",
        padding: dense ? "16px 22px" : "22px 26px",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "space-between",
        gap: dense ? 10 : 14,
      }}
    >
      <svg
        width={iconDim}
        height={iconDim}
        viewBox="0 0 156 156"
        style={{
          transform: `scale(${(pulse * (0.85 + 0.15 * drawProg)).toFixed(3)})`,
          opacity: drawProg,
          flexShrink: 0,
        }}
      >
        {renderGlyph()}
      </svg>

      <div
        style={{
          width: "100%",
          display: "flex",
          flexDirection: "column",
          gap: dense ? 8 : 12,
          flex: 1,
          justifyContent: "center",
        }}
      >
        {points.slice(0, 4).map((pt, idx) => {
          const ptSpr = spring({
            frame: Math.max(0, frame - (startFrame + 8 + idx * 8)),
            fps,
            config: { damping: 16, stiffness: 150 },
          });
          return (
            <div
              key={idx}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: dense ? "8px 13px" : "10px 14px",
                borderRadius: 11,
                background: "rgba(255, 255, 255, 0.055)",
                borderLeft: `4px solid ${accent}`,
                opacity: ptSpr,
                transform: `translateX(${interpolate(ptSpr, [0, 1], [16, 0])}px)`,
              }}
            >
              <span
                style={{
                  fontFamily: chalkFont,
                  fontSize: dense ? 19 : 22,
                  fontWeight: 800,
                  color: accent,
                  lineHeight: 1.2,
                }}
              >
                •
              </span>
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.sans,
                  fontSize: dense ? 19 : 21,
                  fontWeight: 600,
                  color: "#F5F1E5",
                  lineHeight: 1.32,
                }}
              >
                {pt}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const ChalkboardDiagramScene: React.FC<{ scene: TimelineScene }> = ({
  scene,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const isEn = useStudioLang() === "en";
  const p = (scene.props || {}) as ChalkboardDiagramProps;

  const hasCustomPointsOrIcons = Boolean(
    (Array.isArray(p.leftPoints) && p.leftPoints.length > 0) ||
      (Array.isArray(p.rightPoints) && p.rightPoints.length > 0) ||
      p.leftIcon ||
      p.rightIcon ||
      (p.leftTitle && !p.leftArt) ||
      (p.rightTitle && !p.rightArt)
  );

  const leftTitle = p.leftTitle || "传统稠密模型 Dense";
  const leftSubtitle = p.leftSubtitle || "每处理 1 个 token，全部参数强行上阵";
  const leftBadge = p.leftBadge || "OLD WAY";
  const leftArt = p.leftArt !== undefined
    ? p.leftArt
    : hasCustomPointsOrIcons
      ? ""
      : "characters/momo/chalk_dense_overload.png";
  const leftIcon: ChalkIconKind = p.leftIcon || "overload";
  const leftPoints =
    Array.isArray(p.leftPoints) && p.leftPoints.length > 0
      ? p.leftPoints
      : [leftSubtitle];
  const leftTag = p.leftTag || "瓶颈痛点 !";

  const rightTitle = p.rightTitle || "混合专家 MoE";
  const rightSubtitle = p.rightSubtitle || "门控点名，每次只请 1~2 位专家出场";
  const rightBadge = p.rightBadge || "NEW WAY";
  const rightArt = p.rightArt !== undefined
    ? p.rightArt
    : hasCustomPointsOrIcons
      ? ""
      : "characters/momo/chalk_moe_sparse.png";
  const rightIcon: ChalkIconKind = p.rightIcon || "bolt";
  const rightPoints =
    Array.isArray(p.rightPoints) && p.rightPoints.length > 0
      ? p.rightPoints
      : [rightSubtitle];
  const rightTag = p.rightTag || "高效解耦";

  const bottomNote = p.bottomNote || "核心架构升级，让性能与成本同步跃迁";
  const stampText = p.stampText || "KEY WIN";

  const leftShowF = scene.cues.left_show ?? 6;
  const splitFlashF = scene.cues.split_flash ?? Math.round(scene.duration_frames * 0.34);
  const rightShowF = scene.cues.right_show ?? Math.round(scene.duration_frames * 0.39);
  const stampF = scene.cues.stamp_verdict ?? Math.round(scene.duration_frames * 0.70);

  const leftSpr = spring({
    frame: Math.max(0, frame - leftShowF),
    fps,
    config: { damping: 14, stiffness: 170, mass: 0.8 },
  });
  const rightSpr = spring({
    frame: Math.max(0, frame - rightShowF),
    fps,
    config: { damping: 14, stiffness: 170, mass: 0.8 },
  });
  const noteSpr = spring({
    frame: Math.max(0, frame - (rightShowF + 10)),
    fps,
    config: NOTEBOOK_THEME.springs.gentle,
  });

  // Dramatic chalk lightning bolt progress down the center
  const lightningProgress = interpolate(
    frame,
    [splitFlashF, splitFlashF + 14],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );
  const flashOpacity = interpolate(
    frame,
    [splitFlashF, splitFlashF + 4, splitFlashF + 16],
    [0, 0.32, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  // Subtle panicked tremble on Dense side while left is active
  const denseShakeX =
    frame >= leftShowF + 18 && frame < rightShowF + 20
      ? Math.sin(frame * 1.6) * 2.8
      : Math.sin(frame * 0.35) * 0.8;
  const denseShakeY =
    frame >= leftShowF + 18 && frame < rightShowF + 20
      ? Math.cos(frame * 1.9) * 1.8
      : 0;

  // Floating Zzz chalk doodles on right side
  const zzzPhase = Math.max(0, frame - rightShowF);
  const zFloat = (idx: number) => ((zzzPhase * 1.2 + idx * 18) % 52);

  // Flying overload sparks around Dense illustration
  const sparks = [
    { angle: -150, dist: 210, color: "#FF785A" },
    { angle: -120, dist: 235, color: "#FFD166" },
    { angle: -60, dist: 230, color: "#FF785A" },
    { angle: -30, dist: 205, color: "#FFF5DC" },
    { angle: 165, dist: 195, color: "#FFD166" },
  ];

  // Hand-drawn chalk font stack
  const chalkFont = '"Kaiti SC", "STKaiti", "Songti SC", "PingFang SC", serif';

  return (
    <AbsoluteFill style={{ padding: "88px 66px 140px", boxSizing: "border-box" }}>
      {/* Brief white lightning flash */}
      {flashOpacity > 0.01 ? (
        <AbsoluteFill
          style={{
            background: "radial-gradient(circle at 50% 45%, #FFF8D6, transparent 65%)",
            opacity: flashOpacity,
            pointerEvents: "none",
            zIndex: 30,
          }}
        />
      ) : null}

      {/* Two-Column Chalkboard Comparison Arena */}
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 72,
        }}
      >
        {/* LEFT COLUMN: DENSE OVERLOAD */}
        <div
          style={{
            position: "relative",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "flex-start",
            paddingTop: 10,
            opacity: leftSpr,
            transform: `translateY(${interpolate(leftSpr, [0, 1], [28, 0])}px)`,
          }}
        >
          {/* Chalk Title + Red-coral badge */}
          <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 8 }}>
            <span
              style={{
                fontFamily: chalkFont,
                fontSize: leftTitle.length > 12 ? 38 : 46,
                fontWeight: 800,
                color: "#F7F3E7",
                textShadow: "0 2px 10px rgba(0,0,0,0.35)",
                letterSpacing: "0.03em",
              }}
            >
              {leftTitle}
            </span>
            <span
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 18,
                fontWeight: 700,
                color: "#FF8B73",
                border: "2px dashed rgba(255, 139, 115, 0.72)",
                borderRadius: 10,
                padding: "4px 12px",
                background: "rgba(255, 100, 80, 0.12)",
              }}
            >
              {leftBadge}
            </span>
          </div>

          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.sans,
              fontSize: 22,
              color: "rgba(244, 240, 228, 0.80)",
              marginBottom: 14,
            }}
          >
            {leftSubtitle}
          </div>

          {/* Transparent Chalk Art with subtle overheat tremble */}
          <div
            style={{
              position: "relative",
              width: 560,
              height: 470,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              transform: `translate(${denseShakeX.toFixed(2)}px, ${denseShakeY.toFixed(2)}px)`,
            }}
          >
            {leftArt ? (
              <Img
                src={staticFile(leftArt)}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  filter: "drop-shadow(0 0 12px rgba(255, 135, 100, 0.18))",
                }}
              />
            ) : (
              <ChalkSvgArt
                icon={leftIcon}
                accent="#FF8B73"
                points={leftPoints}
                frame={frame}
                startFrame={leftShowF}
                chalkFont={chalkFont}
              />
            )}

            {/* Animated popping chalk overheat sparks (only over transparent art illustrations) */}
            {leftArt ? (
              <svg
                width="560"
                height="470"
                viewBox="0 0 560 470"
                style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
              >
                {sparks.map((sp, i) => {
                  const rad = (sp.angle * Math.PI) / 180;
                  const cycle = ((frame + i * 9) % 36) / 36;
                  const r = sp.dist * (0.78 + cycle * 0.28);
                  const x = 280 + Math.cos(rad) * r;
                  const y = 250 + Math.sin(rad) * r;
                  const op = Math.sin(cycle * Math.PI) * (frame >= leftShowF + 12 ? 0.9 : 0);
                  return (
                    <g key={i} opacity={op}>
                      <line
                        x1={x - 7}
                        y1={y - 7}
                        x2={x + 7}
                        y2={y + 7}
                        stroke={sp.color}
                        strokeWidth="3"
                        strokeLinecap="round"
                      />
                      <line
                        x1={x + 7}
                        y1={y - 7}
                        x2={x - 7}
                        y2={y + 7}
                        stroke={sp.color}
                        strokeWidth="3"
                        strokeLinecap="round"
                      />
                    </g>
                  );
                })}
              </svg>
            ) : null}

            {/* Red chalk warning tag */}
            <div style={{ position: "absolute", top: 14, right: 8 }}>
              <ImpactStamp
                text={leftTag}
                startFrame={leftShowF + 26}
                color="#FF785A"
                bg="rgba(24, 46, 37, 0.85)"
                rotateDeg={8}
                fontSize={22}
              />
            </div>
          </div>
        </div>

        {/* CENTER CHALK LIGHTNING BOLT DIVIDER */}
        <svg
          width="110"
          height="780"
          viewBox="0 0 110 780"
          style={{
            position: "absolute",
            left: "50%",
            top: -10,
            transform: "translateX(-50%)",
            pointerEvents: "none",
            zIndex: 20,
          }}
        >
          <defs>
            <filter id="chalk-glow" x="-40%" y="-20%" width="180%" height="140%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <path
            d="M 58 8 L 42 155 L 70 210 L 34 390 L 66 435 L 38 610 L 58 760"
            fill="none"
            stroke="#FFF4CC"
            strokeWidth="6"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#chalk-glow)"
            strokeDasharray="900"
            strokeDashoffset={900 * (1 - lightningProgress)}
            opacity={lightningProgress > 0.02 ? 0.95 : 0}
          />
          <path
            d="M 58 8 L 42 155 L 70 210 L 34 390 L 66 435 L 38 610 L 58 760"
            fill="none"
            stroke="#F4C152"
            strokeWidth="2.5"
            strokeDasharray="900"
            strokeDashoffset={900 * (1 - lightningProgress)}
            opacity={lightningProgress > 0.02 ? 0.9 : 0}
          />
        </svg>

        {/* RIGHT COLUMN: MOE SPARSE SPOTLIGHT */}
        <div
          style={{
            position: "relative",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "flex-start",
            paddingTop: 10,
            opacity: rightSpr,
            transform: `translateY(${interpolate(rightSpr, [0, 1], [32, 0])}px) scale(${interpolate(rightSpr, [0, 1], [0.94, 1])})`,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 8 }}>
            <span
              style={{
                fontFamily: chalkFont,
                fontSize: rightTitle.length > 12 ? 38 : 46,
                fontWeight: 800,
                color: "#FFE59E",
                textShadow: "0 2px 12px rgba(244, 193, 82, 0.35)",
                letterSpacing: "0.03em",
              }}
            >
              {rightTitle}
            </span>
            <span
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 18,
                fontWeight: 700,
                color: "#7CE8B5",
                border: "2px solid rgba(124, 232, 181, 0.72)",
                borderRadius: 10,
                padding: "4px 12px",
                background: "rgba(124, 232, 181, 0.14)",
              }}
            >
              {rightBadge}
            </span>
          </div>

          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.sans,
              fontSize: 22,
              color: "rgba(244, 240, 228, 0.85)",
              marginBottom: 14,
            }}
          >
            {rightSubtitle}
          </div>

          <div
            style={{
              position: "relative",
              width: 610,
              height: 470,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {/* Subtle warm spotlight pulse behind active experts */}
            <div
              style={{
                position: "absolute",
                width: 340,
                height: 340,
                borderRadius: "50%",
                background:
                  "radial-gradient(circle, rgba(255, 224, 128, 0.16) 0%, transparent 70%)",
                transform: `scale(${(1 + Math.sin(frame * 0.1) * 0.06).toFixed(3)})`,
              }}
            />

            {rightArt ? (
              <Img
                src={staticFile(rightArt)}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  filter: "drop-shadow(0 0 14px rgba(255, 220, 120, 0.22))",
                }}
              />
            ) : (
              <ChalkSvgArt
                icon={rightIcon}
                accent="#7CE8B5"
                points={rightPoints}
                frame={frame}
                startFrame={rightShowF}
                chalkFont={chalkFont}
              />
            )}

            {/* Animated floating Zzz only when using sleeping-experts art */}
            {rightArt && frame >= rightShowF + 14 ? (
              <svg
                width="610"
                height="470"
                viewBox="0 0 610 470"
                style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
              >
                {[
                  { bx: 84, by: 245, size: 22 },
                  { bx: 525, by: 235, size: 24 },
                ].map((pos, idx) => (
                  <g key={idx}>
                    {[0, 1, 2].map((k) => {
                      const dy = zFloat(k + idx * 2);
                      const op = Math.sin((dy / 52) * Math.PI) * 0.88;
                      return (
                        <text
                          key={k}
                          x={pos.bx + k * 14}
                          y={pos.by - dy}
                          fill="#9EE8D8"
                          fontSize={pos.size - k * 3}
                          fontFamily={chalkFont}
                          fontWeight="700"
                          opacity={op}
                        >
                          Z
                        </text>
                      );
                    })}
                  </g>
                ))}
              </svg>
            ) : null}

            {/* Floating Chalk Pill Tag (balanced visual weight with leftTag) */}
            <div
              style={{
                position: "absolute",
                top: 10,
                right: 12,
                padding: "7px 16px",
                borderRadius: 12,
                border: "2.5px solid rgba(124, 232, 181, 0.88)",
                color: "#9FF5CE",
                fontFamily: NOTEBOOK_THEME.fonts.sans,
                fontSize: 21,
                fontWeight: 800,
                background: "rgba(18, 46, 36, 0.90)",
                transform: "rotate(4deg)",
                boxShadow: "0 8px 20px rgba(0, 0, 0, 0.28)",
              }}
            >
              {rightTag}
            </div>

            {/* Stamp verdict */}
            <div style={{ position: "absolute", bottom: -16, left: 26 }}>
              <ImpactStamp
                text={stampText}
                startFrame={stampF}
                color="#7CE8B5"
                bg="rgba(18, 40, 32, 0.94)"
                rotateDeg={-5}
                fontSize={23}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Hand-Drawn Chalk Takeaway Banner */}
      <div
        style={{
          position: "absolute",
          left: 265,
          right: 265,
          bottom: 132,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          opacity: noteSpr,
          transform: `translateY(${interpolate(noteSpr, [0, 1], [16, 0])}px)`,
        }}
      >
        <div
          style={{
            padding: "12px 26px",
            borderRadius: 14,
            border: "2px dashed rgba(247, 243, 231, 0.42)",
            background: "rgba(18, 36, 29, 0.72)",
            color: "#FFF4D1",
            fontFamily: chalkFont,
            fontSize: isEn ? 23 : 28,
            fontWeight: 700,
            letterSpacing: isEn ? "0.02em" : "0.04em",
            textAlign: "center",
          }}
        >
          ✦ {bottomNote}
        </div>
      </div>
    </AbsoluteFill>
  );
};
