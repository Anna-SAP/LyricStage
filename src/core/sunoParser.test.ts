import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSunoTrackFromHtml,
  isAllowedSunoMediaUrl,
  validateSunoShareUrl,
} from './sunoParser';

test('validateSunoShareUrl accepts suno.com /s/ and /song/ links and rejects non-Suno hosts', () => {
  const shortUrl = validateSunoShareUrl('https://suno.com/s/31pYvU5o8p1uUMfy');
  assert.ok(shortUrl);
  assert.equal(shortUrl.hostname, 'suno.com');

  const songUrl = validateSunoShareUrl(
    'https://suno.com/song/f5a21a27-0dfb-4d78-95b5-a2ae5c366027?sh=31pYvU5o8p1uUMfy',
  );
  assert.ok(songUrl);

  assert.equal(validateSunoShareUrl('https://evil.com/s/abc'), null);
  assert.equal(validateSunoShareUrl('http://127.0.0.1:3000/s/abc'), null);
  assert.equal(validateSunoShareUrl('not a url'), null);
});

test('extractSunoTrackFromHtml parses escaped RSC media_urls, title, duration, and cover image', () => {
  const mockHtml = `<script>self.__next_f.push([1,"4c:[\\"status\\":\\"complete\\",\\"title\\":\\"差一横\\",\\"id\\":\\"f5a21a27-0dfb-4d78-95b5-a2ae5c366027\\",\\"audio_url\\":\\"https://studio-api.prod.suno.com/api/forbidden\\",\\"media_urls\\":[{\\"url\\":\\"https://d2lwuy8qc234o3.cloudfront.net/1/clip/f5a21a27-0dfb-4d78-95b5-a2ae5c366027.m4a\\",\\"content_type\\":\\"m4a-opus\\",\\"delivery\\":\\"progressive\\",\\"encoding\\":\\"1.0.0\\"}],\\"image_large_url\\":\\"https://cdn2.suno.ai/image_large_f5a21a27-0dfb-4d78-95b5-a2ae5c366027.jpeg\\",\\"duration\\":234.4]"])</script>`;

  const extracted = extractSunoTrackFromHtml(
    mockHtml,
    'https://suno.com/song/f5a21a27-0dfb-4d78-95b5-a2ae5c366027',
  );

  assert.equal(extracted.clipId, 'f5a21a27-0dfb-4d78-95b5-a2ae5c366027');
  assert.equal(extracted.title, '差一横');
  assert.equal(extracted.duration, 234.4);
  assert.equal(
    extracted.audioUrl,
    'https://d2lwuy8qc234o3.cloudfront.net/1/clip/f5a21a27-0dfb-4d78-95b5-a2ae5c366027.m4a',
  );
  assert.equal(extracted.audioEncoding, '1.0.0');
  assert.equal(
    extracted.imageUrl,
    'https://cdn2.suno.ai/image_large_f5a21a27-0dfb-4d78-95b5-a2ae5c366027.jpeg',
  );
  assert.equal(isAllowedSunoMediaUrl(extracted.audioUrl!), true);
});
