/**
 * watchdog-policy.js — pure rules for the hidden-tab watchdog (VS-08).
 *
 * A hidden/minimized tab stops requestAnimationFrame, so the core engine stops
 * producing metrics. The decision engine's own staleness heartbeat is thinned
 * by browser timer throttling, so the controller enforces the safe state
 * directly: mute while hidden, re-enforce the last decision when visible.
 *
 * The watchdog only acts when VoiceShield actually controls the call
 * (`controlActive`). It never force-mutes a call the pipeline never took over,
 * and it never clears an armed manual override (fail-closed wins while hidden;
 * the override stays armed for the visible policy).
 */
export function computeWatchdogAction({
  running,
  hidden,
  controlActive,
  isLeader,
  manualOverrideMicStatus,
  lastDecisionMicStatus,
}) {
  if (!running) return { action: "none", reason: "not-running" };
  if (!isLeader) return { action: "none", reason: "not-leader" };
  if (!controlActive) return { action: "none", reason: "not-controlling" };
  if (hidden) return { action: "force-mute", reason: "hidden" };

  if (manualOverrideMicStatus !== null) {
    return { action: "none", reason: "manual-override" };
  }
  if (!lastDecisionMicStatus) {
    return { action: "none", reason: "no-decision-yet" };
  }
  return { action: "re-enforce", reason: "visible" };
}
