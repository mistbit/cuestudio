import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { HighlighterSweep, NoteStamp } from "../components/HandDrawn";
import { NoteCard, StatusPill, toneColors } from "../components/NotebookPrimitives";
import { NOTEBOOK_THEME, tileShadow } from "../theme";
import type { TimelineScene } from "../types";

interface RepoHeroProps {
  fullName?: string;
  tagline?: string;
  language?: string;
  languageRatio?: string;
  license?: string;
  stars?: number;
  forks?: number;
  latestRelease?: string;
  highlights?: string[];
  hookBadge?: string;
  verdictStamp?: string;
}

function formatCompactCount(raw: number): string {
  const n = Math.max(0, Math.round(raw));
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}

const RepoBookIcon: React.FC = () => (
  <svg width="34" height="34" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"
      stroke={NOTEBOOK_THEME.colors.inkSoft}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"
      stroke={NOTEBOOK_THEME.colors.inkSoft}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const RepoHeroScene: React.FC<{ scene: TimelineScene }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = (scene.props || {}) as RepoHeroProps;

  const fullName = p.fullName || "owner/repo";
  const [ownerPart, repoPart] = fullName.includes("/")
    ? [fullName.split("/")[0], fullName.split("/").slice(1).join("/")]
    : ["github", fullName];

  const tagline = p.tagline || scene.subtitle || "开源项目核心能力与工程设计拆解";
  const language = p.language || "TypeScript";
  const languageRatio = p.languageRatio || "";
  const license = p.license || "MIT";
  const starsTarget = Math.max(0, Number(p.stars ?? 0));
  const forksTarget = Math.max(0, Number(p.forks ?? 0));
  const latestRelease = p.latestRelease || "";
  const highlights =
    Array.isArray(p.highlights) && p.highlights.length > 0
      ? p.highlights.slice(0, 4)
      : ["开源透明", "开箱即用", "架构清晰"];
  const hookBadge = p.hookBadge || "GITHUB 开源拆解";
  const verdictStamp = p.verdictStamp || "3 分钟看懂";

  const cueVals = Object.values(scene.cues || {}).sort((a, b) => a - b);
  const showRepoF = scene.cues.show_repo ?? cueVals[0] ?? 8;
  const countStarsF = scene.cues.count_stars ?? cueVals[1] ?? Math.max(showRepoF + 24, 34);
  const showTagsF = scene.cues.show_tags ?? cueVals[2] ?? Math.max(countStarsF + 26, 64);
  const stampVerdictF =
    scene.cues.stamp_verdict ?? cueVals[cueVals.length - 1] ?? Math.max(showTagsF + 28, 96);

  const cardSpr = spring({
    frame: Math.max(0, frame - Math.min(4, showRepoF)),
    fps,
    config: NOTEBOOK_THEME.springs.gentle,
  });
  const countSpr = spring({
    frame: Math.max(0, frame - countStarsF),
    fps,
    config: { damping: 24, stiffness: 85, mass: 1.0 },
  });
  const starsVal = starsTarget * countSpr;
  const forksVal = forksTarget * countSpr;

  const pillTones = ["blue", "green", "amber", "neutral"] as const;

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        gap: 24,
        padding: "16px 8px",
        boxSizing: "border-box",
      }}
    >
      {/* Top strip */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 20,
          opacity: cardSpr,
          transform: `translateY(${interpolate(cardSpr, [0, 1], [12, 0])}px)`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <StatusPill tone="amber">{hookBadge}</StatusPill>
          {language ? (
            <StatusPill tone="blue">
              {language}
              {languageRatio ? ` · ${languageRatio}` : ""}
            </StatusPill>
          ) : null}
          {license ? <StatusPill tone="green">{license}</StatusPill> : null}
          {latestRelease ? <StatusPill tone="neutral">{latestRelease}</StatusPill> : null}
        </div>
        <NoteStamp text={verdictStamp} startFrame={stampVerdictF} rotateDeg={-3} />
      </div>

      {/* Main editorial repo hero card */}
      <NoteCard
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "36px 44px",
          opacity: cardSpr,
          transform: `translateY(${interpolate(cardSpr, [0, 1], [18, 0])}px)`,
        }}
      >
        {/* Repo title + count tiles */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 32,
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 14,
                marginBottom: 18,
              }}
            >
              <RepoBookIcon />
              <div
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 46,
                  fontWeight: 800,
                  lineHeight: 1.15,
                  color: NOTEBOOK_THEME.colors.ink,
                  wordBreak: "break-word",
                }}
              >
                <span style={{ color: NOTEBOOK_THEME.colors.muted, fontWeight: 600 }}>
                  {ownerPart} /{" "}
                </span>
                <span style={{ color: NOTEBOOK_THEME.colors.blue }}>{repoPart}</span>
              </div>
            </div>

            <h2
              style={{
                margin: 0,
                fontFamily: NOTEBOOK_THEME.fonts.serif,
                fontSize: tagline.length > 36 ? 38 : 44,
                fontWeight: 700,
                lineHeight: 1.38,
                color: NOTEBOOK_THEME.colors.ink,
              }}
            >
              <HighlighterSweep
                startFrame={showRepoF}
                durationFrames={18}
                color={NOTEBOOK_THEME.colors.amberSoft}
                heightRatio={0.36}
              >
                {tagline}
              </HighlighterSweep>
            </h2>
          </div>

          {/* Star & Fork animated stat boxes */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 14,
              width: 280,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                padding: "18px 22px",
                borderRadius: 16,
                background: NOTEBOOK_THEME.colors.amberSoft,
                border: `2px solid ${NOTEBOOK_THEME.colors.amberBorder}`,
                boxShadow: tileShadow,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 20,
                  fontWeight: 700,
                  color: NOTEBOOK_THEME.colors.amber,
                }}
              >
                ★ STARS
              </span>
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 38,
                  fontWeight: 800,
                  color: NOTEBOOK_THEME.colors.ink,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {formatCompactCount(starsVal)}
              </span>
            </div>

            <div
              style={{
                padding: "14px 22px",
                borderRadius: 16,
                background: NOTEBOOK_THEME.colors.paper,
                border: `1.5px solid ${NOTEBOOK_THEME.colors.borderStrong}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 18,
                  fontWeight: 700,
                  color: NOTEBOOK_THEME.colors.muted,
                }}
              >
                FORKS
              </span>
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 30,
                  fontWeight: 700,
                  color: NOTEBOOK_THEME.colors.inkSoft,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {formatCompactCount(forksVal)}
              </span>
            </div>
          </div>
        </div>

        {/* Bottom highlights bar */}
        <div
          style={{
            borderTop: `1.5px dashed ${NOTEBOOK_THEME.colors.borderStrong}`,
            paddingTop: 26,
            display: "grid",
            gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, highlights.length))}, minmax(0, 1fr))`,
            gap: 18,
          }}
        >
          {highlights.map((item, idx) => {
            const trig = showTagsF + idx * 7;
            const spr = spring({
              frame: Math.max(0, frame - trig),
              fps,
              config: NOTEBOOK_THEME.springs.snappy,
            });
            const tone = pillTones[idx % pillTones.length];
            const pal = toneColors(tone);
            return (
              <div
                key={`${item}-${idx}`}
                style={{
                  padding: "16px 20px",
                  borderRadius: 14,
                  background: pal.bg,
                  border: `1.5px solid ${pal.border}`,
                  opacity: frame >= trig ? spr : 0.25,
                  transform: `translateY(${interpolate(spr, [0, 1], [14, 0])}px)`,
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                }}
              >
                <span
                  style={{
                    fontFamily: NOTEBOOK_THEME.fonts.mono,
                    fontSize: 18,
                    fontWeight: 800,
                    color: pal.fg,
                  }}
                >
                  0{idx + 1}
                </span>
                <span
                  style={{
                    fontSize: 23,
                    fontWeight: 700,
                    color: NOTEBOOK_THEME.colors.ink,
                    lineHeight: 1.3,
                  }}
                >
                  {item}
                </span>
              </div>
            );
          })}
        </div>
      </NoteCard>
    </div>
  );
};
