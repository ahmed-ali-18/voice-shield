# VoiceShield Round 2 — Implementation Plan (fail-closed hardening, Meet adapter trust, session resources)

> **For agentic workers:** Each task is independently testable and committed separately. Tasks use checkbox (`- [ ]`) syntax for tracking. Commits run with `voice-shiled` as the working directory. Git access on this machine requires `git -c safe.directory='*'` (or add the repo to `safe.directory` once).

**Goal:** (0) Land the already-approved 17-commit `fix/audit-issues` branch on `main`, then (1) implement the 9 remaining audit findings in the architect-designed order: settings sanitization, VAD crash-guard, signal-loss fail-closed, detector cost, Meet adapter trust, tick short-circuit, background-tab watchdog, vision resource teardown, and cross-context leadership.

**Design contract (source of truth):** The solution-architect contract produced 2026-08-11 (per-file change spec, interface contracts, test strategy, non-goals, risk order). Task order below is the architect's mandated execution order — do NOT reorder.

**Architecture constraints (unchanged from Round 1):**
- Extension must remain loadable as an unpacked MV3 extension after every task (no manifest field removed that is actually used).
- No changes to existing public event names or `EVENTS` constant values (additive constants only: `VAD_ERROR`, `CPU_TARGET_FPS`).
- No new runtime dependencies; tests use only Node's built-in `node:test` and `node:assert` (`npm test`).
- Pure-logic changes get `node --test` coverage; browser-bound changes get manual checklists (repo convention).
- Core engine (`camera/ vision/ audio/ vad/ decision/ utils/`) must never import from `integrations/`.
- All work happens on `main` after Phase 0. Branch `fix/round2-*` per task; each task reviewed before merge.

---

## Phase 0 — Merge the approved Round 1 branch into main

**Context:** `main` = `4f521ff` (plan commit). `fix/audit-issues` = 17 commits ahead, whole-branch APPROVED by review + security re-review, 4/4 tests green at branch tip. Working tree is clean. Fast-forward verified (`merge-base --is-ancestor` = 0).

- [ ] **Step 1: Merge**
  - `git -c safe.directory='*' checkout main`
  - `git -c safe.directory='*' merge --ff-only fix/audit-issues`
  - Expected: fast-forward to `e2a1630`, no conflicts.
- [ ] **Step 2: Post-merge verification gate (mandatory before any Round 2 work)**
  - `npm test` → 4/4 pass
  - `node --check` sweep over all `src/**/*.js` → clean
  - `git -c safe.directory='*' push origin main` (only if user confirms push)
- [ ] **Step 3: Re-verify the deferred items list** from the Round 1 ledger still applies (live Meet selector checklist, dashboard crash drill, settings-store chrome-under-Node guard) — note in ledger.

**Exit criteria:** main contains all 17 commits; tests pass; `manifest.json` no longer declares `scripting`; `tests/decision-gate.test.js` exists.

---

## Phase 1 — Task order for Round 2 (architect-mandated 1→9)

### Task 1: Settings sanitization (M5) — LOW risk

**Files:** `src/utils/settings-store.js`, `tests/settings-store.test.js` (new)

**Spec (from contract Part 1 M5):**
- New exported `THRESHOLD_SCHEMA` (keyed: `{ type: "number"|"integer", min, max }`) + pure `sanitizeThresholds(raw)`: start from `{ ...DEFAULT_THRESHOLDS }`; per key: wrong type / non-finite → keep default; else clamp to `[min,max]`, `Math.round` for integer-type.
- Schema bounds: `MOUTH_OPEN_THRESHOLD`, `LIP_MOVEMENT_THRESHOLD`, `VAD_ACTIVITY_THRESHOLD`, `NATURAL_SPEECH_MIN_ACTIVE_FRACTION`, `NATURAL_SPEECH_MIN_VARIABILITY`, `SYNC_THRESHOLD` → `number 0–1`; `HEAD_YAW_MAX_DEGREES`, `HEAD_PITCH_MAX_DEGREES` → `number 0–90`; `HOLD_TIME_MS` → `number 0–60000` (0 valid — tests use 0); `NATURAL_SPEECH_WINDOW_FRAMES` → `integer 1–240`; `SYNC_WINDOW_SAMPLES` → `integer 2–240`.
- `loadPersistedThresholds`: route `saved` through `sanitizeThresholds`; `log.warn` each replaced key.
- `persist()`: explicit `.catch` on the `set()` promise.
- `setThreshold`: sanitize the single value before merging/emitting (keeps `setThreshold("HOLD_TIME_MS", 0)` valid).

**Tests (node:test):** garbage blob → defaults; string/null/NaN → default; negative `HOLD_TIME_MS` → 0; clamp 1.5→1; integer rounding; unknown keys dropped; partial merge; corrupt persisted blob → `getThresholds()` === defaults (chrome mock); `resetThresholds()` after.

- [ ] Write failing test → run → implement → run green → commit
- [ ] **Review gate:** code-reviewer on diff

### Task 2: VAD loop crash-guard (C7) — LOW risk

**Files:** `src/vad/vad-controller.js`, `src/utils/constants.js`, `src/decision/decision-controller.js`, `src/utils/session-bridge.js`

**Spec:**
- `constants.js`: add `VAD_ERROR: "vad:error"` (mirror of `VISION_ERROR`).
- `vad-controller.js`: wrap rAF loop body in try/catch; on error → `log.error`, `stopVad()`, reset trackers, `emit(EVENTS.VAD_ERROR, { message })`, return (no re-schedule).
- `decision-controller.js`: `VAD_ERROR` handler mirroring the `MIC_ERROR` path — reset `latestAudioMetrics` → `EMPTY_AUDIO_METRICS`, `avSyncDetector.reset()`, `lastSync = -Infinity`, evaluate if running.
- `session-bridge.js`: mirror `VAD_ERROR` → `emitError`.

**Verify:** manual checklist — inject throw inside VAD loop → expect `VAD_ERROR`, loop stops, error surfaces in badge/dashboard.

- [ ] Implement → `node --check` → manual checklist → commit
- [ ] **Review gate:** code-reviewer

### Task 3: Signal-loss fail-closed — staleness + track listeners (S2) — LOW–MED risk

**Files:** `src/decision/decision-controller.js`, `src/camera/camera-controller.js`, extend `tests/decision-gate.test.js`

**Spec:**
- `decision-controller.js`: `METRICS_STALENESS_MS = 1000`; `lastFaceMetricsAt`/`lastAudioMetricsAt` set in FACE/AUDIO handlers, reset in `startDecisionEngine` + all fail-closed handlers. In `evaluate()`: `faceFresh`/`audioFresh` via `performance.now()`; `visualSpeaking = faceFresh && computeVisualSpeaking(...)`; `voiceActive = audioFresh && latestAudioMetrics.voiceActive`. (Both-sides-dead while backgrounded is Task 7's job.)
- `camera-controller.js`: on track acquisition attach `"ended"` (→ if `mediaStream !== null`: emit `CAMERA_ERROR`, detach, null stream, clear `srcObject`, single-fire) and `"mute"` (→ `log.warn` only). Add `detachTrackListeners()`; call in `stopCamera`, before re-binding in `startCamera`, and in the `"ended"` handler.

**Tests (extend decision-gate.test.js, ~2.2s sleeps per repo convention):** feed correlated face+audio → ACTIVE; silence one side 1100ms while continuing the other → MUTED (×2 symmetric).

**Verify:** manual — kill camera track in devtools → `CAMERA_ERROR` single-fire; `track.mute()` → warn only, no teardown.

- [ ] Write failing test → run → implement → run green → commit
- [ ] **Review gate:** code-reviewer

### Task 4: Meet-detector cost (P2) — LOW–MED risk

**Files:** `src/integrations/google-meet/meet-detector.js`

**Spec:**
- `MUTATION_DEBOUNCE_MS = 250` in the observer callback (clearTimeout/setTimeout).
- Disconnect observer once in-call (rely on existing 1.5s URL poll); reconnect on `MEETING_LEFT`.
- Refactor `scanSignals()` → returns `{ lobby, leave, device, people, tile, toolbar }`, shared by `evaluate` and `debugPageSignals`.
- Scan cache: `lastSignals`/`lastScanAt`/`domDirty` + `SCAN_RESULT_TTL_MS = 1500`; observer sets `domDirty`; poll re-scans unconditionally.
- `evaluate()`: `if (document.hidden && !isInCall) return;`; `visibilitychange` → `evaluate()` when visible; remove listener in `stopMeetDetector`.
- Tag-scope device-toggle selectors: `button[data-is-muted], [role="button"][data-is-muted]`, `button[data-mute-button], [role="button"][data-mute-button]`. Keep `PARTICIPANT_TILE_SELECTOR` document-scoped (count-only signal; ≥2-signal AND mitigates spoofing — documented residual).

**Verify:** manual — no repeated scans during DOM bursts; observer disconnected in-call; LEAVE detected ≤1.5s; hidden tab skips scans, poll resumes on visible.

- [ ] Implement → `node --check` → manual checklist → commit
- [ ] **Review gate:** code-reviewer + perf-engineer

### Task 5: Meet adapter trust — scoped selectors + click read-back (S3) — MED risk

**Files:** `src/integrations/google-meet/meet-adapter.js`

**Spec:**
- Tag-scoped selectors: `button[data-is-muted]`, `[role="button"][data-is-muted]`, `button[data-mute-button]`, `[role="button"][data-mute-button]`, then existing `button[aria-label*=...]` trio. Scope-first: `document.querySelector('[jsname="BOHaEe"]')` subtree, then document-wide fallback (keeps the known-good `data-is-muted` path). Import `TOOLBAR_SELECTOR` from `meet-detector.js` (detector stays selector owner).
- `getMuteButton()`: cache with 10s TTL + `isConnected` check; null → re-query every call. New export `resetMuteButtonCache()` — called from `MEETING_LEFT`.
- `readMuteState()`: return `null` if element is neither `HTMLButtonElement` nor `[role="button"]`.
- `clickMuteButton()`: refuse non-interactive elements → `false`.
- `syncMuteState(shouldBeActive)` → **async**, `READ_BACK_DELAY_MS = 150` post-click read-back → resolves `SyncResult` (`{ synced, reason: "control-not-found"|"already-in-sync"|"clicked"|"click-failed"|"read-back-mismatch", changed, verified? }`). Optional second param `knownActualMuted` to skip pre-click read (Task 6 dedupe).

**NON-GOAL:** must not break the known-good `data-is-muted` path; no double-toggle from concurrent syncs (latch lands in Task 6 — sync bookkeeping is cooperative, see Task 6/7 contract).

**Verify:** manual — known-good path still works; click → read-back verify (150ms); non-button element never clicked.

- [ ] Implement → `node --check` → manual checklist → commit
- [ ] **Review gate:** code-reviewer + security-engineer (S3 is a security finding)

### Task 6: Tick short-circuit + badge throttle (P1) — MED risk, needs Task 5

**Files:** `src/integrations/google-meet/meet-controller.js`

**Spec (controller-side half of the sync contract; adapter is Task 5):**
- New state: `lastDecisionMicStatus`, `lastProcessedMicStatus`, `lastBadgeAt`, `syncInFlight`, `pendingSync`, `lastProgrammaticClickAt`. New consts: `BADGE_MIN_INTERVAL_MS = 200`.
- `handleDecisionUpdated({ micStatus }, { force = false } = {})` becomes async; short-circuit when `!force && micStatus === lastProcessedMicStatus && manualOverrideMicStatus === null` → `updateBadgeThrottled` only, set `lastDecisionMicStatus`, return (no DOM work).
- `updateBadgeThrottled`: skip if `now - lastBadgeAt < BADGE_MIN_INTERVAL_MS`; error badges unthrottled.
- `syncWithLatch(shouldBeActive)`: `syncInFlight`/`pendingSync` coalesce concurrent calls (decision ticks + watchdog + visibilitychange); finally re-runs once with newest pending value. On `result.changed` → `lastProgrammaticClickAt = performance.now()` **regardless of synced** (late-landing clicks); on `result.synced` → `lastProgrammaticMutedState = !shouldBeActive`. Never reimplements override/clickInFlight logic — only invokes it (anti-override-bug property from Round 1 security review).

**Verify:** manual — badge ≤5Hz; stable-MUTED ticks skip DOM work; manual unmute respected until flip.

- [ ] Implement → `node --check` → manual checklist → commit
- [ ] **Review gate:** code-reviewer + security-engineer + perf-engineer

### Task 7: Background-tab watchdog — fail-closed when hidden (S1) — MED risk, needs Tasks 5+6

**Files:** `src/integrations/google-meet/watchdog-policy.js` (new, pure), `src/integrations/google-meet/meet-controller.js`

**Spec:**
- Pure `computeWatchdogAction({ running, hidden, isLeader, manualOverrideMicStatus, lastDecisionMicStatus })` → `{ action: "force-mute"|"re-enforce"|"none", reason }`. Rules: hidden → force-mute (even with override); visible + override → none; visible + no decision → none; visible → re-enforce.
- `meet-controller.js`: `startWatchdog`/`stopWatchdog` (setInterval 1000ms; timers tick in background tabs) + `visibilitychange` listener (hidden → `forceMutedNow()`, visible → `reEnforceLastDecision()`), wired in `initMeetController`. Watchdog acts only when `running && isLeader`.
- `forceMutedNow()`: `syncWithLatch(false)`; record `lastProgrammaticClickAt` if `result.changed`, `lastProgrammaticMutedState = true` if `result.synced`. Never touches `manualOverrideMicStatus` (fail-closed wins when hidden even with override; override stays armed).
- `reEnforceLastDecision()`: `handleDecisionUpdated({ micStatus: lastDecisionMicStatus }, { force: true })` via `syncWithLatch`.

**NON-GOAL:** watchdog must not fight the resume-on-flip override (override armed → policy returns `none` when visible); must not self-rearm the Round 1 override bug.

**Tests (new watchdog-policy.test.js):** policy table — hidden+override→force-mute, visible+override→none, visible+no-decision→none, visible→re-enforce.

**Verify:** manual — hide tab 1.5s → muted while hidden; show → re-enforced, no spurious override armed; resume-on-flip still works after.

- [ ] Write failing test → run → implement → run green → commit
- [ ] **Review gate:** code-reviewer + security-engineer

### Task 8: Vision resource teardown + CPU throttle (P4) — MED risk

**Files:** `src/vision/face-landmarker-loader.js`, `src/vision/vision-controller.js`

**Spec:**
- `face-landmarker-loader.js`: new export `destroyFaceLandmarker()` — snapshot + null `faceLandmarkerPromise` and `activeDelegate`, await promise, `lm?.close?.()` (frees shaderContext/WebGL + graph runner/WASM). New export `getActiveDelegate()` → `"GPU"|"CPU"|null`, set only on successful `createFromOptions`.
- `vision-controller.js`: new export `destroyVision()` = `stopVision()` + `destroyFaceLandmarker()`. `stopVision()` keeps the model for fast resume. Loop: `inferenceIntervalMs = 1000 / (delegate === "CPU" ? CPU_TARGET_FPS : TARGET_FPS)` with `lastInferenceAt` gate (reset in `startVision`); `VISION_MODEL_READY` detail gains `delegate`; log delegate + fps at start. `CPU_TARGET_FPS = 15` added in `constants.js` (Task 2 touched this file — rebase order is fine).

**NON-GOAL:** `stopVision` ≠ `destroyVision`; destroy only at final teardown/pause (avoid expensive reload on camera toggles); CPU fps drop must not change gating semantics (gate is time-agnostic).

**Verify:** manual — `destroyVision()` frees WASM/WebGL (devtools heap); CPU delegate ≈15fps + logged; rejoin after destroy works.

- [ ] Implement → `node --check` → manual checklist → commit
- [ ] **Review gate:** code-reviewer + perf-engineer

### Task 9: Cross-context leadership (P3) — HIGH risk, do LAST, needs Tasks 6+7 finalized controller shape

**Files:** `src/utils/leader-election.js` (new, pure), `src/background/service-worker.js`, `src/integrations/google-meet/meet-controller.js`, `src/ui/dashboard.js`, `src/popup/popup.js`, `tests/leader-election.test.js` (new)

**Spec (protocol):**
- Storage: `chrome.storage.session` key `vs_active_leader` = `{ host: "google-meet", tabId, claimedAt, url } | null` — written/read only by the worker (content scripts can't access session storage by default).
- Pure `resolveLeaderClaim(existing, tabId, now)` → `{ isLeader, leader }` (first-come-first-served; same-tabId re-claim wins).
- Worker handlers: `VS_LEADER_CLAIM` (validates existing leader liveness: `chrome.tabs.get` OK AND `askTab(existing.tabId, VS_GET_STATE, 800)` returns `inCall:true`; stale/dead → new claim wins), `VS_LEADER_RELEASE`, `VS_GET_LEADER` → `{ ok, leader }`. `VS_GET_STATE` response gains `leader`.
- `pickPrimary(sessions, leader)`: leader meet tab → any meet tab → dashboard (both worker and popup).
- Meet tab: claim before starting engine in `handleMeetingJoined`; `isLeader === false` → standby (badge "Engine active in another tab — stand by", 5s `VS_GET_LEADER` poll → re-claim → `startEngine()`; `running` stays true; teardown functions safe no-ops). `handleMeetingLeft`: `resetMuteButtonCache()` + `VS_LEADER_RELEASE` + `destroyVision()`. `pagehide` → fire-and-forget `VS_LEADER_RELEASE`. Add `sendRuntimeMessage(message)` helper (promise + timeout).
- Dashboard: poll `VS_GET_LEADER` every 2s; pause on leader present — capture `hadCameraBeforePause`/`hadMicBeforePause` → `destroyVision()` + `stopCamera()` + `stopMicrophone()`; resume on leader gone — `startCamera()`/`startMicrophone()` per captured booleans; toggle handlers guarded while paused.
- Popup: `fetchSessions`/`render` gain `leader`; use `pickPrimary(sessions, leader)`.

**NON-GOALS/residuals (documented):** hung-but-open tab holds record until reload/leave (reload re-claims same tabId); transient ≤2s double-capture before dashboard pause; first-come beats second Meet tab (standby); no fighting user toggles while paused.

**Tests (leader-election.test.js):** `resolveLeaderClaim` table — empty→leader, existing different tab→not leader, same tabId→leader.

**Verify:** manual — two Meet tabs: first claims, second standbys; close first → second takes over ≤5s+1.5s; dashboard pauses/resumes; popup routes to leader; pagehide releases.

- [ ] Write failing test → run → implement → run green → commit
- [ ] **Review gate:** code-reviewer + security-engineer + integration-engineer (cross-context glue)

---

## Phase 2 — Final regression + docs

- [ ] **Step 1: Full regression**
  - `npm test` → all suites (decision-gate, settings-store, watchdog-policy, leader-election) green
  - `node --check` sweep over all `src/**/*.js` → clean
  - Sweep: no core→integrations imports; no `console.log` regressions outside `meet-bootstrap.js`; no new `innerHTML`/`eval`
- [ ] **Step 2: Update docs**
  - `docs/google-meet-integration.md`: watchdog fail-closed, leadership protocol, adapter read-back, CPU-delegate fallback
  - Root `README.md`: known-limitations entries for background-tab gating + multi-tab leadership + settings validation
- [ ] **Step 3: Review swarm on the full Round 2 diff** — code-reviewer + security-engineer + perf-engineer + qa-tester (manual checklist execution)
- [ ] **Step 4: Commit final doc pass; present summary; await user decision on push**

---

## Validation & rollback strategy

- **Every task** is a separate commit on `main` (or a `fix/round2-*` branch merged per task if user prefers branch-per-task) — each is independently revertable.
- **Gates:** tests green + `node --check` clean + review sign-off per task before the next task starts.
- **Merge Phase 0 rollback:** `git reset --hard 4f521ff` restores pre-merge state; Round 2 tasks then layer on top independently.
- **Manual-checklist-only items** (browser-bound) are explicitly NOT automatable without a live Meet session; they are executed by qa-tester in Phase 2 Step 3, and the deferred live-Meet checklist remains open (single biggest residual risk, inherited from Round 1).
