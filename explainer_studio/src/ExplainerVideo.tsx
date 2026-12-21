import React from "react";
import { Audio, Sequence, staticFile, useRemotionEnvironment } from "remotion";
import {
  TransitionSeries,
  linearTiming,
  springTiming,
  type TransitionPresentation,
} from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { slide } from "@remotion/transitions/slide";
import { wipe } from "@remotion/transitions/wipe";
import { flip } from "@remotion/transitions/flip";
import { PaperCanvas } from "./components/PaperCanvas";
import { StageCanvas } from "./components/StageCanvas";
import { LanguageProvider } from "./language";
import { ChatBugScene } from "./scenes/ChatBugScene";
import { TitleRevealScene } from "./scenes/TitleRevealScene";
import { TokenSplitScene } from "./scenes/TokenSplitScene";
import { AlgoStepBoardScene } from "./templates/AlgoStepBoardScene";
import { BarDistributionScene } from "./templates/BarDistributionScene";
import { ChalkboardDiagramScene } from "./templates/ChalkboardDiagramScene";
import { CompareMatrixScene } from "./templates/CompareMatrixScene";
import { InteractiveRouterScene } from "./templates/InteractiveRouterScene";
import { KineticTitleScene } from "./templates/KineticTitleScene";
import { MediaShowcaseScene } from "./templates/MediaShowcaseScene";
import { RepoHeroScene } from "./templates/RepoHeroScene";
import { ScrapbookDeskScene } from "./templates/ScrapbookDeskScene";
import { TakeawaySheetScene } from "./templates/TakeawaySheetScene";
import { TalkingHostScene } from "./templates/TalkingHostScene";
import { TerminalDemoScene } from "./templates/TerminalDemoScene";
import { ThreeDMetricScene } from "./templates/ThreeDMetricScene";
import type {
  ExplainerSceneInputProps,
  ExplainerTimelineProps,
  SceneTransitionType,
  TimelineScene,
} from "./types";

const STAGE_NATIVE_COMPONENTS = new Set([
  "TalkingHostScene",
  "ChalkboardDiagramScene",
  "ScrapbookDeskScene",
  "ThreeDMetricScene",
  "InteractiveRouterScene",
  "KineticTitleScene",
]);

function usesStageCanvas(scene: TimelineScene): boolean {
  return Boolean(
    scene.surface ||
      scene.chrome ||
      scene.mascot ||
      STAGE_NATIVE_COMPONENTS.has(scene.component)
  );
}

const SceneRenderer: React.FC<{ scene: TimelineScene; seriesTitle?: string }> = ({
  scene,
  seriesTitle,
}) => {
  switch (scene.component) {
    case "ChatBugScene":
      return <ChatBugScene scene={scene} />;
    case "TitleRevealScene":
      return <TitleRevealScene scene={scene} />;
    case "TokenSplitScene":
      return <TokenSplitScene scene={scene} />;
    case "AlgoStepBoardScene":
      return <AlgoStepBoardScene scene={scene} />;
    case "BarDistributionScene":
      return <BarDistributionScene scene={scene} />;
    case "TakeawaySheetScene":
      return <TakeawaySheetScene scene={scene} seriesTitle={seriesTitle} />;
    case "RepoHeroScene":
      return <RepoHeroScene scene={scene} />;
    case "MediaShowcaseScene":
      return <MediaShowcaseScene scene={scene} />;
    case "TerminalDemoScene":
      return <TerminalDemoScene scene={scene} />;
    case "CompareMatrixScene":
      return <CompareMatrixScene scene={scene} />;
    case "TalkingHostScene":
      return <TalkingHostScene scene={scene} />;
    case "ChalkboardDiagramScene":
      return <ChalkboardDiagramScene scene={scene} />;
    case "ScrapbookDeskScene":
      return <ScrapbookDeskScene scene={scene} />;
    case "ThreeDMetricScene":
      return <ThreeDMetricScene scene={scene} />;
    case "InteractiveRouterScene":
      return <InteractiveRouterScene scene={scene} />;
    case "KineticTitleScene":
      return <KineticTitleScene scene={scene} />;
    default:
      return (
        <div style={{ fontSize: 32, padding: 48 }}>
          Unknown scene component: {scene.component}
        </div>
      );
  }
};

function buildPresentation(
  type?: SceneTransitionType | null
): TransitionPresentation<Record<string, unknown>> {
  switch (type) {
    case "slide":
      return slide({ direction: "from-right" }) as unknown as TransitionPresentation<
        Record<string, unknown>
      >;
    case "wipe":
      return wipe({ direction: "from-left" }) as unknown as TransitionPresentation<
        Record<string, unknown>
      >;
    case "flip":
      return flip({ direction: "from-right" }) as unknown as TransitionPresentation<
        Record<string, unknown>
      >;
    case "fade":
    default:
      return fade() as unknown as TransitionPresentation<Record<string, unknown>>;
  }
}

export const ExplainerScene: React.FC<ExplainerSceneInputProps> = (props) => {
  const { isStudio } = useRemotionEnvironment();
  const useStage = usesStageCanvas(props.scene);
  const content = (
    <>
      {isStudio && props.preview_audio_file ? (
        <Audio src={staticFile(props.preview_audio_file)} />
      ) : null}
      <SceneRenderer scene={props.scene} seriesTitle={props.series_title} />
    </>
  );
  if (useStage) {
    return (
      <LanguageProvider language={props.language}>
        <StageCanvas sceneProps={props}>{content}</StageCanvas>
      </LanguageProvider>
    );
  }
  return (
    <LanguageProvider language={props.language}>
      <PaperCanvas sceneProps={props}>{content}</PaperCanvas>
    </LanguageProvider>
  );
};

export const ExplainerVideo: React.FC<ExplainerTimelineProps> = (props) => {
  const { isStudio } = useRemotionEnvironment();
  const hasStageScenes = props.scenes.some(usesStageCanvas);
  const hasTransitions = props.scenes.some(
    (s, idx) => idx > 0 && s.transition && s.transition !== "none"
  );

  // Rich StageCanvas + TransitionSeries mode (maintains exact audio sync by compensating overlap!)
  if (hasStageScenes || hasTransitions) {
    const TRANSITION_FRAMES = 12;
    return (
      <LanguageProvider language={props.language}>
        {isStudio && props.preview_audio_file ? (
          <Audio src={staticFile(props.preview_audio_file)} />
        ) : null}
        <TransitionSeries>
          {props.scenes.map((scene, idx) => {
            const hasIncoming =
              idx > 0 && scene.transition && scene.transition !== "none";
            const hasOutgoing =
              idx < props.scenes.length - 1 &&
              props.scenes[idx + 1].transition &&
              props.scenes[idx + 1].transition !== "none";
            // Compensate TransitionSeries overlap so every scene stays locked to narration timestamps!
            const padFrames = (hasOutgoing ? TRANSITION_FRAMES : 0);
            const dur = Math.max(1, scene.duration_frames + padFrames);
            const localScene: TimelineScene = {
              ...scene,
              start_frame: 0,
              end_frame: dur,
              duration_frames: dur,
              lines: scene.lines.map((l) => ({
                ...l,
                start_frame: Math.max(0, l.start_frame - scene.start_frame),
                end_frame: Math.max(1, l.end_frame - scene.start_frame),
                audio_start_frame: Math.max(0, l.audio_start_frame - scene.start_frame),
                audio_end_frame: Math.max(1, l.audio_end_frame - scene.start_frame),
                captions: l.captions.map((c) => ({
                  ...c,
                  start_frame: Math.max(0, c.start_frame - scene.start_frame),
                  end_frame: Math.max(1, c.end_frame - scene.start_frame),
                })),
              })),
            };
            const singleProps: ExplainerSceneInputProps = {
              episode_id: props.episode_id,
              series_title: props.series_title,
              episode_number: props.episode_number,
              title: props.title,
              fps: props.fps,
              width: props.width,
              height: props.height,
              scene_index: idx,
              total_scenes: props.scenes.length,
              total_chapters: props.chapters.length || props.scenes.length,
              language: props.language,
              scene: localScene,
            };

            return (
              <React.Fragment key={scene.id}>
                {hasIncoming ? (
                  <TransitionSeries.Transition
                    presentation={buildPresentation(scene.transition)}
                    timing={
                      scene.transition === "slide" || scene.transition === "flip"
                        ? springTiming({
                            config: { damping: 200 },
                            durationInFrames: TRANSITION_FRAMES,
                          })
                        : linearTiming({ durationInFrames: TRANSITION_FRAMES })
                    }
                  />
                ) : null}
                <TransitionSeries.Sequence durationInFrames={dur}>
                  {usesStageCanvas(scene) ? (
                    <StageCanvas sceneProps={singleProps}>
                      <SceneRenderer
                        scene={localScene}
                        seriesTitle={props.series_title}
                      />
                    </StageCanvas>
                  ) : (
                    <PaperCanvas sceneProps={singleProps}>
                      <SceneRenderer
                        scene={localScene}
                        seriesTitle={props.series_title}
                      />
                    </PaperCanvas>
                  )}
                </TransitionSeries.Sequence>
              </React.Fragment>
            );
          })}
        </TransitionSeries>
      </LanguageProvider>
    );
  }

  return (
    <LanguageProvider language={props.language}>
      <PaperCanvas timeline={props}>
        {isStudio && props.preview_audio_file ? (
          <Audio src={staticFile(props.preview_audio_file)} />
        ) : null}
        {props.scenes.map((scene) => (
          <Sequence
            key={scene.id}
            from={scene.start_frame}
            durationInFrames={Math.max(1, scene.duration_frames)}
          >
            <SceneRenderer scene={scene} seriesTitle={props.series_title} />
          </Sequence>
        ))}
      </PaperCanvas>
    </LanguageProvider>
  );
};
