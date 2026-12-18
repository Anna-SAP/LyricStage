import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLyrics, reconstructLyrics } from './lyrics';
import { applyAlignmentResponse, getActiveLyricState, updateLineTiming } from './alignment';

test('applyAlignmentResponse preserves exact lyric text even when AI indices are partial or missing', () => {
  const original = '月光洒在窗台\nWe dance through the night\n微风轻声唱';
  const parsed = parseLyrics(original);

  const aligned = applyAlignmentResponse(
    parsed,
    [
      {
        lineIndex: 0,
        start: 1.5,
        end: 4.5,
        energyLevel: 0.4,
        tokens: [
          { tokenIndex: 0, start: 1.5, end: 2.0 },
          // deliberately omit tokenIndex 1..4 to test interpolation
          { tokenIndex: 5, start: 4.0, end: 4.5 },
        ],
      },
      // deliberately omit lineIndex 1 to test line interpolation
      {
        lineIndex: 2,
        start: 10.0,
        end: 13.0,
        energyLevel: 0.8,
      },
    ],
    20,
  );

  // Text reconstruction MUST be identical to original input
  assert.equal(reconstructLyrics(aligned), original);

  // Monotonicity check across all lines and tokens
  let prevEnd = 0;
  for (const line of aligned) {
    assert.ok(line.start >= prevEnd - 0.001, `line ${line.lineIndex} start monotonic`);
    assert.ok(line.end >= line.start, `line ${line.lineIndex} end >= start`);
    let tokPrev = line.start;
    for (const tok of line.tokens) {
      assert.ok(tok.start >= tokPrev - 0.001, `token ${tok.raw} start monotonic`);
      assert.ok(tok.end >= tok.start, `token ${tok.raw} end >= start`);
      tokPrev = tok.end;
    }
    prevEnd = line.end;
  }

  // Line 1 should be interpolated cleanly between 4.5 and 10.0
  assert.ok(aligned[1].start >= 4.5 && aligned[1].end <= 10.0);
});

test('getActiveLyricState never surfaces [bracket] directive lines as active, prev, or next lines', () => {
  const original =
    '[Intro - wordless hum]\n' +
    '一年 三百六十五天 还多一点点\n' +
    '\n' +
    '[Break - one bar of near silence]\n' +
    '他们忘一遍 我就写一遍\n' +
    '[End - three clock ticks]';

  const parsed = parseLyrics(original);
  const aligned = applyAlignmentResponse(
    parsed,
    [
      { lineIndex: 1, start: 2.0, end: 5.0 },
      { lineIndex: 4, start: 10.0, end: 13.0 },
    ],
    16,
  );

  for (let t = 0; t <= 16; t += 0.25) {
    const state = getActiveLyricState(aligned, t);
    for (const idx of [state.activeLineIndex, state.prevLineIndex, state.nextLineIndex]) {
      if (idx !== null) {
        const line = aligned.find((l) => l.lineIndex === idx)!;
        assert.equal(line.isDirective, false, `directive line ${idx} leaked at t=${t}`);
        assert.equal(line.isBlank, false, `blank line ${idx} leaked at t=${t}`);
      }
    }
  }
});

test('getActiveLyricState computes accurate word-level progress', () => {
  const parsed = parseLyrics('星光闪烁');
  const aligned = applyAlignmentResponse(
    parsed,
    [
      {
        lineIndex: 0,
        start: 2.0,
        end: 6.0,
        tokens: [
          { tokenIndex: 0, start: 2.0, end: 3.0 },
          { tokenIndex: 1, start: 3.0, end: 4.0 },
          { tokenIndex: 2, start: 4.0, end: 5.0 },
          { tokenIndex: 3, start: 5.0, end: 6.0 },
        ],
      },
    ],
    10,
  );

  const before = getActiveLyricState(aligned, 0.5);
  assert.equal(before.activeLineIndex, null);
  assert.equal(before.isInstrumentalGap, true);

  const midToken = getActiveLyricState(aligned, 3.5);
  assert.equal(midToken.activeLineIndex, 0);
  assert.equal(midToken.activeTokenIndex, 1);
  assert.ok(Math.abs(midToken.tokenProgress - 0.5) < 0.01);
});

test('updateLineTiming scales tokens proportionally without altering text', () => {
  const original = 'Hello world';
  const parsed = parseLyrics(original);
  const aligned = applyAlignmentResponse(
    parsed,
    [{ lineIndex: 0, start: 2.0, end: 4.0 }],
    10,
  );

  const shifted = updateLineTiming(aligned, 0, 4.0, 8.0, 10);
  assert.equal(shifted[0].start, 4.0);
  assert.equal(shifted[0].end, 8.0);
  assert.equal(shifted[0].tokens[0].start, 4.0);
  assert.equal(shifted[0].tokens[shifted[0].tokens.length - 1].end, 8.0);
  assert.equal(reconstructLyrics(shifted), original);
});

test('applyAlignmentResponse and updateLineTiming preserve bilingual originalText and translation', () => {
  const raw = '[Verse 1]\nYou left the porch light on again / 你又忘了关掉门廊的灯';
  const parsed = parseLyrics(raw);
  const aligned = applyAlignmentResponse(
    parsed,
    [{ lineIndex: 1, start: 2.0, end: 5.5 }],
    12,
  );

  assert.equal(aligned[0].isDirective, true);
  assert.equal(aligned[1].originalText, 'You left the porch light on again');
  assert.equal(aligned[1].translation, '你又忘了关掉门廊的灯');
  assert.equal(aligned[1].tokens.map((t) => t.raw).join(''), 'You left the porch light on again');

  const nudged = updateLineTiming(aligned, 1, 2.5, 6.0, 12);
  assert.equal(nudged[1].start, 2.5);
  assert.equal(nudged[1].end, 6.0);
  assert.equal(nudged[1].translation, '你又忘了关掉门廊的灯');
});
