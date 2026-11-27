import test from "node:test";
import assert from "node:assert/strict";
import { computeSyncAction } from "../src/integrations/google-meet/meet-sync-policy.js";

const base = {
  actualMuted: false,
  lastAppliedMuted: false,
  desiredMicStatus: "ACTIVE",
  overrideMicStatus: null,
  clickInFlight: false,
};

test("unreadable actual state is a no-op", () => {
  assert.equal(computeSyncAction({ ...base, actualMuted: null }), "noop");
});

test("an armed override is respected while the decision is unchanged", () => {
  assert.equal(
    computeSyncAction({
      ...base,
      actualMuted: false,
      desiredMicStatus: "MUTED",
      overrideMicStatus: "MUTED",
    }),
    "noop"
  );
});

test("a changed decision clears the override", () => {
  assert.equal(
    computeSyncAction({
      ...base,
      desiredMicStatus: "ACTIVE",
      overrideMicStatus: "MUTED",
    }),
    "clear-override"
  );
});

test("no second click while a click is in flight", () => {
  assert.equal(
    computeSyncAction({
      ...base,
      actualMuted: false,
      desiredMicStatus: "MUTED",
      clickInFlight: true,
    }),
    "noop"
  );
});

test("divergence from the last applied state arms an override", () => {
  assert.equal(
    computeSyncAction({
      ...base,
      actualMuted: false,
      lastAppliedMuted: true,
      desiredMicStatus: "MUTED",
    }),
    "arm-override"
  );
});

test("already-in-sync is a no-op", () => {
  assert.equal(
    computeSyncAction({
      ...base,
      actualMuted: false,
      desiredMicStatus: "ACTIVE",
    }),
    "noop"
  );
  assert.equal(
    computeSyncAction({
      ...base,
      actualMuted: true,
      lastAppliedMuted: true,
      desiredMicStatus: "MUTED",
    }),
    "noop"
  );
});

test("a real desired-state difference requests exactly one sync", () => {
  assert.equal(
    computeSyncAction({
      ...base,
      actualMuted: false,
      desiredMicStatus: "MUTED",
      lastAppliedMuted: null,
    }),
    "sync"
  );
});
