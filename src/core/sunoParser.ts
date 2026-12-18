const ALLOWED_SUNO_PAGE_HOSTS = new Set([
  'suno.com',
  'www.suno.com',
  'suno.ai',
  'www.suno.ai',
  'app.suno.ai',
]);

const ALLOWED_SUNO_MEDIA_HOST_SUFFIXES = ['.suno.ai', '.suno.com', '.cloudfront.net'];

export interface ExtractedSunoTrack {
  clipId: string | null;
  title: string | null;
  duration: number | null;
  audioUrl: string | null;
  audioMimeHint: string | null;
  audioEncoding: string | null;
  imageUrl: string | null;
}

export function validateSunoShareUrl(rawInput: string): URL | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  if (!ALLOWED_SUNO_PAGE_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  if (!/^\/(s|song)\/[A-Za-z0-9_-]+/.test(parsed.pathname)) {
    return null;
  }
  parsed.protocol = 'https:';
  return parsed;
}

export function isAllowedSunoMediaUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_SUNO_MEDIA_HOST_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix),
    );
  } catch {
    return false;
  }
}

export function extractSunoTrackFromHtml(html: string, finalUrl?: string): ExtractedSunoTrack {
  // Next.js RSC script chunks escape quotes as \" inside string literals; normalize both variants
  const unescaped = html.replace(/\\"/g, '"');

  // 1. Extract clip ID from URL or JSON
  let clipId: string | null = null;
  if (finalUrl) {
    const mUrl = finalUrl.match(/\/song\/([0-9a-f-]{36})/i);
    if (mUrl) clipId = mUrl[1];
  }
  if (!clipId) {
    const mId =
      unescaped.match(/"clipId":"([0-9a-f-]{36})"/i) ||
      unescaped.match(/"id":"([0-9a-f-]{36})"/i);
    if (mId) clipId = mId[1];
  }

  // 2. Extract media_urls (modern Suno V4/V5/V6 CDN streams like CloudFront .m4a)
  let audioUrl: string | null = null;
  let audioMimeHint: string | null = null;
  let audioEncoding: string | null = null;

  const mediaListMatch = unescaped.match(/"media_urls":\[([^\]]+)\]/);
  if (mediaListMatch) {
    try {
      const parsedMedia = JSON.parse(`[${mediaListMatch[1]}]`) as Array<{
        url?: string;
        content_type?: string;
        delivery?: string;
        encoding?: string | null;
      }>;
      const validEntries = parsedMedia.filter(
        (m) => typeof m.url === 'string' && isAllowedSunoMediaUrl(m.url),
      );
      const preferred =
        validEntries.find((m) => !m.encoding && m.delivery === 'progressive') ||
        validEntries.find((m) => !m.encoding) ||
        validEntries.find((m) => m.delivery === 'progressive') ||
        validEntries[0];
      if (preferred?.url) {
        audioUrl = preferred.url;
        audioMimeHint = preferred.content_type || null;
        audioEncoding = preferred.encoding || null;
      }
    } catch {
      const fallbackMatch = mediaListMatch[1].match(/"url":"(https:\/\/[^"]+)"/);
      if (fallbackMatch && isAllowedSunoMediaUrl(fallbackMatch[1])) {
        audioUrl = fallbackMatch[1];
        const ctMatch = mediaListMatch[1].match(/"content_type":"([^"]*)"/);
        const encMatch = mediaListMatch[1].match(/"encoding":"([^"]*)"/);
        audioMimeHint = ctMatch?.[1] || null;
        audioEncoding = encMatch?.[1] || null;
      }
    }
  }

  // 3. Fallback to og:audio meta tag
  if (!audioUrl) {
    const ogAudio = html.match(/<meta[^>]+property=["']og:audio["'][^>]+content=["']([^"']+)["']/i);
    if (ogAudio && isAllowedSunoMediaUrl(ogAudio[1]) && !ogAudio[1].includes('/forbidden')) {
      audioUrl = ogAudio[1];
    }
  }

  // 4. Fallback to non-forbidden audio_url JSON field
  if (!audioUrl) {
    const audioJson = unescaped.match(/"audio_url":"(https:\/\/[^"]+)"/);
    if (
      audioJson &&
      isAllowedSunoMediaUrl(audioJson[1]) &&
      !audioJson[1].includes('/forbidden')
    ) {
      audioUrl = audioJson[1];
    }
  }

  // 5. Last resort legacy CDN URL
  if (!audioUrl && clipId) {
    audioUrl = `https://cdn1.suno.ai/${clipId}.mp3`;
  }

  // Extract title
  let title: string | null = null;
  const titleJson =
    unescaped.match(/"entity_type":"song_schema"[^}]*"title":"([^"]+)"/) ||
    unescaped.match(/"status":"complete","title":"([^"]+)"/);
  if (titleJson) {
    title = titleJson[1];
  } else {
    const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
    if (ogTitle) title = ogTitle[1];
  }

  // Extract duration
  let duration: number | null = null;
  const durMatch = unescaped.match(/"duration":(\d+(?:\.\d+)?)/);
  if (durMatch) {
    duration = Number(durMatch[1]);
  }

  // Extract cover image
  let imageUrl: string | null = null;
  const imgMatch =
    unescaped.match(/"image_large_url":"(https:\/\/[^"]+)"/) ||
    unescaped.match(/"image_url":"(https:\/\/[^"]+)"/) ||
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  if (imgMatch && isAllowedSunoMediaUrl(imgMatch[1])) {
    imageUrl = imgMatch[1];
  }

  return {
    clipId,
    title,
    duration,
    audioUrl,
    audioMimeHint,
    audioEncoding,
    imageUrl,
  };
}
