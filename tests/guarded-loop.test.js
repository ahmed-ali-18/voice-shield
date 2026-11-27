import test from "node:test";
import assert from "node:assert/strict";
import { runGuardedLoop } from "../src/utils/guarded-loop.js";

function createManualScheduler() {
  let queue = [];
  return {
    request(callback) {
      queue.push(callback);
      return queue.length;
    },
    cancel() {},
    runNext() {
      const callback = queue.shift();
      if (callback) callback();
    },
    get pending() {
      return queue.length;
    },
  };
}

test("guarded loop keeps scheduling after a successful step", () => {
  const scheduler = createManualScheduler();
  let steps = 0;
  const loop = runGuardedLoop(() => {
    steps += 1;
  }, null, scheduler);

  assert.equal(scheduler.pending, 1);
  scheduler.runNext();
  assert.equal(steps, 1);
  assert.equal(scheduler.pending, 1);

  scheduler.runNext();
  assert.equal(steps, 2);
  loop.stop();
});

test("guarded loop stops on the first throw and calls onError once", () => {
  const scheduler = createManualScheduler();
  let steps = 0;
  const errors = [];
  const loop = runGuardedLoop(
    () => {
      steps += 1;
      throw new Error("boom");
    },
    (error) => errors.push(error),
    scheduler
  );

  scheduler.runNext();
  assert.equal(steps, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, "boom");
  assert.equal(scheduler.pending, 0, "no reschedule after a throw");

  scheduler.runNext();
  assert.equal(steps, 1, "no further steps after a throw");
  loop.stop();
});

test("stop prevents a queued tick from running", () => {
  const scheduler = createManualScheduler();
  let steps = 0;
  const loop = runGuardedLoop(() => {
    steps += 1;
  }, null, scheduler);

  loop.stop();
  scheduler.runNext();
  assert.equal(steps, 0);
});
