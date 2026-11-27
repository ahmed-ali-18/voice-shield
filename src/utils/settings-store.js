import { eventBus } from "./event-bus.js";
import { createLogger } from "./logger.js";
import { EVENTS, DEFAULT_THRESHOLDS } from "./constants.js";

const log = createLogger("settings-store");

/**
 * utils/settings-store.js — the single mutable source of truth for the tunable
 * thresholds.
 *
 * Persisted blobs are untrusted input: an older build, a manual edit, or a
 * future UI can put a string, null, NaN, or an out-of-range number into
 * chrome.storage.local. A single bad value can otherwise disable the A/V-sync
 * guard (SYNC_WINDOW_SAMPLES: 0) or turn every comparison into NaN (a
 * permanently MUTED gate). `sanitizeThresholds` is the boundary.
 *
 * `initSettingsSync` lets a running Meet engine react to a dashboard slider
 * within ~1 s instead of waiting for the next join.
 */

export const STORAGE_KEY = "voiceshield_thresholds_v1";

export const THRESHOLD_SCHEMA = Object.freeze({
  MOUTH_OPEN_THRESHOLD: { type: "number", min: 0, max: 1 },
  LIP_MOVEMENT_THRESHOLD: { type: "number", min: 0, max: 1 },
  VAD_ACTIVITY_THRESHOLD: { type: "number", min: 0, max: 1 },
  NATURAL_SPEECH_MIN_ACTIVE_FRACTION: { type: "number", min: 0, max: 1 },
  NATURAL_SPEECH_MIN_VARIABILITY: { type: "number", min: 0, max: 1 },
  SYNC_THRESHOLD: { type: "number", min: 0, max: 1 },
  HEAD_YAW_MAX_DEGREES: { type: "number", min: 0, max: 90 },
  HEAD_PITCH_MAX_DEGREES: { type: "number", min: 0, max: 90 },
  HOLD_TIME_MS: { type: "number", min: 0, max: 60000 },
  NATURAL_SPEECH_WINDOW_FRAMES: { type: "integer", min: 1, max: 240 },
  SYNC_WINDOW_SAMPLES: { type: "integer", min: 2, max: 240 },
});

let thresholds = { ...DEFAULT_THRESHOLDS };
let settingsSyncBound = false;
let applyHandle = null;

export function getThresholds() {
  return thresholds;
}

function sanitizeValue(key, rawValue, fallback) {
  const rule = THRESHOLD_SCHEMA[key];
  if (!rule) return fallback;
  if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) return fallback;

  let value = rawValue;
  if (rule.type === "integer") value = Math.round(value);
  return Math.min(rule.max, Math.max(rule.min, value));
}

/**
 * Pure boundary: start from defaults, keep only known keys, reject wrong
 * types/non-finite values, then clamp (and round integer fields).
 */
export function sanitizeThresholds(raw) {
  const result = { ...DEFAULT_THRESHOLDS };
  if (!raw || typeof raw !== "object") return result;

  const repaired = [];
  for (const key of Object.keys(THRESHOLD_SCHEMA)) {
    if (!(key in raw)) continue;
    const next = sanitizeValue(key, raw[key], result[key]);
    if (next !== raw[key]) repaired.push(key);
    result[key] = next;
  }

  if (repaired.length > 0) {
    log.warn("Sanitized invalid persisted thresholds:", repaired.join(", "));
  }
  return result;
}

function thresholdsEqual(a, b) {
  return Object.keys(THRESHOLD_SCHEMA).every((key) => a[key] === b[key]);
}

function persist() {
  try {
    const result = globalThis.chrome?.storage?.local?.set({ [STORAGE_KEY]: thresholds });
    if (result && typeof result.catch === "function") {
      result.catch((error) => log.warn("Could not persist settings", error));
    }
  } catch (error) {
    log.warn("Could not persist settings", error);
  }
}

export function setThreshold(key, value) {
  if (!(key in THRESHOLD_SCHEMA)) {
    log.warn(`Unknown threshold key "${key}" — ignoring.`);
    return;
  }

  const next = sanitizeValue(key, value, thresholds[key]);
  if (next === thresholds[key]) {
    persist();
    return;
  }

  thresholds = { ...thresholds, [key]: next };
  eventBus.emit(EVENTS.SETTINGS_UPDATED, thresholds);
  persist();
}

export function resetThresholds() {
  thresholds = { ...DEFAULT_THRESHOLDS };
  eventBus.emit(EVENTS.SETTINGS_UPDATED, thresholds);
  persist();
}

/** Call once during dashboard boot, before wiring anything that reads thresholds. */
export async function loadPersistedThresholds() {
  try {
    const result = await globalThis.chrome?.storage?.local?.get(STORAGE_KEY);
    const saved = result?.[STORAGE_KEY];
    if (saved) {
      thresholds = sanitizeThresholds(saved);
      eventBus.emit(EVENTS.SETTINGS_UPDATED, thresholds);
      log.info("Loaded saved sensitivity settings.");
    }
  } catch (error) {
    log.warn("Could not load saved settings — using defaults.", error);
  }
}

/**
 * Applies changes written by another context (dashboard ↔ Meet tab). The
 * echo guard prevents the writer's own onChanged event from re-emitting.
 */
export function initSettingsSync() {
  if (settingsSyncBound) return;
  if (!globalThis.chrome?.storage?.onChanged?.addListener) return;

  settingsSyncBound = true;
  globalThis.chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[STORAGE_KEY]) return;

    const next = sanitizeThresholds(changes[STORAGE_KEY].newValue);
    if (thresholdsEqual(next, thresholds)) return;

    if (applyHandle !== null) clearTimeout(applyHandle);
    applyHandle = setTimeout(() => {
      applyHandle = null;
      if (thresholdsEqual(next, thresholds)) return;
      thresholds = next;
      eventBus.emit(EVENTS.SETTINGS_UPDATED, thresholds);
      log.info("Applied settings change from another context.");
    }, 50);
  });
}

/** Test/teardown helper — not used by the extension runtime. */
export function __resetSettingsSyncForTests() {
  settingsSyncBound = false;
  if (applyHandle !== null) {
    clearTimeout(applyHandle);
    applyHandle = null;
  }
}
