import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import type {
  CaptionItem,
  ExplainerSceneInputProps,
  ExplainerTimelineProps,
  SceneChrome,
  SceneSurface,
  TimelineScene,
} from "../types";
import { NOTEBOOK_THEME } from "../theme";
import { MascotOverlay } from "./MotionPrimitives";

const FULL_BLEED_STAGE_COMPONENTS = new Set([
  "TalkingHostScene",
  "ChalkboardDiagramScene",
  "ScrapbookDeskScene",
  "ThreeDMetricScene",
  "InteractiveRouterScene",
  "KineticTitleScene",
]);

function findCaptionInScene(
  scene: TimelineScene | undefined,
  frame: number
): CaptionItem | null {
  if (!scene) return null;
  for (const line of scene.lines) {
    for (const cap of line.captions) {
      if (frame >= cap.start_frame && frame < cap.end_frame) {
        return cap;
      }
    }
  }
  return null;
}

function findActiveSceneIndex(
  timeline: ExplainerTimelineProps,
  frame: number
): number {
  let activeIdx = 0;
  for (let i = 0; i < timeline.scenes.length; i += 1) {
    if (frame >= timeline.scenes[i].start_frame) {
      activeIdx = i;
    }
  }
  return activeIdx;
}

const SurfaceBackdrop: React.FC<{ surface: SceneSurface }> = ({ surface }) => {
  if (surface === "cinema") {
    return (
      <AbsoluteFill style={{ backgroundColor: "#14181D" }} />
    );
  }

  if (surface === "dark_slate") {
    return (
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(ellipse at 50% 42%, #232E37 0%, #172026 58%, #10161B 100%)",
        }}
      >
        <svg
          width="100%"
          height="100%"
          style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        >
          {/* Editorial 4-corner registration crosshairs (+) inspired by reference */}
          {[
            [42, 42],
            [1878, 42],
            [42, 1038],
            [1878, 1038],
          ].map(([cx, cy], i) => (
            <g key={i} stroke="rgba(232, 224, 208, 0.28)" strokeWidth="1.5">
              <line x1={cx - 8} y1={cy} x2={cx + 8} y2={cy} />
              <line x1={cx} y1={cy - 8} x2={cx} y2={cy + 8} />
            </g>
          ))}
          <pattern id="slate-subtle-grid" width="60" height="60" patternUnits="userSpaceOnUse">
            <path
              d="M 60 0 L 0 0 0 60"
              fill="none"
              stroke="rgba(232, 224, 208, 0.03)"
              strokeWidth="1"
            />
          </pattern>
          <rect width="100%" height="100%" fill="url(#slate-subtle-grid)" />
        </svg>
      </AbsoluteFill>
    );
  }

  if (surface === "chalkboard") {
    return (
      <AbsoluteFill
        style={{
          backgroundColor: "#182E25",
          boxSizing: "border-box",
        }}
      >
        {/* Dusty chalkboard texture & radial chalk smudges */}
        <div
          style={{
            position: "absolute",
            inset: 20,
            background:
              "radial-gradient(ellipse at 28% 36%, rgba(56, 98, 79, 0.34) 0%, transparent 55%), radial-gradient(ellipse at 74% 64%, rgba(44, 82, 66, 0.28) 0%, transparent 52%), radial-gradient(ellipse at 50% 50%, #1C352B 0%, #162B22 72%, #11211A 100%)",
            boxShadow: "inset 0 0 90px rgba(0, 0, 0, 0.45)",
          }}
        />
        {/* Wooden classroom chalkboard frame */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            border: "22px solid #7C5131",
            boxShadow:
              "inset 0 0 0 4px #5A381F, inset 0 6px 24px rgba(0,0,0,0.6), 0 0 0 2px #4A2D18",
            pointerEvents: "none",
            zIndex: 60,
          }}
        />
        {/* Chalk tray & colorful chalk sticks at bottom-left */}
        <div
          style={{
            position: "absolute",
            left: 72,
            bottom: 18,
            display: "flex",
            alignItems: "center",
            gap: 14,
            zIndex: 65,
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              width: 96,
              height: 22,
              borderRadius: 4,
              background: "linear-gradient(180deg, #9B6B43 0%, #6D4627 100%)",
              border: "1.5px solid #4E3019",
              boxShadow: "0 4px 10px rgba(0,0,0,0.45)",
            }}
          />
          <div
            style={{
              width: 56,
              height: 10,
              borderRadius: 4,
              background: "#F5F2E8",
              transform: "rotate(-3deg)",
              boxShadow: "0 2px 6px rgba(0,0,0,0.35)",
            }}
          />
          <div
            style={{
              width: 44,
              height: 10,
              borderRadius: 4,
              background: "#F1C76A",
              transform: "rotate(2deg)",
              boxShadow: "0 2px 6px rgba(0,0,0,0.35)",
            }}
          />
        </div>
      </AbsoluteFill>
    );
  }

  if (surface === "scrapbook") {
    return (
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(ellipse at 50% 48%, #F4EFE3 0%, #EAE2D0 68%, #DFD4BD 100%)",
        }}
      >
        <svg
          width="100%"
          height="100%"
          style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        >
          <defs>
            <pattern id="scrapbook-dots" width="28" height="28" patternUnits="userSpaceOnUse">
              <circle cx="14" cy="14" r="1.15" fill="rgba(140, 128, 108, 0.25)" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#scrapbook-dots)" />
        </svg>
      </AbsoluteFill>
    );
  }

  // Default warm editorial paper
  return (
    <AbsoluteFill style={{ backgroundColor: NOTEBOOK_THEME.colors.paper }}>
      <svg
        width="100%"
        height="100%"
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        <defs>
          <pattern id="stage-dot-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <circle cx="12" cy="12" r="1.25" fill={NOTEBOOK_THEME.colors.dotGrid} />
          </pattern>
          <radialGradient id="stage-vignette" cx="50%" cy="48%" r="72%">
            <stop offset="68%" stopColor="rgba(247, 244, 238, 0)" />
            <stop offset="100%" stopColor="rgba(220, 211, 194, 0.42)" />
          </radialGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#stage-dot-grid)" />
        <rect width="100%" height="100%" fill="url(#stage-vignette)" />
      </svg>
    </AbsoluteFill>
  );
};

/**
 * Multi-surface full-bleed StageCanvas.
 * Supports cinema, dark_slate, chalkboard, scrapbook, and classic paper themes
 * with adaptive subtitles, corner registration marks, and optional MascotOverlay.
 */
export const StageCanvas: React.FC<{
  timeline?: ExplainerTimelineProps;
  sceneProps?: ExplainerSceneInputProps;
  activeSceneOverride?: TimelineScene;
  localFrameOverride?: number;
  children: React.ReactNode;
}> = ({
  timeline,
  sceneProps,
  activeSceneOverride,
  localFrameOverride,
  children,
}) => {
  const frame = useCurrentFrame();

  let seriesTitle = "";
  let episodeNumber = "01";
  let activeScene: TimelineScene | undefined = activeSceneOverride;
  let activeCaption: CaptionItem | null = null;
  let progress = 0;

  if (sceneProps) {
    seriesTitle = sceneProps.series_title;
    episodeNumber = sceneProps.episode_number;
    activeScene = activeSceneOverride || sceneProps.scene;
    const f = localFrameOverride ?? frame;
    activeCaption = findCaptionInScene(activeScene, f);
    const localProgress = Math.min(
      1,
      Math.max(0, f / Math.max(1, (activeScene?.duration_frames || 1) - 1))
    );
    progress = Math.min(
      1,
      Math.max(
        0,
        (sceneProps.scene_index + localProgress) /
          Math.max(1, sceneProps.total_scenes)
      )
    );
  } else if (timeline) {
    seriesTitle = timeline.series_title;
    episodeNumber = timeline.episode_number;
    const activeIdx = findActiveSceneIndex(timeline, frame);
    activeScene = activeSceneOverride || timeline.scenes[activeIdx];
    const captionFrame = localFrameOverride ?? frame;
    activeCaption = findCaptionInScene(activeScene, captionFrame);
    const localProgress = activeScene
      ? Math.min(
          1,
          Math.max(
            0,
            (frame - activeScene.start_frame) /
              Math.max(1, activeScene.duration_frames - 1)
          )
        )
      : 0;
    progress = Math.min(
      1,
      Math.max(0, (activeIdx + localProgress) / Math.max(1, timeline.scenes.length))
    );
  }

  const surface: SceneSurface = activeScene?.surface || "paper";
  const chrome: SceneChrome = activeScene?.chrome || "minimal";
  const isDark =
    surface === "dark_slate" || surface === "chalkboard" || surface === "cinema";
  const chapterCode = activeScene?.chapter || "";

  return (
    <AbsoluteFill
      style={{
        fontFamily: NOTEBOOK_THEME.fonts.sans,
        overflow: "hidden",
      }}
    >
      <SurfaceBackdrop surface={surface} />

      {/* Minimal unobtrusive corner badge (never boxes in the artwork) */}
      {chrome === "minimal" ? (
        <header
          style={{
            position: "absolute",
            top: surface === "chalkboard" ? 36 : 26,
            left: surface === "chalkboard" ? 44 : 44,
            right: surface === "chalkboard" ? 44 : 44,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            pointerEvents: "none",
            zIndex: 50,
          }}
        >
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 10,
              padding: "6px 14px",
              borderRadius: 999,
              background: isDark
                ? "rgba(16, 22, 27, 0.72)"
                : "rgba(253, 251, 247, 0.88)",
              border: isDark
                ? "1px solid rgba(255,255,255,0.16)"
                : "1px solid rgba(180, 168, 148, 0.5)",
            }}
          >
            <span
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 14,
                fontWeight: 700,
                color: isDark ? "#F0B95A" : NOTEBOOK_THEME.colors.amber,
                letterSpacing: "0.06em",
              }}
            >
              {episodeNumber.length <= 3 ? `EP${episodeNumber}` : episodeNumber}
            </span>
            <span
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.serif,
                fontSize: 16,
                fontWeight: 700,
                color: isDark ? "#F3EFE6" : NOTEBOOK_THEME.colors.ink,
              }}
            >
              {seriesTitle}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            {chapterCode ? (
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 14,
                  fontWeight: 600,
                  letterSpacing: "0.08em",
                  color: isDark
                    ? "rgba(243, 239, 230, 0.72)"
                    : "rgba(56, 61, 68, 0.75)",
                  padding: "5px 12px",
                  borderRadius: 8,
                  background: isDark
                    ? "rgba(16, 22, 27, 0.46)"
                    : "rgba(253, 251, 247, 0.72)",
                }}
              >
                {chapterCode}
              </span>
            ) : null}
            <div
              style={{
                width: 96,
                height: 4,
                borderRadius: 999,
                background: isDark
                  ? "rgba(255,255,255,0.16)"
                  : "rgba(45, 36, 22, 0.14)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${Math.round(progress * 1000) / 10}%`,
                  height: "100%",
                  background: "#E8A84C",
                }}
              />
            </div>
          </div>
        </header>
      ) : null}

      {/* Stage content: full-bleed for stage-native templates, safe-padded for classic notebook templates */}
      <AbsoluteFill
        style={
          activeScene && !FULL_BLEED_STAGE_COMPONENTS.has(activeScene.component)
            ? {
                zIndex: 10,
                padding: "92px 72px 136px",
                boxSizing: "border-box",
              }
            : { zIndex: 10 }
        }
      >
        {children}
      </AbsoluteFill>

      {/* Optional Q-version Chibi reaction sticker layer (suppressed on full-screen TalkingHostScene) */}
      {activeScene?.mascot &&
      activeScene.mascot.enabled !== false &&
      activeScene.component !== "TalkingHostScene" ? (
        <MascotOverlay scene={activeScene} config={activeScene.mascot} />
      ) : null}

      {/* Clean cinematic bottom subtitle bar (matches liliMozi aesthetic) */}
      <footer
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: surface === "chalkboard" ? 36 : 32,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "0 140px",
          pointerEvents: "none",
          zIndex: 70,
        }}
      >
        {activeCaption ? (
          <div
            style={{
              maxWidth: 1460,
              padding: "10px 26px",
              borderRadius: 10,
              background: isDark
                ? "rgba(15, 20, 24, 0.78)"
                : "rgba(31, 35, 40, 0.84)",
              border: "1px solid rgba(255, 255, 255, 0.12)",
              boxShadow: "0 8px 24px rgba(0, 0, 0, 0.28)",
              fontFamily: NOTEBOOK_THEME.fonts.sans,
              fontSize: 33,
              fontWeight: 600,
              lineHeight: 1.32,
              color: "#FAF8F3",
              textAlign: "center",
              letterSpacing: "0.025em",
              textShadow: "0 1px 3px rgba(0, 0, 0, 0.45)",
            }}
          >
            {activeCaption.text}
          </div>
        ) : null}
      </footer>
    </AbsoluteFill>
  );
};
