import React, { useMemo } from "react";
import {
  Img,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import rough from "roughjs";
import type { SceneMascotConfig, TimelineScene } from "../types";
import { NOTEBOOK_THEME } from "../theme";

export type MascotMood = "point" | "sweat" | "sparkle" | "shrug";

/**
 * Hand-drawn boiling-line border ("on threes" cel-animation jitter) using Rough.js SVG paths.
 * Deterministic per frame so headless Remotion renders cleanly without flicker artifacts.
 */
export const BoilingFrame: React.FC<{
  width: number;
  height: number;
  stroke?: string;
  strokeWidth?: number;
  roughness?: number;
  bowing?: number;
  boilStep?: number;
  fill?: string;
  borderRadius?: number;
  padding?: number;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}> = ({
  width,
  height,
  stroke = "#2A241E",
  strokeWidth = 3.2,
  roughness = 2.1,
  bowing = 1.4,
  boilStep = 4,
  fill,
  padding = 0,
  style,
  children,
}) => {
  const frame = useCurrentFrame();
  // Cycle a 3-frame classic cel-boiling loop precomputed ONCE in useMemo
  // (avoids ~0% memo hit rate under Remotion's interleaved multi-tab frame pool!).
  const boilSlot = Math.floor(frame / Math.max(1, boilStep)) % 3;

  const pathFrames = useMemo(() => {
    const gen = rough.generator();
    const inset = Math.max(4, strokeWidth + 2);
    const rw = Math.max(8, width - inset * 2);
    const rh = Math.max(8, height - inset * 2);
    return [100, 101, 102].map((seed) => {
      const drawable = gen.rectangle(inset, inset, rw, rh, {
        seed,
        roughness,
        bowing,
        stroke,
        strokeWidth,
        fill: fill || undefined,
        fillStyle: fill ? "solid" : undefined,
      });
      return gen.toPaths(drawable);
    });
  }, [width, height, roughness, bowing, stroke, strokeWidth, fill]);
  const paths = pathFrames[boilSlot];

  return (
    <div
      style={{
        position: "relative",
        width,
        height,
        boxSizing: "border-box",
        ...style,
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: Math.max(6, strokeWidth + 4) + padding,
          overflow: "hidden",
          borderRadius: 10,
        }}
      >
        {children}
      </div>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          overflow: "visible",
        }}
      >
        {paths.map((p, idx) => (
          <path
            key={idx}
            d={p.d}
            stroke={p.stroke}
            strokeWidth={p.strokeWidth}
            fill={p.fill}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </svg>
    </div>
  );
};

/**
 * Rough hand-drawn boiling underline or highlight box for annotations.
 */
export const BoilingSketchBox: React.FC<{
  width: number;
  height: number;
  startFrame: number;
  color?: string;
  strokeWidth?: number;
  style?: React.CSSProperties;
}> = ({
  width,
  height,
  startFrame,
  color = "#C84B31",
  strokeWidth = 3.5,
  style,
}) => {
  const frame = useCurrentFrame();
  const boilSlot = Math.floor(frame / 4) % 3;
  const pathFrames = useMemo(() => {
    const gen = rough.generator();
    const rw = Math.max(8, width - 8);
    const rh = Math.max(8, height - 8);
    return [700, 701, 702].map((seed) => {
      const drawable = gen.rectangle(4, 4, rw, rh, {
        seed,
        roughness: 2.2,
        bowing: 1.6,
        stroke: color,
        strokeWidth,
      });
      return gen.toPaths(drawable);
    });
  }, [width, height, color, strokeWidth]);
  const paths = pathFrames[boilSlot];

  if (frame < startFrame) return null;
  const progress = interpolate(frame, [startFrame, startFrame + 14], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const totalPerim = (width + height) * 2.5;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{
        position: "absolute",
        pointerEvents: "none",
        overflow: "visible",
        ...style,
      }}
    >
      {paths.map((p, idx) => (
        <path
          key={idx}
          d={p.d}
          stroke={p.stroke}
          strokeWidth={p.strokeWidth}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={totalPerim}
          strokeDashoffset={totalPerim * (1 - progress)}
        />
      ))}
    </svg>
  );
};

export interface CameraKeyframe {
  frame: number;
  /** World X coordinate centered in viewport */
  x: number;
  /** World Y coordinate centered in viewport */
  y: number;
  scale: number;
  rotateDeg?: number;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * 2.5D Virtual Camera Rig: smoothly pans, tilts, and zooms across a large world canvas.
 */
export const CameraStage: React.FC<{
  worldWidth: number;
  worldHeight: number;
  keyframes: CameraKeyframe[];
  viewportWidth?: number;
  viewportHeight?: number;
  ambientDrift?: boolean;
  children: React.ReactNode;
}> = ({
  worldWidth,
  worldHeight,
  keyframes,
  viewportWidth = 1920,
  viewportHeight = 1080,
  ambientDrift = true,
  children,
}) => {
  const frame = useCurrentFrame();
  const sorted = useMemo(
    () => [...keyframes].sort((a, b) => a.frame - b.frame),
    [keyframes]
  );

  let cx = worldWidth / 2;
  let cy = worldHeight / 2;
  let scale = 1;
  let rot = 0;

  if (sorted.length === 1) {
    cx = sorted[0].x;
    cy = sorted[0].y;
    scale = sorted[0].scale;
    rot = sorted[0].rotateDeg ?? 0;
  } else if (sorted.length > 1) {
    if (frame <= sorted[0].frame) {
      cx = sorted[0].x;
      cy = sorted[0].y;
      scale = sorted[0].scale;
      rot = sorted[0].rotateDeg ?? 0;
    } else if (frame >= sorted[sorted.length - 1].frame) {
      const last = sorted[sorted.length - 1];
      cx = last.x;
      cy = last.y;
      scale = last.scale;
      rot = last.rotateDeg ?? 0;
    } else {
      for (let i = 0; i < sorted.length - 1; i += 1) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (frame >= a.frame && frame <= b.frame) {
          const span = Math.max(1, b.frame - a.frame);
          const u = easeInOutCubic((frame - a.frame) / span);
          cx = a.x + (b.x - a.x) * u;
          cy = a.y + (b.y - a.y) * u;
          scale = a.scale + (b.scale - a.scale) * u;
          rot = (a.rotateDeg ?? 0) + ((b.rotateDeg ?? 0) - (a.rotateDeg ?? 0)) * u;
          break;
        }
      }
    }
  }

  // Gentle organic breathing handheld camera drift
  const driftX = ambientDrift ? Math.sin(frame * 0.025) * 4 : 0;
  const driftY = ambientDrift ? Math.cos(frame * 0.019) * 3 : 0;
  const driftScale = ambientDrift ? 1 + Math.sin(frame * 0.015) * 0.004 : 1;
  const finalScale = scale * driftScale;

  const tx = viewportWidth / 2 - cx * finalScale + driftX;
  const ty = viewportHeight / 2 - cy * finalScale + driftY;

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: worldWidth,
          height: worldHeight,
          transformOrigin: "0 0",
          transform: `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${finalScale.toFixed(4)}) rotate(${rot.toFixed(3)}deg)`,
          willChange: "transform",
        }}
      >
        {children}
      </div>
    </div>
  );
};

/**
 * Typewriter kinetic text with blinking block cursor.
 */
export const TypewriterText: React.FC<{
  text: string;
  startFrame?: number;
  charsPerFrame?: number;
  showCursor?: boolean;
  cursorColor?: string;
  keepCursorAfterDone?: boolean;
  style?: React.CSSProperties;
}> = ({
  text,
  startFrame = 0,
  charsPerFrame = 0.75,
  showCursor = true,
  cursorColor = "#E8B959",
  keepCursorAfterDone = false,
  style,
}) => {
  const frame = useCurrentFrame();
  const elapsed = Math.max(0, frame - startFrame);
  const chars = Array.from(text);
  const visibleCount = Math.min(chars.length, Math.floor(elapsed * charsPerFrame));
  const doneFrame = startFrame + Math.ceil(chars.length / Math.max(0.05, charsPerFrame));
  const done = visibleCount >= chars.length;
  const framesSinceDone = Math.max(0, frame - doneFrame);

  // Stop blinking calmly after ~1.2s (36 frames) once finished so editorial cards stay clean,
  // unless caller explicitly asks to keep blinking (e.g., terminal prompt).
  const cursorActive =
    showCursor && (!done || keepCursorAfterDone || framesSinceDone < 36);
  const cursorOpacity =
    cursorActive && (!done || Math.floor(framesSinceDone / 12) % 2 === 0) ? 1 : 0;

  return (
    <span style={style}>
      {chars.slice(0, visibleCount).join("")}
      {showCursor ? (
        <span
          style={{
            display: "inline-block",
            position: "relative",
            width: 0,
            height: "0.9em",
            verticalAlign: "-0.08em",
            pointerEvents: "none",
          }}
        >
          <span
            style={{
              position: "absolute",
              left: "0.12em",
              top: 0,
              width: "0.38em",
              height: "0.9em",
              backgroundColor: cursorColor,
              borderRadius: 2,
              opacity: cursorOpacity,
            }}
          />
        </span>
      ) : null}
    </span>
  );
};

/**
 * Animated number roll-up counter (supports decimals, comma grouping, suffix).
 */
export const CountUpNumber: React.FC<{
  from?: number;
  to: number;
  startFrame: number;
  durationFrames?: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  comma?: boolean;
  style?: React.CSSProperties;
}> = ({
  from = 0,
  to,
  startFrame,
  durationFrames = 26,
  decimals = 0,
  prefix = "",
  suffix = "",
  comma = true,
  style,
}) => {
  const frame = useCurrentFrame();
  const raw = interpolate(
    frame,
    [startFrame, startFrame + Math.max(1, durationFrames)],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );
  const eased = 1 - Math.pow(1 - raw, 3);
  const val = from + (to - from) * eased;
  const formatted = comma
    ? val.toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })
    : val.toFixed(decimals);

  return (
    <span style={style}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
};

/**
 * High-impact rubber stamp slamming into place with crisp editorial styling.
 */
export const ImpactStamp: React.FC<{
  text: string;
  startFrame: number;
  color?: string;
  bg?: string;
  rotateDeg?: number;
  fontSize?: number;
  style?: React.CSSProperties;
}> = ({
  text,
  startFrame,
  color = "#D94E3B",
  bg = "rgba(217, 78, 59, 0.08)",
  rotateDeg = -7,
  fontSize = 30,
  style,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (frame < startFrame) return null;

  const spr = spring({
    frame: frame - startFrame,
    fps,
    config: { damping: 12, stiffness: 280, mass: 0.6 },
  });
  const scale = interpolate(spr, [0, 1], [2.1, 1]);
  const opacity = interpolate(spr, [0, 0.35, 1], [0, 1, 1]);

  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "10px 24px",
        border: `4px solid ${color}`,
        borderRadius: 10,
        backgroundColor: bg,
        color,
        fontFamily: NOTEBOOK_THEME.fonts.mono,
        fontWeight: 800,
        fontSize,
        letterSpacing: "0.08em",
        boxShadow: `0 10px 28px rgba(0,0,0,0.22), inset 0 0 0 2px rgba(255,255,255,0.22)`,
        transform: `rotate(${rotateDeg}deg) scale(${scale.toFixed(3)})`,
        opacity,
        userSelect: "none",
        ...style,
      }}
    >
      {text}
    </div>
  );
};

const MOOD_TO_CHIBI: Record<string, MascotMood> = {
  point: "point",
  explain: "point",
  sweat: "sweat",
  panic: "sweat",
  warning: "sweat",
  sparkle: "sparkle",
  excited: "sparkle",
  proud: "sparkle",
  eureka: "sparkle",
  shrug: "shrug",
  think: "shrug",
  curious: "shrug",
};

/**
 * Corner Q-version Chibi reaction sticker layer that reacts to scene cues & spoken line moods.
 */
export const MascotOverlay: React.FC<{
  scene: TimelineScene;
  config: SceneMascotConfig;
}> = ({ scene, config }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  if (config.enabled === false) return null;

  const character = config.character || "momo";
  const pos = (config.position || "bottom-right").replace("_", "-");
  const scale = config.scale ?? 1.0;

  // Determine active mood & optional bubble from cues or line mood
  let activeMood: MascotMood = config.defaultMood || config.defaultPose || "point";
  let activeBubble = "";
  let changeFrame = 6;

  // 1) Check line moods
  for (const line of scene.lines) {
    if (frame >= line.start_frame && line.mood) {
      const mapped = MOOD_TO_CHIBI[line.mood.toLowerCase()];
      if (mapped) {
        activeMood = mapped;
        changeFrame = line.start_frame;
      }
    }
  }

  // 2) Explicit mascot cues override (supports both `cues` and `moodCues`)
  const explicitCues = [
    ...(Array.isArray(config.cues) ? config.cues : []),
    ...(Array.isArray(config.moodCues)
      ? config.moodCues.map((mc) => ({
          cue: mc.cue,
          frame: mc.frame,
          mood: mc.pose,
          bubble: mc.bubble,
        }))
      : []),
  ];
  if (explicitCues.length > 0) {
    for (const item of explicitCues) {
      const triggerFrame =
        typeof item.frame === "number"
          ? item.frame
          : item.cue && typeof scene.cues[item.cue] === "number"
            ? scene.cues[item.cue]
            : 0;
      if (frame >= triggerFrame) {
        activeMood = item.mood;
        activeBubble = item.bubble || "";
        changeFrame = triggerFrame;
      }
    }
  }

  const enterSpr = spring({
    frame: Math.max(0, frame - 4),
    fps,
    config: { damping: 14, stiffness: 180, mass: 0.75 },
  });
  const popSpr = spring({
    frame: Math.max(0, frame - changeFrame),
    fps,
    config: { damping: 12, stiffness: 240, mass: 0.6 },
  });

  // Check if speaker is currently talking for subtle bounce
  const rms = scene.voice_rms?.[frame] ?? 0;
  const talkBounce = rms > 0.14 ? Math.sin(frame * 0.55) * 3.5 : 0;
  const idleFloat = Math.sin(frame * 0.08) * 3.0;
  const rotWiggle =
    activeMood === "sweat"
      ? Math.sin(frame * 0.85) * 3.2
      : Math.sin(frame * 0.07) * 1.4;

  const size = Math.round(255 * scale);
  const popScale = interpolate(popSpr, [0, 0.5, 1], [0.88, 1.06, 1.0]);
  const slideY = interpolate(enterSpr, [0, 1], [140, 0]);

  const usedMoods = useMemo(() => {
    const initialMood: MascotMood = config.defaultMood || config.defaultPose || "point";
    const set = new Set<MascotMood>([initialMood]);
    for (const ln of scene.lines || []) {
      if (ln.mood) {
        const mapped = MOOD_TO_CHIBI[ln.mood.toLowerCase()];
        if (mapped) set.add(mapped);
      }
    }
    if (Array.isArray(config.cues)) {
      for (const item of config.cues) {
        if (item && item.mood) set.add(item.mood);
      }
    }
    if (Array.isArray(config.moodCues)) {
      for (const item of config.moodCues) {
        if (item && item.pose) set.add(item.pose);
      }
    }
    return Array.from(set);
  }, [config.defaultMood, config.defaultPose, config.cues, config.moodCues, scene.lines]);

  return (
    <div
      style={{
        position: "absolute",
        bottom: pos === "top-right" ? undefined : 92,
        top: pos === "top-right" ? 86 : undefined,
        right: pos === "bottom-left" ? undefined : 36,
        left: pos === "bottom-left" ? 36 : undefined,
        zIndex: 45,
        pointerEvents: "none",
        transform: `translateY(${(slideY + idleFloat + talkBounce).toFixed(1)}px) scale(${popScale.toFixed(3)}) rotate(${rotWiggle.toFixed(2)}deg)`,
        transformOrigin: "bottom center",
        opacity: enterSpr,
      }}
    >
      {activeBubble ? (
        <div
          style={{
            position: "absolute",
            bottom: size - 18,
            right: pos === "bottom-right" ? 28 : undefined,
            left: pos === "bottom-left" ? 28 : undefined,
            whiteSpace: "nowrap",
            padding: "8px 16px",
            borderRadius: 16,
            background: "#FFFDF7",
            border: "2.5px solid #2A241E",
            color: "#1F2328",
            fontFamily: NOTEBOOK_THEME.fonts.sans,
            fontSize: 20,
            fontWeight: 700,
            boxShadow: "0 8px 20px rgba(0,0,0,0.22)",
          }}
        >
          {activeBubble}
        </div>
      ) : null}
      {/* Fast radial contact shadow (avoids per-frame 24px alpha filter: drop-shadow on 640px PNG) */}
      <div
        style={{
          position: "relative",
          width: size,
          height: size,
        }}
      >
        <div
          style={{
            position: "absolute",
            left: "16%",
            right: "16%",
            bottom: 4,
            height: 22,
            borderRadius: "50%",
            background: "radial-gradient(ellipse at center, rgba(0,0,0,0.28) 0%, rgba(0,0,0,0) 72%)",
          }}
        />
        {usedMoods.map((moodKey) => {
          const active = moodKey === activeMood;
          return (
            <Img
              key={moodKey}
              src={staticFile(`characters/${character}/chibi_${moodKey}.png`)}
              style={{
                position: "absolute",
                inset: 0,
                width: size,
                height: size,
                objectFit: "contain",
                opacity: active ? 1 : 0,
                visibility: active ? "visible" : "hidden",
              }}
            />
          );
        })}
      </div>
    </div>
  );
};
