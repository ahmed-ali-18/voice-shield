import test from "node:test";
import assert from "node:assert/strict";
import { createSessionGuard } from "../src/utils/session-guard.js";

test("the current session token stays valid until cancelled", () => {
  const guard = createSessionGuard();
  const token = guard.begin();

  assert.equal(guard.isCurrent(token), true);

  guard.cancel();
  assert.equal(guard.isCurrent(token), false);
});

test("a new session invalidates the previous token", () => {
  const guard = createSessionGuard();
  const first = guard.begin();
  const second = guard.begin();

  assert.equal(guard.isCurrent(first), false);
  assert.equal(guard.isCurrent(second), true);
});
