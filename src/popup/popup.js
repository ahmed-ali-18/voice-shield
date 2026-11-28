import { createLogger } from "../utils/logger.js";

const log = createLogger("ui/popup");

/**
 * src/popup/popup.js — the toolbar popup is a *remote control*, not the
 * engine host: the detection engine keeps running in the dashboard tab or
 * a Google Meet tab, and this popup queries/commands it through the
 * background service worker (GET_STATE / COMMAND) while it's open.
 */

const REFRESH_INTERVAL_MS = 500;
const STATUS_ORDER = { meet: 0, dashboard: 1 };

let primarySession = null;
let busy = false;

const els = {
  pipelinePill: document.getElementById("pipeline-pill"),
  pipelineLabel: document.getElementById("pipeline-label"),
  gate: document.getElementById("gate"),
  gateStatus: document.getElementById("gate-status"),
  gateReason: document.getElementById("gate-reason"),
  callMicState: document.getElementById("call-mic-state"),
  callMicTag: document.getElementById("call-mic-tag"),
  confidenceFill: document.getElementById("confidence-fill"),
  confidenceValue: document.getElementById("confidence-value"),
  metricFace: document.getElementById("metric-face"),
  metricVoice: document.getElementById("metric-voice"),
  metricSync: document.getElementById("metric-sync"),
  cameraBtn: document.getElementById("camera-btn"),
  micBtn: document.getElementById("mic-btn"),
  dashboardBtn: document.getElementById("dashboard-btn"),
  sessionDashboard: document.getElementById("session-dashboard"),
  sessionDashboardState: document.getElementById("session-dashboard-state"),
  sessionMeet: document.getElementById("session-meet"),
  sessionMeetState: document.getElementById("session-meet-state"),
  statusLine: document.getElementById("status-line"),
};

function sendBackground(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response ?? { ok: false, error: "No response from background." });
      });
    } catch (error) {
      resolve({ ok: false, error: error?.message ?? String(error) });
    }
  });
}

async function fetchSessions() {
  const response = await sendBackground({ vsType: "VS_GET_STATE" });
  if (!response?.ok) {
    return {
      sessions: [],
      leader: null,
      error: response?.error ?? "Background worker unreachable.",
    };
  }
  return {
    sessions: response.sessions ?? [],
    leader: response.leader ?? null,
    error: null,
  };
}

function pickPrimary(sessions, leader) {
  const active = sessions.filter(
    (s) => s.engineReady && (s.inCall || s.source === "dashboard")
  );

  if (leader) {
    const leaderSession = active.find((s) => s.tabId === leader.tabId);
    if (leaderSession) return leaderSession;
  }

  active.sort((a, b) => (STATUS_ORDER[a.kind] ?? 9) - (STATUS_ORDER[b.kind] ?? 9));
  return active[0] ?? null;
}

function setPill(state, label) {
  els.pipelinePill.dataset.state = state;
  els.pipelineLabel.textContent = label;
}

function setConfidence(value) {
  const pct = Math.round((value ?? 0) * 100);
  els.confidenceFill.style.width = `${pct}%`;
  els.confidenceValue.textContent = `${pct}%`;
}

function setMetric(element, text, isOn) {
  element.dataset.on = String(isOn);
  element.querySelector(".p-metric__value").textContent = text;
}

function reasonFor(session, flags) {
  if (!session) return "Open the dashboard or join a Meet call.";
  if (flags.isStandby) return "Engine active in another tab.";
  if (flags.isSuspended) return "Paused for this call. Rejoin to resume.";
  if (flags.isBlocked) return "Dashboard capture paused for a Meet call.";
  if (session.lastError) return "Detection unavailable.";

  if (
    session.kind === "dashboard" &&
    (!session.cameraActive || !session.micActive)
  ) {
    return "Start analysis capture in the dashboard.";
  }

  if (session.syncWarmup) return "Warming up. Building one second of A/V history.";
  if (session.micStatus === "ACTIVE") return "All three conditions agree. You are being heard.";
  if (!session.faceDetected) return "No face in frame.";
  if (!session.voiceActive) return "Waiting for voice.";
  return "Lips and voice are present, but not yet correlated.";
}

function setCallMic(session, flags) {
  let state = "—";
  let tag = "";
  let tone = "";

  if (session) {
    if (flags.isStandby) {
      tag = "Standby";
    } else if (flags.isSuspended) {
      tag = "Suspended";
    } else if (flags.isBlocked) {
      tag = "Paused";
    } else if (session.meetMicKnown === true) {
      const actualMuted = session.meetMicMuted === true;
      state = actualMuted ? "Off" : "On";
      const desiredMuted = session.micStatus === "MUTED";
      const diverged = actualMuted !== desiredMuted;
      tag = diverged ? "Override" : "In sync";
      tone = diverged ? "warn" : "ok";
    } else if (session.kind === "meet") {
      tag = "Unknown";
    }
  }

  els.callMicState.textContent = state;
  els.callMicState.dataset.tone = tone;
  els.callMicTag.textContent = tag;
  els.callMicTag.dataset.tone = tone;
}

function render(sessions, leader = null) {
  primarySession = pickPrimary(sessions, leader);
  const isStandby =
    primarySession?.kind === "meet" && primarySession.isLeader === false;
  const isSuspended = primarySession?.suspended === true;
  const isBlocked = primarySession?.captureBlocked === true;
  const flags = { isStandby, isSuspended, isBlocked };

  if (!primarySession) {
    setPill("idle", "No session");
  } else if (isStandby) {
    setPill("idle", "Standby");
  } else if (isSuspended) {
    setPill("idle", "Suspended");
  } else if (isBlocked) {
    setPill("idle", "Paused");
  } else if (primarySession.lastError) {
    setPill("error", "Error");
  } else if (
    primarySession.cameraActive ||
    primarySession.micActive ||
    primarySession.visionReady
  ) {
    setPill("active", primarySession.inCall ? "In call" : "Live");
  } else {
    setPill("idle", "Idle");
  }

  let gateState = "Sealed";
  if (!primarySession) gateState = "Sealed";
  else if (isStandby) gateState = "Standby";
  else if (isSuspended) gateState = "Suspended";
  else if (isBlocked) gateState = "Paused";
  else if (primarySession.micStatus === "ACTIVE") gateState = "Open";
  else if (
    primarySession.syncWarmup &&
    primarySession.cameraActive &&
    primarySession.micActive &&
    primarySession.visionReady
  ) {
    gateState = "Warming";
  }

  els.gate.dataset.status =
    gateState === "Open" ? "active" : gateState === "Warming" ? "warming" : "muted";
  els.gateStatus.textContent = gateState;
  els.gateReason.textContent = reasonFor(primarySession, flags);
  setCallMic(primarySession, flags);

  if (!primarySession || isStandby || isSuspended || isBlocked) {
    setConfidence(0);
    setMetric(els.metricFace, "—", false);
    setMetric(els.metricVoice, "—", false);
    setMetric(els.metricSync, "—", false);
  } else {
    setConfidence(primarySession.confidence ?? 0);
    setMetric(
      els.metricFace,
      primarySession.faceDetected ? "Yes" : "No",
      !!primarySession.faceDetected
    );
    setMetric(
      els.metricVoice,
      primarySession.voiceActive ? "Yes" : "No",
      !!primarySession.voiceActive
    );
    if (primarySession.syncWarmup) {
      setMetric(els.metricSync, "Warm", false);
    } else {
      const syncPct = Math.round((primarySession.syncScore ?? 0) * 100);
      setMetric(els.metricSync, `${syncPct}%`, syncPct > 0);
    }
  }

  const hasSession = !!primarySession;
  const controlsDisabled =
    !hasSession || busy || isStandby || isSuspended || isBlocked;
  els.cameraBtn.disabled = controlsDisabled;
  els.micBtn.disabled = controlsDisabled;

  if (hasSession && !busy && !isStandby && !isSuspended && !isBlocked) {
    const isMeet = primarySession.kind === "meet";
    const cameraLabel = isMeet ? "analysis camera" : "camera";
    const micLabel = isMeet ? "analysis mic" : "microphone";
    els.cameraBtn.textContent = `${
      primarySession.cameraActive ? "Stop" : "Start"
    } ${cameraLabel}`;
    els.cameraBtn.classList.toggle("p-btn--active", primarySession.cameraActive);
    els.micBtn.textContent = `${
      primarySession.micActive ? "Stop" : "Start"
    } ${micLabel}`;
    els.micBtn.classList.toggle("p-btn--active", primarySession.micActive);
    const tooltip = isMeet
      ? "Controls VoiceShield's analysis capture. Stopping it mutes your call mic."
      : "";
    els.cameraBtn.title = tooltip;
    els.micBtn.title = tooltip;
  } else {
    els.cameraBtn.textContent = "Analysis camera";
    els.micBtn.textContent = "Analysis mic";
    els.cameraBtn.classList.remove("p-btn--active");
    els.micBtn.classList.remove("p-btn--active");
    els.cameraBtn.title = "";
    els.micBtn.title = "";
  }

  const dashboardSession = sessions.find((s) => s.kind === "dashboard");
  const meetSession = sessions.find((s) => s.kind === "meet");

  els.sessionDashboard.dataset.active = String(
    !!dashboardSession &&
      !dashboardSession.stale &&
      (dashboardSession.cameraActive || dashboardSession.micActive)
  );
  els.sessionDashboardState.textContent = dashboardSession
    ? dashboardSession.stale
      ? "needs reload"
      : dashboardSession.cameraActive || dashboardSession.micActive
        ? "engine live"
        : "open"
    : "not running";

  els.sessionMeet.dataset.active = String(
    !!meetSession && meetSession.isLeader !== false
  );
  els.sessionMeetState.textContent = meetSession
    ? meetSession.isLeader === false
      ? "standby"
      : "in call"
    : "not in call";

  els.statusLine.dataset.tone = "info";
  els.statusLine.style.color = "";

  if (!primarySession) {
    const stale = sessions.some((s) => s.stale);
    const message = stale
      ? "Dashboard runs the old build. Reload that tab, then reopen this popup."
      : "Open the dashboard or join a Meet call.";
    els.statusLine.textContent =
      message === els.gateReason.textContent ? "" : message;
    els.cameraBtn.title = "";
    els.micBtn.title = "";
    return;
  }

  if (isStandby) {
    els.statusLine.textContent = "This tab is on standby. The engine is active in another Meet tab.";
    return;
  }

  if (isSuspended) {
    els.statusLine.textContent = "VoiceShield is paused for this call. Rejoin to resume.";
    return;
  }

  if (isBlocked) {
    els.statusLine.textContent = "Dashboard capture is paused because a Meet call owns the engine.";
    return;
  }

  const errorText = primarySession.lastError ?? "";
  if (errorText) {
    els.statusLine.dataset.tone = "warn";
    els.statusLine.textContent = errorText;
  } else {
    els.statusLine.textContent = "";
  }
}

let refreshing = false;

async function refresh() {
  if (refreshing) return; // the background can take >500ms with several tabs
  refreshing = true;

  try {
    let sessions = [];
    let leader = null;
    let error = null;
    try {
      ({ sessions, leader, error } = await fetchSessions());
    } catch (err) {
      log.warn("Failed to fetch sessions", err);
      error = err?.message ?? String(err);
    }
    if (error && sessions.length === 0) {
      els.statusLine.textContent = error;
      els.statusLine.style.color = "";
    }
    render(sessions, leader);
  } finally {
    refreshing = false;
  }
}

async function runCommand(command) {
  if (busy || !primarySession) return;
  if (primarySession.kind === "meet" && primarySession.isLeader === false) return;
  if (primarySession.suspended === true) return;
  if (primarySession.captureBlocked === true) return;
  busy = true;
  els.cameraBtn.disabled = true;
  els.micBtn.disabled = true;
  try {
    const response = await sendBackground({ vsType: "VS_COMMAND", command });
    if (!response?.ok) {
      els.statusLine.textContent = response?.error ?? "Command failed.";
      els.statusLine.style.color = "";
    }
  } catch (error) {
    els.statusLine.textContent = error?.message ?? String(error);
    els.statusLine.style.color = "";
  }
  busy = false;
  await refresh();
}

els.cameraBtn.addEventListener("click", () => runCommand("toggle-camera"));
els.micBtn.addEventListener("click", () => runCommand("toggle-mic"));

els.dashboardBtn.addEventListener("click", async () => {
  await sendBackground({ vsType: "VS_OPEN_DASHBOARD" });
  window.close();
});

async function boot() {
  log.info("Popup opened.");
  await refresh();
  setInterval(refresh, REFRESH_INTERVAL_MS);
}

boot();

