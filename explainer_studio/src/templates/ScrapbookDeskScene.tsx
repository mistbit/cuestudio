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
  BoilingSketchBox,
  CameraStage,
  CountUpNumber,
  ImpactStamp,
  type CameraKeyframe,
} from "../components/MotionPrimitives";
import { HighlighterSweep } from "../components/HandDrawn";
import { NOTEBOOK_THEME } from "../theme";
import { useStudioLang } from "../language";
import type { TimelineScene } from "../types";

export interface ScrapbookStop {
  id: string;
  cue?: string;
  frame?: number;
  year: string;
  title: string;
  body: string;
  highlight?: string;
  metricTo?: number;
  metricSuffix?: string;
  metricDecimals?: number;
  stickyNote?: string;
  imageFile?: string;
  imageFit?: "cover" | "contain" | "clipping";
  sourceLabel?: string;
  highlightBox?: { left: number; top: number; width: number; height: number };
  tone?: "kraft" | "cream" | "dark" | "green";
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rotateDeg?: number;
  cameraScale?: number;
  stampText?: string;
}

function autoLayoutStops(stops: ScrapbookStop[]): Array<
  ScrapbookStop & {
    x: number;
    y: number;
    w: number;
    h: number;
    rotateDeg: number;
    cameraScale: number;
  }
> {
  const n = stops.length;
  const presets: Record<number, Array<{ x: number; y: number; w: number; h: number; r: number; s: number }>> = {
    1: [{ x: 1500, y: 860, w: 1240, h: 720, r: -0.9, s: 1.15 }],
    2: [
      { x: 940, y: 820, w: 860, h: 560, r: -1.6, s: 1.32 },
      { x: 2060, y: 880, w: 860, h: 560, r: 1.4, s: 1.32 },
    ],
    3: [
      { x: 760, y: 520, w: 680, h: 430, r: -1.8, s: 1.4 },
      { x: 1620, y: 1120, w: 700, h: 440, r: 1.5, s: 1.4 },
      { x: 2320, y: 560, w: 680, h: 430, r: -1.2, s: 1.4 },
    ],
    4: [
      { x: 760, y: 490, w: 620, h: 390, r: -1.9, s: 1.44 },
      { x: 1820, y: 450, w: 640, h: 400, r: 1.4, s: 1.44 },
      { x: 1080, y: 1160, w: 620, h: 390, r: 1.6, s: 1.44 },
      { x: 2180, y: 1150, w: 640, h: 400, r: -1.4, s: 1.44 },
    ],
  };

  return stops.map((st, idx) => {
    const preset = presets[n]?.[idx];
    const cols = Math.min(4, Math.max(2, Math.ceil(n / 2)));
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    const autoX = preset ? preset.x : 540 + col * Math.round(1920 / Math.max(1, cols - 1));
    const autoY = preset ? preset.y : (row === 0 ? 470 : 1140) + (col % 2 === 0 ? -24 : 30);
    const hasImg = Boolean(st.imageFile && st.imageFile.trim());
    const autoW = preset ? preset.w : hasImg ? 680 : 560;
    const autoH = preset ? preset.h : hasImg ? 450 : 350;
    const autoR = preset ? preset.r : idx % 2 === 0 ? -1.6 : 1.5;
    const autoS = preset ? preset.s : hasImg ? 1.36 : 1.46;

    return {
      ...st,
      x: typeof st.x === "number" ? st.x : autoX,
      y: typeof st.y === "number" ? st.y : autoY,
      w: typeof st.w === "number" ? st.w : autoW,
      h: typeof st.h === "number" ? st.h : autoH,
      rotateDeg: typeof st.rotateDeg === "number" ? st.rotateDeg : autoR,
      cameraScale: typeof st.cameraScale === "number" ? st.cameraScale : autoS,
    };
  });
}

interface ScrapbookDeskProps {
  badge?: string;
  worldTitle?: string;
  stops?: ScrapbookStop[];
  pullOutAtEnd?: boolean;
}

const DEFAULT_STOPS: ScrapbookStop[] = [
  {
    id: "y1991",
    cue: "step_1",
    year: "1991",
    title: "Jacobs & Jordan · 专家混合起源",
    body: "首次提出 Mixture of Experts 思想：把复杂任务拆给多个独立子网络分工协作。",
    highlight: "多个子网络分工",
    stickyNote: "起点：门控 + 子专家",
    tone: "kraft",
    x: 520,
    y: 470,
    w: 560,
    h: 340,
    rotateDeg: -2.2,
    cameraScale: 1.48,
  },
  {
    id: "y2013",
    frame: 145,
    year: "2013",
    title: "条件计算框架",
    body: "Bengio 等人提出 Conditional Computation，探索按输入动态激活部分神经网络，让稀疏架构具备可训练基础。",
    highlight: "动态激活部分网络",
    tone: "cream",
    x: 1220,
    y: 380,
    w: 540,
    h: 320,
    rotateDeg: 1.6,
    cameraScale: 1.5,
  },
  {
    id: "y2017",
    cue: "step_2",
    year: "2017",
    title: "Shazeer 稀疏门控 MoE",
    body: "首次把大规模稀疏门控 MoE 层塞进深度神经网络，引爆现代大模型稀疏计算浪潮。",
    highlight: "首次塞进深度网络",
    stickyNote: "里程碑论文实拍!",
    tone: "cream",
    x: 2020,
    y: 480,
    w: 760,
    h: 500,
    rotateDeg: -1.1,
    cameraScale: 1.38,
  },
  {
    id: "y2020",
    cue: "step_3",
    year: "2020",
    title: "Google GShard",
    body: "引入高效 Top-2 门控与跨设备分片，将模型规模一举推向六千亿参数。",
    metricTo: 600,
    metricSuffix: "B 参数",
    stickyNote: "Top-2 门控",
    tone: "dark",
    x: 840,
    y: 1120,
    w: 580,
    h: 360,
    rotateDeg: 1.8,
    cameraScale: 1.48,
  },
  {
    id: "y2021",
    cue: "step_4",
    year: "2021",
    title: "Switch Transformer",
    body: "极限简化为 Top-1 单专家路由，大幅降低通信与路由复杂度，冲破万亿参数门槛。",
    metricTo: 1.6,
    metricDecimals: 1,
    metricSuffix: "T 参数",
    stickyNote: "迈入万亿时代!",
    tone: "kraft",
    x: 1620,
    y: 1180,
    w: 580,
    h: 360,
    rotateDeg: -1.6,
    cameraScale: 1.48,
  },
  {
    id: "y2024",
    cue: "step_5",
    year: "2024+",
    title: "Mixtral & DeepSeek 开源主流",
    body: "开源社区把细粒度 MoE、共享专家与无辅助损失均衡推向极致，成为顶级大模型标配。",
    highlight: "开源全面普及",
    stampText: "MAINSTREAM ✓",
    tone: "green",
    x: 2420,
    y: 1140,
    w: 600,
    h: 370,
    rotateDeg: 1.3,
    cameraScale: 1.44,
  },
];

const CARD_TONE = {
  kraft: {
    bg: "#F3E6CE",
    border: "#B7966B",
    ink: "#261E15",
    sub: "#594836",
    accent: "#B84A27",
  },
  cream: {
    bg: "#FDFBF6",
    border: "#9B907E",
    ink: "#1E2228",
    sub: "#4C535D",
    accent: "#2B59C3",
  },
  dark: {
    bg: "#212A32",
    border: "#E6B45A",
    ink: "#F6F1E6",
    sub: "#C7CED6",
    accent: "#F0B95A",
  },
  green: {
    bg: "#E6F3EC",
    border: "#2A7B62",
    ink: "#173127",
    sub: "#33584A",
    accent: "#1F7A5A",
  },
};

export const ScrapbookDeskScene: React.FC<{ scene: TimelineScene }> = ({
  scene,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const lang = useStudioLang();
  const p = (scene.props || {}) as ScrapbookDeskProps;

  const worldW = 3000;
  const worldH = 1720;

  // Memoize stop layout & virtual camera keyframes so CameraStage useMemo hits every frame
  const { resolvedStops, keyframes } = useMemo(() => {
    const rawStops: ScrapbookStop[] =
      Array.isArray(p.stops) && p.stops.length > 0 ? p.stops : DEFAULT_STOPS;
    const stops = autoLayoutStops(rawStops);

    const resStops = stops.map((st, idx) => {
      let trig = Math.round((idx / Math.max(1, stops.length)) * (scene.duration_frames * 0.82));
      if (typeof st.frame === "number") {
        trig = st.frame;
      } else if (st.cue && typeof scene.cues[st.cue] === "number") {
        trig = scene.cues[st.cue];
      }
      return { ...st, triggerFrame: Math.max(0, trig) };
    });

    const kfs: CameraKeyframe[] = [];
    if (resStops.length === 1) {
      const only = resStops[0];
      const baseScale = only.cameraScale ?? 1.15;
      kfs.push({
        frame: 0,
        x: only.x - 18,
        y: only.y + 8,
        scale: baseScale * 0.96,
        rotateDeg: -(only.rotateDeg ?? 0) * 0.35,
      });
      kfs.push({
        frame: Math.max(24, scene.duration_frames - 1),
        x: only.x + 14,
        y: only.y - 6,
        scale: baseScale * 1.06,
        rotateDeg: -(only.rotateDeg ?? 0) * 0.65,
      });
    } else {
      resStops.forEach((st, idx) => {
        const arriveF = idx === 0 ? 0 : st.triggerFrame;
        const holdUntil =
          idx < resStops.length - 1
            ? Math.max(arriveF + 14, resStops[idx + 1].triggerFrame - 24)
            : Math.max(arriveF + 24, scene.duration_frames - 70);
        const camScale = st.cameraScale ?? 1.44;
        const camRot = -(st.rotateDeg ?? 0) * 0.45;
        kfs.push({
          frame: arriveF,
          x: st.x,
          y: st.y,
          scale: camScale,
          rotateDeg: camRot,
        });
        if (holdUntil > arriveF + 6) {
          kfs.push({
            frame: holdUntil,
            x: st.x + 12,
            y: st.y - 4,
            scale: camScale * 1.03,
            rotateDeg: camRot,
          });
        }
      });

      if (p.pullOutAtEnd !== false && scene.duration_frames > 120) {
        kfs.push({
          frame: Math.max(1, scene.duration_frames - 22),
          x: worldW / 2,
          y: worldH / 2 + 20,
          scale: 0.64,
          rotateDeg: 0,
        });
      }
    }
    return { resolvedStops: resStops, keyframes: kfs };
  }, [p.stops, p.pullOutAtEnd, scene.duration_frames, scene.cues]);

  return (
    <AbsoluteFill>
      <CameraStage
        worldWidth={worldW}
        worldHeight={worldH}
        keyframes={keyframes}
        ambientDrift
      >
        {/* Subtle Desk Watermark Grid & Editorial Header painted on the desk */}
        <div
          style={{
            position: "absolute",
            left: 140,
            top: 86,
            fontFamily: NOTEBOOK_THEME.fonts.serif,
            fontSize: 54,
            fontWeight: 800,
            color: "rgba(62, 50, 36, 0.22)",
            letterSpacing: "0.08em",
          }}
        >
          {p.worldTitle ||
            (lang === "en"
              ? "TIMELINE ARCHIVE"
              : "TIMELINE ARCHIVE · MoE 架构演进档案")}
        </div>

        {/* Hand-drawn dashed ink connector lines between chronological stops */}
        <svg
          width={worldW}
          height={worldH}
          style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        >
          {resolvedStops.slice(0, -1).map((a, idx) => {
            const b = resolvedStops[idx + 1];
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2 - (idx % 2 === 0 ? 90 : -90);
            const prog = interpolate(
              frame,
              [Math.max(0, b.triggerFrame - 24), b.triggerFrame + 6],
              [0, 1],
              { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
            );
            return (
              <g key={a.id} opacity={0.18 + prog * 0.68}>
                <path
                  d={`M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`}
                  fill="none"
                  stroke="#7D6B55"
                  strokeWidth="4.5"
                  strokeDasharray="14 10"
                  strokeLinecap="round"
                />
                <circle cx={b.x} cy={b.y} r="10" fill="#C85A32" opacity={prog} />
              </g>
            );
          })}
        </svg>

        {/* Individual Pinned Clippings, Paper Screenshots, and Sticky Notes */}
        {resolvedStops.map((st, idx) => {
          const w = st.w ?? 560;
          const h = st.h ?? 350;
          const tone = CARD_TONE[st.tone || "cream"];
          const enterSpr = spring({
            frame: Math.max(0, frame - Math.max(0, st.triggerFrame - 12)),
            fps,
            config: { damping: 16, stiffness: 150, mass: 0.85 },
          });
          const isCurrent =
            frame >= st.triggerFrame - 8 &&
            (idx === resolvedStops.length - 1 ||
              frame < resolvedStops[idx + 1].triggerFrame - 8);
          const hasImage = Boolean(st.imageFile && st.imageFile.trim());

          return (
            <div
              key={st.id}
              style={{
                position: "absolute",
                left: st.x - w / 2,
                top: st.y - h / 2,
                width: w,
                height: h,
                transform: `rotate(${st.rotateDeg ?? 0}deg) scale(${interpolate(enterSpr, [0, 1], [0.92, isCurrent ? 1.03 : 0.98]).toFixed(3)})`,
                opacity: 0.38 + enterSpr * 0.62,
                borderRadius: 12,
                boxShadow: isCurrent
                  ? "0 24px 42px rgba(42, 30, 16, 0.24)"
                  : "0 10px 20px rgba(42, 30, 16, 0.14)",
              }}
            >
              {/* Masking Tape Strip at top center */}
              <div
                style={{
                  position: "absolute",
                  top: -16,
                  left: "50%",
                  width: 118,
                  height: 30,
                  transform: "translateX(-50%) rotate(-2.5deg)",
                  background: "rgba(235, 222, 186, 0.82)",
                  border: "1px solid rgba(168, 150, 114, 0.45)",
                  zIndex: 25,
                }}
              />

              {/* Boiling Rough Hand-Drawn Card Frame */}
              <BoilingFrame
                width={w}
                height={h}
                stroke={isCurrent ? tone.accent : tone.border}
                strokeWidth={isCurrent ? 3.8 : 2.6}
                roughness={1.9}
                boilStep={4}
              >
                <div
                  style={{
                    width: "100%",
                    height: "100%",
                    backgroundColor: tone.bg,
                    padding: hasImage ? "18px 20px" : "26px 28px",
                    boxSizing: "border-box",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    position: "relative",
                  }}
                >
                  {/* Top year pill + title */}
                  <div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 10,
                      }}
                    >
                      <span
                        style={{
                          fontFamily: NOTEBOOK_THEME.fonts.mono,
                          fontSize: 24,
                          fontWeight: 800,
                          color: tone.accent,
                          letterSpacing: "0.06em",
                        }}
                      >
                        {st.year}
                      </span>
                      <span
                        style={{
                          fontFamily: NOTEBOOK_THEME.fonts.mono,
                          fontSize: 14,
                          fontWeight: 700,
                          color: tone.sub,
                          opacity: 0.8,
                        }}
                      >
                        {st.sourceLabel || `ARCHIVE #${String(idx + 1).padStart(2, "0")}`}
                      </span>
                    </div>

                    <div
                      style={{
                        fontFamily: NOTEBOOK_THEME.fonts.serif,
                        fontSize: hasImage ? 30 : 34,
                        fontWeight: 800,
                        color: tone.ink,
                        lineHeight: 1.25,
                        marginBottom: 10,
                      }}
                    >
                      {st.title}
                    </div>
                  </div>

                  {/* Either Original Excerpt Clipping Strip, Full Paper/Chart Image, or Editorial Text */}
                  {hasImage && st.imageFit === "clipping" ? (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "space-between",
                        gap: 18,
                        flex: 1,
                        minHeight: 0,
                        paddingTop: 6,
                      }}
                    >
                      {/* Authentic Full-Width Source Excerpt Cutout (Zero Cropping!) */}
                      <div
                        style={{
                          padding: "18px 22px",
                          borderRadius: 12,
                          background: "#FFFFFF",
                          border: "1.5px solid rgba(110, 96, 78, 0.28)",
                          borderLeft: `6px solid ${tone.accent}`,
                          boxShadow: "0 8px 20px rgba(42, 30, 16, 0.08)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            fontFamily: NOTEBOOK_THEME.fonts.mono,
                            fontSize: 12,
                            fontWeight: 700,
                            letterSpacing: "0.1em",
                            color: tone.sub,
                            opacity: 0.72,
                          }}
                        >
                          {lang === "en"
                            ? "ORIGINAL SOURCE EXCERPT"
                            : "ORIGINAL SOURCE EXCERPT · 原文信源摘录"}
                        </div>
                        <Img
                          src={staticFile(st.imageFile!)}
                          style={{
                            width: "100%",
                            height: "auto",
                            maxHeight: 220,
                            objectFit: "contain",
                            objectPosition: "left center",
                            display: "block",
                          }}
                        />
                      </div>

                      {/* Bold Editorial Takeaway + Highlighter below clipping */}
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 12,
                          paddingRight: st.stampText ? 210 : 8,
                          paddingBottom: 4,
                        }}
                      >
                        {st.body ? (
                          <div
                            style={{
                              fontFamily: NOTEBOOK_THEME.fonts.sans,
                              fontSize: 25,
                              fontWeight: 600,
                              lineHeight: 1.5,
                              color: tone.ink,
                            }}
                          >
                            {st.body}
                          </div>
                        ) : null}
                        {st.highlight ? (
                          <div
                            style={{
                              fontFamily: NOTEBOOK_THEME.fonts.sans,
                              fontSize: 23,
                              fontWeight: 800,
                              color: tone.ink,
                            }}
                          >
                            <HighlighterSweep
                              startFrame={st.triggerFrame + 14}
                              color="rgba(255, 214, 92, 0.65)"
                              heightRatio={0.56}
                            >
                              ★ {st.highlight}
                            </HighlighterSweep>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : hasImage ? (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                        flex: 1,
                        minHeight: 0,
                      }}
                    >
                      <div
                        style={{
                          position: "relative",
                          flex: 1,
                          minHeight: 0,
                          borderRadius: 10,
                          overflow: "hidden",
                          border: "1.5px solid rgba(110, 96, 78, 0.35)",
                          background: st.imageFit === "contain" ? "#161B22" : "#FFFFFF",
                        }}
                      >
                        <Img
                          src={staticFile(st.imageFile!)}
                          style={{
                            width: "100%",
                            height: "100%",
                            objectFit: st.imageFit === "contain" ? "contain" : "cover",
                            objectPosition: st.imageFit === "contain" ? "50% 50%" : "50% 28%",
                          }}
                        />
                        {st.highlightBox || st.id === "y2017" ? (
                          <BoilingSketchBox
                            width={st.highlightBox?.width ?? 436}
                            height={st.highlightBox?.height ?? 162}
                            startFrame={st.triggerFrame + 16}
                            color="#C94038"
                            strokeWidth={4}
                            style={{
                              left: st.highlightBox?.left ?? 146,
                              top: st.highlightBox?.top ?? 178,
                            }}
                          />
                        ) : null}
                      </div>
                      {st.body && resolvedStops.length === 1 ? (
                        <div
                          style={{
                            fontFamily: NOTEBOOK_THEME.fonts.sans,
                            fontSize: 21,
                            lineHeight: 1.42,
                            color: tone.sub,
                            padding: "6px 8px 2px",
                            paddingRight: st.stampText ? 210 : 8,
                          }}
                        >
                          {st.body}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 14,
                        flex: 1,
                        justifyContent: "center",
                      }}
                    >
                      {typeof st.metricTo === "number" ? (
                        <div
                          style={{
                            fontFamily: NOTEBOOK_THEME.fonts.mono,
                            fontSize: 64,
                            fontWeight: 900,
                            color: tone.accent,
                            lineHeight: 1.0,
                          }}
                        >
                          <CountUpNumber
                            to={st.metricTo}
                            decimals={st.metricDecimals ?? 0}
                            suffix={st.metricSuffix ?? ""}
                            startFrame={st.triggerFrame + 4}
                            durationFrames={26}
                          />
                        </div>
                      ) : null}
                      <div
                        style={{
                          fontFamily: NOTEBOOK_THEME.fonts.sans,
                          fontSize: 22,
                          lineHeight: 1.52,
                          color: tone.sub,
                        }}
                      >
                        {st.body}
                      </div>
                      {st.highlight ? (
                        <div
                          style={{
                            fontFamily: NOTEBOOK_THEME.fonts.sans,
                            fontSize: 22,
                            fontWeight: 800,
                            color: tone.ink,
                          }}
                        >
                          <HighlighterSweep
                            startFrame={st.triggerFrame + 14}
                            color={
                              st.tone === "dark"
                                ? "rgba(240, 185, 90, 0.34)"
                                : "rgba(255, 214, 92, 0.62)"
                            }
                            heightRatio={0.56}
                          >
                            ★ {st.highlight}
                          </HighlighterSweep>
                        </div>
                      ) : null}
                    </div>
                  )}

                  {st.stampText ? (
                    <div style={{ position: "absolute", right: 20, bottom: 18 }}>
                      <ImpactStamp
                        text={st.stampText}
                        startFrame={st.triggerFrame + 22}
                        color="#1F7A5A"
                        bg="rgba(255,255,255,0.92)"
                        rotateDeg={-7}
                        fontSize={22}
                      />
                    </div>
                  ) : null}
                </div>
              </BoilingFrame>

              {/* Tilted Yellow Post-It Margin Sticky Note */}
              {st.stickyNote ? (
                <div
                  style={{
                    position: "absolute",
                    right: -46,
                    top: 72,
                    padding: "12px 18px",
                    background: "#FFF3A8",
                    border: "1.5px solid #D9C362",
                    borderRadius: 4,
                    boxShadow: "0 10px 22px rgba(42, 30, 16, 0.22)",
                    fontFamily: NOTEBOOK_THEME.fonts.sans,
                    fontSize: 20,
                    fontWeight: 700,
                    color: "#3A2F14",
                    transform: `rotate(6deg) scale(${spring({
                      frame: Math.max(0, frame - (st.triggerFrame + 18)),
                      fps,
                      config: { damping: 12, stiffness: 220 },
                    }).toFixed(3)})`,
                    zIndex: 30,
                  }}
                >
                  ✎ {st.stickyNote}
                </div>
              ) : null}
            </div>
          );
        })}
      </CameraStage>
    </AbsoluteFill>
  );
};
