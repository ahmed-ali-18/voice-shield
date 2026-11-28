/**
 * utils/calibration-store.js — persists whether calibration is automatic or
 * manual, plus the last measured profile for the dashboard. The gate itself
 * never reads this: it only reads the thresholds from settings-store. This is
 * UI state and history.
 */

const STORAGE_KEY = "voiceshield_calibration_v1";

export const CALIBRATION_MODES = Object.freeze({
  AUTO: "auto",
  MANUAL: "manual",
});

const DEFAULT_PROFILE = Object.freeze({
  mode: CALIBRATION_MODES.AUTO,
  calibratedAt: 0,
  lipThreshold: null,
  vadThreshold: null,
  ambient: null,
  lipRest: null,
  lipSamples: 0,
  vadSamples: 0,
});

const AMBIENT_LABELS = new Set(["quiet", "moderate", "noisy"]);
const LIP_LABELS = new Set(["low", "medium", "high"]);

let profile = { ...DEFAULT_PROFILE };

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

export function sanitizeCalibrationProfile(raw) {
  const result = { ...DEFAULT_PROFILE };
  if (!raw || typeof raw !== "object") return result;

  result.mode =
    raw.mode === CALIBRATION_MODES.MANUAL ? CALIBRATION_MODES.MANUAL : CALIBRATION_MODES.AUTO;

  if (isFiniteNumber(raw.calibratedAt) && raw.calibratedAt > 0) {
    result.calibratedAt = raw.calibratedAt;
  }
  if (isFiniteNumber(raw.lipThreshold)) result.lipThreshold = clamp01(raw.lipThreshold);
  if (isFiniteNumber(raw.vadThreshold)) result.vadThreshold = clamp01(raw.vadThreshold);
  if (AMBIENT_LABELS.has(raw.ambient)) result.ambient = raw.ambient;
  if (LIP_LABELS.has(raw.lipRest)) result.lipRest = raw.lipRest;
  if (isFiniteNumber(raw.lipSamples) && raw.lipSamples > 0) {
    result.lipSamples = Math.round(raw.lipSamples);
  }
  if (isFiniteNumber(raw.vadSamples) && raw.vadSamples > 0) {
    result.vadSamples = Math.round(raw.vadSamples);
  }
  return result;
}

export function getCalibrationProfile() {
  return profile;
}

export function saveCalibrationProfile(patch) {
  profile = sanitizeCalibrationProfile({ ...profile, ...patch });
  try {
    const result = globalThis.chrome?.storage?.local?.set({ [STORAGE_KEY]: profile });
    if (result && typeof result.catch === "function") {
      result.catch(() => {});
    }
  } catch {
    // Storage is optional in tests and when the page is opened outside the extension.
  }
  return profile;
}

export async function loadCalibrationProfile() {
  try {
    const result = await globalThis.chrome?.storage?.local?.get(STORAGE_KEY);
    const saved = result?.[STORAGE_KEY];
    if (saved) profile = sanitizeCalibrationProfile(saved);
  } catch {
    // Keep defaults.
  }
  return profile;
}

/** Test helper. */
export function __resetCalibrationProfileForTests() {
  profile = { ...DEFAULT_PROFILE };
}
