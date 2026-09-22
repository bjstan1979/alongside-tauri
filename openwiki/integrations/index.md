# Files

- [External Integrations](external-tools.md) - Reference for Alongside's three external integrations — the browser-direct OpenAI-compatible chat/completions call, the bridge's mmx image-generation subprocess, and the bridge's AnySearch search/extract subprocess — including configuration, the apiFetch token attachment rule, and graceful degradation per failure mode.
- [Static Assets & Vendor Folder](static-assets.md) - How the four non-bundle static asset paths are sourced and served — vendored Mermaid 11.17.2 (vendor/mermaid.min.js), Phosphor Icons CSS from unpkg, Noto Serif SC CSS from fonts.loli.net, and esbuild-emitted Inter web-font files under bn-assets/ — and how the bridge whitelist exposes the local files while the two CDN stylesheets are pulled directly by the browser.
