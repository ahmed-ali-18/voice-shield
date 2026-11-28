# VoiceShield — The Camera & Mic Controller / Design System

**Status:** Committed visual world for the dashboard (paper) and the in-call popup and
Meet badge (dark overlays).
**Surface mode:** Operate, demo-led (readable on a projector, usable on a laptop).
**World:** A warm paper technical sheet for a voice gate: ink, hairlines, one signal
colour, a gate cross-section, a reading ledger, calibration rulers and a stamped state.
Not a SaaS card dashboard.

---

## 1. The world

The dashboard is the instrument sheet an engineer would pin beside the microphone:
a large gate drawing with a rubber-stamp state, a reading ledger, a readiness rail,
two capture plates, a calibration section with ruler sliders, and a record of events.
The gate is the signature. The sheet is paper, not glass; the only filled element is
the primary action.

The Meet badge and popup are dark overlays because they sit over a call UI. They adopt the
same gate mark, the same state words (OPEN / SEALED / WARMING, MET / WAITING) and the same
type pairing; they do not adopt the paper ground. The popup uses the bundled serif, sans
and mono. The badge uses the mono stack with a system fallback because it is injected into
Meet. The popup shows both the desired gate state and Meet's actual mic state.

---

## 2. Type

Self-hosted in `assets/fonts/` (10 WOFF2 files, about 126 KB):

- **Instrument Serif** — display, headings, the gate stamp, the human reason line.
- **Instrument Sans** — body, labels, controls. Variable 400–700.
- **IBM Plex Mono** — telemetry, values, timestamps, figure labels, small caps.

Rules:

- Functional text floor is **11px**. Values, notes and table content are **12px**.
  Body is 14–15px; section headings 30–32px; the gate stamp `clamp(38px, 3.6vw, 56px)`.
- Display letter-spacing is tight (`-0.02em`); micro labels use `0.08–0.14em`.
- Use tabular numerals for every measured value (`font-variant-numeric: tabular-nums`).
- Do not use a system display face for the world. The fonts are bundled, not fetched.

---

## 3. Colour

| Token | Value | Role |
|---|---|---|
| `--paper` | `#f3efe5` | sheet ground |
| `--paper-2` | `#ece6d9` | gate plate, capture viewports |
| `--paper-3` | `#e2dbcc` | gate leaves, insets |
| `--ink` | `#1c1b17` | primary text, rules, sealed stamp |
| `--ink-soft` | `#3d3932` | secondary text, reasons |
| `--ink-muted` | `#6b6458` | meta, labels, waiting state |
| `--rule` | `#d4cdbe` | hairline |
| `--rule-strong` | `#b8af9e` | strong hairline, ticks |
| `--signal` | `#b23a1e` | voice energy, the aperture beam, live accent |
| `--signal-ink` | `#8f2d16` | signal text on paper |
| `--open` | `#1e5a43` | gate open, met conditions |
| `--amber` | `#8a5a12` | warming / attention |
| `--error` | `#9b2c1b` | failure only |

Semantics:

- **Ink = sealed.** Muted is the safe default, not an error. Never paint the resting
  `SEALED` state in red/coral.
- **Green = open.** The stamp, condition marks and `OPEN` row.
- **Orange = signal.** The beam and the live accent; not a status colour.
- **Amber = attention** (warming, permission). **Red = failure.**
- Never use a colour without its word. State is text + mark, not hue alone.

---

## 4. Layout

- Sheet max-width 1500px, 40px gutters. Masthead, double rule, then content.
- Hero: `1.42fr / 0.58fr` — gate and reason left, reading ledger right.
- The readiness rail is a full-width band below both columns: three device cells plus
  the single primary action cell. It is a form row, not a card.
- Capture: two equal plates (Vision / Voice), each with a 4:3 viewport and a spec table.
- Calibration: three ruler sliders, then an advanced `<details>` with two columns.
- Record: log left, on-device note right; colophon at the bottom.
- Breakpoints: 1180 (hero stacks, readiness rail wraps), 980 (capture/record stack),
  760 (masthead stacks, readiness one column), 520 (stamp leaves the plate).
- Short viewports (`max-height: 850px` at desktop) compress the gate drawing to 280px so
  the primary action remains on the first screen.

---

## 5. State vocabulary

| Layer | Words |
|---|---|
| Gate | `SEALED`, `OPEN`, `WARMING` |
| Ledger result | `SEALED`, `OPEN`, `WARMING` |
| Conditions | `MET`, `WAITING` |
| Devices | `On`, `Off`, `Loading`, `Error`, `Ready`, `Not loaded` |
| Engine | `Calibration console`, `Ready to calibrate`, `Vision ready`, `Paused` |
| Meet (overlay) | `IN CALL`, `STANDBY`, `SUSPENDED`, `ERROR` |
| Call mic (actual) | `On`, `Off`, `Unknown`, `In sync`, `Override` |

The gate stamp and the ledger result must always agree. The reason line explains the
gate in one sentence. The readiness rail explains the devices. Never use “MUTED” to mean
“engine paused” or “suspended”; those are different states.

---

## 6. Components

### Gate plate
A 560×380 SVG cross-section. Frame, two hatched seals, three ribs, four bolts, two
hinges, a central 12px aperture with caps, a dashed axis, dimension lines and registration
marks. The seals live inside a `clipPath`; opening translates them ±86px and reveals the
signal beam. The stamp is HTML, rotated −1.6°, double-ruled, with a 12px mono caption.
On ≤520px the stamp becomes static below the drawing.

### Reading ledger
A ruled table: Face, Head, Session; Conditions (Lips, Voice, Sync, Gate); Evidence ruler.
The result is serif 20px. The condition mark is an 8px square, filled only when met.

### Readiness rail
Three device cells (Camera, Microphone, Face model) with a mark, label, state and a text
action, plus an action cell with the primary `Begin capture` / `Stop capture` button and
a note. The primary action is the only filled ink element on the sheet.

### Calibration
Ruler-style range inputs: 1px track + tick pattern, 12px square thumb, `STRICT`/`RESPONSIVE`
or `QUICK CLOSE`/`LONG HOLD` ends, a value in signal ink, and one plain-language help line.
Advanced thresholds sit in a disclosure with the same fields.

### Record
Structured log entries: 86px time column + message; a 5px kind mark; no side bars. The
on-device column carries the data-path line and the “Meet still sends call audio” note.
`Copy diagnostics` produces a plain-text report.

---

## 7. Motion

One authored moment: the gate. Seals translate in 340ms with `cubic-bezier(.2,.7,.2,1)`;
the beam fades in 240ms; the stamp colour changes in 180ms. No entrance animations for
sections. `prefers-reduced-motion` removes all transitions.

---

## 8. Accessibility

- Functional text ≥11px; body/content text ≥12px; do not reintroduce 8–9px labels.
- Contrast: ink on paper ≈14:1; muted on paper ≈5.1:1; signal ink ≈6.5:1; open ≈7:1.
- The gate status is `role="status" aria-live="polite"`.
- The video has an accessible name; canvases are `aria-hidden`.
- Range inputs are wrapped by labels; the help text is `aria-describedby` on the primary
  controls; focus rings are visible on the thumb.
- `forced-colors: active` maps the palette to Canvas/CanvasText/Highlight; the gate and
  stamp remain legible.
- No colour-only state: every state has a word and a mark.
- The sheet has a single logical reading order; the primary action follows the readiness
  cells.

---

## 9. Bans

- No cards, nested cards, equal-weight stat tiles or icon-plus-heading-plus-text grids.
- No rounded pills, glass, blur, neon, drop shadows, gradient text or decorative colour
  gradients. Line/hatch/tick patterns are allowed because they carry drawing information.
- No eyebrow labels above headings. A figure caption (`FIG. 01`) belongs to the drawing,
  not to the page heading.
- No hero-metric template. The stamp is a state, not a big number with a supporting stat.
- No system display face as the world's voice; the three fonts are bundled.
- No coral-for-muted, no amber-for-idle, no colour without a word.

---

## 10. Cross-surface notes

- The **popup** is a 360px dark sheet: the gate mark, serif gate state, mono values, the
  actual call mic row (`On` / `Off` / `Unknown` + `In sync` / `Override`), a single
  `Open dashboard` primary, analysis capture as secondary text buttons, and the two
  session rows. It uses the bundled Instrument and IBM Plex fonts.
- The **Meet badge** is a dark overlay: gate mark, desired state (`SEALED` / `OPEN` /
  `WARMING`), `MIC MUTED` / `MIC LIVE`, the actual call mic line with `OVERRIDE` in amber,
  and a `Pause` button on pipeline errors. It uses the mono stack with a system fallback
  because it is injected into Meet.
- Any future Zoom/Teams/WhatsApp adapter reuses the gate, the state vocabulary and the
  ledger, not the paper ground unless it is a dashboard surface.
- The screenshots used for the design review live in `.impeccable/shots/` and are ignored
  by git.
