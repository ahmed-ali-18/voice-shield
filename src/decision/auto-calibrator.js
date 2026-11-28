import { eventBus } from "../utils/event-bus.js";
import { EVENTS } from "../utils/constants.js";

/**
 * decision/auto-calibrator.js — measures a quiet baseline and derives the two
 * environment-sensitive gate thresholds.
 *
 * Only LIP_MOVEMENT_THRESHOLD and VAD_ACTIVITY_THRESHOLD depend on the room,
 * camera and person. Hold time and the safety thresholds stay at their
 * defaults: they are policy, not environment. Calibration fails closed — if
 * the sample is too short, the face was moving, or the room is too loud, the
 * previous thresholds are kept untouched.
 */

export const CALIBRATION_DURATION_MS = 3000;
const MIN_FACE_EVENTS = 20;
const MIN_AUDIO_SAMPLES = 20;
const MIN_FACE_DETECTION_RATIO = 0.7;
const MAX_LIP_REST = 0.55;
const MAX_AMBIENT = 0.68;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** Nearest-rank percentile. Returns 0 for an empty list. */
export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(p * sorted.length) - 1)
  );
  return sorted[index];
}

/**
 * Skips the first quarter of the sample so the VAD noise floor and the lip
 * jitter floor have time to settle before the baseline is measured.
 */
function steady(values) {
  if (values.length === 0) return [];
  const start = Math.floor(values.length * 0.25);
  return values.slice(start);
}

function ambientLabel(score) {
  if (score < 0.22) return "quiet";
  if (score < 0.45) return "moderate";
  return "noisy";
}

function lipRestLabel(score) {
  if (score < 0.18) return "low";
  if (score < 0.35) return "medium";
  return "high";
}

/**
 * Pure boundary. `lipScores` contains one entry per frame that had a face;
 * `faceFrames` counts every vision frame during the window, so a face that
 * left the frame is visible in the ratio rather than silently dropped.
 */
/**
 * The automatic profile never loosens the gate below the factory defaults:
 * it only raises the lip and voice thresholds when the measured baseline is
 * jittery or the room is loud. That keeps auto-calibration fail-closed.
 */
export function computeAutoProfile({
  lipScores = [],
  vadScores = [],
  faceFrames = 0,
  detectedFrames = 0,
} = {}) {
  if (faceFrames < MIN_FACE_EVENTS || detectedFrames / (faceFrames || 1) < MIN_FACE_DETECTION_RATIO) {
    return { ok: false, reason: "Keep your face in frame during calibration." };
  }
  if (vadScores.length < MIN_AUDIO_SAMPLES) {
    return { ok: false, reason: "The microphone did not produce enough samples." };
  }

  const lipRest = percentile(steady(lipScores), 0.9);
  const ambient = percentile(steady(vadScores), 0.9);

  if (lipRest > MAX_LIP_REST) {
    return { ok: false, reason: "Your face was moving. Stay still for the whole sample." };
  }
  if (ambient > MAX_AMBIENT) {
    return { ok: false, reason: "The room is too noisy. Try again somewhere quieter." };
  }

  // Quiet baselines (under 0.10 lip rest, 0.15 voice score) keep the factory
  // defaults. Only excess jitter or room noise raises the bar.
  const lipThreshold = round2(
    clamp(0.3 + Math.max(0, lipRest - 0.1) * 0.5, 0.3, 0.45)
  );
  const vadThreshold = round2(
    clamp(0.5 + Math.max(0, ambient - 0.15) * 0.4, 0.5, 0.65)
  );

  return {
    ok: true,
    lipThreshold,
    vadThreshold,
    lipRest: round2(lipRest),
    ambient: round2(ambient),
    lipRestLabel: lipRestLabel(lipRest),
    ambientLabel: ambientLabel(ambient),
    lipSamples: lipScores.length,
    vadSamples: vadScores.length,
  };
}

/**
 * Collects live metrics for `durationMs`, then returns the computed profile.
 * A camera or microphone stop ends the sample early and reports a failure.
 */
export function startAutoCalibration({ durationMs = CALIBRATION_DURATION_MS } = {}) {
  return new Promise((resolve) => {
    let faceFrames = 0;
    let detectedFrames = 0;
    const lipScores = [];
    const vadScores = [];
    let settled = false;
    let timer = null;
    let offFace = () => {};
    let offAudio = () => {};
    let offCamera = () => {};
    let offMic = () => {};

    const finish = (forcedReason = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      offFace();
      offAudio();
      offCamera();
      offMic();
      resolve(
        forcedReason
          ? { ok: false, reason: forcedReason }
          : computeAutoProfile({ lipScores, vadScores, faceFrames, detectedFrames })
      );
    };

    const onFace = (metrics) => {
      faceFrames += 1;
      if (!metrics?.faceDetected) return;
      detectedFrames += 1;
      const score = Number(metrics.lipMovementScore);
      lipScores.push(Number.isFinite(score) ? clamp(score, 0, 1) : 0);
    };

    const onAudio = (metrics) => {
      const score = Number(metrics?.vadScore);
      if (Number.isFinite(score)) vadScores.push(clamp(score, 0, 1));
    };

    offFace = eventBus.on(EVENTS.FACE_METRICS_UPDATED, onFace);
    offAudio = eventBus.on(EVENTS.AUDIO_METRICS_UPDATED, onAudio);
    offCamera = eventBus.on(EVENTS.CAMERA_STOPPED, () =>
      finish("The camera stopped during calibration.")
    );
    offMic = eventBus.on(EVENTS.MIC_STOPPED, () =>
      finish("The microphone stopped during calibration.")
    );

    timer = setTimeout(() => finish(), durationMs);
  });
}
