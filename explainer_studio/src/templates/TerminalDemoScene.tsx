import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { HighlighterSweep, NoteStamp } from "../components/HandDrawn";
import { NoteCard, StatusPill } from "../components/NotebookPrimitives";
import { NOTEBOOK_THEME, cardShadow } from "../theme";
import type { TimelineScene } from "../types";

export interface TerminalCommandItem {
  cue?: string;
  prompt?: string;
  cmd: string;
  output?: string[];
  note?: string;
}

interface TerminalDemoProps {
  badge?: string;
  shellTitle?: string;
  commands?: TerminalCommandItem[];
  sideTitle?: string;
  sidePoints?: string[];
  stampText?: string;
}

const DEFAULT_COMMANDS: TerminalCommandItem[] = [
  {
    cue: "cmd_1",
    prompt: "$",
    cmd: "git clone https://github.com/owner/repo.git",
    output: ["Cloning into 'repo'... done."],
    note: "克隆仓库到本地工作区",
  },
  {
    cue: "cmd_2",
    prompt: "$",
    cmd: "cd repo && uv sync",
    output: ["Resolved dependencies in 1.2s"],
    note: "安装独立依赖",
  },
  {
    cue: "cmd_3",
    prompt: "$",
    cmd: "./run --demo",
    output: ["✓ Server listening on http://127.0.0.1:8000"],
    note: "启动并验证功能",
  },
];

export const TerminalDemoScene: React.FC<{ scene: TimelineScene }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = (scene.props || {}) as TerminalDemoProps;

  const badge = p.badge || "QUICK START · 30 秒上手";
  const shellTitle = p.shellTitle || "zsh · ~/workspace";
  const commands =
    Array.isArray(p.commands) && p.commands.length > 0
      ? p.commands.slice(0, 4)
      : DEFAULT_COMMANDS;
  const sideTitle = p.sideTitle || "上手关键步骤";
  const sidePoints =
    Array.isArray(p.sidePoints) && p.sidePoints.length > 0
      ? p.sidePoints.slice(0, 4)
      : ["依赖隔离不污染宿主机环境", "按终端提示直接跑通基础功能"];
  const stampText = p.stampText || "30s RUNNABLE";

  const cueVals = Object.values(scene.cues || {}).sort((a, b) => a - b);
  const cmdTriggers = commands.map((item, idx) => {
    if (item.cue && typeof scene.cues[item.cue] === "number") {
      return scene.cues[item.cue];
    }
    if (typeof cueVals[idx] === "number") {
      return cueVals[idx];
    }
    return 10 + idx * Math.max(28, Math.floor((scene.duration_frames - 40) / Math.max(1, commands.length)));
  });
  const demoDoneF =
    scene.cues.demo_done ??
    cueVals[cueVals.length - 1] ??
    Math.max(...cmdTriggers, 24) + 22;

  const headSpr = spring({ frame, fps, config: NOTEBOOK_THEME.springs.gentle });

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
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 18,
          opacity: headSpr,
          transform: `translateY(${interpolate(headSpr, [0, 1], [10, 0])}px)`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}>
          <StatusPill tone="green">{badge}</StatusPill>
          <span
            style={{
              fontFamily: NOTEBOOK_THEME.fonts.serif,
              fontSize: 34,
              fontWeight: 700,
              color: NOTEBOOK_THEME.colors.ink,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {scene.title || "终端极速实操演示"}
          </span>
        </div>
        <NoteStamp text={stampText} startFrame={demoDoneF} color={NOTEBOOK_THEME.colors.green} rotateDeg={-3} />
      </div>

      {/* Main Split: Dark Terminal + Warm Side Card */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "grid",
          gridTemplateColumns: "1.62fr 1fr",
          gap: 24,
        }}
      >
        {/* Terminal Window */}
        <div
          style={{
            background: NOTEBOOK_THEME.colors.darkSlate,
            color: "#F3F4F6",
            borderRadius: 20,
            boxShadow: cardShadow,
            border: "1px solid rgba(255, 255, 255, 0.1)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              height: 48,
              padding: "0 20px",
              borderBottom: "1px solid rgba(255, 255, 255, 0.1)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexShrink: 0,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#F87171" }} />
              <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#FBBF24" }} />
              <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#34D399" }} />
            </div>
            <span
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 15,
                fontWeight: 600,
                color: NOTEBOOK_THEME.colors.darkSlateMuted,
              }}
            >
              {shellTitle}
            </span>
            <span
              style={{
                fontFamily: NOTEBOOK_THEME.fonts.mono,
                fontSize: 13,
                fontWeight: 700,
                color: "#6EE7B7",
              }}
            >
              LIVE SHELL
            </span>
          </div>

          <div
            style={{
              flex: 1,
              padding: "24px 28px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 20,
              fontFamily: NOTEBOOK_THEME.fonts.mono,
            }}
          >
            {commands.map((item, idx) => {
              const trig = cmdTriggers[idx];
              const isStarted = frame >= trig;
              const typingFrames = Math.max(10, Math.min(26, Math.ceil(item.cmd.length * 0.45)));
              const charsShown = isStarted
                ? Math.min(
                    item.cmd.length,
                    Math.max(
                      1,
                      Math.floor(
                        interpolate(frame, [trig, trig + typingFrames], [0, item.cmd.length], {
                          extrapolateLeft: "clamp",
                          extrapolateRight: "clamp",
                        })
                      )
                    )
                  )
                : 0;
              const typedText = item.cmd.slice(0, charsShown);
              const doneTyping = isStarted && charsShown >= item.cmd.length;
              const isActive =
                isStarted &&
                (idx === commands.length - 1 ? frame < demoDoneF + 15 : frame < cmdTriggers[idx + 1]);
              const cursorOn = isActive && Math.floor(frame / 10) % 2 === 0;
              const outLines = Array.isArray(item.output) ? item.output.slice(0, 3) : [];
              const outSpr = spring({
                frame: Math.max(0, frame - (trig + typingFrames + 3)),
                fps,
                config: NOTEBOOK_THEME.springs.snappy,
              });

              return (
                <div
                  key={`${item.cmd}-${idx}`}
                  style={{
                    opacity: isStarted ? 1 : 0.25,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 12,
                      fontSize: 22,
                      fontWeight: 600,
                      lineHeight: 1.45,
                      wordBreak: "break-all",
                    }}
                  >
                    <span style={{ color: "#34D399", flexShrink: 0 }}>{item.prompt || "$"}</span>
                    <span style={{ color: "#F9FAFB" }}>
                      {isStarted ? typedText : item.cmd}
                      {cursorOn ? (
                        <span
                          style={{
                            display: "inline-block",
                            width: 10,
                            height: 22,
                            marginLeft: 3,
                            verticalAlign: "text-bottom",
                            background: "#93C5FD",
                          }}
                        />
                      ) : null}
                    </span>
                  </div>

                  {outLines.length > 0 && (
                    <div
                      style={{
                        paddingLeft: 26,
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                        opacity: doneTyping ? outSpr : 0,
                      }}
                    >
                      {outLines.map((out, oIdx) => (
                        <div
                          key={`${oIdx}-${out}`}
                          style={{
                            fontSize: 17,
                            lineHeight: 1.45,
                            color: out.includes("✓") || out.toLowerCase().includes("ready")
                              ? "#6EE7B7"
                              : "#9CA3AF",
                          }}
                        >
                          {out}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Side Notes Card */}
        <NoteCard
          warm
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            padding: "28px 28px",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <h3
              style={{
                margin: 0,
                fontFamily: NOTEBOOK_THEME.fonts.serif,
                fontSize: 30,
                fontWeight: 700,
                color: NOTEBOOK_THEME.colors.ink,
              }}
            >
              <HighlighterSweep startFrame={6} durationFrames={15} color={NOTEBOOK_THEME.colors.greenSoft}>
                {sideTitle}
              </HighlighterSweep>
            </h3>

            {commands.map((item, idx) => {
              const trig = cmdTriggers[idx];
              const active = frame >= trig;
              const isCurrent =
                active &&
                (idx === commands.length - 1 ? true : frame < cmdTriggers[idx + 1]);
              return (
                <div
                  key={`note-${idx}`}
                  style={{
                    padding: "14px 16px",
                    borderRadius: 12,
                    background: isCurrent ? NOTEBOOK_THEME.colors.card : NOTEBOOK_THEME.colors.paper,
                    border: `1.5px solid ${
                      isCurrent ? NOTEBOOK_THEME.colors.greenBorder : NOTEBOOK_THEME.colors.border
                    }`,
                    opacity: active ? 1 : 0.42,
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <StatusPill tone={isCurrent ? "green" : "neutral"}>0{idx + 1}</StatusPill>
                  <span
                    style={{
                      fontSize: 20,
                      fontWeight: isCurrent ? 700 : 500,
                      color: NOTEBOOK_THEME.colors.ink,
                      lineHeight: 1.4,
                    }}
                  >
                    {item.note || item.cmd}
                  </span>
                </div>
              );
            })}
          </div>

          <div
            style={{
              borderTop: `1.5px dashed ${NOTEBOOK_THEME.colors.borderStrong}`,
              paddingTop: 16,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            {sidePoints.map((pt, idx) => (
              <div
                key={`sp-${idx}`}
                style={{
                  fontSize: 18,
                  color: NOTEBOOK_THEME.colors.inkSoft,
                  lineHeight: 1.45,
                }}
              >
                · {pt}
              </div>
            ))}
          </div>
        </NoteCard>
      </div>
    </div>
  );
};
