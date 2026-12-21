import React from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { CHARACTER_RIGS } from "../characters/momoRig";
import { NOTEBOOK_THEME, cardShadow, tileShadow } from "../theme";
import type { ExplainerTimelineProps, TimelineScene } from "../types";

function cleanChapterLabel(chapter: string): string {
  return String(chapter || "")
    .replace(/^\s*0?\d+\s*[·.\-、:：]\s*/, "")
    .trim();
}

function formatCoverDuration(sec?: number): string {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function formatCoverStarCount(count: number): string {
  const n = Math.max(0, Math.round(count));
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}

function formatEpisodeTag(seriesTitle: string, epNum?: string, isEn = false): string {
  const s = String(seriesTitle || (isEn ? "AI Blackbox Notes" : "AI 黑盒手记")).trim();
  const n = String(epNum || "").trim();
  if (!n) return s;
  if (/^\d{1,3}$/.test(n)) return `${s} · EP${n.padStart(2, "0")}`;
  return `${s} · ${n}`;
}

interface CoverMetricItem {
  value: string;
  label: string;
  accent: string;
  softBg: string;
  border: string;
}

const STUDIO_PILL_TONES = [
  { fg: "#7CC0FF", bg: "rgba(56, 139, 253, 0.16)", border: "rgba(124, 192, 255, 0.42)" },
  { fg: "#FFC857", bg: "rgba(255, 196, 77, 0.16)", border: "rgba(255, 200, 87, 0.45)" },
  { fg: "#5EE2AE", bg: "rgba(52, 211, 153, 0.16)", border: "rgba(94, 226, 174, 0.42)" },
  { fg: "#FF8C7A", bg: "rgba(248, 113, 113, 0.16)", border: "rgba(255, 140, 122, 0.42)" },
];

const METRIC_TONES: Record<string, { accent: string; softBg: string; border: string }> = {
  amber: { accent: "#FFC44D", softBg: "rgba(255, 196, 77, 0.12)", border: "rgba(255, 196, 77, 0.44)" },
  green: { accent: "#5BE3AC", softBg: "rgba(52, 211, 153, 0.12)", border: "rgba(91, 227, 172, 0.42)" },
  blue: { accent: "#74BCFF", softBg: "rgba(56, 139, 253, 0.12)", border: "rgba(116, 188, 255, 0.42)" },
  red: { accent: "#FF8274", softBg: "rgba(248, 113, 113, 0.12)", border: "rgba(255, 130, 116, 0.42)" },
};

function parseBadgeKeywords(rawBadge: string, seriesTitle: string): { prefix: string; chips: string[]; plainDeck: string } {
  const clean = String(rawBadge || "").trim();
  if (!clean || clean === seriesTitle) {
    return { prefix: "", chips: [], plainDeck: "" };
  }
  // Pattern like "动画拆解 SFT · RLHF · DPO · GRPO" or "SFT · RLHF · DPO"
  if (/[·|/]/.test(clean)) {
    const parts = clean
      .split(/[·|/]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      let prefix = "";
      const firstTokens = parts[0].split(/\s+/).filter(Boolean);
      const chips: string[] = [];
      if (firstTokens.length >= 2 && /[\u4e00-\u9fff]/.test(firstTokens[0]) && /^[A-Za-z0-9\-+_.]+$/.test(firstTokens[firstTokens.length - 1])) {
        prefix = firstTokens.slice(0, -1).join(" ");
        chips.push(firstTokens[firstTokens.length - 1]);
      } else {
        chips.push(parts[0]);
      }
      for (const p of parts.slice(1)) {
        chips.push(p);
      }
      return { prefix, chips: chips.slice(0, 5), plainDeck: "" };
    }
  }
  return { prefix: "", chips: [], plainDeck: clean };
}

function extractStudioMetrics(props: ExplainerTimelineProps, scenes: TimelineScene[]): CoverMetricItem[] {
  const items: CoverMetricItem[] = [];

  // 1) TalkingHostScene stats (highest impact quantitative hooks)
  const hostScene = scenes.find((s) => s.component === "TalkingHostScene");
  const rawStats = Array.isArray(hostScene?.props?.stats)
    ? (hostScene?.props?.stats as Array<Record<string, unknown>>)
    : [];
  for (let i = 0; i < rawStats.length && items.length < 2; i++) {
    const st = rawStats[i];
    if (!st || typeof st !== "object") continue;
    const label = String(st.label || "").trim();
    const valStr =
      typeof st.countTo === "number"
        ? `${st.countTo}${String(st.countSuffix || "")}`
        : String(st.value || "").trim();
    if (!label || !valStr) continue;
    const toneKey = String(st.tone || (i === 0 ? "amber" : "green"));
    const tone = METRIC_TONES[toneKey] || METRIC_TONES.amber;
    items.push({ value: valStr, label, ...tone });
  }
  if (items.length > 0) return items;

  // 2) ThreeDMetricScene sideCards or top bars
  const metricScene = scenes.find((s) => s.component === "ThreeDMetricScene");
  const sideCards = Array.isArray(metricScene?.props?.sideCards)
    ? (metricScene?.props?.sideCards as Array<Record<string, unknown>>)
    : [];
  for (let i = 0; i < sideCards.length && items.length < 2; i++) {
    const sc = sideCards[i];
    const label = String(sc?.label || sc?.title || "").trim();
    const valStr = String(sc?.value || "").trim();
    if (!label || !valStr) continue;
    const tone = i === 0 ? METRIC_TONES.amber : METRIC_TONES.green;
    items.push({ value: valStr, label, ...tone });
  }
  if (items.length > 0) return items;

  // 3) GitHub Repo highlights
  if (props.source_repo) {
    items.push({
      value: `★ ${formatCoverStarCount(props.source_repo.stars)}`,
      label: props.source_repo.full_name,
      ...METRIC_TONES.amber,
    });
    if (props.source_repo.language) {
      items.push({
        value: props.source_repo.language,
        label: props.source_repo.license || "Open Source",
        ...METRIC_TONES.blue,
      });
    }
    return items;
  }

  return items;
}

const StudioCoverStill: React.FC<ExplainerTimelineProps> = (props) => {
  const isEn = String(props.language || "").toLowerCase().startsWith("en");
  const scenes = Array.isArray(props.scenes) ? props.scenes : [];
  const headline = (props.cover_headline || props.title || (isEn ? "AI Architecture Deep Dive" : "AI 原理解析")).trim();
  const highlight = String(props.cover_highlight || "").trim();
  const badgeRaw = String(props.cover_badge || "").trim();
  const seriesTag = formatEpisodeTag(props.series_title, props.episode_number, isEn);

  const hostScene = scenes.find((s) => s.component === "TalkingHostScene");
  const character = String(
    props.studio_character ||
      (hostScene?.props?.character as string | undefined) ||
      scenes.find((s) => s.mascot?.character)?.mascot?.character ||
      "momo"
  ).trim() || "momo";
  const rig = CHARACTER_RIGS[character];

  // Smart highlight resolution: exact substring -> token match -> leading tech acronym
  let effHighlight = highlight;
  let idx = effHighlight ? headline.indexOf(effHighlight) : -1;
  if (idx < 0 && effHighlight) {
    const tokens = effHighlight.split(/[\s·,/]+/).filter((t) => t.length >= 2);
    for (const tok of tokens) {
      const pos = headline.indexOf(tok);
      if (pos >= 0) {
        effHighlight = tok;
        idx = pos;
        break;
      }
    }
  }
  if (idx < 0) {
    const m = headline.match(/^[A-Za-z0-9\-+_.]{2,}(?:\s+[\u4e00-\u9fff]{2,4})?/);
    if (m && m[0].length < headline.length - 2) {
      effHighlight = m[0];
      idx = 0;
    }
  }
  const before = idx >= 0 ? headline.slice(0, idx) : headline;
  const after = idx >= 0 ? headline.slice(idx + effHighlight.length) : "";

  const stackHighlightLine =
    idx === 0 && effHighlight.length >= 5 && after.trim().length >= 5 && headline.length >= 13;
  const headlineFontSize = isEn
    ? stackHighlightLine
      ? 86
      : headline.length <= 22
        ? 100
        : headline.length <= 32
          ? 86
          : headline.length <= 44
            ? 74
            : 64
    : stackHighlightLine
      ? 104
      : headline.length <= 10
        ? 124
        : headline.length <= 15
          ? 106
          : headline.length <= 21
            ? 92
            : 78;

  const { prefix: badgePrefix, chips: badgeChips, plainDeck } = parseBadgeKeywords(
    badgeRaw,
    props.series_title
  );

  // Extract subtitle/callout fallback when no plainDeck
  const hostSubhead = String(hostScene?.props?.subhead || hostScene?.subtitle || "").trim();
  const hostBullets = Array.isArray(hostScene?.props?.bullets)
    ? (hostScene?.props?.bullets as unknown[]).map((b) => String(b || "").trim()).filter(Boolean).slice(0, 3)
    : [];
  const metrics = extractStudioMetrics(props, scenes);
  const stampText =
    String(hostScene?.props?.stampText || "").trim() ||
    (isEn
      ? props.source_repo
        ? "3-Min Deep Dive"
        : "Visual Breakdown"
      : props.source_repo
        ? "3 分钟看懂"
        : "硬核动画拆解");

  // Compact chapter pills fallback when neither metrics nor bullets exist
  const chapterPills = scenes
    .map((s) => cleanChapterLabel(s.chapter) || s.title)
    .filter(Boolean)
    .slice(0, 3);

  // Momo 2.5D hero geometry (mirrored horizontally so her pointing hand gestures UP-LEFT at the headline!)
  const momoScale = 1.32;
  const momoCx = 856;
  const momoTopY = 111;
  const targetCenterX = 1556;
  const targetTopY = 56;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#141922",
        color: "#FFFDF7",
        fontFamily: NOTEBOOK_THEME.fonts.sans,
        overflow: "hidden",
      }}
    >
      {/* Layer 0: Deep editorial obsidian-slate gradient base */}
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(circle at 76% 42%, rgba(242, 168, 72, 0.28) 0%, rgba(36, 30, 24, 0.85) 48%, #131820 100%)",
        }}
      />

      {/* Layer 1: Warm sunlit anime studio room fading seamlessly into dark left stage */}
      <div
        style={{
          position: "absolute",
          right: 0,
          top: 0,
          width: 1260,
          height: 1080,
          overflow: "hidden",
          WebkitMaskImage:
            "linear-gradient(98deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0) 18%, rgba(0,0,0,0.48) 48%, rgba(0,0,0,1) 78%)",
          maskImage:
            "linear-gradient(98deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0) 18%, rgba(0,0,0,0.48) 48%, rgba(0,0,0,1) 78%)",
        }}
      >
        <Img
          src={staticFile(
            rig ? `${rig.basePath}/${rig.bg.file}` : `characters/${character}/host_excited_open.jpg`
          )}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            objectPosition: rig ? "28% 45%" : "44% 38%",
            transform: "scale(1.12)",
            filter: rig ? "brightness(0.86) saturate(1.12) blur(2.5px)" : "brightness(0.95)",
            display: "block",
          }}
        />
        {/* Warm sunlit rim overlay */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            background:
              "linear-gradient(125deg, rgba(20, 25, 34, 0.52) 0%, rgba(245, 178, 76, 0.16) 55%, rgba(20, 16, 12, 0.34) 100%)",
          }}
        />
      </div>

      {/* Layer 2: Subtle blueprint dot grid + warm golden diagonal accent beam */}
      <svg
        width="1920"
        height="1080"
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        <defs>
          <pattern id="studio-cover-dots" width="32" height="32" patternUnits="userSpaceOnUse">
            <circle cx="16" cy="16" r="1.4" fill="rgba(255, 240, 214, 0.09)" />
          </pattern>
          <linearGradient id="cover-slash-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FFC44D" stopOpacity="0.04" />
            <stop offset="42%" stopColor="#FFC44D" stopOpacity="0.62" />
            <stop offset="100%" stopColor="#E66E33" stopOpacity="0.08" />
          </linearGradient>
          <radialGradient id="momo-sun-halo" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FFD26E" stopOpacity="0.34" />
            <stop offset="48%" stopColor="#F5A83D" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#F5A83D" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="1220" height="1080" fill="url(#studio-cover-dots)" />
        {/* Silky soft golden sunlight halo behind Momo (zero hard edge) */}
        <circle cx="1535" cy="430" r="460" fill="url(#momo-sun-halo)" />
        {/* Crisp editorial angled accent slash */}
        <line
          x1="1220"
          y1="0"
          x2="1070"
          y2="1080"
          stroke="url(#cover-slash-grad)"
          strokeWidth="3.5"
        />
        {/* Floating warm sunlit dust motes */}
        <circle cx="1270" cy="195" r="5" fill="#FFF2CC" opacity="0.65" />
        <circle cx="1340" cy="130" r="3.5" fill="#FFF2CC" opacity="0.48" />
        <circle cx="1775" cy="240" r="5.5" fill="#FFF2CC" opacity="0.55" />
        <circle cx="1185" cy="340" r="4" fill="#FFC857" opacity="0.52" />
      </svg>

      {/* Layer 3: Right-Side Expressive Anime Hero Cutout (Momo 2.5D pointing UP-LEFT at headline!) */}
      {rig ? (
        <div
          style={{
            position: "absolute",
            left: targetCenterX - momoCx * momoScale,
            top: targetTopY - momoTopY * momoScale,
            width: 1920 * momoScale,
            height: 1080 * momoScale,
            pointerEvents: "none",
          }}
        >
          {/* Inner 1920x1080 rig canvas mirrored around Momo's center cx=856 */}
          <div
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: 1920,
              height: 1080,
              transformOrigin: "0 0",
              transform: `scale(${momoScale})`,
            }}
          >
            <div
              style={{
                position: "absolute",
                inset: 0,
                transformOrigin: `${momoCx}px 540px`,
                transform: "scaleX(-1)",
                filter:
                  "drop-shadow(0 0 3px rgba(255, 248, 232, 0.92)) drop-shadow(0 22px 46px rgba(8, 6, 4, 0.56))",
              }}
            >
              {/* Raised pointing body */}
              <Img
                src={staticFile(`${rig.basePath}/${rig.bodies.excited.file}`)}
                style={{
                  position: "absolute",
                  left: rig.bodies.excited.x,
                  top: rig.bodies.excited.y,
                  width: rig.bodies.excited.w,
                  height: rig.bodies.excited.h,
                  display: "block",
                }}
              />
              {/* Head with energetic slight upbeat tilt + cheerful open smile */}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  transformOrigin: `${rig.neckPivot.x}px ${rig.neckPivot.y}px`,
                  transform: "rotate(2.2deg)",
                }}
              >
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
                <Img
                  src={staticFile(`${rig.basePath}/${rig.mouths.open.file}`)}
                  style={{
                    position: "absolute",
                    left: rig.mouths.open.x,
                    top: rig.mouths.open.y,
                    width: rig.mouths.open.w,
                    height: rig.mouths.open.h,
                    display: "block",
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Floating Comic-Editorial Stamp cleanly separated from Momo's hair */}
      <div
        style={{
          position: "absolute",
          left: 1006,
          top: 76,
          zIndex: 6,
          padding: "11px 24px",
          borderRadius: 14,
          background: "rgba(22, 27, 36, 0.92)",
          border: "3px solid #FFC44D",
          boxShadow: "0 14px 32px rgba(0, 0, 0, 0.42)",
          color: "#FFD26E",
          fontFamily: NOTEBOOK_THEME.fonts.mono,
          fontSize: 26,
          fontWeight: 800,
          letterSpacing: "0.06em",
          transform: "rotate(-4deg)",
        }}
      >
        ★ {stampText}
      </div>

      {/* Bottom dark vignette for crisp edge anchoring */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 150,
          background: "linear-gradient(180deg, rgba(16,20,28,0) 0%, rgba(12,15,22,0.62) 100%)",
          pointerEvents: "none",
        }}
      />

      {/* Layer 4: Left-Side High-CTR Editorial Typography & Data Stack (x: 80..1130) */}
      <div
        style={{
          position: "absolute",
          left: 82,
          top: 76,
          bottom: 74,
          width: 1036,
          zIndex: 5,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          gap: 28,
        }}
      >
        {/* Top Tag Row: Solid Amber Series Pill + Duration/Scenes Pill */}
        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
          <span
            style={{
              padding: "11px 26px",
              borderRadius: 999,
              background: "linear-gradient(135deg, #FFCA52 0%, #EC972A 100%)",
              color: "#1B150E",
              fontFamily: NOTEBOOK_THEME.fonts.mono,
              fontSize: 28,
              fontWeight: 900,
              letterSpacing: "0.03em",
              boxShadow: "0 8px 24px rgba(236, 151, 42, 0.34)",
            }}
          >
            {seriesTag}
          </span>
          <span
            style={{
              padding: "10px 22px",
              borderRadius: 999,
              background: "rgba(255, 250, 240, 0.08)",
              border: "1.8px solid rgba(255, 224, 168, 0.28)",
              color: "#F0E6D5",
              fontFamily: NOTEBOOK_THEME.fonts.mono,
              fontSize: 25,
              fontWeight: 700,
            }}
          >
            {isEn
              ? `${scenes.length} Scenes · ${formatCoverDuration(props.duration_sec)}`
              : `${scenes.length} 幕动画 · ${formatCoverDuration(props.duration_sec)}`}
          </span>
          {props.source_repo ? (
            <span
              style={{
                padding: "10px 22px",
                borderRadius: 999,
                background: "rgba(255, 196, 77, 0.16)",
                border: "1.8px solid rgba(255, 196, 77, 0.48)",
                color: "#FFD26E",
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 25,
                fontWeight: 800,
              }}
            >
              ★ {formatCoverStarCount(props.source_repo.stars)}
            </span>
          ) : null}
        </div>

        {/* Center Hero Headline + Scannable Keyword Strip */}
        <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
          <div
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.serif,
              fontSize: headlineFontSize,
              fontWeight: 900,
              lineHeight: 1.15,
              letterSpacing: "-0.015em",
              color: "#FFFDF7",
              textShadow: "0 10px 30px rgba(0, 0, 0, 0.48)",
              textWrap: "balance",
            }}
          >
            <span>{before}</span>
            {idx >= 0 ? (
              <span
                style={{
                  position: "relative",
                  display: "inline-block",
                  padding: "2px 18px 4px 18px",
                  margin: stackHighlightLine ? "0 0 10px 0" : "0 6px 0 0",
                }}
              >
                <span
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 6,
                    height: "42%",
                    background: "linear-gradient(90deg, rgba(232, 108, 42, 0.56) 0%, rgba(255, 196, 77, 0.36) 100%)",
                    borderRadius: 12,
                    transform: "rotate(-1deg)",
                    zIndex: 0,
                  }}
                />
                <span style={{ position: "relative", zIndex: 1, color: "#FFC857" }}>
                  {effHighlight}
                </span>
              </span>
            ) : null}
            {stackHighlightLine ? <br /> : null}
            <span>{stackHighlightLine ? after.trim() : after}</span>
          </div>

          {/* Tech Keyword Pills (e.g. SFT · RLHF · DPO · GRPO) or Crisp Subtitle Deck */}
          {badgeChips.length > 0 ? (
            <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
              {badgePrefix ? (
                <span
                  style={{
                    fontSize: 30,
                    fontWeight: 700,
                    color: "#C8BFB0",
                    marginRight: 4,
                  }}
                >
                  {badgePrefix}
                </span>
              ) : null}
              {badgeChips.map((chip, cIdx) => {
                const t = STUDIO_PILL_TONES[cIdx % STUDIO_PILL_TONES.length];
                return (
                  <span
                    key={`${chip}-${cIdx}`}
                    style={{
                      padding: "9px 22px",
                      borderRadius: 14,
                      background: t.bg,
                      border: `2px solid ${t.border}`,
                      color: t.fg,
                      fontFamily: NOTEBOOK_THEME.fonts.mono,
                      fontSize: 30,
                      fontWeight: 800,
                      letterSpacing: "0.02em",
                    }}
                  >
                    {chip}
                  </span>
                );
              })}
            </div>
          ) : plainDeck || hostSubhead ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 16,
                paddingLeft: 20,
                borderLeft: "5px solid #FFC44D",
                fontSize: 32,
                fontWeight: 600,
                lineHeight: 1.38,
                color: "#E4D9C8",
              }}
            >
              {plainDeck || hostSubhead}
            </div>
          ) : null}
        </div>

        {/* Bottom-Left Proof Strip: Chunky Metrics OR Briefing Rundown OR Chapter Pills */}
        {metrics.length > 0 ? (
          <div style={{ display: "flex", alignItems: "stretch", gap: 22 }}>
            {metrics.map((m, mIdx) => (
              <div
                key={`${m.label}-${mIdx}`}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: "24px 30px",
                  borderRadius: 22,
                  background: "rgba(22, 28, 38, 0.84)",
                  border: `2px solid ${m.border}`,
                  boxShadow: "0 16px 36px rgba(0, 0, 0, 0.34)",
                  display: "flex",
                  alignItems: "center",
                  gap: 22,
                }}
              >
                <div
                  style={{
                    fontFamily: NOTEBOOK_THEME.fonts.mono,
                    fontSize: m.value.length > 5 ? 46 : 62,
                    fontWeight: 900,
                    color: m.accent,
                    lineHeight: 1,
                    flexShrink: 0,
                  }}
                >
                  {m.value}
                </div>
                <div
                  style={{
                    fontSize: 26,
                    fontWeight: 700,
                    lineHeight: 1.3,
                    color: "#EFE6D8",
                    overflow: "hidden",
                    display: "-webkit-box",
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: "vertical",
                  }}
                >
                  {m.label}
                </div>
              </div>
            ))}
          </div>
        ) : hostBullets.length > 0 ? (
          <div
            style={{
              padding: "22px 28px",
              borderRadius: 22,
              background: "rgba(22, 28, 38, 0.84)",
              border: "2px solid rgba(255, 196, 77, 0.36)",
              boxShadow: "0 16px 36px rgba(0, 0, 0, 0.34)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {hostBullets.map((item, bIdx) => (
              <div
                key={bIdx}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                  fontSize: 27,
                  fontWeight: 700,
                  color: "#F4ECDF",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                <span
                  style={{
                    padding: "2px 12px",
                    borderRadius: 8,
                    background: bIdx === 0 ? "#FFC44D" : "rgba(255, 196, 77, 0.18)",
                    color: bIdx === 0 ? "#1B150E" : "#FFD26E",
                    fontFamily: NOTEBOOK_THEME.fonts.mono,
                    fontSize: 21,
                    fontWeight: 900,
                    flexShrink: 0,
                  }}
                >
                  0{bIdx + 1}
                </span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{item}</span>
              </div>
            ))}
          </div>
        ) : chapterPills.length > 0 ? (
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            {chapterPills.map((ch, cIdx) => {
              const t = STUDIO_PILL_TONES[cIdx % STUDIO_PILL_TONES.length];
              return (
                <div
                  key={`${ch}-${cIdx}`}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: "18px 22px",
                    borderRadius: 18,
                    background: "rgba(22, 28, 38, 0.84)",
                    border: `2px solid ${t.border}`,
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <span
                    style={{
                      fontFamily: NOTEBOOK_THEME.fonts.mono,
                      fontSize: 22,
                      fontWeight: 900,
                      color: t.fg,
                      flexShrink: 0,
                    }}
                  >
                    0{cIdx + 1}
                  </span>
                  <span
                    style={{
                      fontSize: 25,
                      fontWeight: 700,
                      color: "#F4ECDF",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {ch}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};

export const CoverStill: React.FC<ExplainerTimelineProps> = (props) => {
  const scenes = Array.isArray(props.scenes) ? props.scenes : [];
  const hasStudioVisuals =
    props.visual_style === "studio" ||
    (props.visual_style !== "classic" &&
      scenes.some(
        (s) =>
          s.component === "TalkingHostScene" ||
          Boolean(s.surface) ||
          Boolean(s.mascot && s.mascot.enabled)
      ));

  if (hasStudioVisuals) {
    return <StudioCoverStill {...props} />;
  }

  // Classic Light Paper Notebook Cover (preserved cleanly for visual_style="classic" & EP01)
  const isEn = String(props.language || "").toLowerCase().startsWith("en");
  const headline = props.cover_headline || props.title || (isEn ? "AI Architecture Deep Dive" : "AI 原理解析");
  const highlight = props.cover_highlight || "";
  const badge = props.cover_badge || props.series_title;

  const idx = highlight ? headline.indexOf(highlight) : -1;
  const before = idx >= 0 ? headline.slice(0, idx) : headline;
  const after = idx >= 0 ? headline.slice(idx + highlight.length) : "";

  const tokenScene = scenes.find(
    (s) =>
      (s.component === "TokenSplitScene" || s.component === "TitleRevealScene") &&
      Array.isArray(s.props?.tokens) &&
      (s.props?.tokens as unknown[]).length > 0 &&
      Array.isArray(s.props?.tokenIds) &&
      (s.props?.tokenIds as unknown[]).length > 0
  );
  const rawTokens = Array.isArray(tokenScene?.props?.tokens)
    ? (tokenScene?.props?.tokens as unknown[]).map((v) => String(v))
    : [];
  const rawTokenIds = Array.isArray(tokenScene?.props?.tokenIds)
    ? (tokenScene?.props?.tokenIds as unknown[]).map((v) => String(v))
    : [];
  const tokens = rawTokens.map((tok, i) => ({ tok, id: rawTokenIds[i] ?? "" })).slice(0, 4);
  const tokenWordRaw = String(tokenScene?.props?.word || "");
  const hasTokenHero = Boolean(
    tokenScene &&
      tokens.length > 0 &&
      (props.episode_id === "ep01-pilot" || tokenWordRaw.toLowerCase() === "strawberry")
  );
  const tokenWord = tokenWordRaw || "strawberry";
  const tokenNote = String(
    tokenScene?.props?.decimalNote ||
      tokenScene?.subtitle ||
      "9.11 > 9.9 ？ 背后是同一套切词逻辑"
  );

  const roadmapIndices =
    scenes.length <= 4
      ? scenes.map((_, i) => i)
      : [
          0,
          Math.floor((scenes.length - 1) / 3),
          Math.floor(((scenes.length - 1) * 2) / 3),
          scenes.length - 1,
        ];
  const roadmapScenes = roadmapIndices.map((sIdx) => ({
    index: sIdx + 1,
    scene: scenes[sIdx],
  }));
  const cardTones = [
    { bg: NOTEBOOK_THEME.colors.blueSoft, border: NOTEBOOK_THEME.colors.blueBorder, fg: NOTEBOOK_THEME.colors.blue },
    { bg: NOTEBOOK_THEME.colors.amberSoft, border: NOTEBOOK_THEME.colors.amberBorder, fg: NOTEBOOK_THEME.colors.amber },
    { bg: NOTEBOOK_THEME.colors.greenSoft, border: NOTEBOOK_THEME.colors.greenBorder, fg: NOTEBOOK_THEME.colors.green },
    { bg: NOTEBOOK_THEME.colors.cardWarm, border: NOTEBOOK_THEME.colors.borderStrong, fg: NOTEBOOK_THEME.colors.inkSoft },
  ];

  const sourceRepo = props.source_repo ?? null;
  const repoHeroScene = scenes.find((s) => s.component === "RepoHeroScene");
  const repoHighlightsRaw = Array.isArray(repoHeroScene?.props?.highlights)
    ? (repoHeroScene?.props?.highlights as unknown[]).map((v) => String(v).trim()).filter(Boolean)
    : [];
  const repoPills = (
    repoHighlightsRaw.length > 0
      ? repoHighlightsRaw
      : Array.isArray(sourceRepo?.topics)
        ? sourceRepo.topics
        : []
  ).slice(0, 3);

  const stampLabel = isEn
    ? sourceRepo
      ? "3-Min Breakdown"
      : hasTokenHero
        ? "How AI Sees Text"
        : `${scenes.length} Scenes · ${formatCoverDuration(props.duration_sec)}`
    : sourceRepo
      ? "3 分钟看懂"
      : hasTokenHero
        ? "AI 的眼睛长这样"
        : `${scenes.length} 幕动画 · ${formatCoverDuration(props.duration_sec)}`;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: NOTEBOOK_THEME.colors.paper,
        color: NOTEBOOK_THEME.colors.ink,
        fontFamily: NOTEBOOK_THEME.fonts.sans,
        padding: "74px 92px",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
      }}
    >
      <svg
        width="100%"
        height="100%"
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      >
        <defs>
          <pattern id="cover-dot-grid" width="28" height="28" patternUnits="userSpaceOnUse">
            <circle cx="14" cy="14" r="1.4" fill={NOTEBOOK_THEME.colors.dotGrid} />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#cover-dot-grid)" />
      </svg>

      <div
        style={{
          position: "relative",
          zIndex: 2,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <span
            style={{
              padding: "10px 24px",
              borderRadius: 999,
              background: NOTEBOOK_THEME.colors.card,
              border: `2px solid ${NOTEBOOK_THEME.colors.borderStrong}`,
              fontFamily: NOTEBOOK_THEME.fonts.mono,
              fontSize: 28,
              fontWeight: 700,
              color: NOTEBOOK_THEME.colors.amber,
            }}
          >
            {formatEpisodeTag(props.series_title, props.episode_number)}
          </span>
          <span
            style={{
              padding: "10px 24px",
              borderRadius: 999,
              background: NOTEBOOK_THEME.colors.blueSoft,
              border: `2px solid ${NOTEBOOK_THEME.colors.blueBorder}`,
              fontSize: 26,
              fontWeight: 700,
              color: NOTEBOOK_THEME.colors.blue,
            }}
          >
            {badge}
          </span>
          {sourceRepo ? (
            <span
              style={{
                padding: "10px 22px",
                borderRadius: 999,
                background: NOTEBOOK_THEME.colors.amberSoft,
                border: `2px solid ${NOTEBOOK_THEME.colors.amberBorder}`,
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 26,
                fontWeight: 800,
                color: NOTEBOOK_THEME.colors.amber,
              }}
            >
              ★ {formatCoverStarCount(sourceRepo.stars)}
            </span>
          ) : null}
        </div>

        <span
          style={{
            padding: "10px 22px",
            borderRadius: 12,
            border: `2.5px solid ${hasTokenHero ? NOTEBOOK_THEME.colors.red : NOTEBOOK_THEME.colors.amberBorder}`,
            color: hasTokenHero ? NOTEBOOK_THEME.colors.red : NOTEBOOK_THEME.colors.amber,
            fontFamily: NOTEBOOK_THEME.fonts.mono,
            fontSize: 26,
            fontWeight: 700,
            transform: "rotate(-3deg)",
            background: NOTEBOOK_THEME.colors.card,
          }}
        >
          {stampLabel}
        </span>
      </div>

      <div
        style={{
          position: "relative",
          zIndex: 2,
          fontFamily: NOTEBOOK_THEME.fonts.serif,
          fontSize: headline.length > 14 ? 88 : 102,
          fontWeight: 800,
          lineHeight: 1.18,
          letterSpacing: "-0.01em",
          color: NOTEBOOK_THEME.colors.ink,
        }}
      >
        <span>{before}</span>
        {idx >= 0 && (
          <span
            style={{
              position: "relative",
              display: "inline-block",
              padding: "0 14px",
              margin: "0 4px",
            }}
          >
            <span
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: 8,
                height: "44%",
                background: "rgba(200, 90, 50, 0.24)",
                borderRadius: 10,
                zIndex: 0,
              }}
            />
            <span style={{ position: "relative", zIndex: 1, color: NOTEBOOK_THEME.colors.amber }}>
              {highlight}
            </span>
          </span>
        )}
        <span>{after}</span>
      </div>

      {sourceRepo ? (
        <div
          style={{
            position: "relative",
            zIndex: 2,
            padding: "36px 46px",
            borderRadius: 28,
            background: NOTEBOOK_THEME.colors.card,
            border: `2px solid ${NOTEBOOK_THEME.colors.borderStrong}`,
            boxShadow: cardShadow,
            display: "flex",
            flexDirection: "column",
            gap: 24,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 40,
                  fontWeight: 800,
                  color: NOTEBOOK_THEME.colors.blue,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  marginBottom: 8,
                }}
              >
                <span style={{ color: NOTEBOOK_THEME.colors.muted, fontWeight: 600 }}>github.com / </span>
                {sourceRepo.full_name}
              </div>
              {sourceRepo.description ? (
                <div
                  style={{
                    fontSize: 26,
                    fontWeight: 500,
                    color: NOTEBOOK_THEME.colors.inkSoft,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {sourceRepo.description}
                </div>
              ) : null}
            </div>
          </div>

          {repoPills.length > 0 ? (
            <div style={{ display: "flex", alignItems: "stretch", gap: 18 }}>
              {repoPills.map((pill, idxPos) => {
                const tone = cardTones[idxPos % cardTones.length];
                return (
                  <div
                    key={`${pill}-${idxPos}`}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      padding: "18px 22px",
                      borderRadius: 18,
                      background: NOTEBOOK_THEME.colors.paper,
                      border: `1.5px solid ${tone.border}`,
                      boxShadow: tileShadow,
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                    }}
                  >
                    <span
                      style={{
                        padding: "4px 12px",
                        borderRadius: 999,
                        background: tone.bg,
                        border: `1.5px solid ${tone.border}`,
                        fontFamily: NOTEBOOK_THEME.fonts.mono,
                        fontSize: 20,
                        fontWeight: 800,
                        color: tone.fg,
                        flexShrink: 0,
                      }}
                    >
                      0{idxPos + 1}
                    </span>
                    <span
                      style={{
                        fontSize: 26,
                        fontWeight: 700,
                        color: NOTEBOOK_THEME.colors.ink,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {pill}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : hasTokenHero ? (
        <div
          style={{
            position: "relative",
            zIndex: 2,
            padding: "42px 52px",
            borderRadius: 28,
            background: NOTEBOOK_THEME.colors.card,
            border: `2px solid ${NOTEBOOK_THEME.colors.borderStrong}`,
            boxShadow: cardShadow,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 32,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
              <span
                style={{
                  fontFamily: NOTEBOOK_THEME.fonts.mono,
                  fontSize: 58,
                  fontWeight: 700,
                  color: NOTEBOOK_THEME.colors.ink,
                }}
              >
                {tokenWord}
              </span>
              {tokenWord === "strawberry" && (
                <span
                  style={{
                    padding: "8px 20px",
                    borderRadius: 999,
                    background: NOTEBOOK_THEME.colors.redSoft,
                    border: `2.5px solid ${NOTEBOOK_THEME.colors.red}`,
                    color: NOTEBOOK_THEME.colors.red,
                    fontSize: 34,
                    fontWeight: 800,
                  }}
                >
                  {isEn ? "2 r's ?" : "2 个 r ?"}
                </span>
              )}
            </div>
            <span style={{ fontFamily: NOTEBOOK_THEME.fonts.mono, fontSize: 24, color: NOTEBOOK_THEME.colors.muted }}>
              {tokenNote}
            </span>
          </div>

          <div style={{ fontFamily: NOTEBOOK_THEME.fonts.mono, fontSize: 54, fontWeight: 700, color: NOTEBOOK_THEME.colors.amber }}>
            ⇒
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
            {tokens.map((item) => (
              <div
                key={`${item.tok}-${item.id}`}
                style={{
                  minWidth: 162,
                  padding: "20px 24px",
                  borderRadius: 20,
                  background: NOTEBOOK_THEME.colors.paper,
                  border: `2px solid ${NOTEBOOK_THEME.colors.blueBorder}`,
                  boxShadow: tileShadow,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 12,
                }}
              >
                <span style={{ fontFamily: NOTEBOOK_THEME.fonts.mono, fontSize: 44, fontWeight: 700, color: NOTEBOOK_THEME.colors.blue }}>
                  {item.tok}
                </span>
                <span
                  style={{
                    padding: "6px 18px",
                    borderRadius: 10,
                    background: NOTEBOOK_THEME.colors.amberSoft,
                    border: `1.5px solid ${NOTEBOOK_THEME.colors.amberBorder}`,
                    fontFamily: NOTEBOOK_THEME.fonts.mono,
                    fontSize: 28,
                    fontWeight: 700,
                    color: NOTEBOOK_THEME.colors.amber,
                  }}
                >
                  #{item.id}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div
          style={{
            position: "relative",
            zIndex: 2,
            padding: "34px 40px",
            borderRadius: 28,
            background: NOTEBOOK_THEME.colors.card,
            border: `2px solid ${NOTEBOOK_THEME.colors.borderStrong}`,
            boxShadow: cardShadow,
            display: "flex",
            alignItems: "stretch",
            gap: 18,
          }}
        >
          {roadmapScenes.map(({ index: stepNo, scene }, idxPos) => {
            const tone = cardTones[idxPos % cardTones.length];
            const chLabel =
              cleanChapterLabel(scene.chapter) || (isEn ? `Part ${stepNo}` : `第 ${stepNo} 幕`);
            return (
              <React.Fragment key={scene.id || stepNo}>
                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: "24px 26px",
                    borderRadius: 20,
                    background: NOTEBOOK_THEME.colors.paper,
                    border: `1.5px solid ${tone.border}`,
                    boxShadow: tileShadow,
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: 14,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <span
                      style={{
                        padding: "5px 14px",
                        borderRadius: 999,
                        background: tone.bg,
                        border: `1.5px solid ${tone.border}`,
                        fontFamily: NOTEBOOK_THEME.fonts.mono,
                        fontSize: 20,
                        fontWeight: 700,
                        color: tone.fg,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {String(stepNo).padStart(2, "0")} · {chLabel}
                    </span>
                  </div>
                  <div
                    style={{
                      fontFamily: NOTEBOOK_THEME.fonts.sans,
                      fontSize: 28,
                      fontWeight: 800,
                      lineHeight: 1.32,
                      color: NOTEBOOK_THEME.colors.ink,
                      overflow: "hidden",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                    }}
                  >
                    {scene.title || chLabel}
                  </div>
                </div>
                {idxPos < roadmapScenes.length - 1 && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      fontFamily: NOTEBOOK_THEME.fonts.mono,
                      fontSize: 30,
                      fontWeight: 700,
                      color: NOTEBOOK_THEME.colors.amber,
                    }}
                  >
                    →
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      )}
    </AbsoluteFill>
  );
};
