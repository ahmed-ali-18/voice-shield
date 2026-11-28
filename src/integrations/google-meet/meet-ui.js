import { MIC_STATUS } from "../../utils/constants.js";

/**
 * meet-ui.js — the in-call overlay.
 *
 * It shows VoiceShield's desired state (Sealed / Open / Warming), the actual
 * Meet mic state when the adapter can read it, and a Pause escape hatch when
 * the pipeline cannot control the call. The badge stays dark so it reads over
 * video, but uses the same plain language and sans-serif type as the app.
 */

const BADGE_ID = "voiceshield-meet-badge";

const COLORS = {
  bg: "#202124",
  panel: "#3c4043",
  panelStroke: "#80868b",
  border: "rgba(255,255,255,0.16)",
  text: "#e8eaed",
  muted: "#bdc1c6",
  faint: "#9aa0a6",
  open: "#81c995",
  amber: "#fdd663",
};

const FONT =
  '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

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
    width: 22,
    height: 19,
    viewBox: "0 0 40 34",
    "aria-hidden": "true",
    style: "flex-shrink:0; overflow:visible",
  });

  const left = svgElement("g", { "data-gate": "left" });
  left.style.transition = "transform 0.28s cubic-bezier(.2,.7,.2,1)";
  left.append(
    svgElement("rect", {
      x: 3,
      y: 4,
      width: 16,
      height: 26,
      rx: 2,
      fill: COLORS.panel,
      stroke: COLORS.panelStroke,
      "stroke-width": 1.2,
    })
  );

  const right = svgElement("g", { "data-gate": "right" });
  right.style.transition = "transform 0.28s cubic-bezier(.2,.7,.2,1)";
  right.append(
    svgElement("rect", {
      x: 21,
      y: 4,
      width: 16,
      height: 26,
      rx: 2,
      fill: COLORS.panel,
      stroke: COLORS.panelStroke,
      "stroke-width": 1.2,
    })
  );

  const beam = svgElement("rect", {
    "data-gate": "beam",
    x: 18,
    y: 7,
    width: 4,
    height: 20,
    rx: 2,
    fill: COLORS.open,
    opacity: 0,
  });
  beam.style.transition = "opacity 0.22s ease, fill 0.22s ease";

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
    gap: "10px",
    maxWidth: "360px",
    padding: "10px 12px",
    border: `1px solid ${COLORS.border}`,
    borderRadius: "10px",
    background: COLORS.bg,
    color: COLORS.text,
    fontFamily: FONT,
    fontSize: "13px",
    lineHeight: "1.35",
    boxShadow: "0 8px 24px rgba(0,0,0,0.28)",
    pointerEvents: "none",
  });

  badge.append(buildGateMark());

  const text = document.createElement("div");
  text.setAttribute("role", "status");
  text.setAttribute("aria-live", "polite");
  Object.assign(text.style, {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: "0",
  });

  const status = document.createElement("span");
  status.setAttribute("data-badge-status", "");
  Object.assign(status.style, {
    fontFamily: FONT,
    fontSize: "14px",
    fontWeight: "600",
    color: COLORS.text,
  });

  const detail = document.createElement("span");
  detail.setAttribute("data-badge-detail", "");
  Object.assign(detail.style, {
    fontFamily: FONT,
    fontSize: "12.5px",
    color: COLORS.muted,
    maxWidth: "240px",
    whiteSpace: "normal",
  });

  const call = document.createElement("span");
  call.setAttribute("data-badge-call", "");
  Object.assign(call.style, {
    fontFamily: FONT,
    fontSize: "12px",
    color: COLORS.faint,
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
    border: "0",
    borderRadius: "6px",
    background: "#ffffff",
    color: "#202124",
    fontFamily: FONT,
    fontSize: "12px",
    fontWeight: "600",
    padding: "6px 12px",
    minHeight: "30px",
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
    left.style.transform = open ? "translateX(-6px)" : "";
    right.style.transform = open ? "translateX(6px)" : "";
    beam.style.opacity = open ? "1" : mode === "warming" ? "0.4" : "0";
    beam.style.fill = mode === "warming" ? COLORS.amber : COLORS.open;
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
    setText("[data-badge-status]", "Error");
    setText("[data-badge-detail]", stickyError);
    setText("[data-badge-call]", "");
    const status = badge.querySelector("[data-badge-status]");
    const detail = badge.querySelector("[data-badge-detail]");
    const call = badge.querySelector("[data-badge-call]");
    if (status) status.style.color = COLORS.amber;
    if (detail) detail.style.color = COLORS.muted;
    if (call) call.style.display = "none";
    setPauseVisible(true);
    setGateMark("closed");
    return;
  }

  if (statusText) {
    setText("[data-badge-status]", "Standby");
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

  setText("[data-badge-status]", isActive ? "Open" : isWarming ? "Warming" : "Sealed");
  setText(
    "[data-badge-detail]",
    isActive ? "Mic live" : isWarming ? "Building history" : "Mic muted"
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
      call.textContent = actualMuted ? "Call mic off" : "Call mic on";
      if (diverged) call.textContent += " · override";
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

