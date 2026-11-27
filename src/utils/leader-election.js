/**
 * utils/leader-election.js — pure first-come-first-served ownership rules.
 *
 * Only one engine host may capture the camera/microphone at a time. The
 * background worker validates liveness (tab exists + still reports inCall)
 * before calling this function; the pure part decides who wins when a live
 * leader already exists.
 *
 * Rules:
 *   - no leader            → the caller wins;
 *   - same tab re-claims   → the caller wins (reload/rejoin);
 *   - a different live tab → the caller is not the leader;
 *   - a leader older than the stale window → the caller wins (defense in depth
 *     if liveness checking is unavailable).
 */

export const LEADER_STORAGE_KEY = "vs_active_leader";
export const LEADER_STALE_MS = 10000;

export function resolveLeaderClaim(existing, tabId, now, { staleMs = LEADER_STALE_MS } = {}) {
  if (!existing || typeof existing.tabId !== "number") {
    return { isLeader: true, leader: { tabId, claimedAt: now } };
  }

  if (existing.tabId === tabId) {
    return { isLeader: true, leader: { ...existing, tabId, claimedAt: now } };
  }

  if (!Number.isFinite(existing.claimedAt) || now - existing.claimedAt > staleMs) {
    return { isLeader: true, leader: { tabId, claimedAt: now } };
  }

  return { isLeader: false, leader: existing };
}
