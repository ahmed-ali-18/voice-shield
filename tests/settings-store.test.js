import test from "node:test";
import assert from "node:assert/strict";

const storageListeners = [];
let persistedBlob = null;

globalThis.chrome = {
  storage: {
    local: {
      get: async () => (persistedBlob === null ? {} : persistedBlob),
      set: async () => {},
    },
    onChanged: {
      addListener: (listener) => storageListeners.push(listener),
    },
  },
};

const {
  STORAGE_KEY,
  sanitizeThresholds,
  getThresholds,
  setThreshold,
  resetThresholds,
  loadPersistedThresholds,
  initSettingsSync,
  __resetSettingsSyncForTests,
} = await import("../src/utils/settings-store.js");

test("sanitizeThresholds repairs bad types, ranges and unknown keys", () => {
  const result = sanitizeThresholds({
    HOLD_TIME_MS: -5,
    LIP_MOVEMENT_THRESHOLD: "0.5",
    SYNC_WINDOW_SAMPLES: 0,
    NATURAL_SPEECH_WINDOW_FRAMES: 1.6,
    NOT_A_REAL_KEY: 42,
  });

  assert.equal(result.HOLD_TIME_MS, 0);
  assert.notEqual(result.LIP_MOVEMENT_THRESHOLD, "0.5");
  assert.equal(result.SYNC_WINDOW_SAMPLES, 2);
  assert.equal(result.NATURAL_SPEECH_WINDOW_FRAMES, 2);
  assert.equal("NOT_A_REAL_KEY" in result, false);
});

test("sanitizeThresholds rejects null, NaN and non-object input", () => {
  const result = sanitizeThresholds({
    VAD_ACTIVITY_THRESHOLD: NaN,
    SYNC_THRESHOLD: null,
  });
  assert.equal(typeof result.VAD_ACTIVITY_THRESHOLD, "number");
  assert.equal(Number.isFinite(result.VAD_ACTIVITY_THRESHOLD), true);
  assert.equal(Number.isFinite(result.SYNC_THRESHOLD), true);

  assert.equal(Number.isFinite(sanitizeThresholds(null).HOLD_TIME_MS), true);
});

test("persisted blobs are sanitized on load", async () => {
  persistedBlob = {
    [STORAGE_KEY]: {
      HOLD_TIME_MS: 1234,
      SYNC_WINDOW_SAMPLES: 0,
      LIP_MOVEMENT_THRESHOLD: "not-a-number",
    },
  };

  await loadPersistedThresholds();

  assert.equal(getThresholds().HOLD_TIME_MS, 1234);
  assert.equal(getThresholds().SYNC_WINDOW_SAMPLES, 2);
  assert.equal(typeof getThresholds().LIP_MOVEMENT_THRESHOLD, "number");
});

test("setThreshold clamps dangerous values", () => {
  setThreshold("HOLD_TIME_MS", -10);
  assert.equal(getThresholds().HOLD_TIME_MS, 0);

  setThreshold("SYNC_WINDOW_SAMPLES", 0);
  assert.equal(getThresholds().SYNC_WINDOW_SAMPLES, 2);

  setThreshold("HEAD_YAW_MAX_DEGREES", 500);
  assert.equal(getThresholds().HEAD_YAW_MAX_DEGREES, 90);
});

test("a storage change from another context is applied without echo", async () => {
  resetThresholds();
  __resetSettingsSyncForTests();
  initSettingsSync();
  assert.equal(storageListeners.length, 1);

  storageListeners[0](
    { [STORAGE_KEY]: { newValue: { HOLD_TIME_MS: 750, SYNC_WINDOW_SAMPLES: 0 } } },
    "local"
  );
  await new Promise((resolve) => setTimeout(resolve, 120));

  assert.equal(getThresholds().HOLD_TIME_MS, 750);
  assert.equal(getThresholds().SYNC_WINDOW_SAMPLES, 2);

  // Malformed payload must not corrupt the store.
  storageListeners[0](
    { [STORAGE_KEY]: { newValue: { HOLD_TIME_MS: "bad" } } },
    "local"
  );
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(typeof getThresholds().HOLD_TIME_MS, "number");
});

test("resetThresholds restores defaults", () => {
  resetThresholds();
  assert.equal(getThresholds().HOLD_TIME_MS, 500);
  assert.equal(getThresholds().SYNC_WINDOW_SAMPLES, 30);
});
