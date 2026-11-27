/**
 * call-state-machine.js — pure call-presence logic for the Meet detector.
 *
 * Meet is an SPA whose toolbar and participant tiles remount during layout
 * changes (grid ↔ speaker view, People panel, captions). A single scan that
 * happens to see fewer than two signals must not tear the engine down.
 *
 * Enter: 2 consecutive scans where the URL is a meeting URL and either the
 *        leave control or at least two signal groups are present.
 * Exit:  the URL is no longer a meeting URL, or 3 consecutive scans with
 *        fewer than two signals and no leave control.
 */

export function normalizePath(pathname) {
  return String(pathname || "").replace(/\/+$/, "");
}

/** Meet meeting codes are /abc-defg-hij (3-4-3 letters). */
export function isMeetingUrl(pathname) {
  return /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(normalizePath(pathname));
}

export function createCallStateMachine({ enterScans = 2, exitScans = 3 } = {}) {
  let inCall = false;
  let enterCount = 0;
  let exitCount = 0;

  return {
    get inCall() {
      return inCall;
    },

    get counts() {
      return { enterCount, exitCount };
    },

    update({
      isMeetingUrl: meetingUrl,
      signals = 0,
      leaveControl = false,
      lobby = false,
    }) {
      if (inCall && !meetingUrl) {
        inCall = false;
        enterCount = 0;
        exitCount = 0;
        return inCall;
      }

      if (!inCall) {
        // The pre-join/lobby screen shares the meeting URL and can expose a
        // leave control and device toggles. Never enter from the lobby.
        const positive =
          Boolean(meetingUrl) && !lobby && (leaveControl || signals >= 2);
        enterCount = positive ? enterCount + 1 : 0;
        exitCount = 0;
        if (enterCount >= enterScans) {
          inCall = true;
          enterCount = 0;
        }
        return inCall;
      }

      const negative = !leaveControl && signals < 2;
      exitCount = negative ? exitCount + 1 : 0;
      enterCount = 0;
      if (exitCount >= exitScans) {
        inCall = false;
        exitCount = 0;
      }
      return inCall;
    },

    reset() {
      inCall = false;
      enterCount = 0;
      exitCount = 0;
    },
  };
}
