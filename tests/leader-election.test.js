import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveLeaderClaim,
  LEADER_STALE_MS,
} from "../src/utils/leader-election.js";

test("an empty slot is claimed by the caller", () => {
  const result = resolveLeaderClaim(null, 7, 1000);
  assert.equal(result.isLeader, true);
  assert.equal(result.leader.tabId, 7);
});

test("the same tab can re-claim (reload/rejoin)", () => {
  const result = resolveLeaderClaim({ tabId: 7, claimedAt: 500 }, 7, 1000);
  assert.equal(result.isLeader, true);
  assert.equal(result.leader.tabId, 7);
  assert.equal(result.leader.claimedAt, 1000);
});

test("a different live tab keeps ownership", () => {
  const result = resolveLeaderClaim({ tabId: 7, claimedAt: 500 }, 8, 1000);
  assert.equal(result.isLeader, false);
  assert.equal(result.leader.tabId, 7);
});

test("a stale leader record is replaced", () => {
  const result = resolveLeaderClaim(
    { tabId: 7, claimedAt: 0 },
    8,
    LEADER_STALE_MS + 1
  );
  assert.equal(result.isLeader, true);
  assert.equal(result.leader.tabId, 8);
});

test("a liveness-confirmed leader is never replaced by staleness", () => {
  const result = resolveLeaderClaim(
    { tabId: 7, claimedAt: 0 },
    8,
    LEADER_STALE_MS * 10,
    { staleMs: Number.POSITIVE_INFINITY }
  );
  assert.equal(result.isLeader, false);
  assert.equal(result.leader.tabId, 7);
});
