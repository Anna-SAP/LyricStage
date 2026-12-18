import { parseLyrics } from '../core/lyrics';
import { applyAlignmentResponse } from '../core/alignment';
import type { AlignmentApiLine, LyricVideoProject } from '../types/lyricVideo';

export const SAMPLE_LYRICS_RAW = `夜风穿过空荡的街角
霓虹在雨里轻轻摇晃
We keep the quiet fire burning
在天亮之前，把心事唱完`;

const SAMPLE_DURATION = 18.0;

/**
 * Synthesizes a warm, musical 18-second ambient electric-piano & pulse WAV track
 * whose vocal cue chimes match the exact word-by-word timestamps of SAMPLE_LYRICS_RAW.
 */
export function createSampleAudioWavBlob(): Blob {
  const sampleRate = 22050;
  const totalSamples = Math.floor(SAMPLE_DURATION * sampleRate);
  const pcm = new Float32Array(totalSamples);

  // Warm chord progression: Fmaj7 -> Em7 -> Dm9 -> Cmaj7
  const chords = [
    { start: 0.0, end: 4.5, freqs: [174.61, 220.0, 261.63, 329.63] },
    { start: 4.5, end: 9.0, freqs: [164.81, 196.0, 246.94, 293.66] },
    { start: 9.0, end: 13.5, freqs: [146.83, 220.0, 261.63, 329.63] },
    { start: 13.5, end: 18.0, freqs: [130.81, 196.0, 246.94, 329.63] },
  ];

  // Lead melody note frequencies corresponding roughly to phrases
  const melodyNotes = [
    // Line 0 (1.8 - 5.2)
    { t: 1.8, dur: 0.42, f: 523.25 },
    { t: 2.22, dur: 0.38, f: 587.33 },
    { t: 2.6, dur: 0.38, f: 659.25 },
    { t: 2.98, dur: 0.38, f: 587.33 },
    { t: 3.36, dur: 0.38, f: 523.25 },
    { t: 3.74, dur: 0.36, f: 440.0 },
    { t: 4.1, dur: 0.48, f: 493.88 },
    { t: 4.58, dur: 0.62, f: 523.25 },
    // Line 1 (5.6 - 9.0)
    { t: 5.6, dur: 0.4, f: 659.25 },
    { t: 6.0, dur: 0.4, f: 587.33 },
    { t: 6.4, dur: 0.38, f: 523.25 },
    { t: 6.78, dur: 0.38, f: 493.88 },
    { t: 7.16, dur: 0.42, f: 440.0 },
    { t: 7.58, dur: 0.42, f: 493.88 },
    { t: 8.0, dur: 0.45, f: 523.25 },
    { t: 8.45, dur: 0.55, f: 587.33 },
    // Line 2 (9.5 - 12.9)
    { t: 9.5, dur: 0.45, f: 440.0 },
    { t: 9.95, dur: 0.45, f: 523.25 },
    { t: 10.4, dur: 0.45, f: 587.33 },
    { t: 10.85, dur: 0.65, f: 659.25 },
    { t: 11.5, dur: 0.55, f: 587.33 },
    { t: 12.05, dur: 0.85, f: 523.25 },
    // Line 3 (13.4 - 17.2)
    { t: 13.4, dur: 0.38, f: 392.0 },
    { t: 13.78, dur: 0.38, f: 440.0 },
    { t: 14.16, dur: 0.42, f: 523.25 },
    { t: 14.58, dur: 0.52, f: 587.33 },
    { t: 15.1, dur: 0.4, f: 659.25 },
    { t: 15.5, dur: 0.42, f: 587.33 },
    { t: 15.92, dur: 0.45, f: 523.25 },
    { t: 16.37, dur: 0.83, f: 523.25 },
  ];

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    let sample = 0;

    // Warm pad chords
    for (const ch of chords) {
      if (t >= ch.start && t < ch.end) {
        const localT = t - ch.start;
        const env = Math.min(1, localT / 0.35) * Math.min(1, (ch.end - t) / 0.45);
        for (const f of ch.freqs) {
          sample += Math.sin(2 * Math.PI * f * t) * 0.065 * env;
        }
      }
    }

    // Soft heartbeat pulse every 0.75s (80 BPM)
    const beatPos = t % 0.75;
    if (beatPos < 0.16) {
      const kickEnv = Math.exp(-beatPos * 24);
      const kickFreq = 55 + 65 * Math.exp(-beatPos * 35);
      sample += Math.sin(2 * Math.PI * kickFreq * beatPos) * 0.24 * kickEnv;
    }

    // Lead bell/rhodes melody cues
    for (const note of melodyNotes) {
      if (t >= note.t && t < note.t + note.dur) {
        const nt = t - note.t;
        const env = Math.min(1, nt / 0.03) * Math.exp(-nt * 3.8);
        sample +=
          (Math.sin(2 * Math.PI * note.f * t) * 0.16 +
            Math.sin(4 * Math.PI * note.f * t) * 0.04) *
          env;
      }
    }

    // Master fade in/out
    const masterEnv = Math.min(1, t / 0.25) * Math.min(1, (SAMPLE_DURATION - t) / 0.6);
    pcm[i] = Math.max(-0.95, Math.min(0.95, sample * masterEnv));
  }

  // Encode 16-bit mono WAV
  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, totalSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < totalSamples; i += 1) {
    const val = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(offset, val < 0 ? val * 0x8000 : val * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export function buildSampleProject(): { project: LyricVideoProject; audioBlob: Blob } {
  const parsed = parseLyrics(SAMPLE_LYRICS_RAW);

  const aiLines: AlignmentApiLine[] = [
    {
      lineIndex: 0,
      start: 1.8,
      end: 5.2,
      energyLevel: 0.48,
      tokens: [
        { tokenIndex: 0, start: 1.8, end: 2.22 }, // 夜
        { tokenIndex: 1, start: 2.22, end: 2.6 }, // 风
        { tokenIndex: 2, start: 2.6, end: 2.98 }, // 穿
        { tokenIndex: 3, start: 2.98, end: 3.36 }, // 过
        { tokenIndex: 4, start: 3.36, end: 3.74 }, // 空
        { tokenIndex: 5, start: 3.74, end: 4.1 }, // 荡
        { tokenIndex: 6, start: 4.1, end: 4.45 }, // 的
        { tokenIndex: 7, start: 4.45, end: 4.82 }, // 街
        { tokenIndex: 8, start: 4.82, end: 5.2 }, // 角
      ],
    },
    {
      lineIndex: 1,
      start: 5.6,
      end: 9.0,
      energyLevel: 0.62,
      tokens: [
        { tokenIndex: 0, start: 5.6, end: 6.0 }, // 霓
        { tokenIndex: 1, start: 6.0, end: 6.4 }, // 虹
        { tokenIndex: 2, start: 6.4, end: 6.78 }, // 在
        { tokenIndex: 3, start: 6.78, end: 7.16 }, // 雨
        { tokenIndex: 4, start: 7.16, end: 7.58 }, // 里
        { tokenIndex: 5, start: 7.58, end: 8.0 }, // 轻
        { tokenIndex: 6, start: 8.0, end: 8.45 }, // 轻
        { tokenIndex: 7, start: 8.45, end: 8.72 }, // 摇
        { tokenIndex: 8, start: 8.72, end: 9.0 }, // 晃
      ],
    },
    {
      lineIndex: 2,
      start: 9.5,
      end: 12.9,
      energyLevel: 0.78,
      tokens: [
        { tokenIndex: 0, start: 9.5, end: 9.95 }, // We
        { tokenIndex: 1, start: 9.95, end: 10.4 }, // keep
        { tokenIndex: 2, start: 10.4, end: 10.85 }, // the
        { tokenIndex: 3, start: 10.85, end: 11.5 }, // quiet
        { tokenIndex: 4, start: 11.5, end: 12.05 }, // fire
        { tokenIndex: 5, start: 12.05, end: 12.9 }, // burning
      ],
    },
    {
      lineIndex: 3,
      start: 13.4,
      end: 17.2,
      energyLevel: 0.68,
      tokens: [
        { tokenIndex: 0, start: 13.4, end: 13.78 }, // 在
        { tokenIndex: 1, start: 13.78, end: 14.16 }, // 天
        { tokenIndex: 2, start: 14.16, end: 14.58 }, // 亮
        { tokenIndex: 3, start: 14.58, end: 14.95 }, // 之
        { tokenIndex: 4, start: 14.95, end: 15.32 }, // 前，
        { tokenIndex: 5, start: 15.32, end: 15.65 }, // 把
        { tokenIndex: 6, start: 15.65, end: 15.98 }, // 心
        { tokenIndex: 7, start: 15.98, end: 16.35 }, // 事
        { tokenIndex: 8, start: 16.35, end: 16.75 }, // 唱
        { tokenIndex: 9, start: 16.75, end: 17.2 }, // 完
      ],
    },
  ];

  const alignedLines = applyAlignmentResponse(parsed, aiLines, SAMPLE_DURATION);
  const audioBlob = createSampleAudioWavBlob();

  return {
    audioBlob,
    project: {
      title: '天亮之前（示例作品）',
      artist: '原创 Demo',
      rawLyrics: SAMPLE_LYRICS_RAW,
      duration: SAMPLE_DURATION,
      lines: alignedLines,
      analysis: {
        directionId: 'nocturne_editorial',
        moodLabelZh: '午夜都市 · 微醺抒情',
        visualRationaleZh:
          '歌词描绘夜风、霓虹与细雨中的独白，选用深邃夜色流体光晕与衬线逐字扫光，呼应温柔而坚定的夜间叙事。',
        bpmEstimate: 80,
        genreFeelZh: '独立流行 / Lo-Fi 抒情',
        songTitleGuess: '天亮之前',
      },
      timingOffset: 0,
      createdAt: new Date().toISOString(),
    },
  };
}
