/**
 * utils/session-guard.js — a generation token for async session startup.
 *
 * `handleMeetingJoined` awaits camera, vision and microphone startup. A
 * MEETING_LEFT can arrive during any of those awaits (quick leave, navigation,
 * a slow permission prompt). Without a token, the pending startup continues
 * afterwards and leaves live tracks behind with no badge and no controller.
 *
 * Call `begin()` at the start of a session, check `isCurrent(token)` after
 * every await, and `cancel()` on teardown. A stale token can never restart the
 * engine.
 */
export function createSessionGuard() {
  let generation = 0;

  return {
    begin() {
      generation += 1;
      return generation;
    },
    isCurrent(token) {
      return token === generation;
    },
    cancel() {
      generation += 1;
      return generation;
    },
    get current() {
      return generation;
    },
  };
}
