import { MIC_STATUS } from "../../utils/constants.js";

/**
 * meet-ui.js — the dark in-call overlay for the instrument.
 *
 * It shows VoiceShield's desired state (SEALED / OPEN / WARMING), the actual
 * Meet mic state when the adapter can read it, and a Pause escape hatch when
 * the pipeline cannot control the call. The paper dashboard is the instrument;
 * this is the dark readout that sits over a call.
 */

const BADGE_ID = "voiceshield-meet-badge";

const COLORS = {
  bg: "#171612",
  panel: "#211f19",
  border: "#4a463b",
  text: "#ece6d8",
  muted: "#a79f8f",
  faint: "#958d7e",
  signal: "#e06a45",
  open: "#73c19a",
  amber: "#d9a441",
  error: "#e07a5f",
};

const MONO = '"IBM Plex Mono", ui-monospace, "Cascadia Mono", Consolas, monospace';

let suspendHandler = null;
let stickyError = null;

function svgElement(name, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value));
  }
  return element;
}

function buildGateMark() {
  const svg = svgElement("svg", {
    width: 20,
    height: 17,
    viewBox: "0 0 40 34",
    "aria-hidden": "true",
    style: "flex-shrink:0; overflow:visible",
  });

  svg.append(
    svgElement("rect", {
      x: 2,
      y: 2,
      width: 36,
      height: 30,
      fill: "none",
      stroke: COLORS.border,
      "stroke-width": 1.2,
    })
  );

  const left = svgElement("g", { "data-gate": "left" });
  left.style.transition = "transform 0.3s cubic-bezier(.2,.7,.2,1)";
  left.append(
    svgElement("rect", {
      x: 4,
      y: 4,
      width: 15,
      height: 26,
      fill: COLORS.panel,
      stroke: COLORS.muted,
      "stroke-width": 1,
    })
  );

  const right = svgElement("g", { "data-gate": "right" });
  right.style.transition = "transform 0.3s cubic-bezier(.2,.7,.2,1)";
  right.append(
    svgElement("rect", {
      x: 21,
      y: 4,
      width: 15,
      height: 26,
      fill: COLORS.panel,
      stroke: COLORS.muted,
      "stroke-width": 1,
    })
  );

  const beam = svgElement("rect", {
    "data-gate": "beam",
    x: 18,
    y: 4,
    width: 4,
    height: 26,
    fill: COLORS.signal,
    opacity: 0,
  });
  beam.style.transition = "opacity 0.24s ease";

  svg.append(left, right, beam);
  return svg;
}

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
    zIndex: "2147483647",
    display: "flex",
    alignItems: "center",
    gap: "9px",
    maxWidth: "340px",
    padding: "8px 10px",
    border: `1px solid ${COLORS.border}`,
    background: COLORS.bg,
    color: COLORS.text,
    fontFamily: MONO,
    fontSize: "11px",
    lineHeight: "1.3",
    boxShadow: "0 2px 8px rgba(0,0,0,0.32)",
    pointerEvents: "none",
  });

  badge.append(buildGateMark());

  const text = document.createElement("div");
  text.setAttribute("role", "status");
  text.setAttribute("aria-live", "polite");
  Object.assign(text.style, {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    minWidth: "0",
  });

  const status = document.createElement("span");
  status.setAttribute("data-badge-status", "");
  Object.assign(status.style, {
    fontFamily: MONO,
    fontSize: "12px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: COLORS.text,
  });

  const detail = document.createElement("span");
  detail.setAttribute("data-badge-detail", "");
  Object.assign(detail.style, {
    fontFamily: MONO,
    fontSize: "11px",
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    color: COLORS.muted,
    maxWidth: "215px",
    whiteSpace: "normal",
  });

  const call = document.createElement("span");
  call.setAttribute("data-badge-call", "");
  Object.assign(call.style, {
    fontFamily: MONO,
    fontSize: "11px",
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    color: COLORS.muted,
    display: "none",
  });

  text.append(status, detail, call);

  const pause = document.createElement("button");
  pause.type = "button";
  pause.textContent = "Pause";
  pause.setAttribute("aria-label", "Pause VoiceShield for this call");
  pause.hidden = true;
  Object.assign(pause.style, {
    pointerEvents: "auto",
    cursor: "pointer",
    border: `1px solid ${COLORS.border}`,
    background: "transparent",
    color: COLORS.text,
    fontFamily: MONO,
    fontSize: "11px",
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    padding: "4px 8px",
    minHeight: "26px",
  });
  pause.addEventListener("click", (event) => {
    event.stopPropagation();
    const handler = suspendHandler;
    if (!handler) return;
    pause.disabled = true;
    try {
      handler();
    } finally {
      pause.disabled = false;
    }
  });

  badge.append(text, pause);
  document.body.appendChild(badge);
  return badge;
}

function setGateMark(mode) {
  const badge = document.getElementById(BADGE_ID);
  if (!badge) return;

  const left = badge.querySelector('[data-gate="left"]');
  const right = badge.querySelector('[data-gate="right"]');
  const beam = badge.querySelector('[data-gate="beam"]');

  if (left && right && beam) {
    const open = mode === "open";
    left.style.transform = open ? "translateX(-5px)" : "";
    right.style.transform = open ? "translateX(5px)" : "";
    beam.style.opacity = open ? "1" : mode === "warming" ? "0.3" : "0";
  }
}

function setText(selector, text) {
  const badge = document.getElementById(BADGE_ID);
  const element = badge?.querySelector(selector);
  if (element) element.textContent = text;
}

function setPauseVisible(visible) {
  const badge = document.getElementById(BADGE_ID);
  const pause = badge?.querySelector("button");
  if (pause) pause.hidden = !visible;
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
 * `error` is sticky until clearBadgeError(); routine state updates cannot erase
 * it. `statusText` is the neutral standby message. `actualMuted` is Meet's
 * real mic state when the adapter can read it.
 */
export function updateBadge({ micStatus, error, statusText, actualMuted, warming } = {}) {
  if (error) stickyError = error;

  const badge = document.getElementById(BADGE_ID);
  if (!badge) return;

  if (stickyError) {
    setText("[data-badge-status]", "ERROR");
    setText("[data-badge-detail]", stickyError);
    setText("[data-badge-call]", "");
    const status = badge.querySelector("[data-badge-status]");
    const detail = badge.querySelector("[data-badge-detail]");
    const call = badge.querySelector("[data-badge-call]");
    if (status) status.style.color = COLORS.amber;
    if (detail) detail.style.color = COLORS.amber;
    if (call) call.style.display = "none";
    setPauseVisible(true);
    setGateMark("closed");
    return;
  }

  if (statusText) {
    setText("[data-badge-status]", "STANDBY");
    setText("[data-badge-detail]", statusText);
    setText("[data-badge-call]", "");
    const status = badge.querySelector("[data-badge-status]");
    const detail = badge.querySelector("[data-badge-detail]");
    const call = badge.querySelector("[data-badge-call]");
    if (status) status.style.color = COLORS.text;
    if (detail) detail.style.color = COLORS.muted;
    if (call) call.style.display = "none";
    setPauseVisible(false);
    setGateMark("closed");
    return;
  }

  const isActive = micStatus === MIC_STATUS.ACTIVE;
  const isWarming = warming === true && !isActive;

  setText("[data-badge-status]", isActive ? "OPEN" : isWarming ? "WARMING" : "SEALED");
  setText(
    "[data-badge-detail]",
    isActive ? "MIC LIVE" : isWarming ? "BUILDING HISTORY" : "MIC MUTED"
  );

  const status = badge.querySelector("[data-badge-status]");
  const detail = badge.querySelector("[data-badge-detail]");
  const call = badge.querySelector("[data-badge-call]");
  if (status) status.style.color = isActive ? COLORS.open : isWarming ? COLORS.amber : COLORS.text;
  if (detail) detail.style.color = COLORS.muted;

  if (call) {
    if (typeof actualMuted === "boolean") {
      const desiredMuted = micStatus === MIC_STATUS.MUTED;
      const diverged = actualMuted !== desiredMuted;
      call.textContent = actualMuted ? "CALL MIC OFF" : "CALL MIC ON";
      if (diverged) call.textContent += " / OVERRIDE";
      call.style.display = "block";
      call.style.color = diverged ? COLORS.amber : COLORS.faint;
    } else {
      call.textContent = "";
      call.style.display = "none";
    }
  }

  setPauseVisible(false);
  setGateMark(isActive ? "open" : isWarming ? "warming" : "closed");
}

export function clearBadgeError() {
  stickyError = null;
}

