import { MIC_STATUS } from "../../utils/constants.js";

/**
 * meet-ui.js — a small floating badge injected into the Meet page itself.
 *
 * It shows VoiceShield's *desired* state (D-10), not Meet's actual state, so a
 * manual override remains visible as a divergence. Pipeline/adapter errors are
 * sticky: routine ACTIVE/MUTED updates cannot erase them (D-14). When the
 * engine cannot control the call — or has lost the signal mid-call — the badge
 * exposes a real, focusable Suspend button (D-11).
 */

const BADGE_ID = "voiceshield-meet-badge";
const DOT_ID = `${BADGE_ID}-dot`;
const LABEL_ID = `${BADGE_ID}-label`;
const SUSPEND_ID = `${BADGE_ID}-suspend`;

let suspendHandler = null;
let stickyError = null;

function ensureBadge() {
  let badge = document.getElementById(BADGE_ID);
  if (badge) return badge;

  badge = document.createElement("div");
  badge.id = BADGE_ID;
  badge.setAttribute("data-voiceshield", "meet-badge");
  Object.assign(badge.style, {
    position: "fixed",
    bottom: "24px",
    left: "24px",
    zIndex: "2147483647", // stay above Meet's own UI
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "8px 10px 8px 14px",
    borderRadius: "999px",
    background: "rgba(10, 13, 18, 0.92)",
    border: "1px solid rgba(255,255,255,0.12)",
    boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    fontSize: "12px",
    color: "#e7ecf2",
    letterSpacing: "0.02em",
    pointerEvents: "none",
    maxWidth: "min(560px, 80vw)",
    lineHeight: "1.4",
  });

  const dot = document.createElement("span");
  dot.id = DOT_ID;
  Object.assign(dot.style, {
    width: "8px",
    height: "8px",
    borderRadius: "50%",
    background: "#fb7185",
    flexShrink: "0",
  });

  const label = document.createElement("span");
  label.id = LABEL_ID;
  label.setAttribute("role", "status");
  label.setAttribute("aria-live", "polite");
  label.textContent = "VoiceShield · starting…";

  const suspend = document.createElement("button");
  suspend.id = SUSPEND_ID;
  suspend.type = "button";
  suspend.textContent = "Suspend";
  suspend.setAttribute("aria-label", "Suspend VoiceShield for this call");
  suspend.hidden = true;
  Object.assign(suspend.style, {
    pointerEvents: "auto",
    cursor: "pointer",
    border: "1px solid rgba(255,255,255,0.22)",
    borderRadius: "999px",
    background: "rgba(255,255,255,0.08)",
    color: "#e7ecf2",
    font: "inherit",
    padding: "3px 9px",
    lineHeight: "1.4",
  });
  suspend.addEventListener("click", () => {
    const handler = suspendHandler;
    if (!handler) return;
    suspend.disabled = true;
    try {
      handler();
    } finally {
      suspend.disabled = false;
    }
  });

  badge.append(dot, label, suspend);
  document.body.appendChild(badge);
  return badge;
}

function setDotColor(color) {
  const dot = document.getElementById(DOT_ID);
  if (dot) dot.style.background = color;
}

function setLabel(text) {
  const label = document.getElementById(LABEL_ID);
  if (label) label.textContent = text;
}

function setSuspendVisible(visible) {
  const suspend = document.getElementById(SUSPEND_ID);
  if (suspend) suspend.hidden = !visible;
}

export function showBadge({ onSuspend } = {}) {
  if (typeof onSuspend === "function") suspendHandler = onSuspend;
  ensureBadge();
}

export function hideBadge() {
  const badge = document.getElementById(BADGE_ID);
  if (badge) badge.remove();
  suspendHandler = null;
  stickyError = null;
}

/**
 * `error` makes the message sticky until `clearBadgeError()`; passing a
 * `micStatus` while an error is sticky does not erase the error.
 */
export function updateBadge({ micStatus, error, statusText } = {}) {
  if (error) stickyError = error;

  const badge = document.getElementById(BADGE_ID);
  if (!badge) return;

  if (stickyError) {
    setDotColor("#fbbf24");
    setLabel(`VoiceShield · ${stickyError}`);
    setSuspendVisible(true);
    return;
  }

  if (statusText) {
    setDotColor("#94a3b8");
    setLabel(`VoiceShield · ${statusText}`);
    setSuspendVisible(false);
    return;
  }

  const isActive = micStatus === MIC_STATUS.ACTIVE;
  setDotColor(isActive ? "#34d399" : "#fb7185");
  setLabel(`VoiceShield · ${micStatus ?? "MUTED"}`);
  setSuspendVisible(false);
}

export function clearBadgeError() {
  stickyError = null;
  setSuspendVisible(false);
}
