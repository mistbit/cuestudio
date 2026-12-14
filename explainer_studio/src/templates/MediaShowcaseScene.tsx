import React from "react";
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { HighlighterSweep, NoteStamp } from "../components/HandDrawn";
import { NoteCard, StatusPill } from "../components/NotebookPrimitives";
import { NOTEBOOK_THEME, cardShadow } from "../theme";
import type { TimelineScene } from "../types";

interface FocusRegion {
  x?: number;
  y?: number;
  scale?: number;
}

interface MediaShowcaseProps {
  badge?: string;
  imageFile?: string;
  browserUrl?: string;
  caption?: string;
  calloutTitle?: string;
  calloutBody?: string;
  focusRegion?: FocusRegion;
  fallbackBullets?: string[];
}

export const MediaShowcaseScene: React.FC<{ scene: TimelineScene }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = (scene.props || {}) as MediaShowcaseProps;

  const badge = p.badge || "LIVE CAPTURE · 真实界面";
  const imageFile = (p.imageFile || "").trim();
  const browserUrl = p.browserUrl || "https://github.com";
  const caption = p.caption || scene.subtitle || "实拍仓库页面与核心效果";
  const calloutTitle = p.calloutTitle || scene.title || "直观体验亮点";
  const calloutBody =
    p.calloutBody || "把复杂原理封装进清晰可感知的交互工作流，开箱即可验证效果。";
  const fallbackBullets =
    Array.isArray(p.fallbackBullets) && p.fallbackBullets.length > 0
      ? p.fallbackBullets.slice(0, 4)
      : [
          "模块职责边界清晰，源码结构易于阅读与定制",
          "提供一键运行示例与可视化操作界面",
          "附带完整测试与自动化流水线保障稳定输出",
        ];

  const focusX = Math.max(15, Math.min(85, Number(p.focusRegion?.x ?? 50)));
  const focusY = Math.max(15, Math.min(85, Number(p.focusRegion?.y ?? 42)));
  const focusScaleTarget = Math.max(1.0, Math.min(1.5, Number(p.focusRegion?.scale ?? 1.14)));

  const cueVals = Object.values(scene.cues || {}).sort((a, b) => a - b);
  const showMediaF = scene.cues.show_media ?? cueVals[0] ?? 6;
  const focusDetailF = scene.cues.focus_detail ?? cueVals[1] ?? Math.max(showMediaF + 30, 40);
  const calloutNoteF =
    scene.cues.callout_note ?? cueVals[cueVals.length - 1] ?? Math.max(focusDetailF + 30, 74);

  const frameSpr = spring({
    frame: Math.max(0, frame - Math.min(4, showMediaF)),
    fps,
    config: NOTEBOOK_THEME.springs.gentle,
  });
  const zoomSpr = spring({
    frame: Math.max(0, frame - focusDetailF),
    fps,
    config: { damping: 24, stiffness: 75, mass: 1.0 },
  });
  const calloutSpr = spring({
    frame: Math.max(0, frame - calloutNoteF),
    fps,
    config: NOTEBOOK_THEME.springs.snappy,
  });

  const activeScale = interpolate(zoomSpr, [0, 1], [1.0, focusScaleTarget]);

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        gap: 20,
        padding: "14px 8px",
        boxSizing: "border-box",
      }}
    >
      {/* Top strip */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 18,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}>
          <StatusPill tone="blue">{badge}</StatusPill>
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
            {scene.title || "真实界面与运行效果"}
          </span>
        </div>
        <NoteStamp text={imageFile ? "REAL SCREEN" : "SPEC CARD"} startFrame={calloutNoteF} rotateDeg={-2.5} />
      </div>

      {/* Main 70/30 Split */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "grid",
          gridTemplateColumns: "1.95fr 1fr",
          gap: 24,
        }}
      >
        {/* Left Browser Window Frame */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            borderRadius: 20,
            background: NOTEBOOK_THEME.colors.card,
            border: `2px solid ${NOTEBOOK_THEME.colors.borderStrong}`,
            boxShadow: cardShadow,
            overflow: "hidden",
            opacity: frameSpr,
            transform: `translateY(${interpolate(frameSpr, [0, 1], [16, 0])}px)`,
          }}
        >
          {/* Browser Chrome */}
          <div
            style={{
              height: 48,
              padding: "0 18px",
              background: NOTEBOOK_THEME.colors.cardWarm,
              borderBottom: `1.5px solid ${NOTEBOOK_THEME.colors.border}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 16,
              flexShrink: 0,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#E06C75" }} />
              <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#E5C07B" }} />
              <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#98C379" }} />
            </div>
            <div
              style={{
                flex: 1,
                maxWidth: 680,
                padding: "5px 14px",
                borderRadius: 999,
                background: NOTEBOOK_THEME.colors.paper,
                border: `1px solid ${NOTEBOOK_THEME.colors.border}`,
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 14,
                color: NOTEBOOK_THEME.colors.muted,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {browserUrl}
            </div>
            <span
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 13,
                fontWeight: 700,
                color: NOTEBOOK_THEME.colors.green,
              }}
            >
              VERIFIED
            </span>
          </div>

          {/* Viewport */}
          <div
            style={{
              position: "relative",
              flex: 1,
              minHeight: 0,
              background: NOTEBOOK_THEME.colors.paper,
              overflow: "hidden",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {imageFile ? (
              <Img
                src={staticFile(imageFile)}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  transformOrigin: `${focusX}% ${focusY}%`,
                  transform: `scale(${activeScale})`,
                }}
              />
            ) : (
              <div
                style={{
                  width: "100%",
                  height: "100%",
                  padding: "36px 42px",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "center",
                  gap: 18,
                }}
              >
                <div
                  style={{
                    fontFamily: NOTEBOOK_THEME.fonts.mono,
                    fontSize: 16,
                    fontWeight: 700,
                    color: NOTEBOOK_THEME.colors.amber,
                  }}
                >
                  PROJECT HIGHLIGHTS · 核心特性速览
                </div>
                {fallbackBullets.map((item, idx) => {
                  const itemSpr = spring({
                    frame: Math.max(0, frame - (showMediaF + idx * 10)),
                    fps,
                    config: NOTEBOOK_THEME.springs.snappy,
                  });
                  return (
                    <div
                      key={`${item}-${idx}`}
                      style={{
                        padding: "18px 22px",
                        borderRadius: 14,
                        background: NOTEBOOK_THEME.colors.card,
                        border: `1.5px solid ${NOTEBOOK_THEME.colors.border}`,
                        display: "flex",
                        alignItems: "center",
                        gap: 14,
                        opacity: itemSpr,
                        transform: `translateX(${interpolate(itemSpr, [0, 1], [16, 0])}px)`,
                      }}
                    >
                      <StatusPill tone={idx === 0 ? "amber" : "blue"}>0{idx + 1}</StatusPill>
                      <span
                        style={{
                          fontSize: 24,
                          fontWeight: 600,
                          color: NOTEBOOK_THEME.colors.ink,
                          lineHeight: 1.4,
                        }}
                      >
                        {item}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Editorial Margin Callout Card */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 18,
          }}
        >
          <NoteCard
            warm
            tone="amber"
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              padding: "28px 28px",
              opacity: frame >= calloutNoteF ? Math.max(0.35, calloutSpr) : 0.72,
              transform: `translateY(${interpolate(calloutSpr, [0, 1], [10, 0])}px)`,
            }}
          >
            <div>
              <StatusPill tone="amber" style={{ marginBottom: 16 }}>
                观察重点
              </StatusPill>
              <h3
                style={{
                  margin: "0 0 18px",
                  fontFamily: NOTEBOOK_THEME.fonts.serif,
                  fontSize: 32,
                  fontWeight: 700,
                  color: NOTEBOOK_THEME.colors.ink,
                  lineHeight: 1.35,
                }}
              >
                <HighlighterSweep startFrame={calloutNoteF} durationFrames={15}>
                  {calloutTitle}
                </HighlighterSweep>
              </h3>
              <p
                style={{
                  margin: 0,
                  fontSize: 23,
                  lineHeight: 1.65,
                  color: NOTEBOOK_THEME.colors.inkSoft,
                }}
              >
                {calloutBody}
              </p>
            </div>

            <div
              style={{
                borderTop: `1.5px dashed ${NOTEBOOK_THEME.colors.borderStrong}`,
                paddingTop: 16,
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 16,
                fontWeight: 600,
                color: NOTEBOOK_THEME.colors.muted,
                lineHeight: 1.5,
              }}
            >
              {caption}
            </div>
          </NoteCard>
        </div>
      </div>
    </div>
  );
};
