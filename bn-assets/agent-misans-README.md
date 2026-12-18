# Companion voice font

MiSans Regular (小米 MiSans), distributed under the Xiaomi MiSans Font Intellectual Property License (free for personal and commercial use).

Upstream: https://hyperos.mi.com/font-download/MiSans.zip
Source: MiSans/woff2/MiSans-Regular.woff2 (official WOFF2 distribution, unmodified).

`agent-misans-regular.woff2` is the source asset. `npm run build:host` emits its hashed counterpart and references that URL in alongside-host.css. Both are covered by the existing bn-assets desktop packaging rule. Only assistant reply text uses this font; note content, user messages, controls and monospace code are unchanged.
