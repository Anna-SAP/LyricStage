export interface DecodedAudioSummary {
  duration: number;
  sampleRate: number;
  peaks: number[];
  audioBuffer: AudioBuffer;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export async function decodeAudioSummary(
  source: Blob | ArrayBuffer,
  peakCount = 480,
): Promise<DecodedAudioSummary> {
  const arrayBuffer = source instanceof ArrayBuffer ? source.slice(0) : await source.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const channel = audioBuffer.getChannelData(0);
    const totalSamples = channel.length;
    const blockSize = Math.max(1, Math.floor(totalSamples / peakCount));
    const rawPeaks: number[] = [];
    let maxVal = 0.001;

    for (let i = 0; i < peakCount; i += 1) {
      const start = i * blockSize;
      const end = Math.min(totalSamples, start + blockSize);
      let sumSq = 0;
      for (let j = start; j < end; j += 1) {
        const v = channel[j];
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, end - start));
      rawPeaks.push(rms);
      if (rms > maxVal) maxVal = rms;
    }

    const peaks = rawPeaks.map((v) => Math.min(1, v / maxVal));

    return {
      duration: audioBuffer.duration,
      sampleRate: audioBuffer.sampleRate,
      peaks,
      audioBuffer,
    };
  } finally {
    ctx.close().catch(() => {});
  }
}

export function getAudioEnergyAtTime(peaks: number[], duration: number, time: number): number {
  if (!peaks.length || duration <= 0) return 0.35;
  const ratio = Math.max(0, Math.min(0.9999, time / duration));
  const exactIdx = ratio * (peaks.length - 1);
  const i0 = Math.floor(exactIdx);
  const i1 = Math.min(peaks.length - 1, i0 + 1);
  const frac = exactIdx - i0;
  return peaks[i0] * (1 - frac) + peaks[i1] * frac;
}

export function formatTimecode(seconds: number, showMillis = false): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const base = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  if (!showMillis) return base;
  const cs = Math.floor((safe % 1) * 100);
  return `${base}.${String(cs).padStart(2, '0')}`;
}
