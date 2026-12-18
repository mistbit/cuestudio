import { spring } from "remotion";
import type { TimelineScene } from "../types";

export interface RigBox {
  file: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CharacterRigSpec {
  id: string;
  basePath: string;
  neckPivot: { x: number; y: number };
  bodyAnchor: { x: number; y: number };
  bg: RigBox;
  fgLaptop: RigBox;
  head: RigBox;
  bodies: {
    base: RigBox;
    excited: RigBox;
    think: RigBox;
  };
  thinkHand: RigBox;
  mouths: {
    small: RigBox;
    o: RigBox;
    open: RigBox;
    wide: RigBox;
  };
  eyes: {
    half: RigBox;
    closed: RigBox;
  };
}

export const MOMO_RIG: CharacterRigSpec = {
  id: "momo",
  basePath: "characters/momo/rig",
  neckPivot: { x: 872, y: 488 },
  bodyAnchor: { x: 858, y: 948 },
  bg: { file: "bg_studio.jpg", x: 0, y: 0, w: 1920, h: 1080 },
  fgLaptop: { file: "fg_laptop.png", x: 255, y: 704, w: 415, h: 345 },
  head: { file: "head_base.png", x: 707, y: 111, w: 345, h: 401 },
  bodies: {
    base: { file: "body_base.png", x: 587, y: 429, w: 535, h: 533 },
    excited: { file: "body_excited.png", x: 585, y: 414, w: 542, h: 519 },
    think: { file: "body_think.png", x: 587, y: 429, w: 531, h: 520 },
  },
  thinkHand: { file: "think_hand.png", x: 819, y: 459, w: 117, h: 181 },
  mouths: {
    small: { file: "mouth_small.png", x: 794, y: 380, w: 128, h: 82 },
    o: { file: "mouth_o.png", x: 794, y: 380, w: 128, h: 82 },
    open: { file: "mouth_open.png", x: 794, y: 380, w: 128, h: 82 },
    wide: { file: "mouth_wide.png", x: 794, y: 380, w: 128, h: 82 },
  },
  eyes: {
    half: { file: "eyes_half.png", x: 750, y: 248, w: 218, h: 114 },
    closed: { file: "eyes_closed.png", x: 750, y: 248, w: 218, h: 114 },
  },
};

export const CHARACTER_RIGS: Record<string, CharacterRigSpec> = {
  momo: MOMO_RIG,
};

export type HostPose = "base" | "excited" | "think";
export type CelMouthShape = "closed" | "small" | "o" | "open" | "wide";
export type CelEyeState = "open" | "half" | "closed";

export interface PoseKeyframe {
  frame: number;
  pose: HostPose;
}

export interface HostRigMotionState {
  activePose: HostPose;
  poseWeights: {
    base: number;
    excited: number;
    think: number;
  };
  /** Painter-ordered render layers for smooth solid crossfade without background bleed. */
  bodyLayers: Array<{
    pose: HostPose;
    opacity: number;
    translateY: number;
  }>;
  bodyScaleX: number;
  bodyScaleY: number;
  bodyRotateDeg: number;
  bodyShiftY: number;
  headRotateDeg: number;
  headTranslateX: number;
  headTranslateY: number;
  /** Crisp 100%-opaque cel eye state (zero blurred translucent eyelashes) */
  eyeState: CelEyeState;
  /** Crisp 100%-opaque hand-painted cel mouth shape (On-5s calm anime cadence, zero double-lip ghosting) */
  mouthShape: CelMouthShape;
  thinkHandOpacity: number;
  thinkHandTranslateY: number;
  rms: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Read audio RMS at any frame (clamped), with synthetic cadence fallback when absent. */
export function sampleVoiceRms(scene: TimelineScene, frame: number): number {
  if (Array.isArray(scene.voice_rms) && scene.voice_rms.length > 0) {
    const idx = clamp(Math.round(frame), 0, scene.voice_rms.length - 1);
    return clamp(Number(scene.voice_rms[idx] ?? 0), 0, 1);
  }
  const speaking = scene.lines.some(
    (l) => frame >= l.audio_start_frame && frame < l.audio_end_frame
  );
  if (!speaking) return 0;
  return clamp(
    0.34 + 0.24 * Math.sin(frame * 0.72) + 0.14 * Math.cos(frame * 1.19),
    0,
    1
  );
}

/** Sample 4-state viseme (0=closed, 1=o, 2=open, 3=wide) at frame with intelligent fallback. */
function sampleViseme(scene: TimelineScene, frame: number): number {
  if (Array.isArray(scene.voice_viseme) && scene.voice_viseme.length > 0) {
    const idx = clamp(Math.round(frame), 0, scene.voice_viseme.length - 1);
    return clamp(Math.round(Number(scene.voice_viseme[idx] ?? 0)), 0, 3);
  }
  const rms = sampleVoiceRms(scene, frame);
  if (rms < 0.09) return 0;
  if (rms >= 0.48) return 3;
  // Natural deterministic vowel rhythm when spectral visemes are absent
  const wave = Math.sin(frame * 0.43) + 0.55 * Math.cos(frame * 0.79);
  if (wave > 0.45 && rms < 0.44) return 1;
  return 2;
}

/**
 * Calm Japanese anime "On-5s" crisp cel mouth scheduler (5-frame / 167ms minimum hold).
 *
 * Strictly outputs ONE hand-painted cel shape at 100% opacity (zero crossfade ghosting,
 * zero frantic 30fps rubber-slit chatter). Gives an effortless, charming ~4–5 switches/sec
 * anime speaking rhythm synced naturally to speech loudness, pauses, and rounded vowels.
 */
interface BeatStats {
  avgRms: Float32Array;
  maxRms: Float32Array;
  isRound: Uint8Array;
}

const BEAT_FRAMES = 5; // 167ms per cel hold -> calm 4-5 switches/sec Japanese anime rhythm
const _beatStatsCache = new WeakMap<TimelineScene, BeatStats>();

function getSceneBeatStats(scene: TimelineScene): BeatStats {
  let cached = _beatStatsCache.get(scene);
  if (cached) return cached;
  const totalFrames = Math.max(
    1,
    scene.duration_frames || 0,
    scene.voice_rms ? scene.voice_rms.length : 0
  );
  const numBeats = Math.ceil(totalFrames / BEAT_FRAMES) + 2;
  const avgRms = new Float32Array(numBeats);
  const maxRms = new Float32Array(numBeats);
  const isRound = new Uint8Array(numBeats);
  for (let b = 0; b < numBeats; b++) {
    const f0 = b * BEAT_FRAMES;
    let sumR = 0;
    let maxR = 0;
    let roundVotes = 0;
    for (let k = 0; k < BEAT_FRAMES; k++) {
      const r = sampleVoiceRms(scene, f0 + k);
      sumR += r;
      if (r > maxR) maxR = r;
      if (sampleViseme(scene, f0 + k) === 1) roundVotes += 1;
    }
    avgRms[b] = sumR / BEAT_FRAMES;
    maxRms[b] = maxR;
    isRound[b] = roundVotes >= 2 ? 1 : 0;
  }
  cached = { avgRms, maxRms, isRound };
  _beatStatsCache.set(scene, cached);
  return cached;
}

function solveAnimeCelMouth(
  scene: TimelineScene,
  frame: number,
  activePose: HostPose
): CelMouthShape {
  const stats = getSceneBeatStats(scene);
  const curBeat = Math.min(stats.avgRms.length - 1, Math.max(0, Math.floor(frame / BEAT_FRAMES)));
  const startBeat = Math.max(0, curBeat - 10);

  let prev: CelMouthShape = "closed";
  let speakStreak = 0;

  for (let b = startBeat; b <= curBeat; b++) {
    const avgRms = stats.avgRms[b];
    const maxRms = stats.maxRms[b];
    const isRound = stats.isRound[b] === 1;

    if (avgRms < 0.095 && maxRms < 0.15) {
      prev = "closed";
      speakStreak = 0;
      continue;
    }

    speakStreak += 1;

    // Gentle breath/consonant lip-close every 5th continuous beat during quiet dips
    if (speakStreak >= 4 && speakStreak % 4 === 0 && avgRms < 0.42) {
      prev = "closed";
      continue;
    }

    let cand: CelMouthShape;
    if (avgRms < 0.26) {
      cand = isRound ? "o" : "small";
    } else if (avgRms >= 0.62 && activePose !== "think") {
      cand = "wide";
    } else if (isRound && avgRms < 0.56) {
      cand = "o";
    } else if (avgRms >= 0.40) {
      cand = "open";
    } else {
      cand = "small";
    }

    // Prevent freezing on the exact same mouth shape across consecutive speaking beats:
    // step calmly to a neighboring warm hand-painted mouth shape!
    if (cand === prev) {
      if (cand === "wide") {
        cand = speakStreak % 2 === 0 ? "small" : "open";
      } else if (cand === "open") {
        cand = isRound || speakStreak % 3 === 0 ? "o" : "small";
      } else if (cand === "small") {
        cand = avgRms >= 0.34 ? "open" : "o";
      } else if (cand === "o") {
        cand = avgRms >= 0.46 ? "open" : "small";
      }
    }

    prev = cand;
  }

  return prev;
}

/** Crisp 3-stage irregular cel blink schedule (100% opaque half/closed overlays, zero blur). */
function solveCelEyeState(frame: number, rmsSmooth: number): CelEyeState {
  if (rmsSmooth > 0.72) return "open";

  const intervals = [98, 142, 86, 156, 118];
  let cursor = 36;
  let cycleIdx = 0;
  let localOffset = -1;

  while (cursor <= frame + 10) {
    const interval = intervals[cycleIdx % intervals.length];
    const d = frame - cursor;
    if (d >= 0 && d < 4) {
      localOffset = d;
      break;
    }
    if (cycleIdx % 5 === 3) {
      const d2 = frame - (cursor + 12);
      if (d2 >= 0 && d2 < 4) {
        localOffset = d2;
        break;
      }
    }
    cursor += interval;
    cycleIdx += 1;
  }

  if (localOffset < 0) return "open";
  if (localOffset === 0 || localOffset === 3) return "half";
  return "closed";
}

/**
 * Compute smooth organic 2.5D character articulation at the given frame.
 */
export function solveHostRigMotion(
  scene: TimelineScene,
  frame: number,
  fps: number,
  poseKeyframes: PoseKeyframe[],
  rig: CharacterRigSpec = MOMO_RIG
): HostRigMotionState {
  // 1) Resolve active pose & smooth 10-frame crossfade between consecutive pose changes
  let isAlreadySorted = true;
  for (let i = 1; i < poseKeyframes.length; i++) {
    if (poseKeyframes[i].frame < poseKeyframes[i - 1].frame) {
      isAlreadySorted = false;
      break;
    }
  }
  const sortedKfs = isAlreadySorted
    ? poseKeyframes
    : [...poseKeyframes].sort((a, b) => a.frame - b.frame);
  let activePose: HostPose = sortedKfs[0]?.pose ?? "base";
  let prevPose: HostPose = activePose;
  let transitionStart = -999;

  for (const kf of sortedKfs) {
    if (frame >= kf.frame) {
      if (kf.pose !== activePose) {
        prevPose = activePose;
        activePose = kf.pose;
        transitionStart = kf.frame;
      }
    }
  }

  const TRANS_FRAMES = 5;
  const elapsed = frame - transitionStart;
  const rawT = elapsed >= 0 && elapsed < TRANS_FRAMES ? elapsed / TRANS_FRAMES : 1;
  const t = smoothstep(rawT);

  const poseWeights = { base: 0, excited: 0, think: 0 };
  if (t >= 0.999 || prevPose === activePose) {
    poseWeights[activePose] = 1;
  } else {
    poseWeights[prevPose] = 1 - t;
    poseWeights[activePose] = t;
  }

  // Painter-ordered body layers for a crisp 5-frame animated gesture flick (no lingering ghost arms!)
  const bodyLayers: HostRigMotionState["bodyLayers"] = [];
  if (t >= 0.999 || prevPose === activePose) {
    bodyLayers.push({ pose: activePose, opacity: 1, translateY: 0 });
  } else {
    const outOp = clamp(1 - smoothstep((rawT - 0.25) / 0.75), 0, 1);
    const inOp = t;
    const liftPx = (1 - t) * (activePose === "base" ? -3.5 : 5.5);
    bodyLayers.push({ pose: prevPose, opacity: outOp, translateY: -rawT * 2.0 });
    bodyLayers.push({ pose: activePose, opacity: inOp, translateY: liftPx });
  }

  // Subtle physical settle dip whenever changing pose (anime anticipation/follow-through)
  const poseBounce =
    elapsed >= 0 && elapsed < 20
      ? (1 -
          spring({
            frame: elapsed,
            fps,
            config: { damping: 13, stiffness: 210, mass: 0.65 },
          })) *
        4.2
      : 0;

  // 2) Audio amplitude & speech-emphasis dynamics
  const rms = sampleVoiceRms(scene, frame);
  const rmsSmooth =
    0.15 * sampleVoiceRms(scene, frame - 2) +
    0.22 * sampleVoiceRms(scene, frame - 1) +
    0.26 * rms +
    0.22 * sampleVoiceRms(scene, frame + 1) +
    0.15 * sampleVoiceRms(scene, frame + 2);

  // 18-frame local baseline for detecting stressed syllables & sentence starts
  let baseSum = 0;
  for (let d = -9; d <= 8; d += 3) {
    baseSum += sampleVoiceRms(scene, frame + d);
  }
  const rmsBase = baseSum / 6;
  const emphasis = clamp((rmsSmooth - rmsBase * 0.72) * 2.35, 0, 1);

  // 3) Independent Body Breathing (anchored at desk contact line y=948)
  const breathNow = Math.sin(frame * 0.054);
  const breathLag = Math.sin((frame - 3) * 0.054); // 3-frame Disney follow-through for head!
  const bodyScaleY = 1 + 0.0085 * breathNow + 0.0042 * rmsSmooth;
  const bodyScaleX = 1 - 0.003 * breathNow;
  const moodLeanDeg =
    poseWeights.excited * 0.65 - poseWeights.think * 0.45;
  const bodyRotateDeg =
    Math.sin(frame * 0.023) * 0.35 + moodLeanDeg;
  const bodyShiftY = poseBounce;

  // Vertical displacement of the neck pivot caused by chest breathing (with 3-frame lag)
  const neckHeight = rig.bodyAnchor.y - rig.neckPivot.y; // 460px
  const neckBreathDeltaY = -neckHeight * (0.0085 * breathLag + 0.0042 * rmsSmooth * 0.75);

  // 4) Conversational Sentence-by-Sentence Head Tilt + Organic Idle Sway + Speech Emphasis Nod
  const sentenceAngles = [1.5, -1.7, 1.3, -1.5, 1.8, -1.2];
  let sentenceTilt = 0;
  let activeLineIdx = -1;
  for (let i = 0; i < scene.lines.length; i++) {
    const line = scene.lines[i];
    if (frame >= line.start_frame) {
      activeLineIdx = i;
    }
  }
  if (activeLineIdx >= 0) {
    const curLine = scene.lines[activeLineIdx];
    const prevTarget =
      activeLineIdx > 0
        ? sentenceAngles[(activeLineIdx - 1) % sentenceAngles.length]
        : 0;
    const curTarget = sentenceAngles[activeLineIdx % sentenceAngles.length];
    const lineSpr = spring({
      frame: Math.max(0, frame - curLine.start_frame),
      fps,
      config: { damping: 20, stiffness: 90, mass: 1.0 },
    });
    sentenceTilt = prevTarget + (curTarget - prevTarget) * lineSpr;
  }

  const idleHeadDeg =
    Math.sin(frame * 0.031) * 1.1 +
    Math.sin(frame * 0.053 + 1.4) * 0.58;
  const speechTiltNudge =
    Math.sin(frame * 0.14) * rmsSmooth * 0.85;
  const poseHeadBiasDeg =
    poseWeights.excited * 1.45 - poseWeights.think * 1.75;

  let headRotateDeg =
    idleHeadDeg + sentenceTilt * 0.78 + speechTiltNudge + poseHeadBiasDeg;
  // Keep think pose tilt gentle so chin remains lovingly nestled on her fingers!
  const maxTiltPos = 3.4 - poseWeights.think * 2.2; // +3.4 deg normal, +1.2 deg think
  const maxTiltNeg = -(3.4 - poseWeights.think * 0.7); // -3.4 deg normal, -2.7 deg think
  headRotateDeg = clamp(headRotateDeg, maxTiltNeg, maxTiltPos);

  const speechNodY = emphasis * 3.8 + rmsSmooth * 1.4;
  const headTranslateY =
    neckBreathDeltaY +
    speechNodY * (1 - poseWeights.think * 0.45) +
    poseBounce * 1.15;
  const headTranslateX = headRotateDeg * 0.42;

  // 5) Crisp 3-stage irregular cel eye blink (zero translucent eyelash ghosting)
  const eyeState = solveCelEyeState(frame, rmsSmooth);

  // 6) Calm Japanese Anime "On-5s" crisp cel mouth (100% opaque hand-painted patch, zero double-lip!)
  const mouthShape = solveAnimeCelMouth(scene, frame, activePose);

  // 7) Think hand foreground overlay gently tracks chin vertical motion
  const thinkHandOpacity = poseWeights.think;
  const thinkHandTranslateY = headTranslateY * 0.36 + bodyShiftY;

  return {
    activePose,
    poseWeights,
    bodyLayers,
    bodyScaleX,
    bodyScaleY,
    bodyRotateDeg,
    bodyShiftY,
    headRotateDeg,
    headTranslateX,
    headTranslateY,
    eyeState,
    mouthShape,
    thinkHandOpacity,
    thinkHandTranslateY,
    rms,
  };
}
