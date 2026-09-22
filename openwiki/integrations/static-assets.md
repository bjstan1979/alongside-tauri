---
type: integrations
title: Static Assets & Vendor Folder
description: How the four non-bundle static asset paths are sourced and served — vendored Mermaid 11.17.2 (vendor/mermaid.min.js), Phosphor Icons CSS from unpkg, Noto Serif SC CSS from fonts.loli.net, and esbuild-emitted Inter web-font files under bn-assets/ — and how the bridge whitelist exposes the local files while the two CDN stylesheets are pulled directly by the browser.
tags: [integrations, static-assets, vendor, mermaid, phosphor, fonts, bn-assets, esbuild, whitelist, bridge]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-03f2d74e10dfee329cc7de0b
    resource: repo://alongside-pm.css
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-c8deeb32b5568eb7345831e5
    resource: repo://src/bn/advanced-blocks.js
  - id: openwiki-source-4e78be21b230ef3c5c781999
    resource: repo://src/bn/diagram-theme.js
  - id: openwiki-source-548688dcc28ee8872233137b
    resource: repo://vendor/README.md
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Static Assets & Vendor Folder

Alongside's HTML file pulls four kinds of non-bundle assets. Two are vendored or built locally and are served by the bridge over the static-file whitelist, and two are CDN stylesheets pulled by the browser directly:

| Asset | Source | Served via | Whitelist rule |
|---|---|---|---|
| Mermaid 11.17.2 runtime | Vendored at `vendor/mermaid.min.js` | Bridge whitelist | Exact entry `/vendor/mermaid.min.js` → `vendor/mermaid.min.js` |
| Phosphor Icons (regular + fill) | `https://unpkg.com/@phosphor-icons/web@2.1.1/...` | Browser-direct `<link rel="stylesheet">` | Not applicable |
| Noto Serif SC 600/700/900 | `https://fonts.loli.net/css2?family=Noto+Serif+SC:wght@600;700;900&display=swap` | Browser-direct `<link rel="stylesheet">` | Not applicable |
| Inter (9 weights × 2 formats) | esbuild-emitted under `bn-assets/` with `[name]-[hash]` | Bridge whitelist | Regex `/^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/` |

The page documents each path separately, then closes with the whitelist mechanics and how the bridge serves them.

## Vendored Mermaid 11.17.2

`vendor/mermaid.min.js` is the only vendored JavaScript file. It is the IIFE build of Mermaid 11.17.2 from `https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js` and exposes `globalThis.mermaid` when loaded (`vendor/README.md` lines 3-5). The vendor directory carries an explicit table with the version, source URL, and purpose ("diagram 块的 Mermaid 预览渲染") and a short rationale paragraph: the project promises "纯 file:// 双击即用" plus a local-first principle, and CDN references break diagram rendering when the network is offline or air-gapped (`vendor/README.md` line 7).

The bridge exposes the file under `/vendor/mermaid.min.js` exactly:

```js
// alongside-bridge.js lines 932-939
const publicFiles = new Map([
  ["/", "alongside-notes.html"],
  ["/alongside-notes.html", "alongside-notes.html"],
  ["/alongside-pm.js", "alongside-pm.js"],
  ["/alongside-md.js", "alongside-md.js"],
  ["/alongside-pm.css", "alongside-pm.css"],
  ["/vendor/mermaid.min.js", "vendor/mermaid.min.js"],   // 本地优先：mermaid 11.17.2 已 vendored，离线可用
]);
```

The host loads it via a classic `<script defer>` that initializes as soon as the file is in memory. The comment at `alongside-notes.html` lines 14-15 spells out the failure mode: if the script is missing (offline / CDN failed), the editor gracefully degrades to a source-snippet placeholder for `diagram` blocks; the rest of the editor is unaffected. The `onload` (lines 16-17) wraps the call in a guarded `try/catch` so a thrown exception cannot break the rest of the host bootstrap.

```html
<!-- alongside-notes.html lines 14-17 -->
<!-- Mermaid：diagram 块预览渲染（strict 安级：标签内 HTML 全转义）。
     离线/CDN 失败时编辑器自动降级为源码摘要占位，功能不受影响 -->
<script defer src="./vendor/mermaid.min.js"
  onload="try{window.mermaid&&window.mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'neutral'})}catch(e){}"></script>
```

The host `onload` only sets three base options:

- `startOnLoad:false` — the page triggers renders explicitly; auto-render would scan before any diagrams exist in the DOM.
- `securityLevel:'strict'` — diagram label HTML is escaped, blocking XSS payloads smuggled through a mermaid mindmap or flowchart label.
- `theme:'neutral'` — matches the host's neutral color palette.

The detailed theme overrides (the twelve pastel `cScale0..cScale11` fills, the matching `cScaleLabel0..cScaleLabel11` ink colors, the mindmap-specific font/typography CSS, etc.) are *not* baked into the host bootstrap. They live in `mermaidThemeConfig(tone, mindmap)` (`src/bn/diagram-theme.js` lines 21-41) and are pushed into Mermaid right before each render via `window.mermaid.initialize(mermaidThemeConfig(options.tone || "light", options.mindmap))` in `renderMermaidSVGAsync()` (`src/bn/advanced-blocks.js` line 60). That per-render call picks the light or dark `MINDMAP_PALETTES` branch (`src/bn/diagram-theme.js` lines 4-15), iterates `for (let i = 0; i < 12; i++)` to build the `cScale<i>` / `cScaleLabel<i>` pairs from the active palette, and additionally hands Mermaid `themeCSS: '.nodeLabel{font-weight:500;} .section-root .nodeLabel,.am-root .nodeLabel{font-weight:650;} p{line-height:1.5;}'` so root mindmap labels render bolder than nested ones. The host `onload` therefore functions as a safe default that any incoming render immediately replaces; if the editor bundle never loads (offline / CDN failure), Mermaid still has a usable neutral default.

The upgrade procedure is documented in `vendor/README.md` line 7: download the new version, replace the file, update the README table, and update `alongside-notes.html`'s reference. The bridge whitelist path stays the same (`/vendor/mermaid.min.js`) so no whitelist edit is needed.

## Phosphor Icons (CDN)

The host pulls two Phosphor icon stylesheets from unpkg at the top of `<head>`:

```html
<!-- alongside-notes.html lines 10, 13 -->
<link rel="stylesheet" href="https://unpkg.com/@phosphor-icons/web@2.1.1/src/regular/style.css">
<!-- 衬线标题字体（离线时自动回退本机宋体栈） -->
<link rel="stylesheet" href="https://unpkg.com/@phosphor-icons/web@2.1.1/src/fill/style.css">
```

The pinned version is `@phosphor-icons/web@2.1.1`. The regular weight covers outline glyphs; the fill weight covers solid glyphs. Both stylesheets load before any user-visible CSS (notably before `./alongside-pm.css` on line 19 and the inline `<style>` block on line 20), so Phosphor icon spans inside the top bar and bubble are styled during first paint.

Phosphor is a CDN dependency by deliberate choice (icons only, no JS, no security-bearing code) — no local copy is kept. Because both URLs are absolute and the browser fetches them itself, the bridge whitelist is not consulted and the bridge's CORS / auth gates never see these requests.

## Noto Serif SC (CDN)

```html
<!-- alongside-notes.html line 11 -->
<link rel="stylesheet" href="https://fonts.loli.net/css2?family=Noto+Serif+SC:wght@600;700;900&display=swap">
```

`fonts.loli.net` serves the Google-Fonts-compatible URL for Noto Serif SC at weights 600 (semibold), 700 (bold), and 900 (black) with `display=swap`. The `display=swap` parameter means text renders in the fallback stack first and swaps to Noto Serif SC once it loads.

The host fallback chain is wired in `--font-serif` on the host shell:

```css
/* alongside-notes.html line 33 */
--font-serif: "Noto Serif SC","Source Han Serif SC","Songti SC",STSong,SimSun,Georgia,serif;
```

If `fonts.loli.net` is unreachable, the browser falls back to Source Han Serif SC, Songti SC, STSong (macOS), SimSun (Windows), Georgia, and finally the generic `serif` family. The comment at `alongside-notes.html` line 12 states this in one line: "衬线标题字体（离线时自动回退本机宋体栈）".

Noto Serif SC is used for headings and serif accents on the host shell only. The editor island (`alongside-pm.js` / `alongside-pm.css`) uses Inter and falls back to the system sans-serif stack, so Noto Serif SC never enters the BlockNote render path.

## Inter font files (esbuild-emitted under `bn-assets/`)

The editor island needs the Inter typeface in nine weights and two formats. esbuild emits each font file under `bn-assets/` with a content hash in the filename so cache busting follows every rebuild.

### How the files are produced

The `build:pm` script in `package.json` line 9 carries the asset-naming flag:

```
esbuild src/entry-pm.js --bundle --minify --format=iife --outfile=alongside-pm.js \
  --jsx=automatic --loader:.jsx=jsx --loader:.woff=file --loader:.woff2=file \
  --asset-names=bn-assets/[name]-[hash] \
  --alias:@blocknote/react/style.css=./src/bn/empty.css
```

The `--loader:.woff=file` / `--loader:.woff2=file` rules tell esbuild to emit any `.woff`/`.woff2` import as a separate file rather than inlining it into the bundle. The `--asset-names=bn-assets/[name]-[hash]` rule names those emissions `bn-assets/<basename>-<contenthash>.<ext>`. BlockNote's CSS modules import the Inter webfonts from `node_modules/@blocknote/...`, so each of those imports produces a hashed file in `bn-assets/` and the URL is rewritten inside `alongside-pm.css` to point at `./bn-assets/<basename>-<hash>.<ext>`.

The `--alias:@blocknote/react/style.css=./src/bn/empty.css` swap is essential to this asset pipeline: it points BlockNote's CSS import at an empty stub, so esbuild emits BlockNote's `@font-face` rules into `alongside-pm.css` *without* dragging in BlockNote's chrome (menus, popovers, etc.) and *without* nesting the bundled CSS inside the larger BlockNote stylesheet — the host shell stays in visual control, while the renamed URLs still resolve via the bridge whitelist below.

### What the emitted directory contains

The current `bn-assets/` listing is nine Inter weight × format pairs (`.woff` + `.woff2`), 18 files total, each pair sharing a single content hash that is stable for a given weight:

```
bn-assets/inter-v12-latin-100-{VSADEURJ,5TM4DKYR}      # thin
bn-assets/inter-v12-latin-200-{OEECIQJZ,DZGPWWN7}      # extra-light
bn-assets/inter-v12-latin-300-{TQHN65LL,MZZBOGC4}      # light
bn-assets/inter-v12-latin-regular-{JE4TJ54C,MSVC73I4}  # normal (weight 400)
bn-assets/inter-v12-latin-500-{W67HLOMG,GL36QTH7}      # medium
bn-assets/inter-v12-latin-600-{UPUTVIFF,GB4DBAJI}      # semibold
bn-assets/inter-v12-latin-700-{PXPTYEPO,CR2HV5PP}      # bold
bn-assets/inter-v12-latin-800-{DQ77IE4H,IBJXBXQ6}      # extra-bold
bn-assets/inter-v12-latin-900-{GB6BUSG4,SROB4Y52}      # black
```

(The two hashes in each pair are the woff2 hash and the woff hash respectively; the basename `inter-v12-latin-<weight>` is shared. The Inter family contributes ~21 KB per format per weight — `9 weights × 2 formats ≈ 380 KB` raw before compression.)

The first 9 `@font-face` rules of `alongside-pm.css` (line 1, minified to a single line) reference each pair as a `src: local(""), url("./bn-assets/inter-v12-latin-<weight>-<hash>.woff2") format("woff2"), url("./bn-assets/inter-v12-latin-<weight>-<hash>.woff") format("woff")` stack, with the `local("")` empty-name hint that forces the browser to skip any locally installed Inter and use the embedded copy. The body font on the BlockNote editor uses `font-family:Inter,SF Pro Display,-apple-system,BlinkMacSystemFont,Open Sans,Segoe UI,Roboto,Oxygen,Ubuntu,Cantarell,Fira Sans,Droid Sans,Helvetica Neue,sans-serif` (`.bn-default-styles` selector, also on line 1) — Inter first, then the OS font cascade.

### How the bridge serves them

The whitelist uses a strict character-class regex rather than an explicit map entry, because the content hash means any rebuild changes the filename:

```js
// alongside-bridge.js lines 940-945
let file = publicFiles.get(pathname);
if(!file && /^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
// BN 构建产物的哈希名字体：文件名即白名单（哈希名不可预测，禁止路径分隔与点前缀）
if(!file && /^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pathname)) file = pathname.slice(1);
if(!file){ res.writeHead(404, {"Cache-Control":"no-store"}); return res.end("not found"); }
return serveStatic(req, res, file);
```

The regex enforces:

- exactly one `/` after the leading slash,
- the basename starts with an alphanumeric (no `.`, no `-`, so traversal like `/bn-assets/.htaccess` or `/bn-assets/-foo` cannot match),
- subsequent characters are restricted to alphanumerics, `.`, `_`, `-` (no whitespace, no path separator, no shell-meta).

Once the regex matches, the path is reduced to `bn-assets/<basename>` and passed to `serveStatic()`. `serveStatic()` (`alongside-bridge.js` lines 382-411) stats the file and returns a `Content-Type` based on the extension; `mimeByExt()` (lines 377-381) maps `.woff` → `font/woff` and `.woff2` → `font/woff2`, so the browser interprets the response correctly and caches it as a font. The response also carries `Cache-Control: no-cache` plus a weak ETag built from `(size, mtimeMs)`, and `Accept-Encoding: gzip` triggers a precomputed gzip copy when available.

The `/bn-assets/<name>` regex runs after the explicit `publicFiles` map, so adding a fixed-asset entry there can still win over a basename collision in the regex (`alongside-bridge.js` lines 940-943).

## How the four paths fit together

```mermaid
flowchart LR
    subgraph Host["alongside-notes.html head"]
        P1["Phosphor regular and fill - unpkg"]
        P2["Noto Serif SC - fonts.loli.net"]
        P3["vendor/mermaid.min.js"]
        P4["alongside-md.js"]
        P5["alongside-pm.css"]
    end
    subgraph Bridge["alongside-bridge.js whitelist"]
        W1["exact: /vendor/mermaid.min.js"]
        W2["regex: /images/[name]"]
        W3["regex: /bn-assets/[name]"]
    end
    subgraph Build["npm run build:pm - esbuild"]
        ES["--asset-names=bn-assets/[name]-[hash]<br/>+ --loader:.woff=file"]
    end
    P1 -. "browser-direct CDN" .-> Browser
    P2 -. "browser-direct CDN" .-> Browser
    P3 -- "GET /vendor/mermaid.min.js" --> W1 -- "serveStatic" --> Disk["vendor/mermaid.min.js"]
    P5 -- "GET /bn-assets/inter-v12-latin-..." --> W3 -- "serveStatic" --> BN["bn-assets/inter-v12-latin-*.woff and .woff2"]
    ES -- "emits hashed filenames" --> BN
```

Caption: two CDN stylesheets (Phosphor + Noto Serif SC) are pulled by the browser directly; Mermaid and the BN Inter fonts are local files exposed through the bridge's whitelist (exact entry for Mermaid, content-hash-safe regex for the BN files).

The asymmetry is intentional: the icons and serif font are pure CSS — no JS execution surface, no security model to protect, and CDN cache hits are cheap. Mermaid and the BN Inter fonts are either executable (Mermaid) or large enough to dominate first-paint weight (Inter × 9 weights × 2 formats ≈ 380 KB), so they live on disk and go through the bridge's whitelist, ETag, and gzip machinery.

## Cross-references

- Bridge static whitelist and `serveStatic()` mechanics: `/openwiki/architecture/runtime-domains.md` (Contract C: Static-file whitelist).
- esbuild asset-naming and the build pipeline that produces `alongside-pm.js` + `alongside-pm.css`: `/openwiki/architecture/overview.md` lines 151-160.
- Build commands, ports, tokens: `/openwiki/operations/build-and-run.md`.
- Vendor directory local-first rationale and upgrade procedure: `vendor/README.md` lines 1-7.
