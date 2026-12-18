import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAROUSEL_TRANSITION_TYPES,
  clampCarouselInterval,
  getCarouselSlideState,
  getCarouselTransitionDuration,
  normalizeBackgroundImages,
  pickCarouselTransition,
} from './backgroundCarousel';

test('normalizeBackgroundImages preserves legacy single-image CustomBackground', () => {
  const normalized = normalizeBackgroundImages({
    type: 'image',
    imageDataUrl: 'data:image/png;base64,AAA',
    fileName: 'cover.png',
    scrimOpacity: 0.48,
    blurPx: 0,
  });
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].dataUrl, 'data:image/png;base64,AAA');
  assert.equal(normalized[0].fileName, 'cover.png');
});

test('normalizeBackgroundImages prefers images array when provided', () => {
  const normalized = normalizeBackgroundImages({
    type: 'image',
    imageDataUrl: 'data:image/png;base64,AAA',
    images: [
      { id: '1', dataUrl: 'data:image/png;base64,AAA', fileName: '1.png' },
      { id: '2', dataUrl: 'data:image/png;base64,BBB', fileName: '2.png' },
    ],
    intervalSec: 2,
    scrimOpacity: 0.5,
    blurPx: 4,
  });
  assert.equal(normalized.length, 2);
  assert.equal(normalized[1].fileName, '2.png');
});

test('clampCarouselInterval constrains values strictly to 1..5 seconds', () => {
  assert.equal(clampCarouselInterval(undefined), 3);
  assert.equal(clampCarouselInterval(0.2), 1);
  assert.equal(clampCarouselInterval(1), 1);
  assert.equal(clampCarouselInterval(2.5), 2.5);
  assert.equal(clampCarouselInterval(5), 5);
  assert.equal(clampCarouselInterval(12), 5);
});

test('single image never transitions and stays on index 0', () => {
  for (const t of [0, 0.9, 1.5, 4.9, 10]) {
    const state = getCarouselSlideState({
      imageCount: 1,
      currentTime: t,
      intervalSec: 1,
      transitionSeed: 42,
    });
    assert.equal(state.currentIndex, 0);
    assert.equal(state.nextIndex, 0);
    assert.equal(state.isTransitioning, false);
  }
});

test('multi-image carousel advances sequentially, wraps around, and transitions cleanly even at 1s interval', () => {
  const intervalSec = 1;
  const transDur = getCarouselTransitionDuration(intervalSec);
  assert.ok(transDur > 0 && transDur < intervalSec);

  // Start of slide 0: steady
  const s0 = getCarouselSlideState({
    imageCount: 3,
    currentTime: 0.1,
    intervalSec,
    transitionSeed: 99,
  });
  assert.equal(s0.currentIndex, 0);
  assert.equal(s0.isTransitioning, false);

  // End of slide 0: transitioning 0 -> 1
  const s0Trans = getCarouselSlideState({
    imageCount: 3,
    currentTime: 0.85,
    intervalSec,
    transitionSeed: 99,
  });
  assert.equal(s0Trans.currentIndex, 0);
  assert.equal(s0Trans.nextIndex, 1);
  assert.equal(s0Trans.isTransitioning, true);
  assert.ok(s0Trans.easedProgress > 0 && s0Trans.easedProgress < 1);

  // Wrap around from index 2 -> 0
  const s2Trans = getCarouselSlideState({
    imageCount: 3,
    currentTime: 2.85,
    intervalSec,
    transitionSeed: 99,
  });
  assert.equal(s2Trans.currentIndex, 2);
  assert.equal(s2Trans.nextIndex, 0);
  assert.equal(s2Trans.isTransitioning, true);

  // Cycle 3 lands back on index 0 steady
  const s3 = getCarouselSlideState({
    imageCount: 3,
    currentTime: 3.1,
    intervalSec,
    transitionSeed: 99,
  });
  assert.equal(s3.currentIndex, 0);
  assert.equal(s3.isTransitioning, false);
});

test('pickCarouselTransition is deterministic for a seed and never repeats consecutively', () => {
  const seen = new Set<string>();
  let prev = '';
  for (let cycle = 0; cycle < 20; cycle += 1) {
    const pickedA = pickCarouselTransition(123456, cycle);
    const pickedB = pickCarouselTransition(123456, cycle);
    assert.equal(pickedA, pickedB);
    assert.notEqual(pickedA, prev);
    prev = pickedA;
    seen.add(pickedA);
  }
  assert.equal(seen.size, CAROUSEL_TRANSITION_TYPES.length);
});
