import test from "node:test";
import assert from "node:assert/strict";
import {
  computeAutoProfile,
  percentile,
} from "../src/decision/auto-calibrator.js";

function series(length, value) {
  return Array.from({ length }, () => value);
}

test("quiet room produces conservative, clamped thresholds", () => {
  const result = computeAutoProfile({
    lipScores: series(40, 0.08),
    vadScores: series(40, 0.1),
    faceFrames: 40,
    detectedFrames: 40,
  });

  assert.equal(result.ok, true);
  assert.equal(result.lipThreshold, 0.3);
  assert.equal(result.vadThreshold, 0.5);
  assert.equal(result.ambientLabel, "quiet");
  assert.equal(result.lipRestLabel, "low");
  assert.equal(result.lipSamples, 40);
  assert.equal(result.vadSamples, 40);
});

test("a jittery face and louder room raise the thresholds", () => {
  const result = computeAutoProfile({
    lipScores: series(40, 0.3),
    vadScores: series(40, 0.3),
    faceFrames: 40,
    detectedFrames: 40,
  });

  assert.equal(result.ok, true);
  assert.equal(result.lipThreshold, 0.4);
  assert.equal(result.vadThreshold, 0.56);
  assert.equal(result.ambientLabel, "moderate");
  assert.equal(result.lipRestLabel, "medium");
});

test("a noisy room fails closed and names the problem", () => {
  const result = computeAutoProfile({
    lipScores: series(40, 0.08),
    vadScores: series(40, 0.8),
    faceFrames: 40,
    detectedFrames: 40,
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /noisy/i);
});

test("a moving face fails closed", () => {
  const result = computeAutoProfile({
    lipScores: series(40, 0.7),
    vadScores: series(40, 0.1),
    faceFrames: 40,
    detectedFrames: 40,
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /face was moving/i);
});

test("too little face coverage fails", () => {
  const result = computeAutoProfile({
    lipScores: series(10, 0.08),
    vadScores: series(40, 0.1),
    faceFrames: 40,
    detectedFrames: 10,
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /face in frame/i);
});

test("missing audio fails", () => {
  const result = computeAutoProfile({
    lipScores: series(40, 0.08),
    vadScores: [],
    faceFrames: 40,
    detectedFrames: 40,
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /microphone/i);
});

test("thresholds never exceed the safe maximum", () => {
  const result = computeAutoProfile({
    lipScores: series(40, 0.5),
    vadScores: series(40, 0.6),
    faceFrames: 40,
    detectedFrames: 40,
  });

  assert.equal(result.ok, true);
  assert.equal(result.lipThreshold, 0.45);
  assert.equal(result.vadThreshold, 0.65);
  assert.equal(result.ambientLabel, "noisy");
  assert.equal(result.lipRestLabel, "high");
});

test("percentile handles empty and unsorted input", () => {
  assert.equal(percentile([], 0.9), 0);
  assert.equal(percentile([5, 1, 3, 2, 4], 0.9), 5);
});
