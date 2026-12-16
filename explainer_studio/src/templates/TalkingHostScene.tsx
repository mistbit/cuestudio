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
import {
  BoilingFrame,
  CountUpNumber,
  ImpactStamp,
  TypewriterText,
} from "../components/MotionPrimitives";
import { NOTEBOOK_THEME } from "../theme";
import type { TimelineScene } from "../types";

interface HostStatCard {
  label: string;
  value?: string;
  countTo?: number;
  countDecimals?: number;
  countSuffix?: string;
  sublabel?: string;
  tone?: "amber" | "green" | "blue" | "red";
  cue?: string;
  frame?: number;
}

interface TalkingHostProps {
  character?: string;
  eyebrow?: string;
  headline?: string;
  subhead?: string;
  bullets?: string[];
  stats?: HostStatCard[];
  callout?: string;
  stampText?: string;
  stampCue?: string;
  defaultPose?: "base" | "excited" | "think";
  poseCues?: Array<{ frame?: number; cue?: string; pose: "base" | "excited" | "think" }>;
}

const TONE_MAP = {
  amber: { accent: "#D97724", soft: "rgba(217, 119, 36, 0.14)", border: "rgba(217, 119, 36, 0.42)" },
  green: { accent: "#228562", soft: "rgba(34, 133, 98, 0.14)", border: "rgba(34, 133, 98, 0.42)" },
  blue: { accent: "#2B59C3", soft: "rgba(43, 89, 195, 0.14)", border: "rgba(43, 89, 195, 0.42)" },
  red: { accent: "#C94038", soft: "rgba(201, 64, 56, 0.14)", border: "rgba(201, 64, 56, 0.42)" },
};

function resolveMoodPose(mood?: string): "base" | "excited" | "think" | null {
  if (!mood) return null;
  const m = mood.toLowerCase();
  if (m === "excited" || m === "sparkle" || m === "proud" || m === "eureka") return "excited";
  if (m === "think" || m === "curious" || m === "shrug" || m === "sweat") return "think";
  if (m === "explain" || m === "base" || m === "point") return "base";
  return null;
}

export const TalkingHostScene: React.FC<{ scene: TimelineScene }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = (scene.props || {}) as TalkingHostProps;

  const character = p.character || "momo";
  const eyebrow = p.eyebrow || "AI 黑盒手记 · LIVE STUDIO";
  const headline = p.headline || scene.title || "万亿参数的开关魔术";
  const subhead = p.subhead || scene.subtitle || "";
  const stats = Array.isArray(p.stats) ? p.stats.slice(0, 2) : [];
  const bullets = Array.isArray(p.bullets)
    ? p.bullets.map((b) => String(b || "").trim()).filter(Boolean).slice(0, 4)
    : [];
  const callout = p.callout || "";
  const stampText = p.stampText || "";
  const stampFrame: number =
    (p.stampCue && typeof scene.cues[p.stampCue] === "number"
      ? scene.cues[p.stampCue]
      : undefined) ??
    (typeof scene.cues.emphasis === "number" ? scene.cues.emphasis : undefined) ??
    Math.round(scene.duration_frames * 0.62);

  // 1) Determine active pose from lines' mood + explicit poseCues
  let pose: "base" | "excited" | "think" = p.defaultPose || "base";
  for (const line of scene.lines) {
    if (frame >= line.start_frame) {
      const mapped = resolveMoodPose(line.mood);
      if (mapped) pose = mapped;
    }
  }
  if (Array.isArray(p.poseCues)) {
    for (const pc of p.poseCues) {
      const f =
        typeof pc.frame === "number"
          ? pc.frame
          : pc.cue && typeof scene.cues[pc.cue] === "number"
            ? scene.cues[pc.cue]
            : 0;
      if (frame >= f) pose = pc.pose;
    }
  }

  // 2) Audio-driven lip-sync amplitude (from precomputed 30fps voice_rms, with cadence fallback)
  let rms = 0;
  if (Array.isArray(scene.voice_rms) && scene.voice_rms.length > 0) {
    const idx = Math.min(scene.voice_rms.length - 1, Math.max(0, frame));
    rms = scene.voice_rms[idx] ?? 0;
  } else {
    // Fallback if rendered without voice_rms: check if inside an active spoken line
    const speaking = scene.lines.some(
      (l) => frame >= l.audio_start_frame && frame < l.audio_end_frame
    );
    rms = speaking ? 0.35 + 0.3 * Math.sin(frame * 0.85) : 0;
  }

  // Natural periodic blinking every ~3.6 seconds (4 frames duration)
  const blinkCycle = frame % 108;
  const isBlinking = blinkCycle >= 94 && blinkCycle <= 97 && rms < 0.36;

  let hostImage = `characters/${character}/host_base_closed.jpg`;
  if (pose === "excited") {
    hostImage =
      rms >= 0.15
        ? `characters/${character}/host_excited_open.jpg`
        : `characters/${character}/host_excited_closed.jpg`;
  } else if (pose === "think") {
    hostImage =
      rms >= 0.14
        ? `characters/${character}/host_think_open.jpg`
        : `characters/${character}/host_base_closed.jpg`;
  } else {
    if (isBlinking) {
      hostImage = `characters/${character}/host_base_blink.jpg`;
    } else if (rms >= 0.48) {
      hostImage = `characters/${character}/host_base_wide.jpg`;
    } else if (rms >= 0.14) {
      hostImage = `characters/${character}/host_base_open.jpg`;
    } else {
      hostImage = `characters/${character}/host_base_closed.jpg`;
    }
  }

  // Subtle breathing camera push-in so frame feels alive like anime sakuga
  const camScale = interpolate(
    frame,
    [0, Math.max(30, scene.duration_frames)],
    [1.0, 1.038],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );
  const camY = Math.sin(frame * 0.04) * 2.2;

  const panelEnter = spring({
    frame: Math.max(0, frame - 8),
    fps,
    config: { damping: 18, stiffness: 150, mass: 0.85 },
  });

  // Floating sunlit dust motes on the left window beam
  const dustMotes = [
    { x: 160, y: 240, r: 4.5, spd: 0.025, phase: 0.2 },
    { x: 290, y: 170, r: 3.2, spd: 0.032, phase: 1.4 },
    { x: 380, y: 310, r: 5.0, spd: 0.021, phase: 2.8 },
    { x: 240, y: 420, r: 3.8, spd: 0.029, phase: 4.1 },
    { x: 460, y: 210, r: 3.0, spd: 0.036, phase: 5.0 },
  ];

  return (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: "#1F1A16" }}>
      {/* Locked full-bleed anime desk studio with gentle breathing zoom */}
      <AbsoluteFill
        style={{
          transformOrigin: "40% 42%",
          transform: `scale(${camScale.toFixed(4)}) translateY(${camY.toFixed(2)}px)`,
        }}
      >
        <Img
          src={staticFile(hostImage)}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
          }}
        />
      </AbsoluteFill>

      {/* Animated warm sunlight dust particles */}
      <svg
        width="1920"
        height="1080"
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        {dustMotes.map((m, i) => {
          const dx = Math.sin(frame * m.spd + m.phase) * 24;
          const dy = Math.cos(frame * m.spd * 0.8 + m.phase) * 18 - (frame * 0.15) % 60;
          const op = 0.28 + 0.32 * Math.sin(frame * 0.06 + m.phase);
          return (
            <circle
              key={i}
              cx={m.x + dx}
              cy={m.y + dy}
              r={m.r}
              fill="#FFF4D1"
              opacity={op}
            />
          );
        })}
      </svg>

      {/* Subtle warm vignette at bottom for subtitle legibility */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 190,
          background:
            "linear-gradient(180deg, rgba(20,16,12,0) 0%, rgba(20,16,12,0.42) 100%)",
          pointerEvents: "none",
        }}
      />

      {/* Right-Side Clean Wall Editorial HUD Overlay (x: 1150..1850) */}
      <div
        style={{
          position: "absolute",
          top: 112,
          right: 68,
          width: 680,
          display: "flex",
          flexDirection: "column",
          gap: 20,
          opacity: panelEnter,
          transform: `translateX(${interpolate(panelEnter, [0, 1], [42, 0])}px)`,
        }}
      >
        {/* Eyebrow + Kinetic Headline */}
        <div
          style={{
            padding: "24px 28px",
            borderRadius: 20,
            background: "rgba(253, 250, 243, 0.94)",
            border: "2px solid rgba(130, 102, 72, 0.28)",
            boxShadow: "0 18px 42px rgba(42, 28, 14, 0.16)",
          }}
        >
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              fontFamily: NOTEBOOK_THEME.fonts.mono,
              fontSize: 13,
              fontWeight: 700,
              color: "#C85A32",
              letterSpacing: "0.08em",
              marginBottom: 10,
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: rms > 0.14 ? "#E04F33" : "#C85A32",
                boxShadow: rms > 0.14 ? "0 0 10px #E04F33" : "none",
              }}
            />
            {eyebrow}
          </div>

          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.serif,
              fontSize: 40,
              fontWeight: 800,
              lineHeight: 1.24,
              color: "#1F1B16",
              marginBottom: subhead ? 10 : 0,
            }}
          >
            <TypewriterText
              text={headline}
              startFrame={10}
              charsPerFrame={0.85}
              cursorColor="#D97724"
            />
          </div>

          {subhead ? (
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.sans,
                fontSize: 19,
                lineHeight: 1.5,
                color: "#574B3E",
              }}
            >
              {subhead}
            </div>
          ) : null}
        </div>

        {/* Optional Agenda / Briefing Rundown Bullets */}
        {bullets.length > 0 ? (
          <div
            style={{
              padding: "16px 22px",
              borderRadius: 18,
              background: "rgba(255, 252, 246, 0.93)",
              border: "1.8px solid rgba(130, 102, 72, 0.28)",
              boxShadow: "0 14px 30px rgba(42, 28, 14, 0.14)",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            {bullets.map((item, idx) => {
              const bSpr = spring({
                frame: Math.max(0, frame - (16 + idx * 14)),
                fps,
                config: { damping: 16, stiffness: 160 },
              });
              return (
                <div
                  key={idx}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    opacity: bSpr,
                    transform: `translateX(${interpolate(bSpr, [0, 1], [18, 0])}px)`,
                  }}
                >
                  <span
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 8,
                      background: idx === 0 ? "#D97724" : "rgba(217, 119, 36, 0.16)",
                      color: idx === 0 ? "#FFF9F0" : "#B55A16",
                      fontFamily: NOTEBOOK_THEME.fonts.mono,
                      fontSize: 14,
                      fontWeight: 800,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {String(idx + 1).padStart(2, "0")}
                  </span>
                  <span
                    style={{
                      fontFamily: NOTEBOOK_THEME.fonts.sans,
                      fontSize: 19,
                      fontWeight: 700,
                      color: "#27211B",
                      lineHeight: 1.35,
                    }}
                  >
                    {item}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Dynamic Stat Cards wrapped with boiling-sketch highlight */}
        {stats.length > 0 ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: stats.length >= 2 ? "1fr 1fr" : "1fr",
              gap: 16,
            }}
          >
            {stats.map((st, idx) => {
              const triggerF =
                typeof st.frame === "number"
                  ? st.frame
                  : st.cue && typeof scene.cues[st.cue] === "number"
                    ? scene.cues[st.cue]
                    : 18 + idx * 24;
              const spr = spring({
                frame: Math.max(0, frame - triggerF),
                fps,
                config: { damping: 14, stiffness: 200, mass: 0.7 },
              });
              const tone = TONE_MAP[st.tone || (idx === 0 ? "amber" : "green")];
              const cardW = stats.length >= 2 ? 332 : 680;
              return (
                <div
                  key={idx}
                  style={{
                    opacity: spr,
                    transform: `translateY(${interpolate(spr, [0, 1], [24, 0])}px) scale(${interpolate(spr, [0, 1], [0.92, 1])})`,
                  }}
                >
                  <BoilingFrame
                    width={cardW}
                    height={162}
                    stroke={tone.accent}
                    strokeWidth={2.8}
                    roughness={1.6}
                    boilStep={5}
                  >
                    <div
                      style={{
                        width: "100%",
                        height: "100%",
                        padding: "18px 20px",
                        boxSizing: "border-box",
                        background: "rgba(255, 252, 246, 0.94)",
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "space-between",
                      }}
                    >
                      <div
                        style={{
                          fontFamily: NOTEBOOK_THEME.fonts.mono,
                          fontSize: 14,
                          fontWeight: 700,
                          color: "#6B5E50",
                          letterSpacing: "0.04em",
                        }}
                      >
                        {st.label}
                      </div>
                      <div
                        style={{
                          fontFamily: NOTEBOOK_THEME.fonts.mono,
                          fontSize: 46,
                          fontWeight: 800,
                          color: tone.accent,
                          lineHeight: 1.05,
                        }}
                      >
                        {typeof st.countTo === "number" ? (
                          <CountUpNumber
                            to={st.countTo}
                            decimals={st.countDecimals ?? 0}
                            suffix={st.countSuffix ?? ""}
                            startFrame={triggerF}
                            durationFrames={28}
                          />
                        ) : (
                          st.value || ""
                        )}
                      </div>
                      {st.sublabel ? (
                        <div
                          style={{
                            fontFamily: NOTEBOOK_THEME.fonts.sans,
                            fontSize: 15,
                            fontWeight: 600,
                            color: "#4C4339",
                          }}
                        >
                          {st.sublabel}
                        </div>
                      ) : null}
                    </div>
                  </BoilingFrame>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Bottom Insight Callout + Impact Stamp */}
        {callout ? (
          <div
            style={{
              position: "relative",
              padding: "18px 24px",
              borderRadius: 16,
              background: "rgba(31, 35, 40, 0.88)",
              border: "1.5px solid rgba(240, 185, 90, 0.42)",
              boxShadow: "0 14px 32px rgba(0, 0, 0, 0.24)",
              color: "#FAF6EE",
              fontFamily: NOTEBOOK_THEME.fonts.sans,
              fontSize: 21,
              fontWeight: 600,
              lineHeight: 1.48,
              opacity: spring({
                frame: Math.max(0, frame - Math.round(scene.duration_frames * 0.42)),
                fps,
                config: NOTEBOOK_THEME.springs.gentle,
              }),
            }}
          >
            {callout}
            {stampText ? (
              <div style={{ position: "absolute", right: -12, bottom: -32 }}>
                <ImpactStamp
                  text={stampText}
                  startFrame={stampFrame}
                  color="#F2B84B"
                  bg="rgba(24, 28, 34, 0.92)"
                  rotateDeg={-6}
                  fontSize={22}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
