/**
 * meet-sync-policy.js — pure decision table for the Meet mute-button sync.
 *
 * The controller owns the DOM and the click latency; this function owns only
 * the question "what should happen on this tick?". Keeping it pure makes the
 * self-fight / double-click cases unit-testable without a browser.
 *
 * Actions:
 *   noop          — nothing to do (already in sync, unreadable, or in flight)
 *   arm-override  — the actual state diverged from what we last set: the user
 *                   (or the host) took control; stop fighting until the
 *                   engine's desired state changes
 *   clear-override— the desired state changed, so auto-sync may resume
 *   sync          — issue exactly one click (plus read-back in the adapter)
 */
export function computeSyncAction({
  actualMuted,
  lastAppliedMuted,
  desiredMicStatus,
  overrideMicStatus,
  clickInFlight,
}) {
  if (actualMuted === null || actualMuted === undefined) return "noop";

  if (overrideMicStatus !== null && overrideMicStatus !== undefined) {
    if (desiredMicStatus === overrideMicStatus) return "noop";
    return "clear-override";
  }

  // A click of ours may not have landed/reflected yet. Never issue a second
  // click inside the verify window: two toggles cancel each other out.
  if (clickInFlight) return "noop";

  if (lastAppliedMuted !== null && lastAppliedMuted !== undefined && actualMuted !== lastAppliedMuted) {
    return "arm-override";
  }

  const desiredMuted = desiredMicStatus === "MUTED";
  if (actualMuted === desiredMuted) return "noop";

  return "sync";
}
