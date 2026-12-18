import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LYRIC_POSITION_OPTIONS,
  computeLyricFontMetrics,
  computeLyricStageLayout,
  getLyricPositionLabel,
  normalizeLyricPosition,
} from './lyricPosition';

test('LYRIC_POSITION_OPTIONS exposes all 7 required positions with center as default', () => {
  assert.equal(LYRIC_POSITION_OPTIONS.length, 7);
  assert.equal(normalizeLyricPosition(undefined), 'center');
  assert.equal(normalizeLyricPosition('unknown'), 'center');
  assert.equal(getLyricPositionLabel('center'), '屏幕中央');
  assert.equal(getLyricPositionLabel('bottom_left'), '屏幕左下');
  assert.equal(getLyricPositionLabel('bottom_right'), '屏幕右下');
  assert.equal(getLyricPositionLabel('bottom_center'), '屏幕下方居中');
  assert.equal(getLyricPositionLabel('top_left'), '屏幕左上');
  assert.equal(getLyricPositionLabel('top_right'), '屏幕右上');
  assert.equal(getLyricPositionLabel('top_center'), '屏幕上方居中');
});

test('center position preserves exact baseline layout coordinates', () => {
  const layout = computeLyricStageLayout({
    width: 1280,
    height: 720,
    position: 'center',
    letterbox: false,
    fontScale: 1.04,
    hasPrevLine: true,
    hasNextLine: true,
    prevHeight: 40,
    activeHeight: 74,
    nextHeight: 40,
    entryEase: 1,
  });

  assert.equal(layout.align, 'center');
  assert.equal(layout.anchorCenterX, 640);
  assert.equal(Math.round(layout.activeCenterY), Math.round(720 * 0.49));
  assert.equal(Math.round(layout.nextCenterY), Math.round(720 * 0.69));
});

test('top and bottom lyric positions clear top watermark and bottom waveform on 16:9 and 9:16', () => {
  const sizes: Array<[number, number]> = [
    [1280, 720],
    [720, 1280],
  ];

  for (const [width, height] of sizes) {
    for (const letterbox of [false, true]) {
      for (const opt of LYRIC_POSITION_OPTIONS) {
        if (opt.id === 'center') continue;
        const metrics = computeLyricFontMetrics({
          width,
          height,
          position: opt.id,
          fontScale: 1.04,
        });
        const prevH = metrics.secondaryFontSize * 1.38;
        const activeH = metrics.activeFontSize * 1.38;
        const nextH = metrics.secondaryFontSize * 1.38;

        for (const entryEase of [0, 0.5, 1]) {
          const layout = computeLyricStageLayout({
            width,
            height,
            position: opt.id,
            letterbox,
            fontScale: 1.04,
            hasPrevLine: true,
            hasNextLine: true,
            prevHeight: prevH,
            activeHeight: activeH,
            nextHeight: nextH,
            entryEase,
          });

          const topEdge = layout.prevCenterY - prevH / 2;
          const bottomEdge = layout.nextCenterY + nextH / 2;

          assert.ok(
            topEdge >= layout.safeTop - 0.5,
            `${opt.id} (${width}x${height}, letterbox=${letterbox}) topEdge ${topEdge} < safeTop ${layout.safeTop}`,
          );
          assert.ok(
            bottomEdge <= layout.safeBottom + 0.5,
            `${opt.id} (${width}x${height}, letterbox=${letterbox}) bottomEdge ${bottomEdge} > safeBottom ${layout.safeBottom}`,
          );

          assert.equal(layout.align, opt.align);
          if (opt.align === 'left') {
            assert.equal(Math.round(layout.anchorCenterX - layout.maxTextWidth / 2), Math.round(metrics.sidePad));
          } else if (opt.align === 'right') {
            assert.equal(Math.round(layout.anchorCenterX + layout.maxTextWidth / 2), Math.round(width - metrics.sidePad));
          }
        }
      }
    }
  }
});
