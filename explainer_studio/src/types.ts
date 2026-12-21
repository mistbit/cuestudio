export interface CaptionItem {
  text: string;
  start_frame: number;
  end_frame: number;
}

export interface TimelineLine {
  id: string;
  text: string;
  spoken?: string;
  mood?: string;
  start_frame: number;
  end_frame: number;
  audio_start_frame: number;
  audio_end_frame: number;
  captions: CaptionItem[];
  cues: Record<string, number>;
  cues_abs: Record<string, number>;
}

export type SceneSurface =
  | "paper"
  | "dark_slate"
  | "chalkboard"
  | "scrapbook"
  | "cinema";

export type SceneChrome = "editorial" | "minimal" | "none";

export type SceneTransitionType = "none" | "fade" | "slide" | "wipe" | "flip";

export interface MascotCueConfig {
  frame?: number;
  cue?: string;
  mood: "point" | "sweat" | "sparkle" | "shrug";
  bubble?: string;
}

export interface SceneMascotConfig {
  enabled?: boolean;
  character?: string;
  position?:
    | "bottom-right"
    | "bottom-left"
    | "top-right"
    | "bottom_right"
    | "bottom_left"
    | "top_right";
  scale?: number;
  defaultMood?: "point" | "sweat" | "sparkle" | "shrug";
  defaultPose?: "point" | "sweat" | "sparkle" | "shrug";
  cues?: MascotCueConfig[];
  moodCues?: Array<{
    frame?: number;
    cue?: string;
    pose: "point" | "sweat" | "sparkle" | "shrug";
    bubble?: string;
  }>;
}

export interface TimelineScene {
  id: string;
  component: string;
  chapter: string;
  chapter_index: number;
  title: string;
  subtitle: string;
  surface?: SceneSurface | null;
  chrome?: SceneChrome | null;
  transition?: SceneTransitionType | null;
  mascot?: SceneMascotConfig | null;
  voice_rms?: number[];
  voice_viseme?: number[];
  props: Record<string, unknown>;
  start_frame: number;
  end_frame: number;
  duration_frames: number;
  cues: Record<string, number>;
  cues_abs: Record<string, number>;
  lines: TimelineLine[];
}

export interface TimelineChapter {
  index: number;
  title: string;
  start_frame: number;
}

export interface SourceRepoMeta {
  url: string;
  full_name: string;
  description: string;
  stars: number;
  forks: number;
  language: string;
  license: string;
  homepage: string;
  latest_release: string;
  topics: string[];
  captured_at: string;
}

export interface ExplainerTimelineProps extends Record<string, unknown> {
  episode_id: string;
  series_title: string;
  episode_number: string;
  title: string;
  cover_headline: string;
  cover_highlight: string;
  cover_badge: string;
  fps: number;
  width: number;
  height: number;
  total_frames: number;
  duration_sec: number;
  speaker: string;
  visual_style?: "studio" | "classic" | string;
  studio_character?: string;
  language?: "zh" | "en" | string;
  source_repo?: SourceRepoMeta | null;
  chapters: TimelineChapter[];
  scenes: TimelineScene[];
  preview_audio_file?: string;
}

export interface ExplainerSceneInputProps extends Record<string, unknown> {
  episode_id: string;
  series_title: string;
  episode_number: string;
  title: string;
  fps: number;
  width: number;
  height: number;
  scene_index: number;
  total_scenes: number;
  total_chapters: number;
  language?: "zh" | "en" | string;
  scene: TimelineScene;
  preview_audio_file?: string;
}
