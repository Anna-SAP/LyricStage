export type VisualDirectionId =
  | 'nocturne_editorial'
  | 'kinetic_brutalism'
  | 'solaris_dreamscape'
  | 'chrome_pulse'
  | 'ink_monograph'
  | 'velvet_cinema';

export interface ParsedToken {
  tokenIndex: number;
  raw: string;
  leadingText: string;
  sungText: string;
  trailingText: string;
  isSpeakable: boolean;
  isDirectiveToken?: boolean;
}

export interface ParsedLine {
  lineIndex: number;
  rawText: string;
  originalText?: string;
  translation?: string;
  lineBreak: string;
  isBlank: boolean;
  isDirective: boolean;
  sectionHint?: string;
  tokens: ParsedToken[];
}

export interface AlignedToken extends ParsedToken {
  start: number;
  end: number;
}

export interface AlignedLine {
  lineIndex: number;
  rawText: string;
  originalText?: string;
  translation?: string;
  lineBreak: string;
  isBlank: boolean;
  isDirective: boolean;
  sectionHint?: string;
  start: number;
  end: number;
  energyLevel: number; // 0..1 emotional/vocal intensity
  tokens: AlignedToken[];
}

export interface SongMoodAnalysis {
  directionId: VisualDirectionId;
  moodLabelZh: string;
  visualRationaleZh: string;
  bpmEstimate: number;
  genreFeelZh: string;
  songTitleGuess: string;
}

export interface AlignmentApiLine {
  lineIndex: number;
  start: number;
  end: number;
  energyLevel?: number;
  tokens?: Array<{
    tokenIndex: number;
    start: number;
    end: number;
  }>;
}

export type LyricsSource = 'user' | 'auto';

export interface AlignmentApiResponse {
  analysis: SongMoodAnalysis;
  lines: AlignmentApiLine[];
  recognizedRawLyrics?: string;
  lyricsSource?: LyricsSource;
}

export interface BackgroundImageItem {
  id: string;
  dataUrl: string;
  fileName?: string;
}

export type CarouselTransitionType =
  | 'crossfade'
  | 'slide_left'
  | 'push_zoom'
  | 'center_split';

export type LyricPosition =
  | 'center'
  | 'bottom_left'
  | 'bottom_right'
  | 'bottom_center'
  | 'top_left'
  | 'top_right'
  | 'top_center';

export type CustomBackground =
  | { type: 'theme' }
  | { type: 'solid'; color: string }
  | {
      type: 'image';
      imageDataUrl: string;
      fileName?: string;
      images?: BackgroundImageItem[];
      intervalSec?: number;
      transitionSeed?: number;
      scrimOpacity: number;
      blurPx: number;
    };

export type BilingualDisplayMode = 'bilingual' | 'original' | 'translation';

export interface LyricVideoProject {
  id?: string;
  title: string;
  artist?: string;
  rawLyrics: string;
  lyricsSource?: LyricsSource;
  duration: number;
  lines: AlignedLine[];
  analysis: SongMoodAnalysis;
  timingOffset: number;
  lyricPosition?: LyricPosition;
  bilingualDisplayMode?: BilingualDisplayMode;
  customBackground?: CustomBackground;
  createdAt: string;
}

export interface ActiveLyricState {
  activeLineIndex: number | null;
  prevLineIndex: number | null;
  nextLineIndex: number | null;
  activeTokenIndex: number | null;
  tokenProgress: number; // 0..1 within active token
  lineProgress: number; // 0..1 within active line
  isInstrumentalGap: boolean;
  gapProgress: number; // 0..1
  nextEntryIn: number; // seconds until next vocal line
}
