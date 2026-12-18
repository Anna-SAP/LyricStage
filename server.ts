import 'dotenv/config';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import express from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  buildIndexedLyricsPromptPayload,
  formatRecognizedLyricsText,
  parseLyrics,
} from './src/core/lyrics.ts';
import {
  TRANSLATION_LANGUAGES,
  sanitizeTranslatedLine,
  type KnownTranslationPair,
  type TranslatableLineTarget,
  type TranslationTargetLanguage,
} from './src/core/bilingualTranslate.ts';
import {
  extractSunoTrackFromHtml,
  isAllowedSunoMediaUrl,
  validateSunoShareUrl,
} from './src/core/sunoParser.ts';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const SHARES_DIR = path.resolve(__dirname, '.data', 'shares');
const TEMP_AUDIO_DIR = path.resolve(__dirname, '.data', 'temp');
fs.mkdirSync(SHARES_DIR, { recursive: true });
fs.mkdirSync(TEMP_AUDIO_DIR, { recursive: true });

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const VALID_DIRECTIONS = new Set([
  'nocturne_editorial',
  'kinetic_brutalism',
  'solaris_dreamscape',
  'chrome_pulse',
  'ink_monograph',
  'velvet_cinema',
]);

function normalizeAudioMimeType(mimeType?: string): string {
  if (!mimeType) return 'audio/mp3';
  const lower = mimeType.toLowerCase();
  if (lower === 'audio/mpeg' || lower === 'audio/mp3') return 'audio/mp3';
  if (lower === 'audio/wav' || lower === 'audio/x-wav') return 'audio/wav';
  if (lower === 'audio/mp4' || lower === 'audio/m4a' || lower === 'audio/x-m4a') return 'audio/mp4';
  if (lower === 'audio/ogg') return 'audio/ogg';
  if (lower === 'audio/webm') return 'audio/webm';
  return 'audio/mp3';
}

function sanitizeShareId(id: string): string | null {
  if (/^[A-Za-z0-9_-]{6,32}$/.test(id)) {
    return id;
  }
  return null;
}

function saveTempAudio(buffer: Buffer, mimeType: string, fileName: string): string {
  const id = crypto.randomBytes(8).toString('base64url');
  fs.writeFileSync(path.join(TEMP_AUDIO_DIR, `${id}.bin`), buffer);
  fs.writeFileSync(
    path.join(TEMP_AUDIO_DIR, `${id}.json`),
    JSON.stringify({
      id,
      mimeType: normalizeAudioMimeType(mimeType),
      fileName,
      createdAt: Date.now(),
    }),
  );
  // Opportunistically clean temp audio older than 6 hours
  try {
    const cutoff = Date.now() - 6 * 3600 * 1000;
    for (const entry of fs.readdirSync(TEMP_AUDIO_DIR)) {
      if (entry.endsWith('.json')) {
        const metaPath = path.join(TEMP_AUDIO_DIR, entry);
        const st = fs.statSync(metaPath);
        if (st.mtimeMs < cutoff) {
          const base = entry.slice(0, -5);
          fs.rmSync(metaPath, { force: true });
          fs.rmSync(path.join(TEMP_AUDIO_DIR, `${base}.bin`), { force: true });
        }
      }
    }
  } catch {
    // ignore cleanup failures
  }
  return id;
}

function streamAudioFileWithRange(
  req: express.Request,
  res: express.Response,
  filePath: string,
  contentType: string,
) {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start >= total || end >= total) {
      return res.status(416).set('Content-Range', `bytes */${total}`).end();
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': total,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

function hasKnownAudioContainerHeader(buf: Buffer): boolean {
  if (buf.byteLength < 12) return false;
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return true;
  if (buf.subarray(0, 3).toString('ascii') === 'ID3') return true;
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  const sig = buf.subarray(0, 4).toString('ascii');
  if (sig === 'OggS' || sig === 'RIFF' || sig === 'fLaC') return true;
  return false;
}

async function decryptSunoMediaBuffer(encrypted: Buffer, clipId: string): Promise<Buffer> {
  const rightsResp = await fetch('https://studio-api.prod.suno.com/api/mango/rights', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://suno.com',
      Referer: 'https://suno.com/',
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({
      content_params: { content_id: clipId, content_type: 'clip' },
    }),
  });
  if (!rightsResp.ok) {
    throw new Error(`Suno rights request failed with HTTP ${rightsResp.status}`);
  }
  const rights = (await rightsResp.json()) as { key?: string; iv?: string; glt?: string };
  if (!rights.key || !rights.iv || !rights.glt) {
    throw new Error('Suno rights response missing key/iv/glt');
  }

  const gltHash = crypto.createHash('sha256').update(rights.glt, 'utf8').digest();
  const decryptField = (b64: string) => {
    const buf = Buffer.from(b64, 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(buf.length - 16);
    const ct = buf.subarray(12, buf.length - 16);
    const dec = crypto.createDecipheriv('aes-256-gcm', gltHash, iv);
    dec.setAAD(Buffer.from(clipId, 'utf8'));
    dec.setAuthTag(tag);
    return Buffer.concat([dec.update(ct), dec.final()]);
  };

  const aesKey = decryptField(rights.key);
  const aesIv = decryptField(rights.iv);
  const algo =
    aesKey.length === 16 ? 'aes-128-ctr' : aesKey.length === 32 ? 'aes-256-ctr' : 'aes-192-ctr';
  const decipher = crypto.createDecipheriv(algo, aesKey, aesIv);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

async function downsampleAudioForAlignment(
  inputBuffer: Buffer,
  inputMime: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  if (!fs.existsSync('/usr/bin/ffmpeg') || inputBuffer.byteLength < 600 * 1024) {
    return { buffer: inputBuffer, mimeType: inputMime };
  }
  const id = crypto.randomBytes(6).toString('hex');
  const tmpIn = path.join(TEMP_AUDIO_DIR, `ds_in_${id}.bin`);
  const tmpOut = path.join(TEMP_AUDIO_DIR, `ds_out_${id}.mp3`);
  try {
    fs.writeFileSync(tmpIn, inputBuffer);
    await execFileAsync(
      '/usr/bin/ffmpeg',
      ['-y', '-i', tmpIn, '-vn', '-ac', '1', '-ar', '24000', '-b:a', '64k', tmpOut],
      { timeout: 30000 },
    );
    const outBuf = fs.readFileSync(tmpOut);
    if (outBuf.byteLength > 1024) {
      return { buffer: outBuf, mimeType: 'audio/mp3' };
    }
    return { buffer: inputBuffer, mimeType: inputMime };
  } catch {
    return { buffer: inputBuffer, mimeType: inputMime };
  } finally {
    fs.rmSync(tmpIn, { force: true });
    fs.rmSync(tmpOut, { force: true });
  }
}

interface AlignJobState {
  id: string;
  status: 'pending' | 'completed' | 'failed';
  stage: string;
  result?: unknown;
  error?: string;
  statusCode?: number;
  createdAt: number;
}

const alignJobs = new Map<string, AlignJobState>();

let hydrogenDailyCooldownUntil = 0;
let lastSeenGeminiKey = process.env.GEMINI_API_KEY || '';

function formatFriendlyGeminiError(err: unknown): { status: number; message: string } {
  const errObj = err as { status?: number; message?: string };
  const rawMsg = String(errObj?.message || err || '');
  const status = typeof errObj?.status === 'number' ? errObj.status : 500;

  if (
    status === 503 ||
    rawMsg.includes('"code":503') ||
    rawMsg.includes('UNAVAILABLE') ||
    rawMsg.includes('high demand')
  ) {
    return {
      status: 503,
      message:
        'AI 语音对齐模型当前处于请求高峰期（503），请稍等几秒后再次点击“生成歌词视频”；也可在 Settings > Secrets 中使用已绑定计费的 API Key 以获得更稳定的通道。',
    };
  }
  if (status === 429 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
    const isDaily = rawMsg.includes('PerDay') || rawMsg.includes('per day');
    return {
      status: 429,
      message: isDaily
        ? '当前免费版 Gemini API Key 今日调用配额已用尽（429），请在 Settings > Secrets 中切换已开启计费的 API Key，或等待配额恢复后重试。'
        : 'AI 接口请求频率暂时受限（429），请稍等几秒后重试，或在 Settings > Secrets 中检查 API Key 配额。',
    };
  }
  if (
    status === 403 ||
    rawMsg.includes('PERMISSION_DENIED') ||
    rawMsg.includes('API_KEY_INVALID')
  ) {
    return {
      status: 403,
      message: 'Gemini API Key 无效或权限不足，请在 Settings > Secrets 面板检查配置。',
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: rawMsg || '音频对齐服务暂时不可用，请重试。',
  };
}

interface IndexedPromptLineInput {
  lineIndex: number;
  sectionHint?: string;
  text: string;
  tokens?: Array<{ tokenIndex: number; token: string }>;
}

async function buildAudioPart(compactBuffer: Buffer, safeMime: string): Promise<{
  audioPart: Record<string, unknown>;
  uploadedFileName: string | null;
}> {
  if (compactBuffer.byteLength > 14 * 1024 * 1024) {
    const tempPath = path.join(TEMP_AUDIO_DIR, `gemini_${crypto.randomBytes(6).toString('hex')}.mp3`);
    fs.writeFileSync(tempPath, compactBuffer);
    try {
      const uploadResult = await ai.files.upload({
        file: tempPath,
        config: { mimeType: safeMime },
      });
      return {
        audioPart: {
          fileData: {
            fileUri: uploadResult.uri,
            mimeType: uploadResult.mimeType || safeMime,
          },
        },
        uploadedFileName: uploadResult.name ?? null,
      };
    } finally {
      fs.rmSync(tempPath, { force: true });
    }
  }

  return {
    audioPart: {
      inlineData: {
        mimeType: safeMime,
        data: compactBuffer.toString('base64'),
      },
    },
    uploadedFileName: null,
  };
}

async function transcribeLyricsFromAudio(params: {
  audioPart: Record<string, unknown>;
  duration: number;
  fileName?: string;
  onStage?: (stage: string) => void;
}): Promise<string> {
  const { audioPart, duration, fileName, onStage } = params;
  const safeDuration =
    typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 180;

  onStage?.('正在从音频中识别人声歌词...');

  const transcribePrompt = [
    `Song filename: ${typeof fileName === 'string' ? fileName : 'untitled.mp3'}`,
    `Audio duration: ${safeDuration.toFixed(2)} seconds.`,
    '',
    'Listen closely to the sung vocals in this song and transcribe ONLY the sung lyrics verbatim in their original language (Simplified Chinese, English, Japanese, Korean, or mixed).',
    'Output one musical phrase / lyric line per line separated by newlines.',
    'Rules:',
    '1. Transcribe every sung line as accurately as possible, including repeated choruses and clear backing vocals.',
    '2. Keep the original sung language and natural punctuation; do NOT translate or paraphrase.',
    '3. Do NOT output timestamps, [Verse]/[Chorus] headers, speaker labels, markdown code fences, or descriptions of instruments.',
    '4. If the track is purely instrumental with no intelligible sung lyrics, output exactly [[NO_LYRICS]].',
  ].join('\n');

  let lastErr: unknown = null;

  // Primary pass: dedicated audio transcription model (gemini-3.5-transcribe)
  try {
    const resp = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: { parts: [audioPart as never, { text: transcribePrompt }] },
    });
    const formatted = formatRecognizedLyricsText(resp.text ?? '');
    if (formatted) {
      return formatted;
    }
    if ((resp.text ?? '').includes('[[NO_LYRICS]]')) {
      const noLyricsErr = new Error(
        '未能从音频中识别出清晰人声歌词（可能是纯音乐或人声过轻），建议上传 .txt 歌词文件后再试。',
      ) as Error & { status?: number };
      noLyricsErr.status = 422;
      throw noLyricsErr;
    }
  } catch (err: unknown) {
    if ((err as { status?: number })?.status === 422) {
      throw err;
    }
    lastErr = err;
  }

  // Fallback pass: multimodal lyric transcription via gemini-4-hydrogen / gemini-3.5-flash-lite
  const fallbackModels: Array<{ model: string; level: ThinkingLevel }> =
    Date.now() < hydrogenDailyCooldownUntil
      ? [{ model: 'gemini-3.5-flash-lite', level: ThinkingLevel.MINIMAL }]
      : [
          { model: 'gemini-4-hydrogen', level: ThinkingLevel.MEDIUM },
          { model: 'gemini-3.5-flash-lite', level: ThinkingLevel.MINIMAL },
        ];

  for (const attempt of fallbackModels) {
    if (attempt.model === 'gemini-4-hydrogen' && Date.now() < hydrogenDailyCooldownUntil) {
      continue;
    }
    try {
      onStage?.('正在精校音频歌词文本...');
      const resp = await ai.models.generateContent({
        model: attempt.model,
        contents: { parts: [audioPart as never, { text: transcribePrompt }] },
        config: {
          systemInstruction:
            'You are an accurate music lyric transcriber. Output strict JSON containing only the sung vocal lines in their original language.',
          thinkingConfig: { thinkingLevel: attempt.level },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              hasVocals: { type: Type.BOOLEAN },
              lines: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['hasVocals', 'lines'],
          },
        },
      });
      const parsed = JSON.parse((resp.text ?? '{}').trim()) as {
        hasVocals?: boolean;
        lines?: string[];
      };
      if (parsed.hasVocals === false || !Array.isArray(parsed.lines)) {
        const noLyricsErr = new Error(
          '未能从音频中识别出清晰人声歌词（可能是纯音乐或人声过轻），建议上传 .txt 歌词文件后再试。',
        ) as Error & { status?: number };
        noLyricsErr.status = 422;
        throw noLyricsErr;
      }
      const formatted = formatRecognizedLyricsText(parsed.lines.join('\n'));
      if (formatted) {
        return formatted;
      }
    } catch (err: unknown) {
      if ((err as { status?: number })?.status === 422) {
        throw err;
      }
      lastErr = err;
      const status = (err as { status?: number })?.status;
      const msg = String((err as Error)?.message || '');
      if (
        attempt.model === 'gemini-4-hydrogen' &&
        (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) &&
        (msg.includes('PerDay') || msg.includes('per day'))
      ) {
        hydrogenDailyCooldownUntil = Date.now() + 10 * 60 * 1000;
      }
    }
  }

  if (lastErr) {
    throw lastErr;
  }

  const noLyricsErr = new Error(
    '未能从音频中识别出清晰人声歌词（可能是纯音乐或人声过轻），建议上传 .txt 歌词文件后再试。',
  ) as Error & { status?: number };
  noLyricsErr.status = 422;
  throw noLyricsErr;
}

async function performAlignment(params: {
  audioBuffer: Buffer;
  mimeType: string;
  duration: number;
  indexedLyrics: IndexedPromptLineInput[];
  fileName?: string;
  onStage?: (stage: string) => void;
}) {
  const { audioBuffer, mimeType, duration, indexedLyrics, fileName, onStage } = params;
  const currentKey = process.env.GEMINI_API_KEY || '';
  if (!currentKey) {
    const err = new Error('未检测到 GEMINI_API_KEY，请在 Settings > Secrets 面板配置后再生成。') as Error & {
      status?: number;
    };
    err.status = 503;
    throw err;
  }

  if (currentKey !== lastSeenGeminiKey) {
    lastSeenGeminiKey = currentKey;
    hydrogenDailyCooldownUntil = 0;
  }

  const hasUserLyrics = Array.isArray(indexedLyrics) && indexedLyrics.length > 0;
  onStage?.(hasUserLyrics ? '正在优化音频人声分析轨道...' : '正在准备音频以识别歌词...');
  const compact = await downsampleAudioForAlignment(audioBuffer, mimeType);
  const safeMime = normalizeAudioMimeType(compact.mimeType);

  const safeDuration =
    typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 180;

  const { audioPart, uploadedFileName } = await buildAudioPart(compact.buffer, safeMime);

  let effectiveIndexedLyrics = indexedLyrics;
  let recognizedRawLyrics: string | undefined;
  const lyricsSource: 'user' | 'auto' = hasUserLyrics ? 'user' : 'auto';

  try {
    if (!hasUserLyrics) {
      recognizedRawLyrics = await transcribeLyricsFromAudio({
        audioPart,
        duration: safeDuration,
        fileName,
        onStage,
      });
      const parsedAuto = parseLyrics(recognizedRawLyrics);
      effectiveIndexedLyrics = buildIndexedLyricsPromptPayload(parsedAuto);
      if (effectiveIndexedLyrics.length === 0) {
        const noLyricsErr = new Error(
          '未能从音频中识别出清晰人声歌词，建议上传 .txt 歌词文件后再试。',
        ) as Error & { status?: number };
        noLyricsErr.status = 422;
        throw noLyricsErr;
      }
    }

    const compactInputLines = effectiveIndexedLyrics.map((l) => ({
      lineIndex: l.lineIndex,
      sectionHint: l.sectionHint,
      text: l.text,
      tokenCount: Array.isArray(l.tokens) ? l.tokens.length : 0,
    }));

    const tokensByLineIndex = new Map<number, Array<{ tokenIndex: number; token: string }>>();
    for (const l of effectiveIndexedLyrics) {
      if (Array.isArray(l.tokens)) {
        tokensByLineIndex.set(l.lineIndex, l.tokens);
      }
    }

    const promptText = [
      `Song filename: ${typeof fileName === 'string' ? fileName : 'untitled.mp3'}`,
      `Exact audio duration: ${safeDuration.toFixed(2)} seconds.`,
      `Total sung lyric lines: ${compactInputLines.length}.`,
      '',
      'Below are the EXACT, IMMUTABLE indexed lines for this song.',
      'Note: Bracketed production/arrangement notes ([Intro ...], [Verse ...], [Break ...]) have ALREADY been excluded from the displayed lyrics and are passed only as optional `sectionHint` metadata.',
      'Your ONLY job is to listen closely to the vocals in the audio and assign precise start/end timestamps (in seconds, 0.00 to ' +
        safeDuration.toFixed(2) +
        ') for EVERY lineIndex in the input, plus `tokenStarts` (one monotonic start timestamp per speakable unit inside [start, end], matching `tokenCount`), and analyze the song mood/visual direction.',
      '',
      'CRITICAL RULES:',
      `1. Return an entry in \`lines\` for ALL ${compactInputLines.length} lines from start to finish of the song.`,
      '2. NEVER alter, add, remove, or substitute any lyric text. Return numerical timestamps only.',
      '3. Use `sectionHint` to locate musical intros, breaks, energy surges, and vocal entries accurately.',
      '4. Every timestamp in `tokenStarts` must stay within [line.start, line.end] and progress monotonically.',
      '5. Choose directionId from: nocturne_editorial, kinetic_brutalism, solaris_dreamscape, chrome_pulse, ink_monograph, velvet_cinema.',
      '',
      'Indexed Lyrics JSON:',
      JSON.stringify(compactInputLines),
    ].join('\n');

    const contentsParts: Array<Record<string, unknown>> = [audioPart, { text: promptText }];

    const hydrogenOnCooldown = Date.now() < hydrogenDailyCooldownUntil;
    const attempts: Array<{ model: string; level: ThinkingLevel; delayMs: number }> = hydrogenOnCooldown
      ? [
          { model: 'gemini-3.5-flash-lite', level: ThinkingLevel.MINIMAL, delayMs: 0 },
          { model: 'gemini-3.5-flash-lite', level: ThinkingLevel.MINIMAL, delayMs: 2000 },
          { model: 'gemini-3.5-flash-lite', level: ThinkingLevel.MINIMAL, delayMs: 4000 },
        ]
      : [
          { model: 'gemini-4-hydrogen', level: ThinkingLevel.LOW, delayMs: 0 },
          { model: 'gemini-3.5-flash-lite', level: ThinkingLevel.MINIMAL, delayMs: 1200 },
          { model: 'gemini-3.5-flash-lite', level: ThinkingLevel.MINIMAL, delayMs: 3000 },
          { model: 'gemini-4-hydrogen', level: ThinkingLevel.LOW, delayMs: 4500 },
        ];

    let lastErr: unknown = null;
    let lastTransient503Err: unknown = null;
    let hitHydrogenDaily429 = hydrogenOnCooldown;

    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i];
      if (attempt.model === 'gemini-4-hydrogen' && Date.now() < hydrogenDailyCooldownUntil) {
        continue;
      }

      if (attempt.delayMs > 0) {
        onStage?.(`AI 语音服务繁忙，正在进行第 ${i + 1} 次自动重试...`);
        await new Promise((r) => setTimeout(r, attempt.delayMs));
      } else {
        onStage?.(
          hasUserLyrics ? '正在逐字对齐人声时间轴...' : '正在逐字对齐识别歌词与人声时间轴...',
        );
      }

      try {
        const response = await ai.models.generateContent({
          model: attempt.model,
          contents: { parts: contentsParts as never },
          config: {
            systemInstruction:
              'You are a precision vocal forced-alignment and music-video art direction engine. Output strict JSON matching the schema. All timestamps are in seconds as floating-point numbers. Return entries for ALL input lines.',
            thinkingConfig: { thinkingLevel: attempt.level },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                analysis: {
                  type: Type.OBJECT,
                  properties: {
                    directionId: {
                      type: Type.STRING,
                      description:
                        'One of: nocturne_editorial, kinetic_brutalism, solaris_dreamscape, chrome_pulse, ink_monograph, velvet_cinema',
                    },
                    moodLabelZh: {
                      type: Type.STRING,
                      description: 'Short 2-6 Chinese character mood summary, e.g. 午夜倾诉',
                    },
                    visualRationaleZh: {
                      type: Type.STRING,
                      description:
                        'One concise Chinese sentence explaining why this visual design matches the lyrics and melody.',
                    },
                    bpmEstimate: {
                      type: Type.NUMBER,
                      description: 'Estimated tempo in BPM.',
                    },
                    genreFeelZh: {
                      type: Type.STRING,
                      description: 'Short Chinese genre descriptor, e.g. 独立流行 / 抒情民谣',
                    },
                    songTitleGuess: {
                      type: Type.STRING,
                      description:
                        'Clean song title inferred from the lyric content and chorus theme (never copy filenames or production tags).',
                    },
                  },
                  required: [
                    'directionId',
                    'moodLabelZh',
                    'visualRationaleZh',
                    'bpmEstimate',
                    'genreFeelZh',
                    'songTitleGuess',
                  ],
                },
                lines: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      lineIndex: { type: Type.INTEGER },
                      start: { type: Type.NUMBER },
                      end: { type: Type.NUMBER },
                      energyLevel: { type: Type.NUMBER },
                      tokenStarts: {
                        type: Type.ARRAY,
                        items: { type: Type.NUMBER },
                      },
                    },
                    required: ['lineIndex', 'start', 'end', 'tokenStarts'],
                  },
                },
              },
              required: ['analysis', 'lines'],
            },
          },
        });

        const rawJson = (response.text ?? '{}').trim();
        const parsed = JSON.parse(rawJson);
        const dirId = VALID_DIRECTIONS.has(parsed?.analysis?.directionId)
          ? parsed.analysis.directionId
          : 'nocturne_editorial';

        const rawLines = Array.isArray(parsed?.lines) ? parsed.lines : [];
        const normalizedLines = rawLines.map(
          (line: {
            lineIndex: number;
            start: number;
            end: number;
            energyLevel?: number;
            tokenStarts?: number[];
            tokens?: Array<{ tokenIndex: number; start: number; end: number }>;
          }) => {
            if (Array.isArray(line.tokens) && line.tokens.length > 0) {
              return line;
            }
            const refTokens = tokensByLineIndex.get(line.lineIndex) || [];
            const starts = Array.isArray(line.tokenStarts) ? line.tokenStarts : [];
            const lineStart = Number(line.start) || 0;
            const lineEnd = Math.max(lineStart + 0.25, Number(line.end) || lineStart + 0.25);

            const mappedTokens = refTokens
              .slice(0, starts.length)
              .map((ref, idx) => {
                const tokStart = Number(starts[idx]);
                const nextStart =
                  idx + 1 < starts.length ? Number(starts[idx + 1]) : lineEnd;
                const tokEnd =
                  Number.isFinite(nextStart) && nextStart > tokStart
                    ? nextStart
                    : tokStart + 0.08;
                return {
                  tokenIndex: ref.tokenIndex,
                  start: tokStart,
                  end: tokEnd,
                };
              });

            return {
              lineIndex: line.lineIndex,
              start: lineStart,
              end: lineEnd,
              energyLevel: line.energyLevel,
              tokens: mappedTokens,
            };
          },
        );

        return {
          analysis: {
            directionId: dirId,
            moodLabelZh: parsed?.analysis?.moodLabelZh || '情绪共鸣',
            visualRationaleZh:
              parsed?.analysis?.visualRationaleZh ||
              '依据歌词意境与人声律动自动匹配的动态视觉编排。',
            bpmEstimate: Number(parsed?.analysis?.bpmEstimate) || 88,
            genreFeelZh: parsed?.analysis?.genreFeelZh || '原创音乐',
            songTitleGuess: parsed?.analysis?.songTitleGuess || '未命名作品',
          },
          lines: normalizedLines,
          recognizedRawLyrics,
          lyricsSource,
        };
      } catch (err: unknown) {
        lastErr = err;
        const status = (err as { status?: number })?.status;
        const msg = String((err as Error)?.message || '');

        if (
          attempt.model === 'gemini-4-hydrogen' &&
          (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) &&
          (msg.includes('PerDay') || msg.includes('per day'))
        ) {
          hydrogenDailyCooldownUntil = Date.now() + 10 * 60 * 1000;
          hitHydrogenDaily429 = true;
        }

        if (status === 503 || msg.includes('UNAVAILABLE')) {
          lastTransient503Err = err;
        }

        const isTransient =
          status === 503 ||
          status === 429 ||
          status === 500 ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('"code":503') ||
          msg.includes('RESOURCE_EXHAUSTED');
        if (!isTransient) {
          throw err;
        }
      }
    }

    if (hitHydrogenDaily429 && lastTransient503Err) {
      const combined = new Error(
        '主语音对齐模型今日免费配额（20 次/天）已用尽，备用模型当前处于请求高峰（503）。请稍后再试，或在 Settings > Secrets 中切换已开启计费的 API Key。',
      ) as Error & { status?: number };
      combined.status = 503;
      throw combined;
    }

    throw lastTransient503Err || lastErr;
  } finally {
    if (uploadedFileName) {
      ai.files.delete({ name: uploadedFileName }).catch(() => {});
    }
  }
}

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '50mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Chunked binary-safe upload (< 750KB per request) so proxies never hit 413 payload limits
  app.post('/api/upload-audio/chunk', (req, res) => {
    try {
      const { uploadId, chunkIndex, totalChunks, chunkBase64, mimeType, fileName } = req.body ?? {};
      const safeId = sanitizeShareId(String(uploadId || ''));
      if (
        !safeId ||
        typeof chunkIndex !== 'number' ||
        typeof totalChunks !== 'number' ||
        totalChunks < 1 ||
        chunkIndex < 0 ||
        chunkIndex >= totalChunks ||
        typeof chunkBase64 !== 'string'
      ) {
        return res.status(400).json({ error: '音频分片参数无效。' });
      }

      const partPath = path.join(TEMP_AUDIO_DIR, `part_${safeId}_${chunkIndex}.bin`);
      fs.writeFileSync(partPath, Buffer.from(chunkBase64, 'base64'));

      if (chunkIndex < totalChunks - 1) {
        return res.json({ complete: false, chunkIndex });
      }

      const chunks: Buffer[] = [];
      for (let i = 0; i < totalChunks; i += 1) {
        const p = path.join(TEMP_AUDIO_DIR, `part_${safeId}_${i}.bin`);
        if (!fs.existsSync(p)) {
          return res.status(400).json({ error: '部分音频分片丢失，请重新选择文件。' });
        }
        chunks.push(fs.readFileSync(p));
        fs.rmSync(p, { force: true });
      }

      const merged = Buffer.concat(chunks);
      const serverAudioId = saveTempAudio(
        merged,
        typeof mimeType === 'string' ? mimeType : 'audio/mp3',
        typeof fileName === 'string' ? fileName : 'audio.mp3',
      );

      return res.json({
        complete: true,
        serverAudioId,
        serverAudioUrl: `/api/temp-audio/${serverAudioId}`,
      });
    } catch (err) {
      console.error('[/api/upload-audio/chunk] error:', err);
      return res.status(500).json({ error: '音频分片上传失败，请重试。' });
    }
  });

  app.get('/api/temp-audio/:id', (req, res) => {
    const id = sanitizeShareId(req.params.id);
    if (!id) return res.status(400).send('Invalid audio ID');
    const metaPath = path.join(TEMP_AUDIO_DIR, `${id}.json`);
    const binPath = path.join(TEMP_AUDIO_DIR, `${id}.bin`);
    if (!fs.existsSync(metaPath) || !fs.existsSync(binPath)) {
      return res.status(404).send('Not found');
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    streamAudioFileWithRange(req, res, binPath, meta.mimeType || 'audio/mp3');
  });

  app.post('/api/import-suno', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const validatedUrl = validateSunoShareUrl(rawUrl);
    if (!validatedUrl) {
      return res.status(400).json({
        error: '请输入有效的 Suno 分享链接（例如 https://suno.com/s/... 或 https://suno.com/song/...）。',
      });
    }

    try {
      const pageResp = await fetch(validatedUrl.toString(), {
        redirect: 'follow',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
        },
      });
      if (!pageResp.ok) {
        return res.status(502).json({ error: `读取 Suno 页面失败（HTTP ${pageResp.status}）。` });
      }

      const html = await pageResp.text();
      const extracted = extractSunoTrackFromHtml(html, pageResp.url);

      if (!extracted.audioUrl || !isAllowedSunoMediaUrl(extracted.audioUrl)) {
        return res.status(404).json({
          error: '未能从该 Suno 链接中解析出可播放音频，请确认作品为公开分享状态。',
        });
      }

      const audioResp = await fetch(extracted.audioUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        },
      });
      if (!audioResp.ok) {
        return res.status(502).json({
          error: `拉取 Suno 音频流失败（HTTP ${audioResp.status}），可尝试下载 MP3 后本地上传。`,
        });
      }

      let rawBuffer: Buffer = Buffer.from(await audioResp.arrayBuffer());
      if (
        extracted.clipId &&
        (extracted.audioEncoding || !hasKnownAudioContainerHeader(rawBuffer))
      ) {
        rawBuffer = await decryptSunoMediaBuffer(rawBuffer, extracted.clipId);
      }

      const respContentType = (audioResp.headers.get('content-type') || '').toLowerCase();
      const needsTranscode =
        extracted.audioUrl.endsWith('.m4a') ||
        respContentType.includes('mp4') ||
        extracted.audioMimeHint?.includes('opus');

      let finalAudioBuffer = rawBuffer;
      let finalMimeType = 'audio/mp3';
      let finalExt = 'mp3';

      if (needsTranscode && fs.existsSync('/usr/bin/ffmpeg')) {
        const tmpId = crypto.randomBytes(6).toString('hex');
        const tmpIn = path.join(TEMP_AUDIO_DIR, `suno_in_${tmpId}.m4a`);
        const tmpOut = path.join(TEMP_AUDIO_DIR, `suno_out_${tmpId}.mp3`);
        try {
          fs.writeFileSync(tmpIn, rawBuffer);
          await execFileAsync(
            '/usr/bin/ffmpeg',
            ['-y', '-i', tmpIn, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', tmpOut],
            { timeout: 45000 },
          );
          finalAudioBuffer = fs.readFileSync(tmpOut);
          finalMimeType = 'audio/mp3';
          finalExt = 'mp3';
        } finally {
          fs.rmSync(tmpIn, { force: true });
          fs.rmSync(tmpOut, { force: true });
        }
      } else if (!extracted.audioUrl.endsWith('.mp3')) {
        finalMimeType = respContentType || 'audio/mp4';
        finalExt = 'm4a';
      }

      const fileName = `suno-${extracted.clipId || 'track'}.${finalExt}`;
      const serverAudioId = saveTempAudio(finalAudioBuffer, finalMimeType, fileName);

      let coverDataUrl: string | null = null;
      if (extracted.imageUrl && isAllowedSunoMediaUrl(extracted.imageUrl)) {
        try {
          const imgResp = await fetch(extracted.imageUrl);
          if (imgResp.ok) {
            const imgBuf = Buffer.from(await imgResp.arrayBuffer());
            const imgMime = imgResp.headers.get('content-type') || 'image/jpeg';
            if (imgBuf.byteLength < 2 * 1024 * 1024) {
              coverDataUrl = `data:${imgMime};base64,${imgBuf.toString('base64')}`;
            }
          }
        } catch {
          // Non-fatal
        }
      }

      return res.json({
        clipId: extracted.clipId,
        sunoTitle: extracted.title,
        durationHint: extracted.duration,
        fileName,
        mimeType: finalMimeType,
        sizeBytes: finalAudioBuffer.byteLength,
        serverAudioId,
        serverAudioUrl: `/api/temp-audio/${serverAudioId}`,
        coverDataUrl,
      });
    } catch (err: unknown) {
      console.error('[/api/import-suno] error:', (err as Error)?.message || err);
      return res.status(500).json({
        error: '解析 Suno 链接时发生网络或转码异常，请稍后重试或直接上传 MP3 文件。',
      });
    }
  });

  // Non-blocking async alignment job starter (avoids reverse-proxy 30-60s HTTP timeout HTML errors)
  app.post('/api/align/start', (req, res) => {
    try {
      const { serverAudioId, audioBase64, mimeType, duration, indexedLyrics, fileName } =
        req.body ?? {};

      const safeIndexedLyrics: IndexedPromptLineInput[] = Array.isArray(indexedLyrics)
        ? indexedLyrics
        : [];

      let audioBuffer: Buffer | null = null;
      let resolvedMime = typeof mimeType === 'string' ? mimeType : 'audio/mp3';

      if (typeof serverAudioId === 'string') {
        const safeId = sanitizeShareId(serverAudioId);
        if (safeId) {
          const binPath = path.join(TEMP_AUDIO_DIR, `${safeId}.bin`);
          const metaPath = path.join(TEMP_AUDIO_DIR, `${safeId}.json`);
          if (fs.existsSync(binPath)) {
            audioBuffer = fs.readFileSync(binPath);
            if (fs.existsSync(metaPath)) {
              const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
              resolvedMime = meta.mimeType || resolvedMime;
            }
          }
        }
      }

      if (!audioBuffer && typeof audioBase64 === 'string' && audioBase64.length >= 16) {
        audioBuffer = Buffer.from(audioBase64, 'base64');
      }

      if (!audioBuffer) {
        return res.status(serverAudioId ? 410 : 400).json({
          code: serverAudioId ? 'AUDIO_EXPIRED' : 'AUDIO_MISSING',
          error: '音频未就绪或已过期，请重新选择音频后再试。',
        });
      }

      const jobId = crypto.randomBytes(8).toString('base64url');
      const job: AlignJobState = {
        id: jobId,
        status: 'pending',
        stage:
          safeIndexedLyrics.length > 0
            ? '正在优化音频人声分析轨道...'
            : '正在准备音频以识别歌词...',
        createdAt: Date.now(),
      };
      alignJobs.set(jobId, job);

      // Clean old jobs > 1 hour
      const cutoff = Date.now() - 3600 * 1000;
      for (const [k, v] of alignJobs.entries()) {
        if (v.createdAt < cutoff) alignJobs.delete(k);
      }

      void performAlignment({
        audioBuffer,
        mimeType: resolvedMime,
        duration: Number(duration) || 180,
        indexedLyrics: safeIndexedLyrics,
        fileName: typeof fileName === 'string' ? fileName : undefined,
        onStage: (stage) => {
          job.stage = stage;
        },
      })
        .then((result) => {
          job.status = 'completed';
          job.stage = '对齐完成';
          job.result = result;
        })
        .catch((err) => {
          const friendly = formatFriendlyGeminiError(err);
          console.error('[/api/align/start] job error:', (err as Error)?.message || err);
          job.status = 'failed';
          job.statusCode = friendly.status;
          job.error = friendly.message;
        });

      return res.status(202).json({ jobId, stage: job.stage });
    } catch (err) {
      console.error('[/api/align/start] error:', err);
      return res.status(500).json({ error: '创建对齐任务失败，请重试。' });
    }
  });

  app.get('/api/align/status/:jobId', (req, res) => {
    const jobId = sanitizeShareId(req.params.jobId);
    if (!jobId) {
      return res.status(400).json({ error: '无效的任务标识。' });
    }
    const job = alignJobs.get(jobId);
    if (!job) {
      return res.status(404).json({ error: '对齐任务不存在或已过期，请重新生成。' });
    }
    return res.json({
      id: job.id,
      status: job.status,
      stage: job.stage,
      result: job.status === 'completed' ? job.result : undefined,
      error: job.status === 'failed' ? job.error : undefined,
      statusCode: job.statusCode,
    });
  });

  // Synchronous fallback endpoint (also uses audio downsampling + retry)
  app.post('/api/align', async (req, res) => {
    try {
      const { serverAudioId, audioBase64, mimeType, duration, indexedLyrics, fileName } =
        req.body ?? {};

      const safeIndexedLyrics: IndexedPromptLineInput[] = Array.isArray(indexedLyrics)
        ? indexedLyrics
        : [];

      let audioBuffer: Buffer | null = null;
      let resolvedMime = typeof mimeType === 'string' ? mimeType : 'audio/mp3';

      if (typeof serverAudioId === 'string') {
        const safeId = sanitizeShareId(serverAudioId);
        if (safeId) {
          const binPath = path.join(TEMP_AUDIO_DIR, `${safeId}.bin`);
          if (fs.existsSync(binPath)) audioBuffer = fs.readFileSync(binPath);
        }
      }
      if (!audioBuffer && typeof audioBase64 === 'string' && audioBase64.length >= 16) {
        audioBuffer = Buffer.from(audioBase64, 'base64');
      }
      if (!audioBuffer) {
        return res.status(400).json({ error: '缺少有效音频数据，请重新选择 MP3 文件。' });
      }

      const result = await performAlignment({
        audioBuffer,
        mimeType: resolvedMime,
        duration: Number(duration) || 180,
        indexedLyrics: safeIndexedLyrics,
        fileName: typeof fileName === 'string' ? fileName : undefined,
      });

      return res.json(result);
    } catch (err: unknown) {
      const friendly = formatFriendlyGeminiError(err);
      console.error('[/api/align] error:', (err as Error)?.message || err);
      return res.status(friendly.status).json({ error: friendly.message });
    }
  });

  app.post('/api/translate-lyrics', async (req, res) => {
    try {
      const currentKey = process.env.GEMINI_API_KEY || '';
      if (!currentKey) {
        return res.status(503).json({
          error: '未检测到 GEMINI_API_KEY，请在 Settings > Secrets 面板配置后再使用 AI 翻译。',
        });
      }
      if (currentKey !== lastSeenGeminiKey) {
        lastSeenGeminiKey = currentKey;
        hydrogenDailyCooldownUntil = 0;
      }

      const { targetLanguage, fullLyricsContext, lines, knownTranslations } = req.body ?? {};
      const langSpec =
        TRANSLATION_LANGUAGES.find((l) => l.id === targetLanguage) ?? TRANSLATION_LANGUAGES[0];
      const safeTargetLang: TranslationTargetLanguage = langSpec.id;

      if (!Array.isArray(lines) || lines.length === 0) {
        return res.status(400).json({ error: '缺少待翻译的歌词行。' });
      }
      if (lines.length > 60) {
        return res.status(400).json({ error: '单批翻译行数过多，请分批提交。' });
      }

      const safeTargets: TranslatableLineTarget[] = lines
        .filter(
          (l: unknown): l is TranslatableLineTarget =>
            Boolean(l) &&
            typeof (l as TranslatableLineTarget).lineIndex === 'number' &&
            typeof (l as TranslatableLineTarget).originalText === 'string' &&
            (l as TranslatableLineTarget).originalText.trim().length > 0,
        )
        .map((l) => ({
          lineIndex: l.lineIndex,
          originalText: l.originalText.trim(),
          sectionHint: typeof l.sectionHint === 'string' ? l.sectionHint : undefined,
        }));

      if (safeTargets.length === 0) {
        return res.status(400).json({ error: '没有可翻译的有效歌词行。' });
      }

      const safeKnown: KnownTranslationPair[] = Array.isArray(knownTranslations)
        ? knownTranslations
            .filter(
              (k: unknown): k is KnownTranslationPair =>
                Boolean(k) &&
                typeof (k as KnownTranslationPair).originalText === 'string' &&
                typeof (k as KnownTranslationPair).translation === 'string' &&
                (k as KnownTranslationPair).translation.trim().length > 0,
            )
            .slice(0, 120)
        : [];

      const safeContext =
        typeof fullLyricsContext === 'string' && fullLyricsContext.trim()
          ? fullLyricsContext.trim().slice(0, 16_000)
          : safeTargets.map((t) => t.originalText).join('\n');

      const systemInstruction = [
        'You are a literary song-lyric translator adhering strictly to 信、达、雅 (faithfulness, expressiveness, elegance).',
        `Your task is to detect the original language automatically and translate ONLY the requested batch lines into ${langSpec.promptName}.`,
        'Rules you MUST follow:',
        '1. Read the entire song context first to understand the narrative arc, speaker perspective, emotional restraint, tense, imagery, and proper nouns before translating any line.',
        '2. Keep exact 1-to-1 line correspondence: return exactly one translation string for every requested `lineIndex`, preserving order and count.',
        '3. Preserve concrete imagery and details (e.g., porch light -> 门廊的灯, chipped coffee cup -> 磕缺的咖啡杯); never omit visual details or invent ideas absent from the original.',
        '4. Natural, restrained, poetic phrasing suitable as a clean lyric-video subtitle sub-line — concise, no wordy padding, no footnotes, no parentheses explanations, no wrapping quotes, and never repeat the original text or " / ".',
        '5. Keep proper nouns unified across the whole song using conventional translations (e.g., Miller -> 米勒), keep pronouns and tense consistent throughout, and keep repeated chorus/refrain lines strictly identical to the reference translations provided.',
      ].join('\n');

      const promptParts = [
        `Target language: ${langSpec.promptName} (${safeTargetLang})`,
        '',
        '=== FULL SONG LYRICS CONTEXT (read completely first for tone, imagery, pronouns, and proper nouns) ===',
        safeContext,
      ];

      if (safeKnown.length > 0) {
        promptParts.push(
          '',
          '=== ALREADY TRANSLATED / CONSISTENCY GLOSSARY (reuse exact wording for repeated lines & keep proper nouns/style unified) ===',
          JSON.stringify(safeKnown),
        );
      }

      promptParts.push(
        '',
        `=== BATCH LINES TO TRANSLATE (${safeTargets.length} lines — output strictly matching lineIndex) ===`,
        JSON.stringify(safeTargets),
      );

      const promptInput = promptParts.join('\n');
      const responseSchema = {
        type: 'object',
        properties: {
          detectedSourceLanguage: {
            type: 'string',
            description: 'Detected source language of the lyrics, e.g. English, Japanese, Chinese.',
          },
          translations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                lineIndex: { type: 'integer' },
                translation: { type: 'string' },
              },
              required: ['lineIndex', 'translation'],
            },
          },
        },
        required: ['detectedSourceLanguage', 'translations'],
      };

      const hydrogenOnCooldown = Date.now() < hydrogenDailyCooldownUntil;
      const attempts: Array<{
        model: string;
        thinkingLevel: 'low' | 'minimal';
        delayMs: number;
      }> = hydrogenOnCooldown
        ? [
            { model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', delayMs: 0 },
            { model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', delayMs: 1500 },
          ]
        : [
            { model: 'gemini-4-hydrogen', thinkingLevel: 'low', delayMs: 0 },
            { model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', delayMs: 900 },
            { model: 'gemini-4-hydrogen', thinkingLevel: 'low', delayMs: 2500 },
          ];

      let lastErr: unknown = null;
      for (const attempt of attempts) {
        if (attempt.model === 'gemini-4-hydrogen' && Date.now() < hydrogenDailyCooldownUntil) {
          continue;
        }
        if (attempt.delayMs > 0) {
          await new Promise((r) => setTimeout(r, attempt.delayMs));
        }

        try {
          const interaction = await ai.interactions.create({
            model: attempt.model,
            input: promptInput,
            system_instruction: systemInstruction,
            generation_config: {
              thinking_level: attempt.thinkingLevel,
            },
            store: false,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: responseSchema,
            },
          });

          const jsonText = interaction.output_text?.trim() || '{}';
          const parsed = JSON.parse(jsonText) as {
            detectedSourceLanguage?: string;
            translations?: Array<{ lineIndex: number; translation: string }>;
          };

          const rawMap = new Map<number, string>();
          for (const item of Array.isArray(parsed?.translations) ? parsed.translations : []) {
            if (typeof item?.lineIndex === 'number' && typeof item?.translation === 'string') {
              const cleaned = sanitizeTranslatedLine(
                item.translation,
                safeTargets.find((t) => t.lineIndex === item.lineIndex)?.originalText,
              );
              if (cleaned) {
                rawMap.set(item.lineIndex, cleaned);
              }
            }
          }

          const orderedTranslations = safeTargets.map((t) => ({
            lineIndex: t.lineIndex,
            translation: rawMap.get(t.lineIndex) || '',
          }));

          const missing = orderedTranslations.filter((x) => !x.translation);
          if (missing.length > 0) {
            throw new Error(`翻译返回缺少 ${missing.length} 行译文，请重试。`);
          }

          return res.json({
            detectedSourceLanguage:
              typeof parsed?.detectedSourceLanguage === 'string'
                ? parsed.detectedSourceLanguage
                : '',
            translations: orderedTranslations,
          });
        } catch (err: unknown) {
          lastErr = err;
          const status = (err as { status?: number })?.status;
          const msg = String((err as Error)?.message || '');
          if (
            attempt.model === 'gemini-4-hydrogen' &&
            (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) &&
            (msg.includes('PerDay') || msg.includes('per day'))
          ) {
            hydrogenDailyCooldownUntil = Date.now() + 10 * 60 * 1000;
          }
          const isTransient =
            status === 503 ||
            status === 429 ||
            status === 500 ||
            msg.includes('UNAVAILABLE') ||
            msg.includes('"code":503') ||
            msg.includes('RESOURCE_EXHAUSTED');
          if (!isTransient) {
            throw err;
          }
        }
      }

      throw lastErr || new Error('AI 翻译服务暂时不可用，请重试。');
    } catch (err: unknown) {
      const friendly = formatFriendlyGeminiError(err);
      console.error('[/api/translate-lyrics] error:', (err as Error)?.message || err);
      return res.status(friendly.status).json({ error: friendly.message });
    }
  });

  app.post('/api/shares', (req, res) => {
    try {
      const {
        title,
        artist,
        rawLyrics,
        lyricsSource,
        duration,
        lines,
        analysis,
        timingOffset,
        lyricPosition,
        bilingualDisplayMode,
        customBackground,
        serverAudioId,
        audioBase64,
        mimeType,
      } = req.body ?? {};

      if (typeof rawLyrics !== 'string' || !Array.isArray(lines)) {
        return res.status(400).json({ error: '分享数据不完整。' });
      }

      let audioBuffer: Buffer | null = null;
      let resolvedMime = normalizeAudioMimeType(mimeType);

      if (typeof serverAudioId === 'string') {
        const safeId = sanitizeShareId(serverAudioId);
        if (safeId) {
          const binPath = path.join(TEMP_AUDIO_DIR, `${safeId}.bin`);
          const metaPath = path.join(TEMP_AUDIO_DIR, `${safeId}.json`);
          if (fs.existsSync(binPath)) {
            audioBuffer = fs.readFileSync(binPath);
            if (fs.existsSync(metaPath)) {
              const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
              resolvedMime = meta.mimeType || resolvedMime;
            }
          }
        }
      }

      if (!audioBuffer && typeof audioBase64 === 'string') {
        audioBuffer = Buffer.from(audioBase64, 'base64');
      }

      if (!audioBuffer) {
        return res.status(400).json({ error: '缺少音频文件，无法生成分享链接。' });
      }

      const id = crypto.randomBytes(6).toString('base64url');
      const shareFolder = path.join(SHARES_DIR, id);
      fs.mkdirSync(shareFolder, { recursive: true });

      fs.writeFileSync(path.join(shareFolder, 'audio.bin'), audioBuffer);

      const allowedPositions = new Set([
        'center',
        'bottom_left',
        'bottom_right',
        'bottom_center',
        'top_left',
        'top_right',
        'top_center',
      ]);
      const safeLyricPosition =
        typeof lyricPosition === 'string' && allowedPositions.has(lyricPosition)
          ? lyricPosition
          : 'center';

      const hasAnyTranslation = lines.some(
        (l: { isBlank?: boolean; isDirective?: boolean; translation?: unknown }) =>
          !l?.isBlank &&
          !l?.isDirective &&
          typeof l?.translation === 'string' &&
          l.translation.trim().length > 0,
      );
      const allowedDisplayModes = new Set(['bilingual', 'original', 'translation']);
      const safeBilingualDisplayMode = !hasAnyTranslation
        ? 'original'
        : typeof bilingualDisplayMode === 'string' && allowedDisplayModes.has(bilingualDisplayMode)
          ? bilingualDisplayMode
          : 'bilingual';

      const meta = {
        id,
        title: typeof title === 'string' && title.trim() ? title.trim() : '未命名作品',
        artist: typeof artist === 'string' ? artist.trim() : '',
        rawLyrics,
        lyricsSource: lyricsSource === 'auto' ? 'auto' : 'user',
        duration: Number(duration) || 0,
        lines,
        analysis,
        timingOffset: Number(timingOffset) || 0,
        lyricPosition: safeLyricPosition,
        bilingualDisplayMode: safeBilingualDisplayMode,
        customBackground: customBackground || { type: 'theme' },
        audioMimeType: resolvedMime,
        createdAt: new Date().toISOString(),
      };
      fs.writeFileSync(path.join(shareFolder, 'meta.json'), JSON.stringify(meta));

      const baseUrl =
        process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'
          ? process.env.APP_URL.replace(/\/$/, '')
          : `${req.protocol}://${req.get('host')}`;

      return res.json({
        id,
        sharePath: `/?share=${id}`,
        shareUrl: `${baseUrl}/?share=${id}`,
      });
    } catch (err) {
      console.error('[/api/shares] POST error:', err);
      return res.status(500).json({ error: '生成分享链接失败，请重试。' });
    }
  });

  app.get('/api/shares/:id', (req, res) => {
    const id = sanitizeShareId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: '无效的分享链接标识。' });
    }
    const metaPath = path.join(SHARES_DIR, id, 'meta.json');
    if (!fs.existsSync(metaPath)) {
      return res.status(404).json({ error: '该分享作品不存在或已过期。' });
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    return res.json({
      ...meta,
      audioUrl: `/api/shares/${id}/audio`,
    });
  });

  app.get('/api/shares/:id/audio', (req, res) => {
    const id = sanitizeShareId(req.params.id);
    if (!id) {
      return res.status(400).send('Invalid share ID');
    }
    const shareFolder = path.join(SHARES_DIR, id);
    const metaPath = path.join(shareFolder, 'meta.json');
    const audioPath = path.join(shareFolder, 'audio.bin');
    if (!fs.existsSync(metaPath) || !fs.existsSync(audioPath)) {
      return res.status(404).send('Not found');
    }

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    streamAudioFileWithRange(req, res, audioPath, meta.audioMimeType || 'audio/mp3');
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LyricStage server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
