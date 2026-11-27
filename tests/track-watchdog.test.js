import test from "node:test";
import assert from "node:assert/strict";
import { watchTrack } from "../src/utils/track-watchdog.js";

class FakeTrack extends EventTarget {
  constructor() {
    super();
    this.readyState = "live";
    this.stopCalls = 0;
  }

  stop() {
    this.stopCalls += 1;
    this.readyState = "ended";
    // Per spec this does not fire `ended`; the test verifies that assumption
    // is not required for correctness anyway.
  }
}

test("track watchdog fires onEnded once even if the event repeats", () => {
  const track = new FakeTrack();
  let ended = 0;
  watchTrack(track, { onEnded: () => (ended += 1) });

  track.dispatchEvent(new Event("ended"));
  track.dispatchEvent(new Event("ended"));

  assert.equal(ended, 1);
});

test("track watchdog detach prevents later callbacks", () => {
  const track = new FakeTrack();
  let ended = 0;
  const detach = watchTrack(track, { onEnded: () => (ended += 1) });

  detach();
  track.dispatchEvent(new Event("ended"));

  assert.equal(ended, 0);
});

test("track watchdog reports mute without ending the session", () => {
  const track = new FakeTrack();
  let ended = 0;
  let muted = 0;
  watchTrack(track, {
    onEnded: () => (ended += 1),
    onMute: () => (muted += 1),
  });

  track.dispatchEvent(new Event("mute"));

  assert.equal(muted, 1);
  assert.equal(ended, 0);
});

test("track.stop() alone does not fire onEnded", () => {
  const track = new FakeTrack();
  let ended = 0;
  watchTrack(track, { onEnded: () => (ended += 1) });

  track.stop();

  assert.equal(ended, 0);
  assert.equal(track.stopCalls, 1);
});
