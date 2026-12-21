import React, { useMemo } from "react";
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
import {
  CHARACTER_RIGS,
  type HostPose,
  type PoseKeyframe,
  sampleVoiceRms,
  solveHostRigMotion,
} from "../characters/momoRig";
import { NOTEBOOK_THEME } from "../theme";
import { useStudioLang } from "../language";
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

function resolveMoodPose(mood?: string): HostPose | null {
  if (!mood) return null;
  const m = mood.toLowerCase();
  if (m === "excited" || m === "sparkle" || m === "proud" || m === "eureka") return "excited";
  if (m === "think" || m === "curious" || m === "shrug" || m === "sweat") return "think";
  if (m === "explain" || m === "base" || m === "point") return "base";
  return null;
}

/** Infer subtle natural gesture poses from punctuation/keywords only when a line has no explicit mood. */
function inferLineGesturePose(text: string, lineIdx: number, totalLines: number): HostPose | null {
  const t = String(text || "").trim();
  const lower = t.toLowerCase();
  if (!t) return null;
  if (
    t.includes("？") ||
    t.includes("?") ||
    t.startsWith("为什么") ||
    t.startsWith("可是") ||
    t.startsWith("但是") ||
    lower.startsWith("why ") ||
    lower.startsWith("how ") ||
    lower.startsWith("what ") ||
    lower.startsWith("wait") ||
    lower.startsWith("but ")
  ) {
    return "think";
  }
  if (
    t.includes("！") ||
    t.includes("!") ||
    t.includes("其实") ||
    t.includes("核心") ||
    t.includes("关键") ||
    t.includes("真正") ||
    lower.includes("actually") ||
    lower.includes("the key") ||
    lower.includes("core idea") ||
    lower.includes("secret") ||
    (totalLines >= 3 && lineIdx === totalLines - 1)
  ) {
    return "excited";
  }
  return "base";
}

function buildPoseKeyframes(scene: TimelineScene, p: TalkingHostProps): PoseKeyframe[] {
  const defaultPose: HostPose = p.defaultPose || "base";
  const kfs: PoseKeyframe[] = [{ frame: 0, pose: defaultPose }];

  const hasExplicitMoods = scene.lines.some((l) => resolveMoodPose(l.mood) !== null);
  const hasExplicitPoseCues = Array.isArray(p.poseCues) && p.poseCues.length > 0;

  for (let i = 0; i < scene.lines.length; i++) {
    const line = scene.lines[i];
    const mapped = resolveMoodPose(line.mood);
    if (mapped) {
      kfs.push({ frame: Math.max(0, line.start_frame), pose: mapped });
    } else if (!hasExplicitMoods && !hasExplicitPoseCues && scene.lines.length >= 2) {
      const inferred = inferLineGesturePose(line.text, i, scene.lines.length);
      if (inferred) {
        // Don't switch gestures faster than ~2.5s so arms feel calm and deliberate
        const prev = kfs[kfs.length - 1];
        if (inferred !== prev.pose && line.start_frame - prev.frame >= 65) {
          kfs.push({ frame: Math.max(0, line.start_frame), pose: inferred });
        }
      }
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
      kfs.push({ frame: Math.max(0, f), pose: pc.pose });
    }
  }

  return kfs;
}

export const TalkingHostScene: React.FC<{ scene: TimelineScene }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const isEn = useStudioLang() === "en";
  const p = (scene.props || {}) as TalkingHostProps;

  const character = p.character || "momo";
  const eyebrow = p.eyebrow || (isEn ? "AI BLACKBOX NOTES · LIVE STUDIO" : "AI 黑盒手记 · LIVE STUDIO");
  const headline = p.headline || scene.title || (isEn ? "Inside the Black Box" : "万亿参数的开关魔术");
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

  // 1) Build pose timeline (memoized!) & solve 2.5D layered rig (or fallback to legacy flat frames)
  const rig = CHARACTER_RIGS[character];
  const poseKeyframes = useMemo(() => buildPoseKeyframes(scene, p), [scene, p]);
  const rigState = rig ? solveHostRigMotion(scene, frame, fps, poseKeyframes, rig) : null;

  // Legacy flat-frame fallback for custom characters without a 2.5D rig/
  const rms = rigState ? rigState.rms : sampleVoiceRms(scene, frame);
  let legacyHostImage = `characters/${character}/host_base_closed.jpg`;
  if (!rig) {
    let pose: HostPose = poseKeyframes[0]?.pose ?? "base";
    for (const kf of poseKeyframes) {
      if (frame >= kf.frame) pose = kf.pose;
    }
    const blinkCycle = frame % 108;
    const isBlinking = blinkCycle >= 94 && blinkCycle <= 97 && rms < 0.36;
    if (pose === "excited") {
      legacyHostImage =
        rms >= 0.15
          ? `characters/${character}/host_excited_open.jpg`
          : `characters/${character}/host_excited_closed.jpg`;
    } else if (pose === "think") {
      legacyHostImage =
        rms >= 0.14
          ? `characters/${character}/host_think_open.jpg`
          : `characters/${character}/host_base_closed.jpg`;
    } else if (isBlinking) {
      legacyHostImage = `characters/${character}/host_base_blink.jpg`;
    } else if (rms >= 0.48) {
      legacyHostImage = `characters/${character}/host_base_wide.jpg`;
    } else if (rms >= 0.14) {
      legacyHostImage = `characters/${character}/host_base_open.jpg`;
    }
  }

  // Gentle cinematic camera breathing (100% locked room; body & head move independently!)
  const camScale = interpolate(
    frame,
    [0, Math.max(30, scene.duration_frames)],
    [1.0, 1.032],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );
  const camX = Math.sin(frame * 0.017) * 3.0;
  const camY = Math.sin(frame * 0.025) * 1.4;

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
      {/* 2.5D Layered Articulated Anime Studio (or legacy flat-still fallback) */}
      <AbsoluteFill
        style={{
          transformOrigin: "44% 44%",
          transform: `scale(${camScale.toFixed(4)}) translate3d(${camX.toFixed(2)}px, ${camY.toFixed(2)}px, 0)`,
        }}
      >
        {rig && rigState ? (
          <>
            {/* Layer 0: 100% static sunlit studio room backdrop (zero flicker ever) */}
            <Img
              src={staticFile(`${rig.basePath}/${rig.bg.file}`)}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: 1920,
                height: 1080,
                display: "block",
              }}
            />

            {/* Layer 1: Independent breathing torso + smooth crossfaded arms/poses.
                All pose <Img> layers stay permanently mounted to avoid Remotion delayRender() on frame jumps! */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                transformOrigin: `${rig.bodyAnchor.x}px ${rig.bodyAnchor.y}px`,
                transform: `translate3d(0, ${rigState.bodyShiftY.toFixed(2)}px, 0) rotate(${rigState.bodyRotateDeg.toFixed(3)}deg) scale(${rigState.bodyScaleX.toFixed(4)}, ${rigState.bodyScaleY.toFixed(4)})`,
              }}
            >
              {(["base", "excited", "think"] as const).map((poseKey) => {
                const box = rig.bodies[poseKey];
                const layerIdx = rigState.bodyLayers.findIndex((bl) => bl.pose === poseKey);
                const bl = layerIdx >= 0 ? rigState.bodyLayers[layerIdx] : null;
                const active = bl !== null && bl.opacity > 0.004;
                return (
                  <Img
                    key={poseKey}
                    src={staticFile(`${rig.basePath}/${box.file}`)}
                    style={{
                      position: "absolute",
                      left: box.x,
                      top: box.y,
                      width: box.w,
                      height: box.h,
                      opacity: active ? bl.opacity : 0,
                      visibility: active ? "visible" : "hidden",
                      zIndex: layerIdx >= 0 ? layerIdx + 1 : 0,
                      transform:
                        active && Math.abs(bl.translateY) > 0.05
                          ? `translateY(${bl.translateY.toFixed(2)}px)`
                          : undefined,
                      display: "block",
                    }}
                  />
                );
              })}
            </div>

            {/* Layer 2: Articulated Head pivoting at neck + nested pixel-locked Eyes & Mouth */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                transformOrigin: `${rig.neckPivot.x}px ${rig.neckPivot.y}px`,
                transform: `translate3d(${rigState.headTranslateX.toFixed(2)}px, ${rigState.headTranslateY.toFixed(2)}px, 0) rotate(${rigState.headRotateDeg.toFixed(3)}deg)`,
              }}
            >
              {/* Authentic hand-painted base head (open eyes + original closed smile) */}
              <Img
                src={staticFile(`${rig.basePath}/${rig.head.file}`)}
                style={{
                  position: "absolute",
                  left: rig.head.x,
                  top: rig.head.y,
                  width: rig.head.w,
                  height: rig.head.h,
                  display: "block",
                }}
              />

              {/* Nested Layer 2a: Pre-mounted 100%-opaque cel eye blink patches (zero delayRender churn) */}
              {(["half", "closed"] as const).map((eyeKey) => {
                const box = rig.eyes[eyeKey];
                const active = rigState.eyeState === eyeKey;
                return (
                  <Img
                    key={eyeKey}
                    src={staticFile(`${rig.basePath}/${box.file}`)}
                    style={{
                      position: "absolute",
                      left: box.x,
                      top: box.y,
                      width: box.w,
                      height: box.h,
                      opacity: active ? 1 : 0,
                      visibility: active ? "visible" : "hidden",
                      display: "block",
                    }}
                  />
                );
              })}

              {/* Nested Layer 2b: Pre-mounted 100%-opaque cel mouths (eliminates ~80% per-frame delayRender!) */}
              {(["small", "open", "wide", "o"] as const).map((mouthKey) => {
                const box = rig.mouths[mouthKey];
                const active = rigState.mouthShape === mouthKey;
                return (
                  <Img
                    key={mouthKey}
                    src={staticFile(`${rig.basePath}/${box.file}`)}
                    style={{
                      position: "absolute",
                      left: box.x,
                      top: box.y,
                      width: box.w,
                      height: box.h,
                      opacity: active ? 1 : 0,
                      visibility: active ? "visible" : "hidden",
                      display: "block",
                    }}
                  />
                );
              })}
            </div>

            {/* Layer 3: Pre-mounted chin-cradling thinking fingers overlay */}
            <Img
              src={staticFile(`${rig.basePath}/${rig.thinkHand.file}`)}
              style={{
                position: "absolute",
                left: rig.thinkHand.x,
                top: rig.thinkHand.y,
                width: rig.thinkHand.w,
                height: rig.thinkHand.h,
                opacity: rigState.thinkHandOpacity > 0.005 ? rigState.thinkHandOpacity : 0,
                visibility: rigState.thinkHandOpacity > 0.005 ? "visible" : "hidden",
                transform: `translateY(${rigState.thinkHandTranslateY.toFixed(2)}px)`,
                display: "block",
              }}
            />

            {/* Layer 4: Foreground silver laptop screen lid (natural sleeve occlusion) */}
            <Img
              src={staticFile(`${rig.basePath}/${rig.fgLaptop.file}`)}
              style={{
                position: "absolute",
                left: rig.fgLaptop.x,
                top: rig.fgLaptop.y,
                width: rig.fgLaptop.w,
                height: rig.fgLaptop.h,
                display: "block",
              }}
            />
          </>
        ) : (
          <Img
            src={staticFile(legacyHostImage)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
            }}
          />
        )}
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
              <div style={{ position: "absolute", right: 6, bottom: -56 }}>
                <ImpactStamp
                  text={stampText}
                  startFrame={stampFrame}
                  color="#F2B84B"
                  bg="rgba(24, 28, 34, 0.94)"
                  rotateDeg={-5}
                  fontSize={21}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
