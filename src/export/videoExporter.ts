import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { getAudioEnergyAtTime } from '../audio/audioUtils';
import { normalizeBackgroundImages } from '../core/backgroundCarousel';
import { renderLyricVideoFrame } from '../renderer/lyricVideoRenderer';
import type { LyricVideoProject } from '../types/lyricVideo';

export interface VideoExportOptions {
  project: LyricVideoProject;
  audioBuffer: AudioBuffer;
  peaks: number[];
  width?: number;
  height?: number;
  fps?: number;
  onProgress?: (ratio: number, stageLabel: string) => void;
  signal?: AbortSignal;
}

export interface VideoExportResult {
  blob: Blob;
  mimeType: string;
  extension: 'mp4' | 'webm';
  fileName: string;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'lyric-video';
}

function loadImageForCanvas(dataUrl: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

async function canUseWebCodecsMp4(
  width: number,
  height: number,
  fps: number,
  sampleRate: number,
  channels: number,
): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
    return false;
  }
  try {
    const vSupport = await VideoEncoder.isConfigSupported({
      codec: 'avc1.42001f',
      width,
      height,
      bitrate: 4_500_000,
      framerate: fps,
    });
    const aSupport = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels: channels,
      bitrate: 128_000,
    });
    return Boolean(vSupport.supported && aSupport.supported);
  } catch {
    return false;
  }
}

async function exportWithWebCodecsMp4({
  project,
  audioBuffer,
  peaks,
  width = 1280,
  height = 720,
  fps = 30,
  onProgress,
  signal,
  backgroundImages,
}: VideoExportOptions & { backgroundImages?: Array<HTMLImageElement | null> }): Promise<VideoExportResult> {
  const duration = Math.max(0.5, project.duration || audioBuffer.duration);
  const channels = Math.min(2, audioBuffer.numberOfChannels || 1);
  const sampleRate = audioBuffer.sampleRate;

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    audio: {
      codec: 'aac',
      numberOfChannels: channels,
      sampleRate,
    },
    fastStart: 'in-memory',
  });

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      throw err;
    },
  });
  videoEncoder.configure({
    codec: 'avc1.42001f',
    width,
    height,
    bitrate: 4_500_000,
    framerate: fps,
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (err) => {
      throw err;
    },
  });
  audioEncoder.configure({
    codec: 'mp4a.40.2',
    sampleRate,
    numberOfChannels: channels,
    bitrate: 128_000,
  });

  // Encode audio in 4096-sample frames
  onProgress?.(0.05, '正在编码音频轨道...');
  const totalAudioSamples = audioBuffer.length;
  const chunkFrames = 4096;

  for (let offset = 0; offset < totalAudioSamples; offset += chunkFrames) {
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    const frames = Math.min(chunkFrames, totalAudioSamples - offset);
    const planar = new Float32Array(frames * channels);
    for (let ch = 0; ch < channels; ch += 1) {
      const channelData = audioBuffer.getChannelData(ch);
      planar.set(channelData.subarray(offset, offset + frames), ch * frames);
    }

    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: frames,
      numberOfChannels: channels,
      timestamp: Math.round((offset / sampleRate) * 1_000_000),
      data: planar,
    });
    audioEncoder.encode(audioData);
    audioData.close();
  }

  // Render and encode video frames offline deterministically
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const totalFrames = Math.ceil(duration * fps);
  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx += 1) {
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
    const currentTime = frameIdx / fps;
    const energy = getAudioEnergyAtTime(peaks, duration, currentTime);

    renderLyricVideoFrame({
      ctx,
      width,
      height,
      project,
      currentTime,
      audioEnergy: energy,
      peaks,
      backgroundImages,
    });

    const timestampUs = Math.round(currentTime * 1_000_000);
    const durationUs = Math.round((1 / fps) * 1_000_000);
    const videoFrame = new VideoFrame(canvas, { timestamp: timestampUs, duration: durationUs });
    videoEncoder.encode(videoFrame, { keyFrame: frameIdx % (fps * 2) === 0 });
    videoFrame.close();

    if (frameIdx % 10 === 0) {
      onProgress?.(0.1 + (frameIdx / totalFrames) * 0.85, '正在渲染逐字动态画面...');
      // Yield to UI event loop so progress bar paints smoothly
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  onProgress?.(0.97, '正在封装 MP4 视频文件...');
  await videoEncoder.flush();
  await audioEncoder.flush();
  muxer.finalize();

  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  return {
    blob,
    mimeType: 'video/mp4',
    extension: 'mp4',
    fileName: `${sanitizeFileName(project.title)}.mp4`,
  };
}

async function exportWithMediaRecorder({
  project,
  audioBuffer,
  peaks,
  width = 1280,
  height = 720,
  fps = 30,
  onProgress,
  signal,
  backgroundImages,
}: VideoExportOptions & { backgroundImages?: Array<HTMLImageElement | null> }): Promise<VideoExportResult> {
  const duration = Math.max(0.5, project.duration || audioBuffer.duration);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  const dest = audioCtx.createMediaStreamDestination();
  const source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(dest);

  const canvasStream = canvas.captureStream(fps);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const candidateTypes = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const chosenMime = candidateTypes.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const extension: 'mp4' | 'webm' = chosenMime.startsWith('video/mp4') ? 'mp4' : 'webm';

  const recorder = new MediaRecorder(combinedStream, {
    mimeType: chosenMime,
    videoBitsPerSecond: 4_000_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  return new Promise<VideoExportResult>((resolve, reject) => {
    let rafId = 0;
    let finished = false;

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      try {
        source.stop();
      } catch {
        // ignore
      }
      audioCtx.close().catch(() => {});
    };

    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          if (finished) return;
          finished = true;
          try {
            recorder.stop();
          } catch {
            // ignore
          }
          cleanup();
          reject(new DOMException('Export cancelled', 'AbortError'));
        },
        { once: true },
      );
    }

    recorder.onstop = () => {
      if (finished) return;
      finished = true;
      cleanup();
      onProgress?.(1, '导出完成');
      const blob = new Blob(chunks, { type: chosenMime });
      resolve({
        blob,
        mimeType: chosenMime,
        extension,
        fileName: `${sanitizeFileName(project.title)}.${extension}`,
      });
    };

    recorder.onerror = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new Error('浏览器视频录制失败，请重试。'));
    };

    recorder.start(250);
    const startAudioTime = audioCtx.currentTime;
    source.start(0);

    const drawLoop = () => {
      if (finished) return;
      const elapsed = audioCtx.currentTime - startAudioTime;
      const clampedTime = Math.min(duration, elapsed);
      const energy = getAudioEnergyAtTime(peaks, duration, clampedTime);

      renderLyricVideoFrame({
        ctx,
        width,
        height,
        project,
        currentTime: clampedTime,
        audioEnergy: energy,
        peaks,
        backgroundImages,
      });

      onProgress?.(Math.min(0.98, clampedTime / duration), '正在实时合成音画视频...');

      if (elapsed >= duration) {
        if (recorder.state === 'recording') {
          recorder.stop();
        }
        return;
      }
      rafId = requestAnimationFrame(drawLoop);
    };

    rafId = requestAnimationFrame(drawLoop);
  });
}

export async function exportLyricVideo(options: VideoExportOptions): Promise<VideoExportResult> {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const fps = options.fps ?? 30;
  const channels = Math.min(2, options.audioBuffer.numberOfChannels || 1);

  const bgItems = normalizeBackgroundImages(options.project.customBackground);
  const backgroundImages =
    bgItems.length > 0
      ? await Promise.all(bgItems.map((item) => loadImageForCanvas(item.dataUrl)))
      : [];

  const webCodecsReady = await canUseWebCodecsMp4(
    width,
    height,
    fps,
    options.audioBuffer.sampleRate,
    channels,
  );

  if (webCodecsReady) {
    try {
      return await exportWithWebCodecsMp4({ ...options, width, height, fps, backgroundImages });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
      // Fallback gracefully to MediaRecorder if hardware encoder rejects frame/audio
      return await exportWithMediaRecorder({ ...options, width, height, fps, backgroundImages });
    }
  }

  return await exportWithMediaRecorder({ ...options, width, height, fps, backgroundImages });
}
