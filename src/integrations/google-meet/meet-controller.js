import { eventBus } from "../../utils/event-bus.js";
import { createLogger } from "../../utils/logger.js";
import { EVENTS, MIC_STATUS } from "../../utils/constants.js";
import {
  bindVideoElement,
  startCamera,
  stopCamera,
  isCameraActive,
} from "../../camera/camera-controller.js";
import {
  bindCanvasElement as bindVisionCanvas,
  startVision,
  stopVision,
  isVisionRunning,
} from "../../vision/vision-controller.js";
import {
  startMicrophone,
  stopMicrophone,
  isMicActive,
} from "../../audio/audio-controller.js";
import {
  bindCanvasElement as bindVadCanvas,
  startVad,
  stopVad,
  isVadRunning,
} from "../../vad/vad-controller.js";
import { startDecisionEngine, stopDecisionEngine } from "../../decision/decision-controller.js";
import {
  readMuteState,
  syncMuteState,
  resetMuteButtonCache,
  getMuteDiagnostics,
} from "./meet-adapter.js";
import { showBadge, hideBadge, updateBadge, clearBadgeError } from "./meet-ui.js";
import { initSessionBridge, setSessionMeta } from "../../utils/session-bridge.js";
import { loadPersistedThresholds, initSettingsSync } from "../../utils/settings-store.js";
import { createSessionGuard } from "../../utils/session-guard.js";
import { computeSyncAction } from "./meet-sync-policy.js";
import { computeWatchdogAction } from "./watchdog-policy.js";

const log = createLogger("integrations/google-meet/controller");

/**
 * meet-controller.js — orchestrates the core engine inside the Meet tab.
 *
 * Responsibilities:
 *   - session lifecycle with a generation token (VS-04): a leave during any
 *     async startup step cannot leave live tracks behind;
 *   - detection-availability policy (VS-05): release control if the pipeline
 *     never starts, fail closed once if it dies mid-call, and offer Suspend;
 *   - latch/dedupe mute syncing (VS-07): one click per desired transition,
 *     manual overrides respected until the decision changes;
 *   - hidden-tab and leader hooks (VS-08/VS-12).
 *
 * No Meet DOM selectors live here — they are all in meet-adapter.js.
 */

const CLICK_VERIFY_DELAY_MS = 400;
const BADGE_MIN_INTERVAL_MS = 200;
const STARTUP_HEALTH_TIMEOUT_MS = 8000;
const HEALTH_POLL_MS = 500;
const SYNC_BACKOFF_MS = 1000;
const STANDBY_POLL_MS = 5000;

let running = false;
let suspended = false;
let syncEnabled = false;
let isLeader = true;

const sessionGuard = createSessionGuard();
let sessionToken = 0;

let hiddenVideo = null;
let hiddenFaceCanvas = null;
let hiddenWaveformCanvas = null;

let lastDesiredMicStatus = null;
let lastProcessedMicStatus = null;
let lastAppliedMuted = null;
let actualMutedState = null;
let lastSyncWarmup = false;
let manualOverrideMicStatus = null;
let syncInFlight = false;
let pendingDesired = null;
let pendingForce = false;
let lastProgrammaticClickAt = -Infinity;
let lastBadgeAt = 0;
let syncBackoffUntil = 0;
let lastSyncFailedAt = -Infinity;
let didApplyMute = false;
let adapterFailureCount = 0;
let adapterErrorShown = false;
let preEngineMutedState = null;

let healthPoll = null;
let startupTimer = null;
let standbyPoll = null;
let watchdogInterval = null;
let unsubscribeDecision = null;
let visionStartPromise = null;

// --- session lifecycle -----------------------------------------------------

function createHiddenCaptureSurface() {
  const container = document.createElement("div");
  container.setAttribute("data-voiceshield", "hidden-capture");
  Object.assign(container.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "2px",
    height: "2px",
    overflow: "hidden",
    opacity: "0.01",
    pointerEvents: "none",
    zIndex: "-1",
  });

  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;

  const faceCanvas = document.createElement("canvas");
  const waveformCanvas = document.createElement("canvas");

  container.append(video, faceCanvas, waveformCanvas);
  document.body.appendChild(container);

  return { container, video, faceCanvas, waveformCanvas };
}

function removeHiddenCaptureSurface() {
  // Remove every surface, not just the first: a raced startup can leave an
  // orphan behind (and the first match may not be the current session's).
  document
    .querySelectorAll('[data-voiceshield="hidden-capture"]')
    .forEach((existing) => existing.remove());
}

function stillCurrent(token) {
  if (running && token === sessionToken && sessionGuard.isCurrent(token)) return true;

  // Only tear down if this token still owns the current session, or if the
  // session has ended (sessionToken === 0) and a just-resolved startup may
  // have left a fresh stream behind. A newer session must never be torn down
  // by a stale startup.
  if (sessionToken === 0 || token === sessionToken) {
    teardownSession({ reason: "startup-cancelled", keepSuspended: suspended });
  }
  return false;
}

function clearHealthWatch() {
  if (healthPoll !== null) {
    clearInterval(healthPoll);
    healthPoll = null;
  }
  if (startupTimer !== null) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
}

function clearStandbyPoll() {
  if (standbyPoll !== null) {
    clearInterval(standbyPoll);
    standbyPoll = null;
  }
}

function publishMeetMic() {
  const known = actualMutedState !== null && actualMutedState !== undefined;
  const desiredMuted = lastDesiredMicStatus === MIC_STATUS.MUTED;
  const diverged =
    known && lastDesiredMicStatus !== null && actualMutedState !== desiredMuted;

  setSessionMeta({
    meetMicMuted: known ? actualMutedState : null,
    meetMicKnown: known,
    meetMicDiverged: diverged,
  });
}

function resetSyncState() {
  lastDesiredMicStatus = null;
  lastProcessedMicStatus = null;
  lastAppliedMuted = null;
  actualMutedState = null;
  lastSyncWarmup = false;
  manualOverrideMicStatus = null;
  syncInFlight = false;
  pendingDesired = null;
  pendingForce = false;
  lastProgrammaticClickAt = -Infinity;
  lastBadgeAt = 0;
  syncBackoffUntil = 0;
  lastSyncFailedAt = -Infinity;
  didApplyMute = false;
  adapterFailureCount = 0;
  adapterErrorShown = false;
}

function teardownSession({ reason = "left", keepSuspended = false } = {}) {
  const wasRunning = running;
  running = false;
  sessionGuard.cancel();
  sessionToken = 0;
  clearHealthWatch();
  clearStandbyPoll();

  if (unsubscribeDecision) {
    unsubscribeDecision();
    unsubscribeDecision = null;
  }

  stopVad();
  stopMicrophone();
  stopVision();
  stopCamera();
  stopDecisionEngine();

  hideBadge();
  removeHiddenCaptureSurface();
  resetMuteButtonCache();

  hiddenVideo = null;
  hiddenFaceCanvas = null;
  hiddenWaveformCanvas = null;
  preEngineMutedState = null;
  if (!keepSuspended) suspended = false;
  resetSyncState();
  setSessionMeta({
    inCall: keepSuspended ? true : false,
    suspended,
    isLeader,
    meetMicMuted: null,
    meetMicKnown: false,
    meetMicDiverged: false,
  });

  if (wasRunning) log.info(`Session torn down (${reason}).`);
}

// --- leader / standby ------------------------------------------------------

function sendRuntimeMessage(message, timeoutMs = 1500) {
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

async function claimLeadership() {
  const reply = await sendRuntimeMessage({ vsType: "VS_LEADER_CLAIM" });
  // A missing worker (old build) must not brick the engine: default to leader.
  return reply?.ok ? reply.isLeader !== false : true;
}

function releaseLeadership() {
  sendRuntimeMessage({ vsType: "VS_LEADER_RELEASE" }, 500);
}

function enterStandby(token) {
  isLeader = false;
  setSessionMeta({ isLeader: false, inCall: true, meetMicKnown: false });
  showBadge();
  updateBadge({ statusText: "standby — engine active in another tab" });
  log.info("Another tab owns the camera/mic — standing by.");

  clearStandbyPoll();
  standbyPoll = setInterval(async () => {
    if (!running || token !== sessionToken) {
      clearStandbyPoll();
      return;
    }
    isLeader = await claimLeadership();
    if (!isLeader || !running || token !== sessionToken) return;
    clearStandbyPoll();
    setSessionMeta({ isLeader: true });
    log.info("Leadership acquired — starting the engine.");
    await startEngine(token);
  }, STANDBY_POLL_MS);
}

// --- pipeline health -------------------------------------------------------

function pipelineHealthy() {
  return isCameraActive() && isVisionRunning() && isMicActive() && isVadRunning();
}

function reportError(message) {
  updateBadge({ error: message });
  setSessionMeta({ lastError: message });
  eventBus.emit(EVENTS.ADAPTER_ERROR, { message });
  log.warn(message);
}

function clearError() {
  clearBadgeError();
  setSessionMeta({ lastError: null });
}

async function forceMuteNow() {
  try {
    const result = await syncMuteState(false);
    if (result.changed) {
      lastProgrammaticClickAt = performance.now();
      didApplyMute = true;
    }
    if (result.synced) lastAppliedMuted = true;
    return result;
  } catch (error) {
    log.error("Force-mute failed", error);
    return { synced: false, reason: "exception" };
  }
}

async function handlePipelineLoss(message) {
  if (!running || suspended) return;

  if (!syncEnabled) {
    // Startup failure: we never took control, so never mute the call.
    reportError(`Detection unavailable — VoiceShield is not controlling your mic. ${message}`);
    return;
  }

  // Mid-call loss: fail closed first, then stop syncing and tell the user.
  // queueSync coalesces with any in-flight click, so this cannot double-toggle.
  syncEnabled = false;
  queueSync(MIC_STATUS.MUTED, { force: true });
  reportError(`Detection lost — your mic is muted. ${message}`);
}

function handlePipelineError(detail) {
  if (!running) return;
  handlePipelineLoss(detail?.message ?? "Detection pipeline error.");
}

function enableSync() {
  if (syncEnabled || suspended) return;
  syncEnabled = true;
  clearError();
  log.info("Detection pipeline healthy — mute sync enabled.");
  setSessionMeta({ isLeader });
  if (lastDesiredMicStatus) queueSync(lastDesiredMicStatus);
}

function beginHealthWatch(token) {
  clearHealthWatch();

  startupTimer = setTimeout(() => {
    if (!running || token !== sessionToken || suspended) return;
    if (!pipelineHealthy()) {
      reportError(
        "Detection unavailable — VoiceShield is not controlling your mic. Grant camera and microphone access, then rejoin the call."
      );
    }
    startupTimer = null;
  }, STARTUP_HEALTH_TIMEOUT_MS);

  // Keep polling for the whole call: it enables sync when the pipeline first
  // becomes healthy and allows recovery after a popup-driven device restart.
  healthPoll = setInterval(() => {
    if (!running || token !== sessionToken || suspended) {
      clearHealthWatch();
      return;
    }
    if (!pipelineHealthy()) return;
    if (startupTimer !== null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    enableSync();
  }, HEALTH_POLL_MS);
}

// --- hidden-tab watchdog ---------------------------------------------------

/**
 * Detects a manual Meet mute change at 1 Hz (cheap; no per-frame DOM reads)
 * and arms the override so the visible watchdog does not re-enforce over the
 * user. The override clears on the next decision change.
 */
function refreshManualOverride() {
  if (!running || suspended || !syncEnabled || !lastDesiredMicStatus) return;
  if (manualOverrideMicStatus !== null) return;
  if (performance.now() - lastProgrammaticClickAt <= CLICK_VERIFY_DELAY_MS) return;
  // A failed/unverified click is OUR failure, not a user override. Arming here
  // would latch auto-sync off and leave the mic in the wrong state.
  if (performance.now() - lastSyncFailedAt <= 2000) return;

  const actualMuted = readMuteState();
  if (actualMuted === null) return;

  actualMutedState = actualMuted;
  publishMeetMic();

  const desiredMuted = lastDesiredMicStatus === MIC_STATUS.MUTED;
  if (actualMuted !== desiredMuted) {
    manualOverrideMicStatus = lastDesiredMicStatus;
    lastAppliedMuted = actualMuted;
    log.info("Manual mute override detected — holding until the decision changes.");
  }
}

function runWatchdog() {
  if (typeof document === "undefined") return;

  refreshManualOverride();

  const { action } = computeWatchdogAction({
    running,
    hidden: document.hidden === true,
    controlActive: syncEnabled && !suspended,
    isLeader,
    manualOverrideMicStatus,
    lastDecisionMicStatus: lastDesiredMicStatus,
  });

  if (action === "force-mute") {
    queueSync(MIC_STATUS.MUTED, { force: true });
  } else if (action === "re-enforce" && lastDesiredMicStatus) {
    queueSync(lastDesiredMicStatus, { force: true });
  }
}

function handleVisibilityChange() {
  runWatchdog();
}

function startWatchdog() {
  if (watchdogInterval !== null) return;
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  watchdogInterval = setInterval(runWatchdog, 1000);
}

// --- mute sync -------------------------------------------------------------

function updateBadgeThrottled(micStatus) {
  const now = performance.now();
  if (now - lastBadgeAt < BADGE_MIN_INTERVAL_MS) return;
  lastBadgeAt = now;
  updateBadge({ micStatus, actualMuted: actualMutedState, warming: lastSyncWarmup });
  setSessionMeta({ diagnostics: getMuteDiagnostics() });
}

function queueSync(desired, { force = false } = {}) {
  if (!running || suspended) return;
  if (!force && !syncEnabled) return;

  if (syncInFlight) {
    pendingDesired = desired;
    pendingForce = pendingForce || force;
    return;
  }

  syncInFlight = true;
  runSync(desired, force)
    .catch((error) => log.error("Mute sync failed", error))
    .finally(() => {
      syncInFlight = false;
      const next = pendingDesired;
      const nextForce = pendingForce;
      pendingDesired = null;
      pendingForce = false;
      if (next) queueSync(next, { force: nextForce });
    });
}

async function runSync(desired, force) {
  if (!force && performance.now() < syncBackoffUntil) {
    const waitMs = Math.max(0, syncBackoffUntil - performance.now()) + 20;
    setTimeout(() => {
      if (lastDesiredMicStatus === desired) queueSync(desired);
    }, waitMs);
    return;
  }

  const actualMuted = readMuteState();
  actualMutedState = actualMuted;
  publishMeetMic();

  if (actualMuted === null) {
    adapterFailureCount += 1;
    if (adapterFailureCount >= 3 && !adapterErrorShown) {
      adapterErrorShown = true;
      reportError(
        "Could not identify Meet's microphone control. The page may have changed; rejoin the call to retry."
      );
    }
    updateBadgeThrottled(desired);
    return;
  }
  adapterFailureCount = 0;

  const clickInFlight =
    performance.now() - lastProgrammaticClickAt <= CLICK_VERIFY_DELAY_MS;

  // A decision change can arrive just after our own click. If the read-back
  // has not settled, retry once after the verify window instead of clicking
  // twice (two toggles cancel each other out).
  if (!force && clickInFlight) {
    const desiredMuted = desired === MIC_STATUS.MUTED;
    if (actualMuted !== null && actualMuted !== desiredMuted) {
      setTimeout(() => {
        if (lastDesiredMicStatus === desired) queueSync(desired);
      }, CLICK_VERIFY_DELAY_MS);
    }
    updateBadgeThrottled(desired);
    return;
  }

  if (!force) {
    const action = computeSyncAction({
      actualMuted,
      lastAppliedMuted,
      desiredMicStatus: desired,
      overrideMicStatus: manualOverrideMicStatus,
      clickInFlight: false,
    });

    if (action === "noop") {
      updateBadgeThrottled(desired);
      return;
    }
    if (action === "arm-override") {
      manualOverrideMicStatus = desired;
      lastAppliedMuted = actualMuted;
      log.info("Manual mute override detected — pausing auto-sync until the decision changes.");
      updateBadgeThrottled(desired);
      return;
    }
    if (action === "clear-override") {
      manualOverrideMicStatus = null;
      log.info("Decision changed — resuming mute-button auto-sync.");
    }
  }

  if (actualMuted !== null && actualMuted === (desired === MIC_STATUS.MUTED)) {
    lastAppliedMuted = actualMuted;
    updateBadgeThrottled(desired);
    return;
  }

  const result = await syncMuteState(desired === MIC_STATUS.ACTIVE);
  if (result.changed) {
    lastProgrammaticClickAt = performance.now();
    didApplyMute = true;
  }

  if (result.synced) {
    lastAppliedMuted = desired === MIC_STATUS.MUTED;
    lastSyncFailedAt = -Infinity;
    adapterFailureCount = 0;
    if (adapterErrorShown) {
      adapterErrorShown = false;
      clearError();
    }
  } else {
    lastSyncFailedAt = performance.now();
    if (result.reason === "click-failed" || result.reason === "control-not-found") {
      // Consume the divergence so computeSyncAction does not mistake our own
      // failed click for a manual user override.
      lastAppliedMuted = actualMuted;
    }
    if (result.reason === "read-back-mismatch") {
      // One retry is allowed after the backoff; never a per-frame click storm.
      syncBackoffUntil = performance.now() + SYNC_BACKOFF_MS;
      log.warn("Mute-button click did not read back as expected — backing off briefly.");
    }
  }

  updateBadgeThrottled(desired);
  eventBus.emit(EVENTS.ADAPTER_MUTE_SYNCED, { micStatus: desired, ...result });
}

function handleDecisionUpdated({ micStatus, syncWarmup }) {
  if (!running || suspended) return;

  lastSyncWarmup = syncWarmup === true;
  lastDesiredMicStatus = micStatus;

  if (!syncEnabled) {
    updateBadgeThrottled(micStatus);
    return;
  }

  // Only act on a decision change. While the decision is unchanged, a manual
  // click is respected without polling the DOM on every frame; the watchdog's
  // 1 Hz refresh arms the override so the visible policy does not re-enforce.
  if (micStatus === lastProcessedMicStatus) {
    updateBadgeThrottled(micStatus);
    return;
  }

  lastProcessedMicStatus = micStatus;
  manualOverrideMicStatus = null;
  // Accept the real state at the decision boundary: a user change from the
  // previous decision must not be mistaken for something to preserve. The new
  // decision is a new instruction and is enforced below.
  lastAppliedMuted = readMuteState();
  actualMutedState = lastAppliedMuted;
  publishMeetMic();
  queueSync(micStatus);
}

// --- startup ---------------------------------------------------------------

function ensureVision() {
  if (isVisionRunning()) return Promise.resolve();
  if (!visionStartPromise) {
    visionStartPromise = startVision().finally(() => {
      visionStartPromise = null;
    });
  }
  return visionStartPromise;
}

function ensureVad() {
  if (!isMicActive() || isVadRunning()) return;
  try {
    startVad();
  } catch (error) {
    log.error("VAD failed to start", error);
    reportError(`Voice activity detection unavailable. ${error?.message ?? ""}`.trim());
  }
}

async function startEngine(token) {
  // A standby takeover or a delayed join must not start a surface in a session
  // that has already been replaced.
  if (!stillCurrent(token)) return;

  // Clear any orphan surface from a superseded startup before creating ours.
  removeHiddenCaptureSurface();
  const surface = createHiddenCaptureSurface();
  hiddenVideo = surface.video;
  hiddenFaceCanvas = surface.faceCanvas;
  hiddenWaveformCanvas = surface.waveformCanvas;

  bindVideoElement(hiddenVideo);
  bindVisionCanvas(hiddenFaceCanvas);
  bindVadCanvas(hiddenWaveformCanvas);

  preEngineMutedState = readMuteState();
  actualMutedState = preEngineMutedState;
  publishMeetMic();
  showBadge({ onSuspend: handleSuspend });
  updateBadge({ statusText: "starting…" });
  setSessionMeta({ isLeader, suspended: false });

  await loadPersistedThresholds();
  if (!stillCurrent(token)) return;

  startDecisionEngine();
  unsubscribeDecision = eventBus.on(EVENTS.DECISION_UPDATED, handleDecisionUpdated);
  beginHealthWatch(token);

  try {
    await startCamera();
  } catch (error) {
    // startCamera already emitted CAMERA_ERROR; handlePipelineError shows the
    // startup error. Nothing here may mute the call.
    log.error("Camera failed to start in Meet tab", error);
  }
  if (!stillCurrent(token)) return;

  try {
    await ensureVision();
  } catch (error) {
    log.error("Vision failed to start in Meet tab", error);
  }
  if (!stillCurrent(token)) return;

  try {
    await startMicrophone();
  } catch (error) {
    log.error("Microphone failed to start in Meet tab", error);
  }
  if (!stillCurrent(token)) return;

  ensureVad();
  if (!stillCurrent(token)) return;

  if (pipelineHealthy()) enableSync();
}

async function handleMeetingJoined() {
  if (running) return;

  running = true;
  suspended = false;
  syncEnabled = false;
  isLeader = true;
  sessionToken = sessionGuard.begin();
  const token = sessionToken;

  log.info("Meeting joined — claiming engine ownership.");
  isLeader = await claimLeadership();
  if (!stillCurrent(token)) return;

  if (!isLeader) {
    enterStandby(token);
    return;
  }

  await startEngine(token);
}

function handleMeetingLeft() {
  // Release even after a suspend: the tab is no longer controlling the call,
  // and a suspended tab reporting inCall would otherwise look alive to the
  // worker's liveness probe and block every other tab/dashboard forever.
  releaseLeadership();

  if (!running) {
    clearStandbyPoll();
    suspended = false;
    setSessionMeta({ inCall: false, suspended: false, isLeader });
    return;
  }

  teardownSession({ reason: "meeting-left" });
}

async function handleSuspend() {
  if (!running || suspended) return;
  suspended = true;
  syncEnabled = false;

  // Capture the sync bookkeeping before teardown resets it. We only restore a
  // mute state if VoiceShield actually changed it; a startup failure that
  // never took control must leave Meet untouched (D-04).
  const restore = {
    muted: preEngineMutedState,
    applied: didApplyMute,
    expected: lastAppliedMuted,
  };
  const wasSyncing = syncInFlight;

  teardownSession({ reason: "suspended", keepSuspended: true });
  setSessionMeta({ suspended: true, isLeader, inCall: true });
  // Keep the record (the dashboard should stay paused for this call) but mark
  // it not-alive so a different Meet tab can still take ownership.
  sendRuntimeMessage({ vsType: "VS_LEADER_SUSPEND" }, 500);

  // Let an in-flight click/read-back settle before reading the state back.
  if (wasSyncing) await new Promise((resolve) => setTimeout(resolve, 250));

  if (!restore.applied || restore.muted === null) {
    log.info("VoiceShield suspended without changing Meet's mute state.");
    actualMutedState = readMuteState();
    publishMeetMic();
    return;
  }

  const current = readMuteState();
  if (restore.expected !== null && current !== null && current !== restore.expected) {
    log.info("Meet's mute state changed outside VoiceShield; not restoring on suspend.");
    return;
  }

  try {
    const result = await syncMuteState(!restore.muted);
    if (result.synced) {
      log.info("VoiceShield suspended; restored Meet's pre-session mute state.");
    } else {
      log.warn("VoiceShield suspended, but could not restore Meet's prior mute state.");
    }
  } catch (error) {
    log.warn("Could not restore the pre-session mute state on suspend", error);
  }

  actualMutedState = readMuteState();
  publishMeetMic();
}

export function initMeetController() {
  eventBus.on(EVENTS.MEETING_JOINED, handleMeetingJoined);
  eventBus.on(EVENTS.MEETING_LEFT, handleMeetingLeft);

  eventBus.on(EVENTS.CAMERA_ERROR, (detail) => {
    stopVision();
    handlePipelineError(detail);
  });
  eventBus.on(EVENTS.MIC_ERROR, (detail) => {
    stopVad();
    handlePipelineError(detail);
  });
  eventBus.on(EVENTS.VISION_ERROR, handlePipelineError);
  eventBus.on(EVENTS.VAD_ERROR, handlePipelineError);

  eventBus.on(EVENTS.CAMERA_STOPPED, () => {
    if (!running || suspended) return;
    stopVision();
    handlePipelineLoss("The analysis camera was stopped.");
  });
  eventBus.on(EVENTS.MIC_STOPPED, () => {
    if (!running || suspended) return;
    stopVad();
    handlePipelineLoss("The analysis microphone was stopped.");
  });

  // Popup-driven restarts: CAMERA_READY / MIC_READY only fire when a device
  // actually started, so these also act as recovery hooks.
  eventBus.on(EVENTS.CAMERA_READY, () => {
    if (!running || suspended) return;
    ensureVision().catch((error) => log.error("Vision restart failed", error));
  });
  eventBus.on(EVENTS.MIC_READY, () => {
    if (!running || suspended) return;
    ensureVad();
  });

  initSessionBridge("meet");
  initSettingsSync();
  setSessionMeta({ isLeader: true });
  startWatchdog();
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", releaseMeetLeadershipOnUnload);
  }
  log.info("Meet controller ready, waiting for a call.");
}

// Export for the background-pagehide best-effort hook and tests.
export function releaseMeetLeadershipOnUnload() {
  releaseLeadership();
  // Only fail closed if we were actually controlling the call; a startup
  // failure must never click Meet's mute.
  if (running && !suspended && syncEnabled) forceMuteNow();
}
