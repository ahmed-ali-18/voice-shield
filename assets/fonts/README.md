# Fonts

VoiceShield self-hosts **Inter** for the dashboard and popup. No font is loaded
from a CDN at runtime.

| File | Use | Size |
| --- | --- | --- |
| `inter-latin.woff2` | Latin UI text | 48 KB |
| `inter-latin-ext.woff2` | Latin Extended | 85 KB |

Both files are the Inter variable font (weight axis 400–700) as published by
Google Fonts (Inter v20). The CSS declares one `@font-face` per subset with
`font-weight: 400 700`.

- Family: Inter
- Designer: Rasmus Andersson
- Licence: SIL Open Font License 1.1 — see `Inter-OFL.txt`
- Source: <https://fonts.google.com/specimen/Inter>

The Meet badge is injected into a third-party page, so it uses the system UI
stack (`system-ui`, Segoe UI, Roboto) with Inter first if the host page has it.
