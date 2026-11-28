import { eventBus } from "../utils/event-bus.js";
import { EVENTS } from "../utils/constants.js";
import { getThresholds, resetThresholds, setThreshold } from "../utils/settings-store.js";
import {
  CALIBRATION_MODES,
  getCalibrationProfile,
  loadCalibrationProfile,
  saveCalibrationProfile,
} from "../utils/calibration-store.js";
import { startAutoCalibration } from "../decision/auto-calibrator.js";
import { isCameraActive } from "../camera/camera-controller.js";
import { isMicActive } from "../audio/audio-controller.js";
import { isVisionRunning } from "../vision/vision-controller.js";

/**
 * ui/calibration-panel.js — the automatic calibration card.
 *
 * Automatic is the default: the engine samples 3 seconds of quiet, derives the
 * lip and voice thresholds, and applies them live. The manual sliders remain
 * under an opt-in disclosure. A failed sample never changes the live
 * thresholds — calibration fails closed.
 */

const AUTO_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const AUTO_START_DELAY_MS = 900;

let els = null;
let busy = false;
let autoAttempted = false;
let autoTimer = null;
let manualOpen = false;
let statusOverride = null;
let statusTone = "";
let toastTimer = null;

function capitalize(value) {
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

function relativeTime(timestamp) {
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`;
  return `${Math.floor(diff / 86_400_000)} d ago`;
}

function captureReady() {
  return isCameraActive() && isMicActive() && isVisionRunning();
}

function setStatus(text, tone = "") {
  if (!els) return;
  statusOverride = text;
  statusTone = tone;
}

function showToast(text, { sticky = false } = {}) {
  if (!els?.toast) return;
  els.toastText.textContent = text;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  if (sticky) return;
  toastTimer = setTimeout(() => {
    if (els?.toast) els.toast.hidden = true;
  }, 4000);
}

function hideToast() {
  clearTimeout(toastTimer);
  toastTimer = null;
  if (els?.toast) els.toast.hidden = true;
}

function render() {
  if (!els) return;
  const profile = getCalibrationProfile();
  const thresholds = getThresholds();
  const manual = profile.mode === CALIBRATION_MODES.MANUAL;

  els.card.setAttribute("aria-busy", String(busy));
  els.badge.textContent = busy ? "Calibrating" : manual ? "Manual" : "Automatic";
  els.badge.classList.toggle("badge--live", !manual && !busy);
  els.badge.classList.toggle("badge--warn", busy);

  els.room.textContent = profile.ambient ? capitalize(profile.ambient) : "Not sampled";
  els.lipRest.textContent = profile.lipRest ? capitalize(profile.lipRest) : "—";
  els.vad.textContent = thresholds.VAD_ACTIVITY_THRESHOLD.toFixed(2);
  els.lip.textContent = thresholds.LIP_MOVEMENT_THRESHOLD.toFixed(2);
  els.hold.textContent = `${Math.round(thresholds.HOLD_TIME_MS)} ms`;

  els.manual.hidden = !(manual || manualOpen);
  els.manualBtn.hidden = manual;
  els.manualBtn.textContent = manualOpen ? "Hide manual" : "Manual override";
  if (els.autoBtn) els.autoBtn.hidden = !manual;

  els.calibrateBtn.disabled = busy;
  els.calibrateBtn.textContent = busy
    ? "Calibrating…"
    : manual
      ? "Calibrate automatically"
      : "Calibrate now";
  if (els.lede) {
    els.lede.textContent = manual
      ? "Manual. These thresholds stay fixed until you return to automatic."
      : "Automatic. The engine samples the room and sets the lip and voice thresholds. You can still override them.";
  }

  if (busy) {
    els.status.textContent = "Listening… stay quiet and still for 3 seconds.";
    els.status.dataset.tone = "";
    return;
  }

  if (statusOverride) {
    els.status.textContent = statusOverride;
    els.status.dataset.tone = statusTone;
    return;
  }

  if (manual) {
    els.status.textContent =
      "Manual thresholds are active. The engine will not overwrite them.";
    els.status.dataset.tone = "";
    return;
  }

  if (profile.calibratedAt) {
    const details = [
      capitalize(profile.ambient || "") || null,
      profile.lipRest ? `${profile.lipRest} lip rest` : null,
    ].filter(Boolean);
    els.status.textContent = `Automatic. Calibrated ${relativeTime(profile.calibratedAt)}${
      details.length ? ` · ${details.join(" · ")}` : ""
    }.`;
    els.status.dataset.tone = "";
    return;
  }

  els.status.textContent =
    "Automatic. Start capture to sample this room, or press Calibrate now.";
  els.status.dataset.tone = "";
}

async function runCalibration() {
  if (busy) return;

  const wasManual = getCalibrationProfile().mode === CALIBRATION_MODES.MANUAL;
  if (wasManual) {
    saveCalibrationProfile({ mode: CALIBRATION_MODES.AUTO });
    manualOpen = false;
  }

  if (!captureReady()) {
    if (wasManual) {
      resetThresholds();
      saveCalibrationProfile({
        mode: CALIBRATION_MODES.AUTO,
        calibratedAt: 0,
        lipThreshold: null,
        vadThreshold: null,
        ambient: null,
        lipRest: null,
        lipSamples: 0,
        vadSamples: 0,
      });
    }
    setStatus("Start capture first, then calibrate.");
    render();
    return;
  }

  busy = true;
  statusOverride = null;
  manualOpen = false;
  resetAutoAttempt();
  render();
  showToast("Calibrating. Stay quiet and still for 3 seconds.", { sticky: true });

  const result = await startAutoCalibration();
  busy = false;

  if (!result.ok) {
    hideToast();
    setStatus(`Could not calibrate. ${result.reason}`, "warn");
    showToast(`Could not calibrate: ${result.reason}`, {});
    render();
    return;
  }

  resetThresholds();
  setThreshold("LIP_MOVEMENT_THRESHOLD", result.lipThreshold);
  setThreshold("VAD_ACTIVITY_THRESHOLD", result.vadThreshold);
  saveCalibrationProfile({
    mode: CALIBRATION_MODES.AUTO,
    calibratedAt: Date.now(),
    lipThreshold: result.lipThreshold,
    vadThreshold: result.vadThreshold,
    ambient: result.ambientLabel,
    lipRest: result.lipRestLabel,
    lipSamples: result.lipSamples,
    vadSamples: result.vadSamples,
  });

  statusOverride = null;
  hideToast();
  showToast(
    `Calibration complete: ${capitalize(result.ambientLabel)} room, ${result.lipRestLabel} lip rest.`,
    {}
  );
  render();
}

function scheduleAutoCalibration() {
  if (busy || autoAttempted) return;
  if (getCalibrationProfile().mode !== CALIBRATION_MODES.AUTO) return;
  if (!isCameraActive() || !isMicActive()) return;

  const { calibratedAt } = getCalibrationProfile();
  if (calibratedAt && Date.now() - calibratedAt < AUTO_MAX_AGE_MS) return;

  autoAttempted = true;
  clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    autoTimer = null;
    if (captureReady()) {
      runCalibration();
    } else {
      // The model may still be loading. A later VISION_MODEL_READY/MIC_READY
      // event is allowed to schedule again.
      autoAttempted = false;
    }
  }, AUTO_START_DELAY_MS);
}

function resetAutoAttempt() {
  autoAttempted = false;
  if (autoTimer !== null) {
    clearTimeout(autoTimer);
    autoTimer = null;
  }
}

export async function initCalibrationPanel() {
  const card = document.getElementById("calibration-card");
  if (!card) return;

  await loadCalibrationProfile();

  els = {
    card,
    badge: document.getElementById("calibration-mode-badge"),
    lede: document.getElementById("calibration-lede"),
    room: document.getElementById("calibration-room"),
    lipRest: document.getElementById("calibration-lip-rest"),
    vad: document.getElementById("calibration-vad"),
    lip: document.getElementById("calibration-lip"),
    hold: document.getElementById("calibration-hold"),
    status: document.getElementById("calibration-status"),
    calibrateBtn: document.getElementById("calibrate-now-btn"),
    manualBtn: document.getElementById("calibration-manual-btn"),
    manual: document.getElementById("calibration-manual"),
    autoBtn: document.getElementById("calibration-auto-btn"),
    toast: document.getElementById("calibration-toast"),
    toastText: document.getElementById("calibration-toast-text"),
  };

  if (!els.badge || !els.status || !els.calibrateBtn) return;

  manualOpen = getCalibrationProfile().mode === CALIBRATION_MODES.MANUAL;

  els.calibrateBtn.addEventListener("click", () => runCalibration());

  els.manualBtn.addEventListener("click", () => {
    manualOpen = !manualOpen;
    statusOverride = null;
    render();
  });

  els.autoBtn?.addEventListener("click", () => {
    runCalibration();
  });

  els.manual?.addEventListener("input", (event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    if (getCalibrationProfile().mode === CALIBRATION_MODES.AUTO) {
      saveCalibrationProfile({ mode: CALIBRATION_MODES.MANUAL });
      manualOpen = true;
      statusOverride = null;
      render();
    }
  });

  eventBus.on(EVENTS.SETTINGS_UPDATED, () => {
    if (!busy) render();
  });

  eventBus.on(EVENTS.VISION_MODEL_READY, scheduleAutoCalibration);
  eventBus.on(EVENTS.MIC_READY, scheduleAutoCalibration);
  eventBus.on(EVENTS.CAMERA_STOPPED, resetAutoAttempt);
  eventBus.on(EVENTS.MIC_STOPPED, resetAutoAttempt);

  render();
  scheduleAutoCalibration();
}
