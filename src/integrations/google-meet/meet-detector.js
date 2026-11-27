import { eventBus } from "../../utils/event-bus.js";
import { createLogger } from "../../utils/logger.js";
import { EVENTS } from "../../utils/constants.js";
import { setSessionMeta } from "../../utils/session-bridge.js";
import {
  isMeetingUrl,
  createCallStateMachine,
} from "./call-state-machine.js";

const log = createLogger("integrations/google-meet/detector");

/**
 * meet-detector.js — answers "are we in an active Meet call right now?" and
 * emits MEETING_JOINED / MEETING_LEFT on transitions.
 *
 * Meet is an SPA whose toolbar and tiles remount during layout changes, so a
 * single negative scan must not tear the engine down. The call state machine
 * requires 2 positive scans to enter and 3 negative scans (or a URL leaving
 * the meeting route) to leave.
 *
 * Cost controls (VS-09):
 *   - mutations are debounced 250 ms;
 *   - the observer is disconnected while in-call (the 1.5 s poll takes over);
 *   - no scans while the document is hidden;
 *   - a scan result is reused for 1.5 s unless the DOM changed.
 *
 * Lobby exclusion applies only outside a meeting URL: the pre-join page can
 * contain device toggles and a leave control, but a real meeting URL with a
 * leave control is authoritative.
 *
 * Selectors remain the single biggest live-UI risk; a diagnostic dump prints
 * the matched groups and a sample of button labels if no call is detected
 * within the grace period.
 */

const URL_POLL_INTERVAL_MS = 1500;
const MUTATION_DEBOUNCE_MS = 250;
const SCAN_RESULT_TTL_MS = 1500;
const NO_MATCH_WARNING_DELAY_MS = 15000;

export const LEAVE_CALL_SELECTOR = [
  'button[aria-label*="Leave call" i]',
  'button[aria-label*="Leave meeting" i]',
].join(", ");

export const DEVICE_TOGGLE_SELECTOR = [
  "button[data-is-muted]",
  '[role="button"][data-is-muted]',
  "button[data-mute-button]",
  '[role="button"][data-mute-button]',
  'button[aria-label*="Turn off microphone" i]',
  'button[aria-label*="Turn on microphone" i]',
  'button[aria-label*="microphone" i]',
  'button[aria-label*="Turn off camera" i]',
  'button[aria-label*="Turn on camera" i]',
].join(", ");

export const PEOPLE_BUTTON_SELECTOR = 'button[aria-label*="People" i]';
export const PARTICIPANT_TILE_SELECTOR = "[data-participant-id]";
export const TOOLBAR_SELECTOR = '[jsname="BOHaEe"]';

export const LOBBY_SELECTOR = [
  'input[aria-label="Your name"]',
  'button[aria-label*="Join now" i]',
  'button[aria-label*="Ask to join" i]',
  'button[aria-label*="Use microphone and camera" i]',
  '[aria-label*="Ready to join" i]',
].join(", ");

let observer = null;
let pollHandle = null;
let debounceHandle = null;
let warningTimer = null;
let visibilityBound = false;

let isInCall = false;
let lastScan = null;
let lastScanAt = 0;
let domDirty = true;

const machine = createCallStateMachine();

function countMatching(selector) {
  return document.querySelectorAll(selector).length;
}

function scanSignals() {
  const scan = {
    lobby: countMatching(LOBBY_SELECTOR),
    leave: countMatching(LEAVE_CALL_SELECTOR),
    device: countMatching(DEVICE_TOGGLE_SELECTOR),
    people: countMatching(PEOPLE_BUTTON_SELECTOR),
    tile: countMatching(PARTICIPANT_TILE_SELECTOR),
    toolbar: countMatching(TOOLBAR_SELECTOR),
    at: Date.now(),
  };

  scan.groupCount = [scan.device, scan.people, scan.tile, scan.toolbar].filter(
    (count) => count > 0
  ).length;

  lastScan = scan;
  lastScanAt = scan.at;
  domDirty = false;
  setSessionMeta({ detector: { ...scan } });
  return scan;
}

function getScan({ force = false } = {}) {
  if (force || !lastScan || domDirty || Date.now() - lastScanAt >= SCAN_RESULT_TTL_MS) {
    return scanSignals();
  }
  return lastScan;
}

function debugPageSignals() {
  const scan = getScan({ force: true });
  const labels = [];
  document.querySelectorAll("button").forEach((button) => {
    const label = button.getAttribute("aria-label");
    if (label && label.length > 1) labels.push(label);
  });

  log.warn("Diagnostic dump for Meet DOM selectors:", {
    selectorReport: scan,
    buttonAriaLabelSample: [...new Set(labels)].slice(0, 40),
  });
}

function startObserver() {
  if (observer || typeof MutationObserver === "undefined") return;
  observer = new MutationObserver(() => {
    domDirty = true;
    if (debounceHandle !== null) return;
    debounceHandle = setTimeout(() => {
      debounceHandle = null;
      evaluate();
    }, MUTATION_DEBOUNCE_MS);
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

function stopObserver() {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (debounceHandle !== null) {
    clearTimeout(debounceHandle);
    debounceHandle = null;
  }
}

function clearWarningTimer() {
  if (warningTimer !== null) {
    clearTimeout(warningTimer);
    warningTimer = null;
  }
}

function evaluate({ forceScan = false } = {}) {
  if (typeof document === "undefined") return;

  // Hidden tabs do no scanning while not in a call. Once in a call, the 1.5s
  // poll is allowed to scan so a host-ended call can still emit MEETING_LEFT
  // and release leadership; the mutation observer is already disconnected.
  if (document.hidden && !isInCall) return;

  const scan = getScan({ force: forceScan });
  const nowInCall = machine.update({
    isMeetingUrl: isMeetingUrl(location.pathname),
    signals: scan.groupCount,
    leaveControl: scan.leave > 0,
    lobby: scan.lobby > 0,
  });

  if (nowInCall === isInCall) return;

  isInCall = nowInCall;

  if (isInCall) {
    clearWarningTimer();
    stopObserver(); // the 1.5s poll is enough while in-call
    log.info("Meeting joined.");
    eventBus.emit(EVENTS.MEETING_JOINED, { url: location.href });
  } else {
    startObserver();
    log.info("Meeting left.");
    eventBus.emit(EVENTS.MEETING_LEFT, {});
  }
}

function handleVisibilityChange() {
  if (!document.hidden) evaluate({ forceScan: true });
}

export function isCurrentlyInCall() {
  return isInCall;
}

export function getDetectorDiagnostics() {
  return {
    isInCall,
    lastScan: lastScan ? { ...lastScan } : null,
    counts: machine.counts,
  };
}

export function startMeetDetector() {
  if (pollHandle !== null) return;

  startObserver();
  pollHandle = setInterval(() => evaluate({ forceScan: true }), URL_POLL_INTERVAL_MS);

  if (!visibilityBound) {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = true;
  }

  evaluate({ forceScan: true });

  clearWarningTimer();
  warningTimer = setTimeout(() => {
    if (!isInCall) debugPageSignals();
  }, NO_MATCH_WARNING_DELAY_MS);

  log.info("Meet detector started.");
}

export function stopMeetDetector() {
  if (pollHandle !== null) {
    clearInterval(pollHandle);
    pollHandle = null;
  }
  stopObserver();
  clearWarningTimer();

  if (visibilityBound) {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    visibilityBound = false;
  }

  machine.reset();
  if (isInCall) {
    isInCall = false;
    eventBus.emit(EVENTS.MEETING_LEFT, {});
  }
  log.info("Meet detector stopped.");
}
