---
type: operations
title: Build & Run — npm Scripts, Ports, Tokens, Hooks
description: How `npm run build` produces the pm+md esbuild bundles (alongside-pm.js, alongside-pm.css, bn-assets/* via build:pm; alongside-md.js via build:md), how `npm start` launches alongside-bridge.js on 0.0.0.0:8787 with PORT / ALONGSIDE_HOST / ALONGSIDE_TOKEN / ALONGSIDE_ALLOWED_ORIGINS overrides, how the auto-generated .alongside-token works, and how scripts/githooks/pre-commit + the npm test chain (build → unit → regression-2026-09 → audit → ops → toolctx → companion → controls → replies → modes → history-api → history-ui → diagrams, 385-check gate) keep the repo green.
tags: [build, run, esbuild, npm, port, token, pre-commit, alongside-pm, alongside-md, alongside-bridge, jsx, asset-hash, operations]
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-15e64fbca55f9b222f340423
    resource: repo://scripts/githooks/pre-commit
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
  - id: openwiki-source-6d3d6f9f4d4eb505dfed5992
    resource: repo://src/entry-md.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Build & Run

Alongside's runtime is split across two processes and three bundled artifacts: the browser host (`alongside-notes.html`) plus the BlockNote editor island built from `src/entry-pm.js`, the synchronous Markdown importer (plus revision-text differ) built from `src/entry-md.js`, and the Node bridge (`alongside-bridge.js`). Two `npm run build` targets emit the browser bundles; one `npm start` launches the bridge; a local pre-commit hook (`scripts/githooks/pre-commit`) keeps both the bundles and the pure-function layer green on every commit. Every build artifact (`alongside-pm.js`, `alongside-pm.css`, `alongside-md.js`) is generated — never hand-edit them; rebuild after editing `src/bn/**`, `src/revision-diff.js`, or any `package.json` dependency.

## npm scripts

`package.json` defines the developer surface (`package.json` lines 6-23):

| Script | Body | Used by |
|---|---|---|
| `npm start` | `node alongside-bridge.js` | Local run of the bridge; honors CLI `PORT` argv, `ALONGSIDE_HOST`, `ALONGSIDE_TOKEN`, `ALONGSIDE_ALLOWED_ORIGINS` |
| `npm run build` | `npm run build:pm && npm run build:md` | Default chain that emits all browser bundles |
| `npm run build:pm` | esbuild bundle of `src/entry-pm.js` → `alongside-pm.js` (+ `alongside-pm.css` + `bn-assets/*`) | Editor island (async-loaded by host) |
| `npm run build:md` | esbuild bundle of `src/entry-md.js` → `alongside-md.js` | Synchronous Markdown importer (loaded as a classic `<script>` so legacy archive upgrade runs before the editor island mounts) |
| `npm test` | `build && test:unit && regression-2026-09 && test:audit && test:ops && test:toolctx && test:companion && test:controls && test:replies && test:modes && test:history-api && test:history-ui && test:diagrams` | Documented upgrade gate — must pass before declaring a BlockNote / dependency upgrade safe (`README.md` line 36) |
| `npm run test:unit` | `node --test test/*.test.js` | Pure-function layer: `advanced-blocks`, `ai-protocol-projection`, `ai-protocol`, `md-import`, `revision-diff`, `diagram-theme` |
| `npm run test:audit` | `node docs/regression-audit-fixes.js` | Security / isolation / CAS regression (browser, isolated bridge) |
| `npm run test:ops` | `node docs/regression-ops-coverage.js` | `edit_workspace` 11-op × structured content × self-healing × chain coverage |
| `npm run test:diagrams` | `node docs/regression-diagrams.js` | Diagram day/night, layout, source, export, mobile (isolated Chrome, no model) |
| `npm run test:history-ui` | `node docs/regression-history-ui.js` | History browser & restore UI |
| `npm run test:history-api` | `node docs/regression-history-api.js` | `note_history` list / detail / block biography endpoints |
| `npm run test:companion` | `node docs/regression-companion.js` | Companion persona, agreement per note, title sync |
| `npm run test:controls` | `node docs/regression-chat-controls.js` | Menu close, send/stop, cancel recovery (isolated Chrome + simulated stream) |
| `npm run test:replies` | `node docs/regression-reply-actions.js` | Floating, quote location, capture, user attribution, undo |
| `npm run test:modes` | `node docs/regression-companion-modes.js` | Participation modes & background watching |
| `npm run test:toolctx` | `node docs/regression-tool-continuation.js` | Tool-continuation coverage |

The Node engine requirement is `>=22.5` (`package.json` lines 24-26) — `node:sqlite` is a built-in in Node 22.5+ and the bridge imports it via `require("node:sqlite")` (`alongside-bridge.js` line 19).

The current coverage snapshot is 85 unit tests plus 300 Playwright / API checks across the regression scripts, totaling 385 checks (`README.md` line 33); the `npm test` command must pass all 385 plus the diagram-UI and history-UI subsets before a BlockNote / dependency upgrade is declared safe.

## Build pipeline

### Two entry points, three outputs, two consumers

```mermaid
graph LR
  PMEntry["src/entry-pm.js"] -- esbuild IIFE --> PMJS["alongside-pm.js"]
  PMEntry -- css outfile --> PMCSS["alongside-pm.css"]
  PMEntry -- asset loader woff/woff2 --> BnAssets["bn-assets/inter-v12-latin-*-*.{woff,woff2}"]
  MDEntry["src/entry-md.js"] -- esbuild IIFE --> MDJS["alongside-md.js"]
  PMJS -. async appended .-> Host["alongside-notes.html"]
  PMCSS -. link rel=stylesheet .-> Host
  MDJS -. classic sync script .-> Host
  BnAssets -. whitelist regex .-> Host
```

Two esbuild entry points emit three artifacts (`alongside-pm.js`, `alongside-pm.css`, `alongside-md.js`) plus the `bn-assets/` font directory; the host loads them in a fixed order — `alongside-md.js` synchronously (so `mdToNoteHTMLSafe` upgrades legacy archives before the editor island mounts), then `alongside-pm.css` from `<link>`, then `alongside-pm.js` deferred so the BlockNote CSS is in the document before React tries to mount the island.

### `npm run build:pm` — the editor island

The full esbuild invocation lives at `package.json` line 9:

```
esbuild src/entry-pm.js --bundle --minify --format=iife --outfile=alongside-pm.js \
  --jsx=automatic --loader:.jsx=jsx --loader:.woff=file --loader:.woff2=file \
  --asset-names=bn-assets/[name]-[hash] \
  --alias:@blocknote/react/style.css=./src/bn/empty.css
```

Each flag carries one piece of meaning:

| Flag | Effect | Why |
|---|---|---|
| `--bundle --format=iife --outfile=alongside-pm.js` | Single self-executing JS bundle | `<script src="./alongside-pm.js">` can assign `window.__alongsidePM` without ESM/CJS gymnastics |
| `--minify` | Production-sized bundle | Editor is shipped every page load; the minified bundle is in the MB range |
| `--jsx=automatic --loader:.jsx=jsx` | Auto-runtime JSX for `src/bn/island.jsx` and the BlockNote entry | No `import React from "react"` boilerplate per file |
| `--loader:.woff=file --loader:.woff2=file` | Emit BN's font files as standalone files rather than inline data URIs | Inter is 9 weights × 2 formats (18 files ≈ 350 KB); preloading from the bridge's whitelist is faster than decoding base64 |
| `--asset-names=bn-assets/[name]-[hash]` | Name every emitted file `bn-assets/<basename>-<contenthash>.<ext>` | Hash-stable filenames pair with the bridge's `/bn-assets/<name>` regex (`alongside-bridge.js` line 943) — no manifest lookup, no renames on rebuild |
| `--alias:@blocknote/react/style.css=./src/bn/empty.css` | Swap BlockNote's React stylesheet for an empty file at build time | Keeps `BlockNoteView` and its React components available, but removes BlockNote's default chrome so the native host shell controls the visual surface. The empty file is `src/bn/empty.css`, kept literally empty so the swap is auditable. The Mantine stylesheet (`@blocknote/mantine/style.css`) is still imported by the source (`src/bn/island.jsx` line 11) and emits normally. |

The single entry file is `src/entry-pm.js`, three lines total (`src/entry-pm.js` lines 1-3):

```js
/* 构建入口：BlockNote 编辑器岛打进 alongside-pm.js（CSS 产出 alongside-pm.css），
   由 alongside-notes.html 按需加载；window.__alongsidePM 契约保持，内核由 PM 换为 BlockNote */
import "./bn/island.jsx";
```

`src/bn/island.jsx` then imports the rest: `react`, `react-dom/client`, `@blocknote/core`, `@blocknote/mantine`, `@blocknote/react`, the CSS resources (`@blocknote/core/fonts/inter.css`, `@blocknote/core/style.css`, `./ui-overrides.css`, `@blocknote/mantine/style.css`), and the Alongside pieces (`./ai-protocol.js`, `./advanced-blocks.js`) (`src/bn/island.jsx` lines 3-13). The build also stamps `api.contractVersion = 3` at `src/bn/island.jsx` line 854, so the host can probe capabilities and degrade gracefully on older bundles. Every change to `src/bn/**` requires a rebuild before any browser regression is meaningful.

### `npm run build:md` — the synchronous Markdown importer

`package.json` line 10:

```
esbuild src/entry-md.js --bundle --minify --format=iife --outfile=alongside-md.js
```

No asset-naming, no JSX flag, no alias — this bundle is just the Markdown parser plus a small revision-text differ. The entry re-exports the symbols onto `window` so the host's classic `<script>`-load gets them immediately (`src/entry-md.js` lines 1-7):

```js
/* 构建入口：Markdown 导入解析器的同步产物（alongside-md.js）。
   页面启动期（编辑器岛加载前）就要用 mdToNoteHTMLSafe 升级旧版存档，
   因此与主 bundle 分离，以经典 <script> 同步加载；与岛共享同一源码模块（src/bn/md-import.js），无双份实现。 */
import { escT, artWrap, inlineMD, mdToNoteHTML, mdToNoteHTMLSafe } from "./bn/md-import.js";
import { diffRevisionText } from "./revision-diff.js";
Object.assign(window, { escT, artWrap, inlineMD, mdToNoteHTML, mdToNoteHTMLSafe });
window.diffRevisionText = diffRevisionText;
```

The exposed surface is **six** globals — five Markdown helpers (`escT`, `artWrap`, `inlineMD`, `mdToNoteHTML`, `mdToNoteHTMLSafe`) plus `diffRevisionText` (the legacy-file revision-diff helper used by the host's restore UI before the editor island mounts). There is no duplicated implementation: the Markdown helpers are pulled from `./bn/md-import.js` (also imported by `src/bn/island.jsx`) and the differ is pulled from `./revision-diff.js`. The synchronously-loaded bundle is required because `restoreHistory()` may need `mdToNoteHTMLSafe` to upgrade a legacy `alongside.note` envelope before the editor island mounts (`alongside-notes.html` line 18, 3228-3233).

### What `npm run build` actually emits

After a clean build the repository root has:

| File | Source | Purpose |
|---|---|---|
| `alongside-pm.js` | `npm run build:pm` | Editor island IIFE, async-loaded by the host |
| `alongside-pm.css` | `npm run build:pm` (auto-named alongside the JS) | BlockNote + Mantine styles + `src/bn/ui-overrides.css` (deepened highlighter + cursor fallback) |
| `alongside-md.js` | `npm run build:md` | Markdown importer IIFE, sync-loaded |
| `bn-assets/*` | `npm run build:pm` | Inter webfonts at 9 weights × `{woff, woff2}` = 18 hash-named files |

The bridge's static whitelist (`alongside-bridge.js` lines 932-943) only exposes the first three by explicit entry, plus the vendored Mermaid file; the `bn-assets/` files are exposed via the regex `^\/bn-assets\/[A-Za-z0-9][A-Za-z0-9._-]*$` (`alongside-bridge.js` line 943). The whitelist is the security boundary — anything not in it returns 404.

## Run: `npm start`

`npm start` is a single-line wrapper around `node alongside-bridge.js` (`package.json` line 7). The bridge accepts four configuration sources, all read at boot:

### Port: CLI argv `PORT`

```js
// alongside-bridge.js line 21
const PORT = parseInt(process.argv[2]) || 8787;
```

Override on the command line: `node alongside-bridge.js 9001`. The default is `8787`. The page URL printed in the boot log uses this same constant (`alongside-bridge.js` line 955), and `new URL(req.url, "http://localhost:" + PORT)` uses it to parse every request line (`alongside-bridge.js` line 899).

### Host: `ALONGSIDE_HOST` env var

```js
// alongside-bridge.js line 22
const HOST = process.env.ALONGSIDE_HOST || "0.0.0.0";
```

The default `0.0.0.0` listens on every interface, which makes the page reachable from other LAN devices. For loopback-only operation, set `ALONGSIDE_HOST=127.0.0.1`. The boot log substitutes `localhost` for `0.0.0.0` in the URL it prints (`alongside-bridge.js` line 955).

### Auth token: `ALONGSIDE_TOKEN` env var or `.alongside-token`

```js
// alongside-bridge.js lines 40-54
const TOKEN_PATH = path.join(ROOT, ".alongside-token");
function loadOrCreateToken(){
  if(process.env.ALONGSIDE_TOKEN) return String(process.env.ALONGSIDE_TOKEN);
  try{
    const t = fs.readFileSync(TOKEN_PATH, "utf8").trim();
    if(t){
      /* 旧版本或手工创建的 token 可能继承过宽权限；启动时也要收紧已有凭据。 */
      try{ fs.chmodSync(TOKEN_PATH, 0o600); }catch(e){}
      return t;
    }
  }catch(e){}
  const t = crypto.randomBytes(16).toString("hex");
  fs.writeFileSync(TOKEN_PATH, t + "\n", { mode: 0o600 });
  try{ fs.chmodSync(TOKEN_PATH, 0o600); }catch(e){}
  return t;
}
const BRIDGE_TOKEN = loadOrCreateToken();
```

Resolution order:

1. `process.env.ALONGSIDE_TOKEN` wins if present (so CI / containers can inject a stable token).
2. `.alongside-token` in the bridge directory is read next; on every boot the file is `chmodSync(0o600)`'d as belt-and-suspenders so a token created or copied in with looser permissions is tightened before the bridge starts serving requests.
3. If neither exists, a fresh 16-byte hex token is generated and persisted to `.alongside-token` with `mode: 0o600` and an explicit `chmodSync(0o600)` as belt-and-suspenders.

The token is printed to the terminal on boot (`alongside-bridge.js` lines 954-958), and the browser persists a copy in `localStorage["alongside_bridge_token"]` (key constant `TOKEN_KEY` at `alongside-notes.html` line 3171) after the user pastes it once (`alongside-notes.html` lines 3170-3200). All subsequent API calls include it via `X-Alongside-Token` or `?token=` for `sendBeacon` / `XHR` unload saves (the `tokenQuery()` helper at `alongside-notes.html` line 3173 builds the query-string form for the unload paths).

### CORS allowlist: `ALONGSIDE_ALLOWED_ORIGINS` env var

```js
// alongside-bridge.js lines 896-897
const EXTRA_ORIGINS = new Set(String(process.env.ALONGSIDE_ALLOWED_ORIGINS || "")
  .split(",").map(s => s.trim()).filter(Boolean));
```

Comma-separated origins added to the same-origin default. The check at lines 901-913 emits `Access-Control-Allow-Origin` only when the request's `Origin` matches `req.headers.host` or is in `EXTRA_ORIGINS`; `/api/*` from any other origin returns `403 origin not allowed` without an auth check (`alongside-bridge.js` line 918). The full preflight-and-API gate has two distinct deny points: an `OPTIONS` preflight that is not in the allowlist returns 403 (`alongside-bridge.js` line 912), and an actual `/api/*` request that has an `Origin` header but is not allowed also returns 403 before the auth check runs (`alongside-bridge.js` line 918); an `/api/*` request with no `Origin` (same-origin) skips both denials and falls through to the token check (`alongside-bridge.js` lines 916-921).

### What `npm start` prints on boot

```js
// alongside-bridge.js lines 954-958
server.listen(PORT, HOST, () => {
  log("并肩桥接服务已启动（侦听 " + HOST + "）: http://" + (HOST === "0.0.0.0" ? "localhost" : HOST) + ":" + PORT + "/alongside-notes.html");
  log("数据库: " + DB_PATH + "（完整对话历史 + 笔记 + 运行日志）");
  log("访问令牌:", BRIDGE_TOKEN);
  log("  ↑ 浏览器首次打开页面时粘贴一次即可（长期保存在桥接目录 .alongside-token，环境变量 ALONGSIDE_TOKEN 可覆盖）");
});
```

The first line is the URL to open in the browser; the second names the SQLite file; the third prints the token (only on a fresh first boot, since subsequent boots read it from `.alongside-token`).

### First-boot migrations

On every boot the bridge runs a small migration block (`alongside-bridge.js` lines 232-250) that walks the bridge directory for legacy `memory.md` / `memory-<user>.md` files: each non-empty file is read into the `memories` table keyed by the inferred user name (owner for `memory.md`, the username for `memory-<user>.md`; a sub-user named `owner` is intentionally skipped to avoid restoring a revoked impersonation), and the file is renamed to `<name>.migrated` as a local backup. Subsequent boots detect that the `memories` row already exists for that user and skip the read. After this block the bridge also applies several user-isolation indexes (e.g. `idx_notes_user_title`) and `note_uid` immutability triggers (`alongside-bridge.js` lines 205-228).

## Pre-commit hook

`scripts/githooks/pre-commit` is the local fast gate that runs before every commit:

```bash
#!/usr/bin/env node
"use strict";
/* 本地 pre-commit 快速档：build + 单测（< 5 秒），拦截产物与纯函数层回归。
   三套 Playwright 隔离回归较重（约 2-4 分钟），留给 CI / 手动 npm test。
   启用：git config core.hooksPath scripts/githooks */
const { execSync } = require("child_process");
let fail = 0;
const run = (name, cmd) => {
  process.stdout.write("▸ " + name + " … ");
  try{ execSync(cmd, { stdio: "pipe" }); console.log("✓"); }
  catch(e){ console.log("✗"); console.error(String(e.stderr || e.message)); fail = 1; }
};
run("build (pm+md)", "npm run build");
run("unit (node:test)", "npm run test:unit");
process.exit(fail);
```

Key properties:

- **Two-step chain.** First `npm run build` (`build:pm` + `build:md`); then `npm run test:unit` (`node --test test/*.test.js`). Both must pass for the commit to proceed (`scripts/githooks/pre-commit` lines 13-14).
- **< 5 s budget.** The comment at lines 3-5 documents this as the local fast tier; the heavier Playwright regressions (`docs/regression-audit-fixes.js`, `docs/regression-ops-coverage.js`, `docs/regression-2026-09.js`, `docs/regression-diagrams.js`, `docs/regression-tool-continuation.js`, `docs/regression-companion.js`, `docs/regression-chat-controls.js`, `docs/regression-reply-actions.js`, `docs/regression-companion-modes.js`, `docs/regression-history-api.js`, `docs/regression-history-ui.js` from the `npm test` chain) are reserved for CI or manual invocation.
- **Enable once per clone.** `git config core.hooksPath scripts/githooks` (`README.md` line 178) wires the hook directory; until then the hook does not run.
- **Build before regression.** Because the `unit` step imports from `src/bn/**` after esbuild's transform of JSX, a stale `alongside-pm.js` would mask real source errors. The hook's order (`build` then `unit`) keeps the two consistent with `npm test`'s order (`package.json` line 12).

## Sequence: from `git commit` to a running editor

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant Git as git commit
    participant Hook as scripts/githooks/pre-commit
    participant Build as npm run build
    participant Unit as npm run test:unit
    participant Bridge as npm start (alongside-bridge.js)
    participant Page as Browser (alongside-notes.html)

    Dev->>Git: git commit -m "..."
    Git->>Hook: pre-commit
    Hook->>Build: execSync("npm run build")
    Build->>Build: esbuild src/entry-pm.js → alongside-pm.js + .css + bn-assets/*
    Build->>Build: esbuild src/entry-md.js → alongside-md.js
    Hook->>Unit: execSync("npm run test:unit")
    Unit-->>Hook: exit 0 or 1
    alt any step failed
        Hook-->>Git: process.exit(1) → commit aborted
    else all green
        Hook-->>Git: process.exit(0) → commit proceeds
    end
    Dev->>Bridge: npm start
    Bridge->>Bridge: loadOrCreateToken / set up SQLite / migrate legacy memory.md
    Bridge->>Bridge: server.listen(PORT=8787, HOST=0.0.0.0)
    Bridge-->>Dev: log URL + DB path + token
    Dev->>Page: open http://localhost:8787/alongside-notes.html
    Page->>Bridge: GET /alongside-notes.html
    Bridge-->>Page: HTML
    Page->>Bridge: GET /alongside-md.js (sync)
    Bridge-->>Page: IIFE → mdToNoteHTMLSafe + diffRevisionText on window
    Page->>Bridge: GET /alongside-pm.css
    Bridge-->>Page: CSS (with hash-stable @font-face rules)
    Page->>Bridge: GET /alongside-pm.js (async)
    Bridge-->>Page: IIFE → window.__alongsidePM ready (contractVersion=3)
    Page->>Bridge: POST /api/notes + X-Alongside-Token
    Bridge-->>Page: 200 {ok, note_uid, version}
```

The local fast path (hook) and the run path (`npm start` → first browser GET chain). The hook fails closed on any step; the run path is order-sensitive — `alongside-md.js` must arrive before `alongside-pm.js`, and `alongside-pm.css` must arrive before `alongside-pm.js`, because the BlockNote React components mount into the document.

## Configuration and operations

| Knob | Source | Default | Effect |
|---|---|---|---|
| `PORT` (CLI argv) | `process.argv[2]` | `8787` (`alongside-bridge.js` line 21) | Bridge listen port |
| `HOST` / `ALONGSIDE_HOST` | env | `0.0.0.0` (`alongside-bridge.js` line 22) | Bind host; `127.0.0.1` for loopback-only |
| `ALONGSIDE_TOKEN` | env | auto-create (lines 39-54) | Overrides `.alongside-token` |
| `ALONGSIDE_ALLOWED_ORIGINS` | env | empty (lines 896-897) | Comma-separated extra CORS origins |
| `.alongside-token` | file | auto-created `0600` (lines 40-54, 954-958) | First-boot token store |
| `alongside.db*` | file | `__dirname/alongside.db` (line 24) | Notes / messages / events / users / state / revisions / memories; gitignored (`.gitignore` lines 9-14) |
| `memory.md` / `memory-<uid>.md` | file | absent until first boot | Per-user cross-session memory; on every boot the bridge migrates any non-empty file into the `memories` table and renames the original to `<name>.migrated` (`alongside-bridge.js` lines 232-250); both forms plus `*.migrated` are gitignored (`.gitignore` lines 25-28) |
| `images/` | dir | absent until first upload (`alongside-bridge.js` line 25) | Persisted uploaded / generated images; gitignored (`.gitignore` line 9) |
| `bn-assets/` | dir | absent until first `npm run build:pm` | 18 hash-named BN webfonts (9 weights × 2 formats); whitelist-served |
| `alongside-pm.js` / `alongside-pm.css` / `alongside-md.js` | file | absent until first `npm run build` | Build artifacts; do not hand-edit |
| `package.json#engines.node` | metadata | `>=22.5` (lines 24-26) | Required for `node:sqlite` built-in (`alongside-bridge.js` line 19) |
| `git config core.hooksPath` | git config | unset | Once set to `scripts/githooks`, the pre-commit fast tier runs on every commit |

## Operational invariants worth remembering

- **Build before any browser regression.** `alongside-pm.js` is a build artifact; never hand-edit. If you change `src/bn/**`, `src/revision-diff.js`, `package.json`, or `package-lock.json`, run `npm run build` before opening the browser (`scripts/githooks/pre-commit` enforces this on commit; the same discipline applies manually when running `docs/regression-*.js`).
- **esbuild is the only build tool.** No Webpack, no Rollup, no Babel, no PostCSS. esbuild 0.28.2 is the sole devDependency responsible for transformation (`package.json` line 35); JSX is transformed via `--jsx=automatic` and CSS via the implicit css loader (the source CSS files ship verbatim into `alongside-pm.css`).
- **`alongside-md.js` is always sync; `alongside-pm.js` is always async.** The order is fixed: the host's `<head>` declares `<script src="./alongside-md.js">` without `defer` or `async` (`alongside-notes.html` line 18), and dynamically appends `<script src="./alongside-pm.js">` to `document.head` after the host DOM is wired, awaiting `onload` (`alongside-notes.html` lines 5500-5562). Reversing the order breaks legacy archive upgrade.
- **The bridge never serves `src/` or `node_modules/`.** The whitelist (`alongside-bridge.js` lines 932-943) only exposes the four build artifacts, the vendored Mermaid file, the regex-guarded `/images/*` and `/bn-assets/*`. The bridge is the security boundary: `alongside.db`, `memory*.md`, `.alongside-token`, and the entire `src/` tree are unreachable over HTTP — `/openwiki/operations/security-model.md`.
- **The pre-commit hook is opt-in.** `git config core.hooksPath scripts/githooks` activates it (`README.md` line 178). It is intentionally a fast tier; `npm test` is the upgrade gate (`package.json` line 12, `README.md` line 36).
- **`node >= 22.5` is a hard requirement.** The engines field is metadata, not a gate — older Node will load but `require("node:sqlite")` will throw `MODULE_NOT_FOUND` (`alongside-bridge.js` line 19, `package.json` lines 24-26). Verify with `node --version` before first `npm start`.
- **Editor contract version is stamped on every build.** `api.contractVersion = 3` is set at `src/bn/island.jsx` line 854 and is the host's capability probe target. Any add/remove/semantics change to the `window.__alongsidePM` surface must bump the stamp and update `docs/upgrade-policy.md`; a missing or older version only logs a warning (`alongside-notes.html` lines 5504-5510), so old bundles still mount but feature-detection (`__alongsidePM.supports(name)`) is the gate.

## Focused tests

- **Build-pipeline integrity** — the pre-commit hook is itself a smoke (`scripts/githooks/pre-commit` lines 13-14); a green run proves that `npm run build` and `node --test test/*.test.js` both work end-to-end against the current source. Hook failure aborts the commit (`scripts/githooks/pre-commit` line 15).
- **Unit tier (`npm run test:unit`)** — pure-function tests on the source modules bundled by esbuild (`test/*.test.js`): `test/advanced-blocks.test.js` validates the 16-block schema and BN compatibility; `test/ai-protocol.test.js` and `test/ai-protocol-projection.test.js` cover the frozen protocol projection layer; `test/md-import.test.js` covers `mdToNoteHTMLSafe` including XSS escaping, protocol whitelists, table row preservation, and the `[!ALONGSIDE]` callout regression; `test/revision-diff.test.js` covers the line-level revision differ also bundled into `alongside-md.js`; `test/diagram-theme.test.js` covers the theme tokens used by the mindmap / flowchart render path. Hook runs this suite verbatim. Current count is 85 unit cases (`README.md` line 33).
- **Full chain (`npm test`)** — `build` + unit + `docs/regression-2026-09.js` (base isolation) + `docs/regression-audit-fixes.js` (security / isolation / CAS) + `docs/regression-ops-coverage.js` (11-op `edit_workspace` × structured content) + `docs/regression-tool-continuation.js` + `docs/regression-companion.js` + `docs/regression-chat-controls.js` + `docs/regression-reply-actions.js` + `docs/regression-companion-modes.js` + `docs/regression-history-api.js` + `docs/regression-history-ui.js` + `docs/regression-diagrams.js` is the upgrade gate (`README.md` line 36): a 385-check run that must pass before declaring a BlockNote / dependency upgrade safe; the local hook only verifies the first two links. The Playwright subsets run in isolated browser instances (Playwright 1.63.0, `package.json` line 36) with token injection and a fresh per-script `alongside.db` so they cannot touch the developer's real bridge.

## Cross-references

- Two-process topology, contracts, and runtime domains: `/openwiki/architecture/overview.md`, `/openwiki/architecture/runtime-domains.md`.
- Bridge responsibilities, route catalogue, and SQLite schema: `/openwiki/architecture/local-bridge.md`.
- Editor island and `window.__alongsidePM` v3 contract: `/openwiki/architecture/editor-island.md`.
- Token mechanics, CORS allowlist, static-file whitelist, XSS defenses: `/openwiki/operations/security-model.md`.
- Build artifacts and the `bn-assets/` font directory: `/openwiki/integrations/static-assets.md`.
- Test catalogue and the regression scripts the bridge runs: `/openwiki/testing/test-suite.md`.
- Exact dependency pinning and the BN 0.x → tiptap v3 upstream two-layer risk: `/openwiki/operations/upgrade-policy.md`.
