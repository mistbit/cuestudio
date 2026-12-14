import React from "react";
import { Audio, Sequence, staticFile, useRemotionEnvironment } from "remotion";
import { PaperCanvas } from "./components/PaperCanvas";
import { ChatBugScene } from "./scenes/ChatBugScene";
import { TitleRevealScene } from "./scenes/TitleRevealScene";
import { TokenSplitScene } from "./scenes/TokenSplitScene";
import { AlgoStepBoardScene } from "./templates/AlgoStepBoardScene";
import { BarDistributionScene } from "./templates/BarDistributionScene";
import { CompareMatrixScene } from "./templates/CompareMatrixScene";
import { MediaShowcaseScene } from "./templates/MediaShowcaseScene";
import { RepoHeroScene } from "./templates/RepoHeroScene";
import { TakeawaySheetScene } from "./templates/TakeawaySheetScene";
import { TerminalDemoScene } from "./templates/TerminalDemoScene";
import type {
  ExplainerSceneInputProps,
  ExplainerTimelineProps,
  TimelineScene,
} from "./types";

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
    default:
      return (
        <div style={{ fontSize: 32, padding: 48 }}>
          Unknown scene component: {scene.component}
        </div>
      );
  }
};

export const ExplainerScene: React.FC<ExplainerSceneInputProps> = (props) => {
  const { isStudio } = useRemotionEnvironment();
  return (
    <PaperCanvas sceneProps={props}>
      {isStudio && props.preview_audio_file ? (
        <Audio src={staticFile(props.preview_audio_file)} />
      ) : null}
      <SceneRenderer scene={props.scene} seriesTitle={props.series_title} />
    </PaperCanvas>
  );
};

export const ExplainerVideo: React.FC<ExplainerTimelineProps> = (props) => {
  const { isStudio } = useRemotionEnvironment();
  return (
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
  );
};
