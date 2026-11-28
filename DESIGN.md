# VoiceShield — Design System

**Status:** Current. Light product UI for the dashboard and popup; compact dark
overlay for the Google Meet badge.

## 1. Direction

VoiceShield is a small utility that sits in the background of a call. The
interface should feel like a normal, dependable web app: white surfaces, clear
labels, one blue action colour, and Inter at readable sizes. Familiar controls,
no decorative metaphor, no technical-drawing styling.

Three rules:

1. **Legibility first.** Body copy is 14px, labels are 12–13px, nothing
   functional is smaller than 11px. Sentence case for controls and status.
2. **One action per area.** Blue is reserved for the primary action and the
   active evidence bar. Status uses green, amber and red only.
3. **The gate is the content.** The illustration shows two panels opening around
   a microphone. Everything else supports that one idea.

## 2. Colour

| Token | Value | Use |
| --- | --- | --- |
| `--bg` | `#f6f7f9` | Page background |
| `--surface` | `#ffffff` | Cards, popup |
| `--surface-subtle` | `#f9fafb` | Inset panels, table headers |
| `--text` | `#101828` | Headings, primary values |
| `--text-2` | `#475467` | Body copy |
| `--text-3` | `#667085` | Labels, secondary metadata |
| `--text-4` | `#98a2b3` | Disabled, empty values |
| `--border` | `#e4e7ec` | Card and control borders |
| `--border-soft` | `#f2f4f7` | Row dividers |
| `--accent` | `#2563eb` | Primary button, links, evidence |
| `--green` / `--green-text` | `#12b76a` / `#067647` | Gate open, condition met |
| `--amber` / `--amber-text` | `#f79009` / `#b54708` | Warming, override, attention |
| `--red` / `--red-text` | `#f04438` / `#b42318` | Errors, destructive stop |
| `--shadow` | `0 1px 2px rgba(16,24,40,.05)` | Card lift |

The Meet badge uses its own dark palette so it stays readable over video:
`#202124` surface, `#e8eaed` text, `#bdc1c6` secondary, `#81c995` open,
`#fdd663` warming/error, `rgba(255,255,255,.16)` border.

## 3. Type

**Inter** for every surface. Self-hosted variable font, weights 400–700, two
subset files in `assets/fonts/`. No CDN request.

| Role | Size / weight |
| --- | --- |
| Page title (`h1`) | 24px / 600, `-0.02em` |
| Card title (`h2`) | 16px / 600 |
| Section label / overline | 12px / 600, accent |
| Body | 14px / 400, 1.5 line height |
| Control label | 13px / 600 |
| Status value | 30px / 600 (dashboard), 22px (popup), 14px (badge) |
| Metadata | 12–12.5px / 400 |
| Empty value | `—` in `--text-4` |

Numbers use `font-variant-numeric: tabular-nums`. Status words are sentence
case: `Open`, `Sealed`, `Warming`, `Standby`, `Paused`, `Suspended`, `Error`.

## 4. Layout

- Max content width **1200px**, 24px page padding (16px below 760px).
- Sticky white top bar, 64px, 1px bottom border.
- Cards: 12px radius, 1px border, 1px shadow. Inset panels and previews use
  10px radius.
- Dashboard hero: gate card and capture readiness in the left column, a
  full-height reading card on the right. Both stack in that order below 1100px.
- Capture, calibration and activity sections follow in single-column cards.
- Buttons are 38px tall (40px primary in the popup), 8px radius.

## 5. Components

**Gate visual.** Two rounded panels slide apart to reveal a microphone. Closed
panels are white with a grey inner face; open panels are green-tinted with a
green microphone; warming uses amber. The status block sits beside the drawing on
desktop and below it on mobile.

**Status chip.** 1px border, 6px radius, a 7px dot, 12.5px text. States: idle
(grey), active (green), error (red). The popup uses the same pattern at 11.5px.

**Condition row.** 8px dot, 13px name, 12px value. Grey means waiting, green
means met, amber means warming. The gate result row is separated by a top border
and uses a heavier value.

**Evidence bar.** 6px track, blue fill, percentage on the right.

**Meters.** 6px track with a blue fill; empty readings stay grey.

**Buttons.** Primary blue, secondary white with a border, text buttons blue with
no border. `Stop analysis camera` / `Stop analysis mic` turn red because they
interrupt capture.

**Automatic calibration.** The engine samples 3 seconds of quiet when capture
first starts, then raises the lip and voice thresholds if the resting face is
jittery or the room is loud. The factory defaults are the floor, so automatic
calibration never loosens the gate. A short stats row shows the room and
lip-rest labels plus the applied thresholds; the card carries the mode badge,
**Calibrate now**, and a **Manual override** disclosure. A failed sample leaves
the live thresholds untouched and says why.

**Preview panels.** 16:9 dark stage (`#0f172a`), rounded 10px, with a centred
empty state and a light-on-dark message. Once a stream is attached the empty
state is removed.

## 6. Surfaces

**Dashboard** (`src/ui/`) — light app. Top bar, gate card, reading card, capture
readiness, Vision and Voice previews, calibration, activity log, privacy card,
footer.

**Popup** (`src/popup/`) — 360px light remote control. Brand header, gate status,
call-mic row, three metrics, evidence, `Open dashboard`, analysis capture
buttons, session rows, on-device footer.

**Meet badge** (`src/integrations/google-meet/meet-ui.js`) — dark overlay,
bottom-left. Gate mark, desired state (`Open` / `Sealed` / `Warming`), the
detail line, Meet's actual mic state (`Call mic on/off`, `· override`), and a
`Pause` button on pipeline errors. It uses the system UI stack because it is
injected into Meet.

The popup shows both sides of the contract: VoiceShield's desired gate state and
Meet's actual mic state, with `In sync` / `Override` as the reconciliation tag.

## 7. Interaction and accessibility

- Visible focus ring: 2px `--accent`, 2px offset.
- Hover changes background/border only, never layout.
- `prefers-reduced-motion` removes transitions.
- `prefers-contrast: more` darkens secondary text and borders.
- `forced-colors` keeps card and control borders visible.
- Status is never colour alone: dots are paired with words, and every metric has
  a text value.
- Live regions: gate status (`role="status"`), popup status line, log copy
  feedback, badge status.

## 8. Implementation map

| File | Responsibility |
| --- | --- |
| `src/ui/dashboard.html` | App shell, gate illustration, cards |
| `src/ui/dashboard.css` | Tokens, layout, components, responsive rules |
| `src/ui/dashboard.js` | Gate state, reasons, metrics, log, controls |
| `src/ui/settings-panel.js` | Wires the manual threshold sliders |
| `src/ui/calibration-panel.js` | Automatic mode, calibration card, manual override |
| `src/decision/auto-calibrator.js` | Quiet-sample collection and threshold derivation |
| `src/utils/calibration-store.js` | Persists the automatic/manual mode and last sample |
| `src/popup/popup.html` | Popup structure |
| `src/popup/popup.css` | Popup styling |
| `src/popup/popup.js` | Session polling, gate state, call-mic reconciliation |
| `src/integrations/google-meet/meet-ui.js` | In-call badge |
| `assets/fonts/` | Inter variable subsets + OFL licence |

## 9. Review captures

Local, git-ignored, in `.impeccable/shots/`:

- `saas-dashboard-1440.png`, `saas-dashboard-active-1440.png`
- `saas-dashboard-390.png`, `saas-dashboard-full-390.png`
- `saas-gate-open-v3.png`
- `saas-popup-active.png`, `saas-popup-empty-v2.png`
- `saas-badge-override.png`, `saas-badge-open.png`, `saas-badge-warming.png`,
  `saas-badge-standby.png`, `saas-badge-error-v2.png`
- `auto-calibration-auto.png`, `auto-calibration-manual-open.png`,
  `auto-calibration-manual-mode-v2.png`

## 10. Change log

- Current design pass: replaced the instrument-sheet/paper world and
  Instrument/IBM Plex fonts with the light Inter system described here. The
  in-call badge keeps a dark surface for contrast over video.
- Automatic calibration: the Calibration card now defaults to an engine-run
  3-second room sample, with manual thresholds behind an explicit override.
