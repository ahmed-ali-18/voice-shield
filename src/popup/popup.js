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

function render(sessions, leader = null) {
  primarySession = pickPrimary(sessions, leader);
  const isStandby =
    primarySession?.kind === "meet" && primarySession.isLeader === false;
  const isSuspended = primarySession?.suspended === true;
  const isBlocked = primarySession?.captureBlocked === true;

  if (!primarySession) {
    setPill("idle", "NO SESSION");
  } else if (isStandby) {
    setPill("idle", "STANDBY");
  } else if (isSuspended) {
    setPill("idle", "SUSPENDED");
  } else if (isBlocked) {
    setPill("idle", "PAUSED");
  } else if (primarySession.lastError) {
    setPill("error", "ERROR");
  } else if (primarySession.cameraActive || primarySession.micActive || primarySession.visionReady) {
    setPill("active", primarySession.inCall ? "PROTECTING CALL" : "LIVE");
  } else {
    setPill("idle", "IDLE");
  }

  if (!primarySession) {
    els.gate.dataset.status = "muted";
    els.gateStatus.textContent = "MUTED";
    setConfidence(0);
    setMetric(els.metricFace, "-", false);
    setMetric(els.metricVoice, "-", false);
    setMetric(els.metricSync, "-", false);
  } else if (isStandby) {
    els.gate.dataset.status = "muted";
    els.gateStatus.textContent = "STANDBY";
    setConfidence(0);
    setMetric(els.metricFace, "-", false);
    setMetric(els.metricVoice, "-", false);
    setMetric(els.metricSync, "-", false);
  } else if (isSuspended) {
    els.gate.dataset.status = "muted";
    els.gateStatus.textContent = "SUSPENDED";
    setConfidence(0);
    setMetric(els.metricFace, "-", false);
    setMetric(els.metricVoice, "-", false);
    setMetric(els.metricSync, "-", false);
  } else if (isBlocked) {
    els.gate.dataset.status = "muted";
    els.gateStatus.textContent = "PAUSED";
    setConfidence(0);
    setMetric(els.metricFace, "-", false);
    setMetric(els.metricVoice, "-", false);
    setMetric(els.metricSync, "-", false);
  } else {
    const isActive = primarySession.micStatus === "ACTIVE";
    els.gate.dataset.status = isActive ? "active" : "muted";
    els.gateStatus.textContent = primarySession.micStatus ?? "MUTED";
    setConfidence(primarySession.confidence ?? 0);
    setMetric(els.metricFace, primarySession.faceDetected ? "YES" : "no", !!primarySession.faceDetected);
    setMetric(els.metricVoice, primarySession.voiceActive ? "YES" : "no", !!primarySession.voiceActive);
    if (primarySession.syncWarmup) {
      setMetric(els.metricSync, "warm", false);
    } else {
      const syncPct = Math.round((primarySession.syncScore ?? 0) * 100);
      setMetric(els.metricSync, `${syncPct}%`, syncPct > 0);
    }
  }

  const hasSession = !!primarySession;
  els.cameraBtn.disabled = !hasSession || busy || isStandby || isSuspended || isBlocked;
  els.micBtn.disabled = !hasSession || busy || isStandby || isSuspended || isBlocked;
  if (hasSession && !busy) {
    const isMeet = primarySession.kind === "meet";
    const cameraLabel = isMeet ? "Analysis Camera" : "Camera";
    const micLabel = isMeet ? "Analysis Mic" : "Microphone";
    els.cameraBtn.textContent = primarySession.cameraActive ? `Stop ${cameraLabel}` : `Start ${cameraLabel}`;
    els.cameraBtn.classList.toggle("p-btn--active", primarySession.cameraActive);
    els.micBtn.textContent = primarySession.micActive ? `Stop ${micLabel}` : `Start ${micLabel}`;
    els.micBtn.classList.toggle("p-btn--active", primarySession.micActive);
    const tooltip = isMeet
      ? "Controls VoiceShield's analysis capture. Stopping it mutes your call mic."
      : "";
    els.cameraBtn.title = tooltip;
    els.micBtn.title = tooltip;
  }

  const dashboardSession = sessions.find((s) => s.kind === "dashboard");
  const meetSession = sessions.find((s) => s.kind === "meet");

  els.sessionDashboard.dataset.active = String(
    !!dashboardSession && !dashboardSession.stale && (dashboardSession.cameraActive || dashboardSession.micActive)
  );
  els.sessionDashboardState.textContent = dashboardSession
    ? dashboardSession.stale
      ? "needs reload"
      : dashboardSession.cameraActive || dashboardSession.micActive
        ? "engine live"
        : "open"
    : "not running";

  els.sessionMeet.dataset.active = String(!!meetSession);
  els.sessionMeetState.textContent = meetSession
    ? meetSession.isLeader === false
      ? "standby"
      : "in call"
    : "not in call";

  if (!primarySession) {
    const stale = sessions.some((s) => s.stale);
    els.statusLine.textContent = stale
      ? "Dashboard is open but runs the old build — reload that tab (Ctrl+R), then reopen this popup."
      : "Open the dashboard (or join a Meet call) to start the engine.";
    els.statusLine.style.color = "";
    els.cameraBtn.title = "";
    els.micBtn.title = "";
    return;
  }

  if (isStandby) {
    els.statusLine.textContent =
      "This tab is on standby — the engine is active in another Meet tab.";
    els.statusLine.style.color = "";
    return;
  }

  if (isSuspended) {
    els.statusLine.textContent =
      "VoiceShield is suspended for this call. Rejoin to re-enable it.";
    els.statusLine.style.color = "";
    return;
  }

  if (isBlocked) {
    els.statusLine.textContent =
      "Dashboard capture is paused because a Meet call owns the engine.";
    els.statusLine.style.color = "";
    return;
  }

  const errorText = primarySession.lastError ?? "";
  els.statusLine.textContent = errorText;
  els.statusLine.style.color = errorText ? "" : "transparent";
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
