# Agent reply font

LXGW WenKai Screen v1.522, distributed under SIL Open Font License 1.1; see `agent-wenkai-OFL.txt`.

Upstream: https://github.com/lxgw/LxgwWenKai-Screen/releases/tag/v1.522
Source: LXGWWenKaiScreen.ttf (unmodified glyphs, converted to WOFF2 with fontTools).

`agent-wenkai-screen-v1.522.woff2` is the source asset. `npm run build:host` emits its hashed counterpart and references that URL in alongside-host.css. Both are covered by the existing bn-assets desktop packaging rule. Only assistant reply text uses this font; note content, user messages, controls and monospace code are unchanged.
