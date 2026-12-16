import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { TypewriterText } from "../components/MotionPrimitives";
import { NOTEBOOK_THEME } from "../theme";
import type { TimelineScene } from "../types";

interface KineticTitleProps {
  eyebrow?: string;
  headline?: string;
  subtitle?: string;
  accent?: "amber" | "green" | "blue" | "red";
  styleVariant?: "editorial" | "slanted";
}

const ACCENT_COLOR = {
  amber: "#F0B95A",
  green: "#67D9A7",
  blue: "#73A5FF",
  red: "#F06B59",
};

export const KineticTitleScene: React.FC<{ scene: TimelineScene }> = ({
  scene,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = (scene.props || {}) as KineticTitleProps;

  const eyebrow = p.eyebrow || scene.chapter || "CHAPTER";
  const headline = p.headline || scene.title || "架构革命";
  const subtitle = p.subtitle || scene.subtitle || "";
  const accent = ACCENT_COLOR[p.accent || "amber"];
  const isLight = scene.surface === "paper" || scene.surface === "scrapbook";

  const subRevealF = scene.cues.reveal_sub ?? Math.min(28, Math.round(scene.duration_frames * 0.4));

  const eyeSpr = spring({
    frame,
    fps,
    config: { damping: 16, stiffness: 180 },
  });
  const lineW = interpolate(frame, [10, 32], [0, 340], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const subSpr = spring({
    frame: Math.max(0, frame - subRevealF),
    fps,
    config: NOTEBOOK_THEME.springs.gentle,
  });

  if (p.styleVariant === "slanted") {
    const pop1 = spring({ frame, fps, config: { damping: 12, stiffness: 220, mass: 0.7 } });
    const pop2 = spring({
      frame: Math.max(0, frame - 10),
      fps,
      config: { damping: 12, stiffness: 220, mass: 0.7 },
    });
    return (
      <AbsoluteFill
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 18,
          transform: "skewY(-4deg)",
        }}
      >
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 30,
            fontWeight: 800,
            color: accent,
            letterSpacing: "0.14em",
            opacity: pop1,
            transform: `scale(${interpolate(pop1, [0, 1], [1.4, 1])})`,
          }}
        >
          {eyebrow}
        </div>
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.sans,
            fontSize: 94,
            fontWeight: 900,
            color: isLight ? "#1D2C38" : "#F8F4EA",
            letterSpacing: "0.02em",
            textShadow: isLight
              ? "0 8px 0 rgba(217, 119, 36, 0.22)"
              : "0 10px 30px rgba(0,0,0,0.45)",
            opacity: pop2,
            transform: `translateY(${interpolate(pop2, [0, 1], [40, 0])}px)`,
          }}
        >
          {headline}
        </div>
        {subtitle ? (
          <div
            style={{
              padding: "10px 26px",
              borderRadius: 12,
              background: accent,
              color: "#171C20",
              fontFamily: NOTEBOOK_THEME.fonts.sans,
              fontSize: 36,
              fontWeight: 800,
              opacity: subSpr,
              transform: `scale(${interpolate(subSpr, [0, 1], [0.85, 1])})`,
            }}
          >
            {subtitle}
          </div>
        ) : null}
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 26,
        padding: "0 140px",
      }}
    >
      <div
        style={{
          fontFamily: NOTEBOOK_THEME.fonts.mono,
          fontSize: 22,
          fontWeight: 700,
          letterSpacing: "0.24em",
          color: accent,
          opacity: eyeSpr,
          transform: `translateY(${interpolate(eyeSpr, [0, 1], [16, 0])}px)`,
        }}
      >
        {eyebrow}
      </div>

      <div
        style={{
          fontFamily: NOTEBOOK_THEME.fonts.serif,
          fontSize: 92,
          fontWeight: 800,
          color: isLight ? "#1F2328" : "#F5F1E6",
          letterSpacing: "0.04em",
          textAlign: "center",
          textShadow: isLight ? "none" : "0 10px 40px rgba(0,0,0,0.4)",
        }}
      >
        <TypewriterText
          text={headline}
          startFrame={4}
          charsPerFrame={0.65}
          cursorColor={accent}
        />
      </div>

      <div
        style={{
          width: lineW,
          height: 3,
          background: `linear-gradient(90deg, transparent, ${accent}, transparent)`,
        }}
      />

      {subtitle ? (
        <div
          style={{
            fontFamily: NOTEBOOK_THEME.fonts.sans,
            fontSize: 32,
            fontWeight: 500,
            color: isLight ? "#535A62" : "rgba(245, 241, 230, 0.78)",
            letterSpacing: "0.06em",
            textAlign: "center",
            opacity: subSpr,
            transform: `translateY(${interpolate(subSpr, [0, 1], [18, 0])}px)`,
          }}
        >
          {subtitle}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
