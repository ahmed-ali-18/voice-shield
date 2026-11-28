import { eventBus } from "../utils/event-bus.js";
import { createLogger } from "../utils/logger.js";
import { EVENTS, MIC_STATUS } from "../utils/constants.js";
import { getThresholds, initSettingsSync } from "../utils/settings-store.js";
import {
  bindVideoElement,
  toggleCamera,
  isCameraActive,
  startCamera,
  stopCamera,
} from "../camera/camera-controller.js";
import {
  bindCanvasElement,
  startVision,
  stopVision,
  isVisionRunning,
} from "../vision/vision-controller.js";
import {
  toggleMicrophone,
  isMicActive,
  startMicrophone,
  stopMicrophone,
} from "../audio/audio-controller.js";
import {
  bindCanvasElement as bindVadCanvasElement,
  startVad,
  stopVad,
} from "../vad/vad-controller.js";
import { startDecisionEngine } from "../decision/decision-controller.js";
import { initSettingsPanel } from "./settings-panel.js";
import { initCalibrationPanel } from "./calibration-panel.js";
import { initSessionBridge, setSessionMeta } from "../utils/session-bridge.js";

const log = createLogger("ui/dashboard");

/**
 * Module 1 built the shell. Module 2 added camera/. Module 3 added vision/.
 * Module 4 added audio/ + vad/. Module 5 added decision/. This build layers
 * in the anti-false-positive upgrade: vision/ now requires a multi-frame
 * "natural speech pattern" (sustained, varying lip motion) rather than a
 * single open-mouth frame; decision/ additionally requires the lip-movement
 * and voice-energy time series to be correlated (A/V sync) before gating
 * ACTIVE; and audio/ runs a real DSP enhancement + noise-gate chain whose
 * gain is driven directly by the decision engine's live reading. The gate/
 * logic-readout UI has been listening for DECISION_UPDATED since Module 1.
 * The decision engine runs for the whole session and fails closed to MUTED
 * if either camera or mic stops/errors.
 */

const pipelinePill = document.getElementById("pipeline-pill");
const pipelinePillLabel = document.getElementById("pipeline-pill-label");
const eventLog = document.getElementById("event-log");

// --- single-owner coordination (VS-12) -------------------------------------
let pausedByLeader = false;
let pausedHadCamera = false;
let pausedHadMic = false;
let leaderPollHandle = null;
let leaderBanner = null;

const videoStage = document.getElementById("video-stage");
const webcamVideo = document.getElementById("webcam-video");
const landmarkCanvas = document.getElementById("landmark-canvas");
const cameraToggleBtn = document.getElementById("camera-toggle-btn");
const cameraMeta = document.getElementById("camera-meta");

const metricFaceDetected = document.getElementById("metric-face-detected");
const metricMouthOpen = document.getElementById("metric-mouth-open");
const meterMouthOpen = document.getElementById("meter-mouth-open");
const metricLipMovement = document.getElementById("metric-lip-movement");
const meterLipMovement = document.getElementById("meter-lip-movement");
const metricSpeechPattern = document.getElementById("metric-speech-pattern");
const meterSpeechPattern = document.getElementById("meter-speech-pattern");
const metricHeadOrientation = document.getElementById("metric-head-orientation");

const waveformStage = document.getElementById("waveform-stage");
const waveformCanvas = document.getElementById("waveform-canvas");
const micToggleBtn = document.getElementById("mic-toggle-btn");
const micMeta = document.getElementById("mic-meta");

const metricVadScore = document.getElementById("metric-vad-score");
const meterVadScore = document.getElementById("meter-vad-score");
const metricAudioLevel = document.getElementById("metric-audio-level");
const metricNoiseGate = document.getElementById("metric-noise-gate");

const gate = document.getElementById("gate");
const gateStatus = document.getElementById("gate-status");
const logicVisual = document.getElementById("logic-visual");
const logicAudio = document.getElementById("logic-audio");
const logicSync = document.getElementById("logic-sync");
const logicResult = document.getElementById("logic-result");
const confidenceFill = document.getElementById("confidence-fill");
const confidenceValue = document.getElementById("confidence-value");

const gateReason = document.getElementById("gate-reason");
const gateSubstatus = document.getElementById("gate-substatus");
const readinessCamera = document.getElementById("readiness-camera");
const readinessMic = document.getElementById("readiness-mic");
const readinessModel = document.getElementById("readiness-model");
const startAllBtn = document.getElementById("start-all-btn");
const copyDiagnosticsBtn = document.getElementById("copy-diagnostics-btn");
const copyStatus = document.getElementById("copy-status");

let latestFaceMetrics = null;
let latestAudioMetrics = null;
let latestDecision = null;
let captureBusy = false;

function appendLogEntry(message, kind = "system") {
  const entry = document.createElement("li");
  entry.className = `log-entry log-entry--${kind}`;

  const time = document.createElement("span");
  time.className = "log-entry__time";
  time.textContent = new Date().toLocaleTimeString([], { hour12: false });

  const text = document.createElement("span");
  text.className = "log-entry__msg";
  text.textContent = message;

  entry.append(time, text);
  eventLog.prepend(entry);

  // Keep the log from growing unbounded during long sessions.
  while (eventLog.children.length > 50) {
    eventLog.removeChild(eventLog.lastChild);
  }
}

function setPipelineState(state, label) {
  pipelinePill.dataset.state = state;
  pipelinePillLabel.textContent = label;
}

function setReadiness(element, state, text) {
  if (!element) return;
  element.dataset.state = state;
  const stateElement = element.querySelector(".readiness__state");
  if (stateElement) stateElement.textContent = text;
}

function updateStartAll() {
  if (!startAllBtn || captureBusy) return;
  startAllBtn.textContent =
    isCameraActive() && isMicActive() ? "Stop capture" : "Begin capture";
  startAllBtn.disabled = pausedByLeader;
}

function renderReason() {
  if (!gateReason) return;

  const face = latestFaceMetrics;
  const audio = latestAudioMetrics;
  const decision = latestDecision;

  const modelState = readinessModel?.dataset.state;
  let text;
  if (pausedByLeader) {
    text = "Paused. VoiceShield is active in a Meet call.";
  } else if (!isCameraActive()) {
    text = "Start the camera to test the gate.";
  } else if (!isMicActive()) {
    text = "Start the microphone to test the gate.";
  } else if (modelState === "error") {
    text = "The face model failed to load. Toggle the camera to retry.";
  } else if (modelState === "loading" || !isVisionRunning()) {
    text = "The face model is loading. Keep the camera on.";
  } else if (!face?.faceDetected) {
    text = "No face in frame. Sit inside the camera view.";
  } else if (!face.facingCamera) {
    text = "Turn to face the camera.";
  } else if (decision?.syncWarmup) {
    text = "Warming up. Building one second of audio/visual history.";
  } else if (decision?.micStatus === MIC_STATUS.ACTIVE) {
    text = "All three conditions agree. Your mic is open.";
  } else if (face.naturalSpeechPattern && !audio?.voiceActive) {
    text = "Lips are moving, but the microphone hears no voice.";
  } else if (!face.naturalSpeechPattern && audio?.voiceActive) {
    text = "Voice detected, but your lips are still.";
  } else if (face.naturalSpeechPattern && audio?.voiceActive) {
    text = "Lips and voice are present, but not yet correlated.";
  } else {
    text = "Waiting for you to speak.";
  }

  if (gateReason.textContent !== text) gateReason.textContent = text;
}

function throttle(fn, intervalMs) {
  let lastRun = 0;
  let timer = null;
  let pending = null;

  return (value) => {
    pending = value;
    const now = performance.now();
    if (now - lastRun >= intervalMs) {
      lastRun = now;
      fn(pending);
      return;
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      lastRun = performance.now();
      fn(pending);
    }, intervalMs - (now - lastRun));
  };
}

function sendRuntimeMessage(message, timeoutMs = 1200) {
  return new Promise((resolve) => {
    if (!globalThis.chrome?.runtime?.sendMessage) {
      resolve(null);
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);

    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(chrome.runtime.lastError ? null : response ?? null);
      });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

function ensureLeaderBanner() {
  if (leaderBanner) return leaderBanner;

  leaderBanner = document.createElement("div");
  leaderBanner.id = "leader-pause-banner";
  leaderBanner.setAttribute("role", "status");
  leaderBanner.textContent =
    "Paused. VoiceShield is active in a Meet call, so dashboard capture is stopped to avoid a second camera or microphone.";
  Object.assign(leaderBanner.style, {
    position: "fixed",
    top: "16px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "9999",
    display: "none",
    maxWidth: "min(560px, 92vw)",
    padding: "11px 14px",
    border: "1px solid #e4e7ec",
    borderRadius: "10px",
    background: "#ffffff",
    color: "#344054",
    boxShadow: "0 8px 24px rgba(16,24,40,0.12)",
    font: '12.5px "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    lineHeight: "1.45",
  });
  document.body.appendChild(leaderBanner);
  return leaderBanner;
}

function setLeaderBannerVisible(visible) {
  ensureLeaderBanner().style.display = visible ? "block" : "none";
}

function pauseForLeader() {
  if (pausedByLeader) return;
  pausedByLeader = true;
  setSessionMeta({ captureBlocked: true });
  pausedHadCamera = isCameraActive();
  pausedHadMic = isMicActive();

  setLeaderBannerVisible(true);
  appendLogEntry("Another tab owns the camera/mic. Dashboard capture paused.", "system");

  stopVision();
  stopMicrophone();
  stopCamera();

  // The stop handlers re-enable the buttons; disable them after, because
  // starting capture here would defeat the single-owner rule.
  cameraToggleBtn.disabled = true;
  micToggleBtn.disabled = true;
  if (startAllBtn) startAllBtn.disabled = true;
  setPipelineState("idle", "Paused for Meet call");
  renderReason();
}

async function resumeAfterLeader() {
  if (!pausedByLeader) return;
  pausedByLeader = false;
  setSessionMeta({ captureBlocked: false });
  setLeaderBannerVisible(false);
  cameraToggleBtn.disabled = false;
  micToggleBtn.disabled = false;

  const hadCamera = pausedHadCamera;
  const hadMic = pausedHadMic;
  pausedHadCamera = false;
  pausedHadMic = false;

  appendLogEntry("Meet call ended. Resuming dashboard capture.", "system");
  setPipelineState("idle", "Ready to calibrate");
  updateStartAll();
  renderReason();

  if (hadMic) {
    try {
      await startMicrophone();
    } catch (error) {
      appendLogEntry(`Microphone resume error: ${error.message}`, "error");
    }
  }

  if (hadCamera) {
    try {
      await startCamera();
    } catch (error) {
      appendLogEntry(`Camera resume error: ${error.message}`, "error");
    }
  }
}

async function checkLeaderOwnership() {
  const reply = await sendRuntimeMessage({ vsType: "VS_GET_LEADER" });
  if (!reply?.ok) return;

  if (reply.leader && !pausedByLeader) pauseForLeader();
  else if (!reply.leader && pausedByLeader) await resumeAfterLeader();
}

function initLeaderWatch() {
  if (!globalThis.chrome?.runtime?.sendMessage) return;
  checkLeaderOwnership();
  leaderPollHandle = setInterval(checkLeaderOwnership, 2000);
}

function renderFaceMetrics(detail) {
  latestFaceMetrics = detail;

  metricFaceDetected.textContent = detail.faceDetected ? "Detected" : "No";
  metricFaceDetected.classList.toggle("metric-value--muted", !detail.faceDetected);

  metricMouthOpen.textContent = detail.faceDetected ? detail.mouthOpenScore.toFixed(2) : "—";
  metricMouthOpen.classList.toggle("metric-value--muted", !detail.faceDetected);
  meterMouthOpen.style.width = `${Math.round(detail.mouthOpenScore * 100)}%`;

  metricLipMovement.textContent = detail.faceDetected ? detail.lipMovementScore.toFixed(2) : "—";
  metricLipMovement.classList.toggle("metric-value--muted", !detail.faceDetected);
  meterLipMovement.style.width = `${Math.round(detail.lipMovementScore * 100)}%`;

  const speechPatternScore = detail.speechPatternScore ?? 0;
  metricSpeechPattern.textContent = detail.faceDetected
    ? detail.naturalSpeechPattern
      ? "Detected"
      : "No"
    : "—";
  metricSpeechPattern.classList.toggle("metric-value--muted", !detail.faceDetected || !detail.naturalSpeechPattern);
  meterSpeechPattern.style.width = `${Math.round(speechPatternScore * 100)}%`;

  if (detail.faceDetected) {
    const facingLabel = detail.facingCamera ? "facing" : "turned away";
    metricHeadOrientation.textContent = `${detail.headYaw.toFixed(1)}° / ${detail.headPitch.toFixed(1)}° · ${facingLabel}`;
    metricHeadOrientation.classList.remove("metric-value--muted");
  } else {
    metricHeadOrientation.textContent = "—";
    metricHeadOrientation.classList.add("metric-value--muted");
  }

  renderReason();
}

function renderAudioMetrics({ audioLevel, vadScore, voiceActive }) {
  latestAudioMetrics = { audioLevel, vadScore, voiceActive };

  metricVadScore.textContent = vadScore.toFixed(2);
  metricVadScore.classList.remove("metric-value--muted");
  meterVadScore.style.width = `${Math.round(vadScore * 100)}%`;

  metricAudioLevel.textContent = audioLevel.toFixed(3);
  metricAudioLevel.classList.toggle("metric-value--muted", !voiceActive);

  renderReason();
}

/**
 * Renders a decision-engine update into the ledger, gate stamp and reason line.
 * The gate speaks in the instrument's language (OPEN / SEALED / WARMING) while
 * the condition row keeps the raw MIC STATUS for diagnostics.
 */
function renderDecision({
  visualSpeaking,
  voiceActive,
  syncScore,
  micStatus,
  confidence,
  syncWarmup,
}) {
  latestDecision = {
    visualSpeaking,
    voiceActive,
    syncScore,
    micStatus,
    confidence,
    syncWarmup,
  };

  logicVisual.dataset.value = String(Boolean(visualSpeaking));
  logicVisual.querySelector(".logic-term__value").textContent = visualSpeaking ? "Met" : "Waiting";

  logicAudio.dataset.value = String(Boolean(voiceActive));
  logicAudio.querySelector(".logic-term__value").textContent = voiceActive ? "Met" : "Waiting";

  const isActive = micStatus === MIC_STATUS.ACTIVE;
  const canWarm = isCameraActive() && isMicActive() && isVisionRunning();

  const syncPct = Math.round((syncScore ?? 0) * 100);
  if (syncWarmup && canWarm) {
    logicSync.dataset.value = "warmup";
    logicSync.querySelector(".logic-term__value").textContent = "Warming";
  } else {
    const syncPasses = (syncScore ?? 0) >= getThresholds().SYNC_THRESHOLD;
    logicSync.dataset.value = String(syncPasses);
    logicSync.querySelector(".logic-term__value").textContent = `${syncPct}%`;
  }

  const gateState = isActive ? "Open" : canWarm && syncWarmup ? "Warming" : "Sealed";

  logicResult.dataset.value = String(isActive);
  logicResult.querySelector(".logic-term__value").textContent = gateState;

  gate.dataset.status = isActive ? "active" : gateState === "Warming" ? "warming" : "muted";
  gateStatus.textContent = gateState;
  gateSubstatus.textContent =
    gateState === "Open"
      ? "Mic live / transmit open"
      : gateState === "Warming"
        ? "Mic muted / building history"
        : "Mic muted / transmit closed";

  const pct = Math.round((confidence ?? 0) * 100);
  confidenceFill.style.width = `${pct}%`;
  confidenceValue.textContent = `${pct}%`;

  // The physical noise gate in audio/audio-controller.js follows this same
  // micStatus reading (via EVENTS.DECISION_UPDATED). this just mirrors it.
  metricNoiseGate.textContent = isActive ? "OPEN" : "CLOSED";
  metricNoiseGate.classList.toggle("metric-value--muted", !isActive);

  renderReason();
}

// --- Event bus subscriptions ---
const renderFaceThrottled = throttle(renderFaceMetrics, 90);
const renderAudioThrottled = throttle(renderAudioMetrics, 90);

eventBus.on(EVENTS.DECISION_UPDATED, renderDecision);

eventBus.on(EVENTS.CAMERA_READY, async (detail) => {
  if (pausedByLeader) {
    // A permission prompt resolved after the leader appeared; do not capture.
    stopCamera();
    return;
  }
  videoStage.classList.add("has-stream");
  cameraToggleBtn.textContent = "Stop camera";
  cameraToggleBtn.classList.add("btn--active");
  cameraToggleBtn.disabled = false;
  cameraMeta.textContent = `${detail.deviceLabel} / ${detail.width}×${detail.height} @ ${Math.round(detail.frameRate)} fps`;
  setReadiness(readinessCamera, "on", "On");
  updateStartAll();
  appendLogEntry(`Camera started (${detail.width}×${detail.height} @ ${Math.round(detail.frameRate)} fps).`, "vision");
  renderReason();

  try {
    await startVision();
  } catch (error) {
    appendLogEntry(`Vision error: ${error.message}`, "error");
  }
});

eventBus.on(EVENTS.CAMERA_STOPPED, () => {
  stopVision();
  videoStage.classList.remove("has-stream");
  cameraToggleBtn.textContent = "Start camera";
  cameraToggleBtn.classList.remove("btn--active");
  cameraToggleBtn.disabled = false;
  cameraMeta.textContent = "";
  setReadiness(readinessCamera, "off", "Off");
  setReadiness(readinessModel, "off", "Idle");
  updateStartAll();
  setPipelineState("idle", "Camera off");
  appendLogEntry("Camera stopped.", "vision");
  renderFaceMetrics({ faceDetected: false, mouthOpenScore: 0, lipMovementScore: 0, naturalSpeechPattern: false, speechPatternScore: 0, headYaw: 0, headPitch: 0, facingCamera: false });
  renderReason();
});

eventBus.on(EVENTS.CAMERA_ERROR, (detail) => {
  stopVision();
  cameraToggleBtn.disabled = false;
  cameraToggleBtn.textContent = "Start camera";
  setReadiness(readinessCamera, "error", "Error");
  setReadiness(readinessModel, "off", "Idle");
  updateStartAll();
  setPipelineState("error", "Camera error");
  appendLogEntry(`Camera error: ${detail?.message ?? "unknown"}`, "error");
  renderReason();
});

eventBus.on(EVENTS.VISION_MODEL_LOADING, () => {
  setReadiness(readinessModel, "loading", "Loading");
  setPipelineState("idle", "Loading face model");
  appendLogEntry("Loading the face model (first run may take a few seconds)…", "vision");
});

eventBus.on(EVENTS.VISION_MODEL_READY, () => {
  setReadiness(readinessModel, "on", "Ready");
  setPipelineState("active", "Vision ready");
  appendLogEntry("Face model ready. Tracking mouth, lips and head pose.", "vision");
  renderReason();
});

eventBus.on(EVENTS.VISION_ERROR, (detail) => {
  setReadiness(readinessModel, "error", "Error");
  setPipelineState("error", "Vision error");
  appendLogEntry(detail?.message ?? "Unknown vision error.", "error");
  renderReason();
});

eventBus.on(EVENTS.FACE_METRICS_UPDATED, (detail) => {
  latestFaceMetrics = detail;
  renderFaceThrottled(detail);
});

eventBus.on(EVENTS.MIC_READY, (detail) => {
  if (pausedByLeader) {
    stopMicrophone();
    return;
  }
  waveformStage.classList.add("has-stream");
  micToggleBtn.textContent = "Stop microphone";
  micToggleBtn.classList.add("btn--active");
  micToggleBtn.disabled = false;
  micMeta.textContent = `${detail.deviceLabel} / ${Math.round(detail.sampleRate)} Hz`;
  setReadiness(readinessMic, "on", "On");
  updateStartAll();
  appendLogEntry(`Microphone started (${detail.deviceLabel}).`, "audio");
  renderReason();

  try {
    startVad();
    setPipelineState("active", "Audio ready");
  } catch (error) {
    appendLogEntry(`VAD error: ${error.message}`, "error");
  }
});

eventBus.on(EVENTS.MIC_STOPPED, () => {
  stopVad();
  waveformStage.classList.remove("has-stream");
  micToggleBtn.textContent = "Start microphone";
  micToggleBtn.classList.remove("btn--active");
  micToggleBtn.disabled = false;
  micMeta.textContent = "";
  setReadiness(readinessMic, "off", "Off");
  updateStartAll();
  setPipelineState("idle", "Microphone off");
  appendLogEntry("Microphone stopped.", "audio");
  renderAudioMetrics({ audioLevel: 0, vadScore: 0, voiceActive: false });
  metricVadScore.classList.add("metric-value--muted");
  metricAudioLevel.classList.add("metric-value--muted");
  renderReason();
});

eventBus.on(EVENTS.MIC_ERROR, (detail) => {
  micToggleBtn.disabled = false;
  micToggleBtn.textContent = "Start microphone";
  setReadiness(readinessMic, "error", "Error");
  updateStartAll();
  setPipelineState("error", "Microphone error");
  appendLogEntry(`Microphone error: ${detail?.message ?? "unknown"}`, "error");
  renderReason();
});

eventBus.on(EVENTS.AUDIO_METRICS_UPDATED, (detail) => {
  latestAudioMetrics = detail;
  renderAudioThrottled(detail);
});

cameraToggleBtn.addEventListener("click", async () => {
  if (pausedByLeader) return;
  cameraToggleBtn.disabled = true;
  cameraToggleBtn.textContent = isCameraActive() ? "Stopping…" : "Requesting access…";
  try {
    await toggleCamera();
  } catch {
    // Error already surfaced via EVENTS.CAMERA_ERROR listener above.
  }
});

micToggleBtn.addEventListener("click", async () => {
  if (pausedByLeader) return;
  micToggleBtn.disabled = true;
  micToggleBtn.textContent = isMicActive() ? "Stopping…" : "Requesting access…";
  try {
    await toggleMicrophone();
  } catch {
    // Error already surfaced via EVENTS.MIC_ERROR listener above.
  }
});

if (startAllBtn) {
  startAllBtn.addEventListener("click", async () => {
    if (captureBusy || pausedByLeader) return;

    captureBusy = true;
    startAllBtn.disabled = true;
    startAllBtn.textContent = "Working…";

    try {
      if (isCameraActive() && isMicActive()) {
        stopMicrophone();
        stopCamera();
      } else {
        if (!isCameraActive()) {
          try {
            await toggleCamera();
          } catch {
            // Surfaced by the camera error listener.
          }
        }
        if (!isMicActive()) {
          try {
            await toggleMicrophone();
          } catch {
            // Surfaced by the microphone error listener.
          }
        }
      }
    } finally {
      captureBusy = false;
      startAllBtn.disabled = pausedByLeader;
      updateStartAll();
    }
  });
}

if (copyDiagnosticsBtn) {
  copyDiagnosticsBtn.addEventListener("click", async () => {
    const buildTag = document.getElementById("build-tag")?.textContent ?? "";
    const log = [...eventLog.querySelectorAll(".log-entry")]
      .reverse()
      .map((entry) => entry.innerText.replace(/\s+/g, " ").trim());

    const report = [
      `VoiceShield ${buildTag}`,
      `Time: ${new Date().toISOString()}`,
      `Camera: ${isCameraActive() ? "on" : "off"}`,
      `Microphone: ${isMicActive() ? "on" : "off"}`,
      `Gate: ${gateStatus.textContent}`,
      `Reason: ${gateReason.textContent}`,
      `Confidence: ${confidenceValue.textContent}`,
      `Sync: ${logicSync.querySelector(".logic-term__value")?.textContent ?? "—"}`,
      "",
      ...log,
    ].join("\n");

    try {
      await navigator.clipboard.writeText(report);
      copyStatus.textContent = "Copied";
    } catch {
      copyStatus.textContent = "Copy failed";
    }

    setTimeout(() => {
      copyStatus.textContent = "";
    }, 2500);
  });
}

// --- Module 1 boot sequence ---
async function boot() {
  log.info("Dashboard shell ready.");

  const buildTag = document.getElementById("build-tag");
  const manifestVersion = globalThis.chrome?.runtime?.getManifest?.()?.version;
  if (buildTag && manifestVersion) {
    buildTag.textContent = `v${manifestVersion}`;
  }

  bindVideoElement(webcamVideo);
  bindCanvasElement(landmarkCanvas);
  bindVadCanvasElement(waveformCanvas);

  setReadiness(readinessCamera, "off", "Off");
  setReadiness(readinessMic, "off", "Off");
  setReadiness(readinessModel, "off", "Not loaded");
  updateStartAll();
  renderReason();

  setPipelineState("idle", "Calibration console");
  appendLogEntry("VoiceShield ready. Start the camera and microphone to begin.", "system");

  // Load any saved sensitivity settings before anything else reads a
  // threshold, so the very first evaluate() uses the person's saved values.
  await initSettingsPanel();

  // Automatic calibration: loads the saved profile, renders the calibration
  // card, and samples the room once capture starts.
  await initCalibrationPanel();

  // React to changes made in another context (e.g. a running Meet tab).
  initSettingsSync();

  // The decision engine runs for the whole session. it emits an initial
  // MUTED reading immediately, then re-evaluates on every metrics update.
  startDecisionEngine();

  // Expose this tab's engine state to the toolbar popup (via the background
  // service worker). a remote control, so the popup can stay lightweight.
  initSessionBridge("dashboard");

  // Pause this tab's capture whenever a Meet tab owns the engine, so two
  // camera/mic captures never run at the same time.
  initLeaderWatch();
}

document.addEventListener("DOMContentLoaded", () => {
  boot();
});



