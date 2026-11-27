import test from "node:test";
import assert from "node:assert/strict";
import { computeWatchdogAction } from "../src/integrations/google-meet/watchdog-policy.js";

const base = {
  running: true,
  hidden: false,
  controlActive: true,
  isLeader: true,
  manualOverrideMicStatus: null,
  lastDecisionMicStatus: "ACTIVE",
};

test("hidden tab forces mute, even with a manual override", () => {
  assert.equal(
    computeWatchdogAction({ ...base, hidden: true }).action,
    "force-mute"
  );
  assert.equal(
    computeWatchdogAction({
      ...base,
      hidden: true,
      manualOverrideMicStatus: "ACTIVE",
    }).action,
    "force-mute"
  );
});

test("visible with an armed override does nothing", () => {
  assert.equal(
    computeWatchdogAction({ ...base, manualOverrideMicStatus: "MUTED" }).action,
    "none"
  );
});

test("visible with no decision yet does nothing", () => {
  assert.equal(
    computeWatchdogAction({ ...base, lastDecisionMicStatus: null }).action,
    "none"
  );
});

test("visible re-enforces the last decision", () => {
  assert.equal(computeWatchdogAction(base).action, "re-enforce");
});

test("a non-owner or non-controlling engine never acts", () => {
  assert.equal(computeWatchdogAction({ ...base, isLeader: false }).action, "none");
  assert.equal(computeWatchdogAction({ ...base, controlActive: false }).action, "none");
  assert.equal(computeWatchdogAction({ ...base, running: false }).action, "none");
});
