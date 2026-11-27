import test from "node:test";
import assert from "node:assert/strict";
import {
  isMeetingUrl,
  createCallStateMachine,
} from "../src/integrations/google-meet/call-state-machine.js";

test("meeting URL recognition", () => {
  assert.equal(isMeetingUrl("/abc-defg-hij"), true);
  assert.equal(isMeetingUrl("/abc-defg-hij/"), true);
  assert.equal(isMeetingUrl("/ABC-DEFG-HIJ"), true);
  assert.equal(isMeetingUrl("/"), false);
  assert.equal(isMeetingUrl("/landing"), false);
  assert.equal(isMeetingUrl("/lookup/abc"), false);
  assert.equal(isMeetingUrl("/new"), false);
});

test("entering requires two consecutive positive scans", () => {
  const machine = createCallStateMachine();
  assert.equal(machine.update({ isMeetingUrl: true, signals: 2 }), false);
  assert.equal(machine.update({ isMeetingUrl: true, signals: 2 }), true);
});

test("the leave control is enough to enter on a meeting URL", () => {
  const machine = createCallStateMachine();
  assert.equal(
    machine.update({ isMeetingUrl: true, signals: 0, leaveControl: true }),
    false
  );
  assert.equal(
    machine.update({ isMeetingUrl: true, signals: 0, leaveControl: true }),
    true
  );
});

test("the pre-join lobby blocks entry even on a meeting URL", () => {
  const machine = createCallStateMachine();
  for (let i = 0; i < 3; i++) {
    assert.equal(
      machine.update({
        isMeetingUrl: true,
        signals: 3,
        leaveControl: true,
        lobby: true,
      }),
      false
    );
  }
  assert.equal(machine.inCall, false);

  // Once the lobby markers disappear, the normal two-scan entry applies.
  assert.equal(
    machine.update({ isMeetingUrl: true, signals: 3, leaveControl: true, lobby: false }),
    false
  );
  assert.equal(
    machine.update({ isMeetingUrl: true, signals: 3, leaveControl: true, lobby: false }),
    true
  );
});

test("one transient negative scan does not end the call", () => {
  const machine = createCallStateMachine();
  machine.update({ isMeetingUrl: true, signals: 2 });
  machine.update({ isMeetingUrl: true, signals: 2 });

  assert.equal(machine.update({ isMeetingUrl: true, signals: 0 }), true);
  assert.equal(machine.update({ isMeetingUrl: true, signals: 2 }), true);
});

test("three consecutive negative scans end the call", () => {
  const machine = createCallStateMachine();
  machine.update({ isMeetingUrl: true, signals: 2 });
  machine.update({ isMeetingUrl: true, signals: 2 });

  assert.equal(machine.update({ isMeetingUrl: true, signals: 0 }), true);
  assert.equal(machine.update({ isMeetingUrl: true, signals: 0 }), true);
  assert.equal(machine.update({ isMeetingUrl: true, signals: 0 }), false);
});

test("leaving the meeting URL ends the call immediately", () => {
  const machine = createCallStateMachine();
  machine.update({ isMeetingUrl: true, leaveControl: true });
  machine.update({ isMeetingUrl: true, leaveControl: true });

  assert.equal(machine.update({ isMeetingUrl: false, signals: 3 }), false);
});
