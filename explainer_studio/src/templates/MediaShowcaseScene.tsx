import React from "react";
import {
  Img,
  Loop,
  OffthreadVideo,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { HandCircle, HighlighterSweep, NoteStamp } from "../components/HandDrawn";
import { NoteCard, StatusPill } from "../components/NotebookPrimitives";
import { NOTEBOOK_THEME, cardShadow, tileShadow } from "../theme";
import { useStudioLang } from "../language";
import type { TimelineScene } from "../types";

interface FocusRegion {
  x?: number;
  y?: number;
  scale?: number;
  showRing?: boolean;
  ringWidth?: number;
  ringHeight?: number;
}

interface MediaShowcaseProps {
  badge?: string;
  imageFile?: string;
  videoFile?: string;
  browserUrl?: string;
  caption?: string;
  sourceLabel?: string;
  layout?: "split" | "full";
  kenBurns?: boolean;
  trimStartSec?: number;
  trimEndSec?: number;
  videoDurationSec?: number;
  calloutTitle?: string;
  calloutBody?: string;
  focusRegion?: FocusRegion;
  fallbackBullets?: string[];
}

const DEFAULT_FALLBACK_BULLETS = [
  "模块化仓库结构，核心逻辑与配置完全解耦",
  "提供开箱即用的 CLI 与可视化工作台入口",
  "内建完整测试与持续集成工作流",
];

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, val));
}

export const MediaShowcaseScene: React.FC<{ scene: TimelineScene }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const isEn = useStudioLang() === "en";
  const p = (scene.props || {}) as MediaShowcaseProps;

  const badge = p.badge || (isEn ? "LIVE CAPTURE" : "LIVE CAPTURE · 真实界面");
  const imageFile = (p.imageFile || "").trim();
  const videoFile = (p.videoFile || "").trim();
  const hasVideo = videoFile.length > 0;
  const hasImage = !hasVideo && imageFile.length > 0;
  const hasMedia = hasVideo || hasImage;

  const browserUrl = p.browserUrl || "https://github.com/owner/repo";
  const caption = p.caption || (isEn ? "Live interface capture and key highlights" : "真实网页效果与关键细节总览");
  const sourceLabel = (p.sourceLabel || "").trim();
  const layout: "split" | "full" = p.layout === "full" ? "full" : "split";
  const kenBurnsEnabled = p.kenBurns !== false && !hasVideo;

  const calloutTitle = p.calloutTitle || (isEn ? "Key Highlight" : "核心交互亮点");
  const calloutBody =
    p.calloutBody ||
    (isEn
      ? "Pairing primary source captures with structured breakdown makes architecture decisions clear."
      : "结合真实网页画面与结构化拆解，让技术原理与工程效果一目了然。");
  const fallbackBullets =
    Array.isArray(p.fallbackBullets) && p.fallbackBullets.length > 0
      ? p.fallbackBullets.slice(0, 4)
      : DEFAULT_FALLBACK_BULLETS;

  const focusX = clampNum(p.focusRegion?.x, 50, 10, 90);
  const focusY = clampNum(p.focusRegion?.y, 42, 10, 90);
  const targetZoom = clampNum(p.focusRegion?.scale, hasVideo ? 1.0 : 1.14, 1.0, 1.45);
  const showRing = Boolean(p.focusRegion?.showRing);
  const ringW = clampNum(p.focusRegion?.ringWidth, 240, 80, 560);
  const ringH = clampNum(p.focusRegion?.ringHeight, 130, 60, 360);

  const showMediaF = scene.cues.show_media ?? 4;
  const focusDetailF = scene.cues.focus_detail ?? Math.round(scene.duration_frames * 0.34);
  const calloutNoteF = scene.cues.callout_note ?? Math.round(scene.duration_frames * 0.56);

  const headSpr = spring({ frame, fps, config: NOTEBOOK_THEME.springs.gentle });
  const browserSpr = spring({
    frame: Math.max(0, frame - Math.max(0, showMediaF - 2)),
    fps,
    config: NOTEBOOK_THEME.springs.gentle,
  });
  const focusSpr = spring({
    frame: Math.max(0, frame - focusDetailF),
    fps,
    config: NOTEBOOK_THEME.springs.gentle,
  });
  const calloutSpr = spring({
    frame: Math.max(0, frame - calloutNoteF),
    fps,
    config: NOTEBOOK_THEME.springs.snappy,
  });

  const kbScale = kenBurnsEnabled
    ? interpolate(frame, [0, Math.max(30, scene.duration_frames)], [1.0, 1.045], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      })
    : 1.0;
  const focusScale = hasImage
    ? interpolate(focusSpr, [0, 1], [1.0, targetZoom])
    : 1.0;
  const mediaScale = Math.max(kbScale, focusScale);

  const trimStartSec = clampNum(p.trimStartSec, 0, 0, 120);
  const videoDurSec = clampNum(p.videoDurationSec, 0, 0, 120);
  const trimEndSec = clampNum(p.trimEndSec, 0, 0, 120);
  const startFrame = Math.max(0, Math.round(trimStartSec * fps));
  const rawEndSec =
    trimEndSec > trimStartSec ? trimEndSec : videoDurSec > 0 ? videoDurSec : 0;
  const endFrame =
    rawEndSec > trimStartSec ? Math.max(startFrame + 15, Math.round(rawEndSec * fps)) : undefined;
  const clipFrames = endFrame
    ? Math.max(15, endFrame - startFrame)
    : videoDurSec > 0
      ? Math.max(15, Math.round(videoDurSec * fps))
      : scene.duration_frames;

  const videoNode = hasVideo ? (
    <OffthreadVideo
      muted
      src={staticFile(videoFile)}
      startFrom={startFrame}
      endAt={endFrame}
      style={{
        width: "100%",
        height: "100%",
        objectFit: "cover",
        display: "block",
      }}
    />
  ) : null;

  const browserWindow = (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        borderRadius: 20,
        overflow: "hidden",
        background: NOTEBOOK_THEME.colors.card,
        border: `1.5px solid ${NOTEBOOK_THEME.colors.borderStrong}`,
        boxShadow: cardShadow,
        opacity: browserSpr,
        transform: `translateY(${interpolate(browserSpr, [0, 1], [16, 0])}px)`,
        position: "relative",
      }}
    >
      {/* Browser top bar */}
      <div
        style={{
          height: 44,
          flexShrink: 0,
          background: NOTEBOOK_THEME.colors.paperDeep,
          borderBottom: `1px solid ${NOTEBOOK_THEME.colors.border}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 16px",
          gap: 14,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 7, flexShrink: 0 }}>
          <span
            style={{
              width: 11,
              height: 11,
              borderRadius: 999,
              background: "#E26D5A",
              display: "inline-block",
            }}
          />
          <span
            style={{
              width: 11,
              height: 11,
              borderRadius: 999,
              background: "#E4B254",
              display: "inline-block",
            }}
          />
          <span
            style={{
              width: 11,
              height: 11,
              borderRadius: 999,
              background: "#5BB377",
              display: "inline-block",
            }}
          />
        </div>

        <div
          style={{
            flex: 1,
            minWidth: 0,
            maxWidth: 760,
            height: 28,
            borderRadius: 8,
            background: NOTEBOOK_THEME.colors.card,
            border: `1px solid ${NOTEBOOK_THEME.colors.border}`,
            display: "flex",
            alignItems: "center",
            padding: "0 12px",
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 13,
            color: NOTEBOOK_THEME.colors.muted,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {browserUrl}
        </div>

        <div style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.mono,
              fontSize: 11,
              fontWeight: 700,
              padding: "3px 8px",
              borderRadius: 6,
              background: hasVideo
                ? NOTEBOOK_THEME.colors.amberSoft
                : hasImage
                  ? NOTEBOOK_THEME.colors.greenSoft
                  : NOTEBOOK_THEME.colors.blueSoft,
              color: hasVideo
                ? NOTEBOOK_THEME.colors.amber
                : hasImage
                  ? NOTEBOOK_THEME.colors.green
                  : NOTEBOOK_THEME.colors.blue,
              letterSpacing: "0.04em",
            }}
          >
            {hasVideo ? "MOTION · MP4" : hasImage ? "CAPTURE · HD" : "SUMMARY"}
          </span>
        </div>
      </div>

      {/* Viewport */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          overflow: "hidden",
          background: "#FFFFFF",
        }}
      >
        {hasMedia ? (
          <div
            style={{
              width: "100%",
              height: "100%",
              position: "relative",
              transformOrigin: `${focusX}% ${focusY}%`,
              transform: `scale(${mediaScale.toFixed(4)})`,
            }}
          >
            {hasVideo ? (
              clipFrames < scene.duration_frames - 4 ? (
                <Loop durationInFrames={clipFrames}>{videoNode}</Loop>
              ) : (
                videoNode
              )
            ) : (
              <Img
                src={staticFile(imageFile)}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  display: "block",
                }}
              />
            )}

            {showRing && (
              <div
                style={{
                  position: "absolute",
                  left: `${focusX}%`,
                  top: `${focusY}%`,
                  transform: "translate(-50%, -50%)",
                  pointerEvents: "none",
                }}
              >
                <HandCircle
                  width={ringW}
                  height={ringH}
                  startFrame={focusDetailF}
                  color={NOTEBOOK_THEME.colors.amber}
                  strokeWidth={5}
                />
              </div>
            )}
          </div>
        ) : (
          <div
            style={{
              height: "100%",
              padding: "34px 40px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 18,
              background: NOTEBOOK_THEME.colors.cardWarm,
            }}
          >
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.serif,
                fontSize: 28,
                fontWeight: 700,
                color: NOTEBOOK_THEME.colors.ink,
              }}
            >
              {caption}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {fallbackBullets.map((item, idx) => (
                <div
                  key={idx}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 12,
                    padding: "12px 16px",
                    borderRadius: 12,
                    background: NOTEBOOK_THEME.colors.card,
                    border: `1px solid ${NOTEBOOK_THEME.colors.border}`,
                    boxShadow: tileShadow,
                    fontFamily: NOTEBOOK_THEME.fonts.sans,
                    fontSize: 19,
                    lineHeight: 1.45,
                    color: NOTEBOOK_THEME.colors.inkSoft,
                  }}
                >
                  <span
                    style={{
                      fontFamily: NOTEBOOK_THEME.fonts.mono,
                      fontWeight: 700,
                      color: NOTEBOOK_THEME.colors.blue,
                    }}
                  >
                    0{idx + 1}
                  </span>
                  <span>{item}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Full layout floating callout overlay */}
        {layout === "full" && (
          <div
            style={{
              position: "absolute",
              left: 24,
              bottom: 24,
              maxWidth: 520,
              padding: "16px 20px",
              borderRadius: 16,
              background: "rgba(253, 251, 247, 0.96)",
              border: `1.5px solid ${NOTEBOOK_THEME.colors.amberBorder}`,
              boxShadow: cardShadow,
              opacity: calloutSpr,
              transform: `translateY(${interpolate(calloutSpr, [0, 1], [14, 0])}px)`,
            }}
          >
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 12,
                fontWeight: 700,
                color: NOTEBOOK_THEME.colors.amber,
                letterSpacing: "0.06em",
                marginBottom: 4,
              }}
            >
              {isEn ? "KEY TAKEAWAY" : "KEY TAKEAWAY · 画面重点"}
            </div>
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.serif,
                fontSize: 22,
                fontWeight: 700,
                color: NOTEBOOK_THEME.colors.ink,
                marginBottom: 6,
              }}
            >
              <HighlighterSweep startFrame={calloutNoteF}>{calloutTitle}</HighlighterSweep>
            </div>
            <div
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.sans,
                fontSize: 16,
                lineHeight: 1.5,
                color: NOTEBOOK_THEME.colors.inkSoft,
              }}
            >
              {calloutBody}
            </div>
          </div>
        )}
      </div>

      {/* Bottom caption / attribution footer */}
      {(caption || sourceLabel) && (
        <div
          style={{
            height: 40,
            flexShrink: 0,
            background: NOTEBOOK_THEME.colors.cardWarm,
            borderTop: `1px solid ${NOTEBOOK_THEME.colors.border}`,
            padding: "0 18px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <span
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.sans,
              fontSize: 14,
              fontWeight: 500,
              color: NOTEBOOK_THEME.colors.inkSoft,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {caption}
          </span>
          {sourceLabel && (
            <span
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 12,
                color: NOTEBOOK_THEME.colors.muted,
                flexShrink: 0,
              }}
            >
              {isEn ? `Source: ${sourceLabel}` : `来源：${sourceLabel}`}
            </span>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        gap: 18,
        padding: "10px 6px",
        boxSizing: "border-box",
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          opacity: headSpr,
          transform: `translateY(${interpolate(headSpr, [0, 1], [10, 0])}px)`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}>
          <StatusPill tone={hasVideo ? "amber" : "blue"}>{badge}</StatusPill>
          <span
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.serif,
              fontSize: 32,
              fontWeight: 700,
              color: NOTEBOOK_THEME.colors.ink,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {scene.title || (isEn ? "Evidence & Live Demo" : "真机画面与证据演示")}
          </span>
        </div>
        {sourceLabel ? <StatusPill tone="neutral">{sourceLabel}</StatusPill> : null}
      </div>

      {/* Main Content */}
      {layout === "full" ? (
        <div style={{ flex: 1, minHeight: 0 }}>{browserWindow}</div>
      ) : (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: "grid",
            gridTemplateColumns: "minmax(0, 1.85fr) minmax(0, 1fr)",
            gap: 20,
          }}
        >
          {browserWindow}

          {/* Side editorial callout panel */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              gap: 16,
              minHeight: 0,
            }}
          >
            <NoteCard
              warm
              tone="amber"
              style={{
                opacity: calloutSpr,
                transform: `translateY(${interpolate(calloutSpr, [0, 1], [14, 0])}px)`,
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <StatusPill tone="amber">{isEn ? "Highlight" : "核心亮点"}</StatusPill>
                <NoteStamp text={hasVideo ? "MOTION" : "EVIDENCE"} startFrame={focusDetailF} />
              </div>

              <div
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.serif,
                  fontSize: 25,
                  fontWeight: 700,
                  lineHeight: 1.35,
                  color: NOTEBOOK_THEME.colors.ink,
                }}
              >
                <HighlighterSweep startFrame={calloutNoteF}>{calloutTitle}</HighlighterSweep>
              </div>

              <div
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.sans,
                  fontSize: 18,
                  lineHeight: 1.62,
                  color: NOTEBOOK_THEME.colors.inkSoft,
                }}
              >
                {calloutBody}
              </div>
            </NoteCard>

            <NoteCard
              tone="neutral"
              style={{
                flex: 1,
                minHeight: 0,
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                gap: 10,
                opacity: focusSpr,
                transform: `translateY(${interpolate(focusSpr, [0, 1], [10, 0])}px)`,
              }}
            >
              <div
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 12,
                  fontWeight: 700,
                  color: NOTEBOOK_THEME.colors.pencil,
                  letterSpacing: "0.06em",
                }}
              >
                {isEn ? "OBSERVATION NOTES" : "OBSERVATION NOTES · 拆解要点"}
              </div>
              {fallbackBullets.slice(0, 3).map((point, idx) => (
                <div
                  key={idx}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 10,
                    fontFamily: NOTEBOOK_THEME.fonts.sans,
                    fontSize: 16,
                    lineHeight: 1.5,
                    color: NOTEBOOK_THEME.colors.inkSoft,
                  }}
                >
                  <span
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 999,
                      background: NOTEBOOK_THEME.colors.blueSoft,
                      color: NOTEBOOK_THEME.colors.blue,
                      fontFamily: NOTEBOOK_THEME.fonts.mono,
                      fontSize: 12,
                      fontWeight: 700,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                      marginTop: 2,
                    }}
                  >
                    {idx + 1}
                  </span>
                  <span>{point}</span>
                </div>
              ))}
            </NoteCard>
          </div>
        </div>
      )}
    </div>
  );
};
