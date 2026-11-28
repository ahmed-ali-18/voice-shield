# Chrome Web Store submission pack - VoiceShield 0.9.0

This file is the source for the store listing, permission justifications, and
the pre-submission checklist. It is not shipped inside the extension zip.

## 1. Single purpose

> VoiceShield gates your microphone in Google Meet based on on-device facial
> and voice analysis, so your mic opens only when you are actually speaking.

Everything in the extension serves that one purpose: the Meet content script,
the dashboard used to calibrate it, the popup remote control, and the local
settings store.

## 2. Listing copy

**Name:** VoiceShield — The Camera & Mic Controller

**Short description (max 132 chars):**
> On-device camera and mic control for Google Meet: your voice opens the mic,
> background noise doesn't.

**Detailed description (draft):**

> VoiceShield is a privacy-first camera and mic controller for Google Meet. It
> uses on-device facial-landmark and voice-activity analysis to decide when you
> are actually speaking, then keeps Meet's mute button in sync with that
> decision.
>
> - All camera and microphone processing happens locally. No audio, video, or
>   derived metric is sent anywhere, stored, or sold.
> - Works automatically inside Google Meet. A small badge shows the live
>   decision; the dashboard shows the full pipeline and calibrates the gate
>   to your room automatically.
> - Fails closed: if the camera or microphone stops, or the analysis crashes,
>   the mic is muted rather than left open.
> - Respects manual control: if you click Meet's mute button yourself,
>   VoiceShield stops fighting you until its own decision changes.
> - One engine per browser: a second Meet tab stands by, and the dashboard
>   pauses while a Meet call owns the camera/mic.
>
> VoiceShield is a research prototype from the Department of Data Science, ACE
> Engineering College. It is not affiliated with or endorsed by Google.
>
> Requirements: Google Chrome 102 or newer, a webcam, and a microphone.
> VoiceShield captures your camera/mic a second time for its own analysis; Meet
> still handles the actual call media. Expect a second permission prompt.

**Category:** Productivity (or Communication).

**Support contact:** replace with the project's support email.

**Privacy policy URL:** replace with the public URL hosting `docs/privacy.html`
(for example a GitHub Pages URL). The URL must be live before submission.

## 3. Permission justifications

| Permission | Justification |
|---|---|
| `storage` | Persists the user's local calibration settings in `chrome.storage.local`. No personal data is stored. |
| `tabs` | The popup needs to find the extension's own dashboard tab and open Google Meet tabs to show session state and send Start/Stop analysis-capture commands. The extension does not read browsing history or collect tab data. |
| Host permission `https://meet.google.com/*` | The analysis engine is injected only into Google Meet calls. No other site is accessed. |
| Camera / microphone (runtime prompts) | Used only for local facial-landmark and voice-activity analysis. Frames/samples are never recorded, stored, or transmitted. |
| `web_accessible_resources` (`src/**`, `vendor/mediapipe/**`) | A Manifest V3 content script must dynamically import the bundled core engine and MediaPipe files from the extension package; the Meet origin can only load them when they are declared web-accessible. No remote code is involved. |
| CSP `wasm-unsafe-eval` | Required to instantiate the bundled MediaPipe WebAssembly runtime. No JavaScript `eval` is used. |
| `minimum_chrome_version: 102` | `chrome.storage.session` (used for single-owner leadership) requires Chrome 102. |

## 4. Data-use disclosures

- **Collection:** none. Audio/video/metrics are processed in memory and
  discarded; only numeric calibration settings are stored locally.
- **Sale/transfer:** none.
- **Human review:** none.
- **Analytics/ads:** none.
- **Remote code:** none; all code and the MediaPipe model are bundled.
- **Network:** no extension-operated server; the only network traffic is Meet
  itself, initiated by the user.

## 5. Asset checklist

- [ ] Replace the placeholder icons with proper 16/48/128 PNGs (current files
      are tiny placeholders).
- [ ] Three screenshots at 1280x800 (or 640x400): dashboard, Meet badge +
      ACTIVE state, popup with Analysis Camera/Mic labels.
- [ ] Small promo tile 440x280.
- [ ] 128x128 store icon.
- [ ] Support email and privacy-policy URL live.
- [ ] Listing copy proofread; no claim of Google affiliation.
- [ ] Version 0.9.0 in `manifest.json` and the listing.

## 6. Review-risk notes

1. **`tabs` is the most likely reviewer question.** The justification above is
   accurate: the worker only queries the extension's dashboard URL and
   `https://meet.google.com/*`, and sends messages to those tabs.
2. **Web-accessible source files.** The WAR entries are required by MV3 for the
   content script's dynamic `import()`. They contain no secrets or user data.
3. **Camera/mic in a content script.** The extension must capture its own
   analysis stream because Meet's internal `MediaStream` is not accessible to a
   content script. The privacy policy and listing explain this.
4. **Brand use.** The listing says "works with Google Meet" and explicitly
   states no Google affiliation. Do not use Google logos or imply endorsement.
5. **Content security policy.** `wasm-unsafe-eval` is allowed for WASM; there is
   no remote code and no `eval`.

## 7. Packaging command

Run from the repository root after committing the release:

```powershell
git archive --format=zip -o dist/voiceshield-0.9.0.zip HEAD
```

`.gitattributes` excludes `tests/`, `docs/`, `package.json`, `README.md`,
`.gitignore`, `.gitattributes`, and `.worktrees/` (untracked). The zip root must be the
extension root: `manifest.json` sits at the zip root, with `src/`, `icons/`, `assets/` and
`vendor/` beside it. No `voiceshield/` wrapper folder and no nested extension copy.

## 8. Submission steps

1. Developer account: register, pay the one-time fee, verify email, enable 2FA.
2. Upload the zip; fix any manifest warnings in the dashboard.
3. Fill the listing, category, support contact, and privacy-policy URL.
4. Complete the privacy practices questionnaire using section 4.
5. Submit for review. Review commonly takes 1-3 business days.
6. Respond to reviewer questions with the justifications in section 3.

**Do not upload without explicit project approval.** The upload is a separate,
gated action from building the zip.


