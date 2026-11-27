import { createLogger } from "../../utils/logger.js";
import { TOOLBAR_SELECTOR } from "./meet-detector.js";

const log = createLogger("integrations/google-meet/adapter");

/**
 * meet-adapter.js — THE ONLY file in this project allowed to contain
 * Google-Meet-specific DOM selectors.
 *
 * Trust rules (VS-06):
 *   - Only a real button/role=button inside the call toolbar may be clicked.
 *   - A camera/video control is never a mute control.
 *   - If the mic cannot be identified with confidence, return null and dump
 *     diagnostics instead of clicking something random.
 *   - Non-English UI: the language-independent `data-is-muted` attribute is
 *     accepted only when exactly one candidate exists in the toolbar (D-13).
 *   - After a click, read the state back; a click that did not land is not a
 *     successful sync.
 *
 * `aria-pressed` is deliberately not used: its semantics on Meet's mute
 * toggle are unverified and a wrong reading causes a self-fighting loop.
 */

const CANDIDATE_SELECTORS = [
  "button[data-is-muted]",
  '[role="button"][data-is-muted]',
  "button[data-mute-button]",
  '[role="button"][data-mute-button]',
  'button[aria-label*="microphone" i]',
  'button[aria-label*="mute" i]',
];

const CACHE_TTL_MS = 10000;
const READ_BACK_DELAY_MS = 150;

let cachedButton = null;
let cachedAt = 0;
let lastDiagnostics = null;
let lastMissingLogAt = 0;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toCandidate(element, inToolbar) {
  return {
    tagName: element.tagName,
    role: element.getAttribute("role"),
    inToolbar,
    ariaLabel: element.getAttribute("aria-label") || "",
    tooltip:
      element.getAttribute("data-tooltip") ||
      element.getAttribute("data-tooltip-id") ||
      element.getAttribute("title") ||
      "",
    dataIsMuted: element.hasAttribute("data-is-muted"),
    dataMuteButton: element.hasAttribute("data-mute-button"),
    disabled:
      element.disabled === true || element.getAttribute("aria-disabled") === "true",
    connected: element.isConnected !== false,
  };
}

/**
 * Pure classification, exported for unit tests. `attr-only` means the element
 * looks like a device toggle but its label is not recognizable (e.g. a
 * non-English UI); it is only trustworthy when it is the sole toolbar
 * candidate.
 */
export function classifyMuteCandidate(candidate) {
  if (!candidate || !candidate.connected || candidate.disabled) return "unknown";

  const tagName = String(candidate.tagName || "").toUpperCase();
  const isButton = tagName === "BUTTON" || candidate.role === "button";
  if (!isButton) return "unknown";

  const label = `${candidate.ariaLabel || ""} ${candidate.tooltip || ""}`.toLowerCase();
  if (/\b(camera|video)\b/.test(label)) return "camera";
  if (/\b(microphone|mic)\b/.test(label)) return "mic";
  if (/turn (on|off) (the )?microphone/i.test(label)) return "mic";
  // A bare "Mute"/"Unmute" is safe only inside the call toolbar: document-wide
  // it can match a host's "Mute all" control.
  if (/\b(unmute|mute)\b/.test(label)) return "mute";
  if (candidate.dataIsMuted || candidate.dataMuteButton) return "attr-only";

  return "unknown";
}

export function isMicActionLabel(candidate) {
  const label = `${candidate.ariaLabel || ""} ${candidate.tooltip || ""}`.toLowerCase();
  return (
    /\b(microphone|mic)\b/.test(label) &&
    /\b(turn (on|off)|unmute|mute)\b/.test(label)
  );
}

function collectCandidates(root, inToolbar, seen) {
  const results = [];
  if (!root) return results;

  for (const selector of CANDIDATE_SELECTORS) {
    for (const element of root.querySelectorAll(selector)) {
      if (seen.has(element)) continue;
      seen.add(element);
      results.push({ element, candidate: toCandidate(element, inToolbar) });
    }
  }
  return results;
}

function pickMuteButton() {
  const toolbar = document.querySelector(TOOLBAR_SELECTOR);
  const seen = new Set();
  const toolbarCandidates = collectCandidates(toolbar, true, seen);
  const documentCandidates = collectCandidates(document, false, seen);

  const classify = (entry) => classifyMuteCandidate(entry.candidate);

  // Inside the call toolbar a bare "Mute" is the mic. A microphone-specific
  // label is preferred over a bare mute label.
  const toolbarMic =
    toolbarCandidates.find((entry) => classify(entry) === "mic") ??
    toolbarCandidates.find((entry) => classify(entry) === "mute");
  if (toolbarMic) {
    return { element: toolbarMic.element, reason: "toolbar-mic", ...diagnostics(toolbarCandidates, documentCandidates, toolbar) };
  }

  // Non-English fallback: exactly one device-toggle candidate in the toolbar.
  if (toolbarCandidates.length === 1 && classify(toolbarCandidates[0]) === "attr-only") {
    return {
      element: toolbarCandidates[0].element,
      reason: "toolbar-single-attr",
      ...diagnostics(toolbarCandidates, documentCandidates, toolbar),
    };
  }

  // Document-wide fallback requires a microphone-specific *action* label. A
  // bare "Mute" is rejected (it can be a host's "Mute all"), and "Microphone
  // settings" is not an action.
  const documentMic = documentCandidates.find(
    (entry) => classify(entry) === "mic" && isMicActionLabel(entry.candidate)
  );
  if (documentMic) {
    return { element: documentMic.element, reason: "document-mic", ...diagnostics(toolbarCandidates, documentCandidates, toolbar) };
  }

  // Last-resort compatibility with the known-good data-is-muted path: a
  // single document-wide attribute candidate is accepted with a warning.
  if (documentCandidates.length === 1 && classify(documentCandidates[0]) === "attr-only") {
    log.warn(
      "Mic identified by a single data-is-muted candidate without a toolbar or label — verify Meet's DOM."
    );
    return {
      element: documentCandidates[0].element,
      reason: "document-single-attr",
      ...diagnostics(toolbarCandidates, documentCandidates, toolbar),
    };
  }

  return {
    element: null,
    reason: toolbar || documentCandidates.length ? "ambiguous" : "control-not-found",
    ...diagnostics(toolbarCandidates, documentCandidates, toolbar),
  };
}

function diagnostics(toolbarCandidates, documentCandidates, toolbar) {
  lastDiagnostics = {
    toolbarFound: Boolean(toolbar),
    toolbarCandidates: toolbarCandidates.length,
    documentCandidates: documentCandidates.length,
    labels: [...toolbarCandidates, ...documentCandidates]
      .map((entry) => entry.candidate.ariaLabel)
      .filter(Boolean)
      .slice(0, 8),
  };
  return lastDiagnostics;
}

function getMuteButton() {
  const now = Date.now();
  if (
    cachedButton &&
    cachedButton.isConnected &&
    now - cachedAt < CACHE_TTL_MS
  ) {
    return cachedButton;
  }
  if (cachedButton && !cachedButton.isConnected) {
    cachedButton = null;
  }

  const picked = pickMuteButton();
  if (picked.element) {
    cachedButton = picked.element;
    cachedAt = now;
  } else {
    cachedButton = null;
    // The watchdog reads the state at 1 Hz; do not spam the console every
    // second when Meet's markup does not match.
    if (Date.now() - lastMissingLogAt > 10000) {
      lastMissingLogAt = Date.now();
      log.warn("Could not confidently find Meet's microphone control.", {
        reason: picked.reason,
        ...lastDiagnostics,
      });
    }
  }
  return picked.element;
}

export function resetMuteButtonCache() {
  cachedButton = null;
  cachedAt = 0;
  lastDiagnostics = null;
  lastMissingLogAt = 0;
}

export function getMuteDiagnostics() {
  return lastDiagnostics ? { ...lastDiagnostics } : { toolbarFound: false };
}

/**
 * Returns true/false if the current state can be read confidently, or null
 * when no trustworthy mic control exists.
 */
export function readMuteState() {
  const button = getMuteButton();
  if (!button) return null;

  if (button.hasAttribute("data-is-muted")) {
    const value = button.getAttribute("data-is-muted");
    // A valueless attribute is still a present mute flag; only explicit
    // "false" means unmuted.
    return value === "" || value.toLowerCase() === "true";
  }

  const label = `${button.getAttribute("aria-label") || ""} ${
    button.getAttribute("data-tooltip") || button.getAttribute("title") || ""
  }`;

  if (/turn on microphone/i.test(label)) return true; // "Turn on" = currently muted
  if (/turn off microphone/i.test(label)) return false; // "Turn off" = currently unmuted
  if (/^unmute/i.test(label.trim())) return true;
  if (/^mute/i.test(label.trim())) return false;

  return null;
}

function clickMuteButton() {
  const button = getMuteButton();
  if (!button) return false;

  const classification = classifyMuteCandidate(toCandidate(button, true));
  if (!["mic", "mute", "attr-only"].includes(classification)) {
    log.warn("Refusing to click a control that is not a microphone toggle.", {
      classification,
      ...lastDiagnostics,
    });
    return false;
  }
  if (button.disabled || button.getAttribute("aria-disabled") === "true") {
    log.warn("Meet's microphone control is disabled; not clicking.");
    return false;
  }

  button.click();
  return true;
}

/**
 * Syncs Meet's actual mute state to VoiceShield's decision.
 *
 * @param {boolean} shouldBeActive
 * @param {{ knownActualMuted?: boolean }} [options]
 * @returns {Promise<{synced:boolean, reason:string, changed:boolean, verified:boolean}>}
 */
export async function syncMuteState(shouldBeActive, options = {}) {
  const currentlyMuted =
    options.knownActualMuted !== undefined ? options.knownActualMuted : readMuteState();

  if (currentlyMuted === null || currentlyMuted === undefined) {
    return { synced: false, reason: "control-not-found", changed: false, verified: false };
  }

  const shouldBeMuted = !shouldBeActive;
  if (currentlyMuted === shouldBeMuted) {
    return { synced: true, reason: "already-in-sync", changed: false, verified: true };
  }

  if (!clickMuteButton()) {
    return { synced: false, reason: "click-failed", changed: false, verified: false };
  }

  await delay(READ_BACK_DELAY_MS);
  const after = readMuteState();

  if (after === null) {
    return { synced: true, reason: "clicked", changed: true, verified: false };
  }
  if (after === shouldBeMuted) {
    return { synced: true, reason: "clicked", changed: true, verified: true };
  }
  return {
    synced: false,
    reason: "read-back-mismatch",
    changed: true,
    verified: false,
  };
}
