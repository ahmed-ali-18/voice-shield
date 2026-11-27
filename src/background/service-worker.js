/**
 * VoiceShield — Background Service Worker
 *
 * Responsibilities:
 *   1. Act as the message router for the toolbar popup: the popup is a
 *      *remote control* that must never host the engine itself (a popup is
 *      killed on blur, which would tear down webcam/mic streams). It asks
 *      this worker for the state of every running engine session (dashboard
 *      tab and/or Google Meet tabs) and routes control commands to them.
 *   2. Open (or focus) the persistent dashboard tab on demand.
 *
 * The Google Meet integration (src/integrations/google-meet/) is a
 * manifest-declared content script that auto-injects into meet.google.com/*
 * independently of this file — see docs/google-meet-integration.md. Each
 * engine host reports through utils/session-bridge.js, which is the tab
 * side of the VS_GET_STATE / VS_COMMAND protocol.
 */

import {
  resolveLeaderClaim,
  LEADER_STORAGE_KEY,
} from "../utils/leader-election.js";

const DASHBOARD_PATH = "src/ui/dashboard.html";
const MEET_URL_PATTERN = "https://meet.google.com/*";
const TAB_TIMEOUT_MS = 1500;
const LEADER_PING_TIMEOUT_MS = 800;

// --- single-owner leadership ------------------------------------------------

function leaderStorage() {
  // chrome.storage.session (Chrome 102+) is worker-only, which is exactly
  // what we want: content scripts must go through this worker to claim.
  return chrome.storage.session ?? chrome.storage.local;
}

async function readLeader() {
  try {
    const result = await leaderStorage().get(LEADER_STORAGE_KEY);
    return result?.[LEADER_STORAGE_KEY] ?? null;
  } catch {
    return null;
  }
}

async function writeLeader(leader) {
  try {
    const store = leaderStorage();
    if (leader) await store.set({ [LEADER_STORAGE_KEY]: leader });
    else await store.remove(LEADER_STORAGE_KEY);
  } catch {
    // Leadership is an optimization for correctness of capture ownership; a
    // storage failure must not break the call engine itself.
  }
}

async function isLeaderAlive(leader, currentTabId) {
  if (!leader || typeof leader.tabId !== "number") return false;
  // A suspended tab has no engine; it must not block a different Meet call
  // from taking ownership. It still holds the record so the dashboard stays
  // paused for the call the user suspended.
  if (leader.suspended === true) return false;
  if (leader.tabId === currentTabId) return true;

  try {
    await chrome.tabs.get(leader.tabId);
  } catch {
    return false;
  }

  const reply = await askTab(
    leader.tabId,
    { vsType: "VS_GET_STATE" },
    LEADER_PING_TIMEOUT_MS
  );
  return Boolean(reply?.ok && reply.state?.inCall);
}

async function handleLeaderClaim(sender) {
  const tabId = sender.tab?.id;
  if (typeof tabId !== "number") return { ok: false, error: "No sender tab." };

  const existing = await readLeader();
  let base = null;
  if (existing) {
    if (existing.tabId === tabId) base = existing;
    else if (await isLeaderAlive(existing, tabId)) base = existing;
  }

  // A leader confirmed alive by the liveness probe must never lose ownership
  // merely because its claimedAt is old: it claims once at join and does not
  // re-claim. Staleness is only a fallback when there is no confirmed owner.
  const { isLeader, leader } = resolveLeaderClaim(base, tabId, Date.now(), {
    staleMs:
      base && base.tabId !== tabId ? Number.POSITIVE_INFINITY : undefined,
  });
  if (isLeader) {
    await writeLeader({
      ...leader,
      host: "google-meet",
      url: sender.tab?.url ?? "",
    });
  }
  return { ok: true, isLeader, leader };
}

async function handleLeaderRelease(sender) {
  const existing = await readLeader();
  if (existing && existing.tabId === sender.tab?.id) await writeLeader(null);
  return { ok: true };
}

async function handleLeaderSuspend(sender) {
  const existing = await readLeader();
  if (existing && existing.tabId === sender.tab?.id) {
    await writeLeader({ ...existing, suspended: true });
  }
  return { ok: true };
}

async function handleGetLeader() {
  const leader = await readLeader();
  if (!leader) return { ok: true, leader: null };

  // A closed/crashed tab must not pause the dashboard forever. `tabs.get`
  // catches the common close/crash case; a hung but open tab is cleared by a
  // later claim's deeper liveness probe.
  try {
    await chrome.tabs.get(leader.tabId);
  } catch {
    await writeLeader(null);
    return { ok: true, leader: null };
  }

  return { ok: true, leader };
}

// Serialize claims: two tabs claiming in the same tick must not both win the
// read-modify-write race.
let leaderClaimQueue = Promise.resolve();
function withLeaderLock(task) {
  const next = leaderClaimQueue.then(task, task);
  leaderClaimQueue = next.catch(() => {});
  return next;
}

async function openOrFocusDashboard() {
  const dashboardUrl = chrome.runtime.getURL(DASHBOARD_PATH);

  const existingTabs = await chrome.tabs.query({ url: dashboardUrl });

  if (existingTabs.length > 0) {
    const tab = existingTabs[0];
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return;
  }

  await chrome.tabs.create({ url: dashboardUrl });
}

/** Send a message to a tab; resolve with the response or null on failure/timeout. */
function askTab(tabId, message, timeoutMs = TAB_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response ?? null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/** Every engine host: the dashboard tab (if open) + Meet tabs currently in a call. */
async function findSessions() {
  const sessions = [];

  const dashTabs = await chrome.tabs.query({ url: chrome.runtime.getURL(DASHBOARD_PATH) });
  for (const tab of dashTabs) {
    const reply = await askTab(tab.id, { vsType: "VS_GET_STATE" });
    if (reply?.ok) {
      sessions.push({ kind: "dashboard", tabId: tab.id, ...reply.state });
    } else {
      // Tab exists but no bridge responds — it's running the old build and
      // needs a manual reload. Surface that instead of silently dropping it.
      sessions.push({ kind: "dashboard", tabId: tab.id, stale: true });
    }
  }

  const meetTabs = await chrome.tabs.query({ url: MEET_URL_PATTERN });
  for (const tab of meetTabs) {
    const reply = await askTab(tab.id, { vsType: "VS_GET_STATE" });
    if (reply?.ok && reply.state?.inCall) {
      sessions.push({ kind: "meet", tabId: tab.id, ...reply.state });
    }
  }

  return sessions;
}

/**
 * The session the popup's control buttons act on: the leader's Meet tab first,
 * then any active Meet call, then the dashboard.
 */
function pickPrimary(sessions, leader) {
  if (leader) {
    const leaderSession = sessions.find((s) => s.tabId === leader.tabId);
    if (leaderSession) return leaderSession;
  }
  return sessions.find((s) => s.kind === "meet") ?? sessions.find((s) => s.kind === "dashboard") ?? null;
}

async function handleGetState() {
  const [sessions, leader] = await Promise.all([findSessions(), readLeader()]);
  return { ok: true, sessions, leader };
}

async function handleCommand(message) {
  const [sessions, leader] = await Promise.all([findSessions(), readLeader()]);
  const primary = pickPrimary(sessions, leader);
  if (!primary) {
    return { ok: false, error: "No VoiceShield session is running. Open the dashboard first." };
  }
  return askTab(primary.tabId, { vsType: "VS_COMMAND", command: message.command });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.vsType === "VS_OPEN_DASHBOARD") {
    openOrFocusDashboard();
    sendResponse({ ok: true });
    return false;
  }
  if (message?.vsType === "VS_GET_STATE") {
    handleGetState().then(sendResponse);
    return true; // async
  }
  if (message?.vsType === "VS_COMMAND") {
    handleCommand(message).then(sendResponse);
    return true; // async
  }
  if (message?.vsType === "VS_LEADER_CLAIM") {
    withLeaderLock(() => handleLeaderClaim(sender)).then(sendResponse);
    return true; // async
  }
  if (message?.vsType === "VS_LEADER_RELEASE") {
    withLeaderLock(() => handleLeaderRelease(sender)).then(sendResponse);
    return true; // async
  }
  if (message?.vsType === "VS_LEADER_SUSPEND") {
    withLeaderLock(() => handleLeaderSuspend(sender)).then(sendResponse);
    return true; // async
  }
  if (message?.vsType === "VS_GET_LEADER") {
    handleGetLeader().then(sendResponse);
    return true; // async
  }
  return false;
});

// A closed leader tab must release ownership immediately, not after a standby
// tab's next 5s poll (which would still be fine, but this is cleaner).
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const leader = await readLeader();
  if (leader?.tabId === tabId) await writeLeader(null);
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    openOrFocusDashboard();
  }
});
