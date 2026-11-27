import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMuteCandidate,
  isMicActionLabel,
} from "../src/integrations/google-meet/meet-adapter.js";

function candidate(overrides = {}) {
  return {
    tagName: "BUTTON",
    role: null,
    inToolbar: true,
    ariaLabel: "",
    tooltip: "",
    dataIsMuted: true,
    dataMuteButton: false,
    disabled: false,
    connected: true,
    ...overrides,
  };
}

test("an English microphone control is classified as mic", () => {
  assert.equal(
    classifyMuteCandidate(candidate({ ariaLabel: "Turn off microphone (Ctrl+D)" })),
    "mic"
  );
  assert.equal(classifyMuteCandidate(candidate({ ariaLabel: "Mute" })), "mute");
  assert.equal(classifyMuteCandidate(candidate({ ariaLabel: "Mute all" })), "mute");
});

test("a camera control is never classified as mic", () => {
  assert.equal(
    classifyMuteCandidate(candidate({ ariaLabel: "Turn off camera" })),
    "camera"
  );
  assert.equal(
    classifyMuteCandidate(candidate({ ariaLabel: "Camera", dataIsMuted: true })),
    "camera"
  );
});

test("a non-button is unknown; scope is decided by the picker", () => {
  assert.equal(classifyMuteCandidate(candidate({ tagName: "DIV" })), "unknown");
  assert.equal(
    classifyMuteCandidate(candidate({ tagName: "DIV", role: "button" })),
    "attr-only"
  );
  // Classification is scope-independent; the picker only trusts a bare mute
  // label inside the toolbar and only trusts a mic label document-wide.
  assert.equal(
    classifyMuteCandidate(candidate({ inToolbar: false, ariaLabel: "Mute all" })),
    "mute"
  );
  assert.equal(
    classifyMuteCandidate(
      candidate({ inToolbar: false, ariaLabel: "Turn off microphone" })
    ),
    "mic"
  );
});

test("disabled and disconnected candidates are unknown", () => {
  assert.equal(classifyMuteCandidate(candidate({ disabled: true })), "unknown");
  assert.equal(classifyMuteCandidate(candidate({ connected: false })), "unknown");
});

test("an unrecognized label with a device attribute is attr-only", () => {
  assert.equal(
    classifyMuteCandidate(
      candidate({ ariaLabel: "Microfono desactivado", dataIsMuted: true })
    ),
    "attr-only"
  );
});

test("a role=button element with a mic label is accepted", () => {
  assert.equal(
    classifyMuteCandidate(
      candidate({ tagName: "DIV", role: "button", ariaLabel: "Turn on microphone" })
    ),
    "mic"
  );
});

test("only mute actions qualify for the document-wide mic fallback", () => {
  assert.equal(isMicActionLabel({ ariaLabel: "Turn off microphone (Ctrl+D)" }), true);
  assert.equal(isMicActionLabel({ ariaLabel: "Mute microphone" }), true);
  assert.equal(isMicActionLabel({ ariaLabel: "Microphone settings" }), false);
  assert.equal(isMicActionLabel({ ariaLabel: "Mute all" }), false);
});
