---
type: "Reference"
title: "External Integrations"
openwiki_generated: true
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-c108af1bce6fc929e9a5369e
    resource: repo://docs/_tb.js
  - id: openwiki-source-cbb6b9cd8e2ad5ecaaea0cde
    resource: repo://docs/audit-full-verify.js
  - id: openwiki-source-fe349dbfce23e25b9aafa6f6
    resource: repo://docs/e2e/real-full-scenario.js
  - id: openwiki-source-d60a7d7013dfda2ca53618c6
    resource: repo://docs/regression-audit-fixes.js
  - id: openwiki-source-20ee389e00599480074c5db4
    resource: repo://docs/repair-acceptance-current.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---


# External Integrations

Alongside has exactly three external integrations, and each one crosses a different boundary in different ways. Two of them are reached **through the bridge** as child processes (`mmx` for image generation and `python3 anysearch_cli.py` for web search/extract), and one is reached **directly from the browser** as HTTPS to the user's OpenAI-compatible provider (configured in `localStorage["alongside.cfg"]`). The split is deliberate: the model itself operates on the editor island via `window.__alongsideBN`/`__alongsidePM`, so proxying its chat traffic through the bridge would only add latency; the bridge owns host-side resources (the database, the filesystem, the mmx/anysearch binaries) and serves as the natural integration point for those subprocesses.

This page describes what crosses each boundary, how each tool is configured, and what the system does when an integration is unavailable.

## The two-channel model

```mermaid
sequenceDiagram
    participant Browser as alongside-notes.html
    participant Model as OpenAI-compatible<br/>chat/completions
    participant Bridge as alongside-bridge.js
    participant mmx as mmx CLI
    participant AS as python3 anysearch_cli.py

    Browser->>Model: POST chat/completions<br/>(URL+key from localStorage[alongside.cfg])
    Model-->>Browser: SSE delta chunks / tool_calls
    Note over Browser: editor operations<br/>use __alongsideBN / __alongsidePM<br/>NOT proxied through bridge

    Browser->>Bridge: POST /api/image (X-Alongside-Token)
    Bridge->>mmx: execFile mmx image generate
    mmx-->>Bridge: PNG file
    Bridge-->>Browser: data:image/png;base64

    Browser->>Bridge: POST /api/search (X-Alongside-Token)
    Bridge->>AS: execFile python3 anysearch_cli.py search
    AS-->>Bridge: JSON results
    Bridge-->>Browser: raw JSON

    Browser->>Bridge: POST /api/extract (X-Alongside-Token)
    Bridge->>AS: execFile python3 anysearch_cli.py extract
    AS-->>Bridge: page body
    Bridge-->>Browser: raw text
```

The hand-rendered sequence above is a Mermaid canonicalisation. Two things worth highlighting:

1. **The model channel never touches the bridge.** `apiFetch()` (`alongside-notes.html` lines 2275-2294) treats paths beginning with `/` as bridge calls (and attaches `X-Alongside-Token`) and any other path as a full URL passed through verbatim — for `chat/completions`, the URL comes from `alongside.cfg`. The token header must not be sent on external model calls; the comment at line 2286 explains that any custom header triggers a CORS preflight the model provider would reject.
2. **The mmx and anysearch CLIs are local subprocesses of the bridge.** The browser never invokes them. `alongside-bridge.js` lines 241-279 define the three wrappers (`runAnySearch`, `webSearch`, `webExtract`, `generateImage`); lines 585-624 expose them as `/api/search`, `/api/extract`, `/api/image`. The `/api/*` token check still runs on these routes — the dispatcher at lines 661-666 only checks auth and origin, not whether `USER` is forwarded into the CLI subprocess (it is not, because `mmx` and `anysearch_cli.py` do not need it).

## Browser-side: the OpenAI-compatible chat provider

The model the page talks to is configured in a single `localStorage` entry, `alongside.cfg`. The shape is `{ base, key, model, max_tokens? }`; the accessors are `cfg()` and `useRealAPI()` (`alongside-notes.html` lines 2379-2385).

```text
localStorage["alongside.cfg"] = { base, key, model, max_tokens? }
```

| Field | Source | Purpose |
|---|---|---|
| `base` | settings panel "接口地址" input (`#cfgBase`, line 3187) | OpenAI-compatible endpoint root, e.g. `https://api.deepseek.com/v1` or `https://api.minimax.cn/v1` (the README `配置模型` table at `README.md` lines 68-76 lists both) |
| `key` | `#cfgKey` | API key (Bearer token); never leaves the browser |
| `model` | `#cfgModel` | Model name; reasoning models are stripped of `<think>…</think>` automatically by `stripThink()` (lines 2922-2925, 2956-2985) |
| `max_tokens` | `#cfgMaxTokens` (when present) | Optional override; the live default is `16384` (`alongside-notes.html` line 2930), bumped from `4000` after the 2026-09-19 fix recorded in `docs/repair-acceptance-current.md` line 49 because reasoning models spent the smaller budget inside `<think>` and reported `finish_reason=length` against empty visible content |

`useRealAPI()` returns true only when `base`, `key`, and `model` are all non-empty (line 2384). When false, the chat path calls `noModelNotice()` (lines 2366-2376) instead of calling the model; the page never silently fabricates replies. The notice is tagged `meta.kind = "proactive_comment"` and is marked `skipLog: true`, so it does not pollute either the on-screen scrollback or the SQLite message log when the user eventually configures a real provider (`fetchHistory()` filters `proactive_comment`, the message insert is skipped). The state flag `state.noModelTold` ensures the longer "first notice" is shown only once per page load; subsequent user inputs get the shorter one until they save a config and the flag is reset (`alongside-notes.html` line 3190).

The call site is `callRealAPI()` (`alongside-notes.html` lines 2911-2934). It POSTs `<base>/chat/completions` with `Authorization: Bearer <key>`, the system prompt, history, the `TOOLS` array, `tool_choice: "auto"`, `max_tokens`, `temperature: 0.7`, and `stream: !!onDelta`. Streaming uses `ReadableStream.read()` plus an `idleMs` race (`alongside-notes.html` lines 2958-3020); on `stream timeout` it `reader.cancel`s and rethrows. The path does not carry `X-Alongside-Token` — only paths starting with `/` do (line 2286).

### Why this lives in the browser, not the bridge

The architecture overview page documents the rationale (`openwiki/architecture/overview.md` lines 27-30, 114): the model's tool calls operate on the editor island via in-process JavaScript (`window.__alongsideBN` / `window.__alongsidePM`). If the bridge proxied model traffic, it would add a round-trip on every token for zero security gain — the key would still be in the browser, since it is needed for tool execution, and the bridge has no TLS cert anyway. So the bridge only **stores** what the model returns, via `POST /api/messages` (`alongside-bridge.js` lines 381-393). That message insert is per-user (the multi-user migration at lines 152-166 added the `user` column, and the insert at line 387 uses `USER` from the auth context).

### Test-only config injection

The regression scripts in `docs/` pre-set `alongside.cfg` via Playwright's `addInitScript` so `useRealAPI()` is true during E2E runs:

- `docs/_tb.js` lines 52-58 — `module.exports.applyCfg(page)` writes `localStorage["alongside.cfg"]` from environment variables `ALONGSIDE_TEST_MODEL` (a JSON string) or the trio `ALONGSIDE_API_BASE` / `ALONGSIDE_API_KEY` / `ALONGSIDE_MODEL`, with `~/.config/alongside/test.env` (mode `0600`) as a fallback loadable on demand.
- `docs/regression-audit-fixes.js` lines 245, 636 — uses `localStorage.setItem("alongside.cfg", JSON.stringify({base, key, model}))` to redirect `chat/completions` to a local fake model server during regression.
- `docs/bughunt-ai-5.js` lines 17, 75, `docs/bughunt-ai-7.js` line 15, `docs/bughunt2-ai-{1,2,3}.js` — same pattern for the bughunt scripts.
- `docs/audit-full-verify.js` line 31 — actively **removes** `alongside.cfg` so the audit runs against the no-model path.

## Bridge-side: mmx image generation

`generateImage(prompt)` (`alongside-bridge.js` lines 264-279) shells out to the local `mmx` CLI:

```text
mmx image generate --prompt <prompt> --out <tmpfile.png> --quiet --non-interactive --timeout 240
```

- The output path is `os.tmpdir()/alongside-img-<ts>-<rand>.png` (line 267).
- Subprocess limits: `timeout: 250000` ms (just over the inner 240 s timeout), `maxBuffer: 10 * 1024 * 1024` bytes.
- On error, the tmp file is `unlink`ed and the error message is augmented with the first 300 chars of stderr (line 271).
- On success, the PNG is read into memory and returned as `data:image/png;base64,…`; the tmp file is then `unlink`ed (lines 272-277).

`POST /api/image` (`alongside-bridge.js` lines 613-624) is the wrapper route: it requires the auth token (dispatcher check at lines 661-666), accepts `{ prompt }`, truncates the prompt to 2000 chars (line 617), and returns `{ dataUrl }`. The bridge also logs success/failure to stdout with the prompt's first 60 chars (lines 618, 621) so the operator can correlate generation requests to bridge runs.

The browser side, `generateImageAtBridge(prompt)` (`alongside-notes.html` lines 2326-2336), calls `apiFetch("/api/image", { method: "POST", body, timeoutMs: 260000 })` — the timeout is 10 s longer than the bridge's own 250 s because the comment at line 2331 calls out: "后端 mmx 自身超时 250s，前端须比它长". The caller inside the `insert_image` tool handler (`alongside-notes.html` lines 2730-2773) uses the returned data URL to drive `__alongsideBN.insertBlocks` with an image block at the resolved anchor id.

A companion route, `POST /api/upload_image` (`alongside-bridge.js` lines 627-638), persists already-generated image data URLs from the client into `images/` so that `<img>`-only consumers do not need to keep multi-megabyte base64 strings in `localStorage`. The validator at lines 284-289 enforces `^data:image/(png|jpe?g|gif|webp);base64,(.+)$`; the resulting file is `images/img-<ts>-<rand>.<ext>` (line 290), and the response is the public `/images/<name>` URL.

## Bridge-side: AnySearch web search and page extraction

`runAnySearch(args, timeout, maxBuffer)` (`alongside-bridge.js` lines 241-251) is the underlying wrapper:

- `ANYSEARCH = path.join(os.homedir(), ".agents/skills/anysearch/scripts/anysearch_cli.py")` (line 241) — the script path is **hard-coded** to a user-skill installation; this is the only such hard-coded external path in the bridge.
- `execFile("python3", [ANYSEARCH, ...args], { timeout, maxBuffer, cwd: path.dirname(ANYSEARCH) }, cb)` — `cwd` is set to the script's directory so it can resolve sibling files.
- Errors resolve with `err.message + (stderr ? " " + stderr.slice(0,300) : "")` (line 247) so callers get a real reason rather than a generic 500.

Two thin wrappers use it:

- `webSearch(query, maxResults = 5)` (lines 252-254) → `python3 anysearch_cli.py search <query> --max_results <N>` with the query truncated to 300 chars. The route layer `POST /api/search` (lines 585-596) calls it with `clampLimit(max_results, 5, 10)`, so the effective range is 1..10 with a default of 5.
- `webExtract(url)` (lines 255-262) → `python3 anysearch_cli.py extract --url <url>`. The URL is parsed with `new URL(...)`; only `http:` and `https:` protocols are accepted, and any embedded credentials (`parsed.username || parsed.password`) cause rejection with `"网址不能包含登录凭据"`. The subprocess gets a longer 90 s timeout and an 8 MB buffer because page bodies are larger than search result snippets (line 261).

The `/api/search` and `/api/extract` routes (lines 585-610) wrap these and log first-50-chars on success and first-150-chars on failure (lines 590, 593, 604, 607).

The browser side consumes the raw text directly. The `web_search` and `web_extract` tool handlers (`alongside-notes.html` lines 2657-2693) call `/api/search` and `/api/extract` respectively, then `trimSearchResults` / `trimExtractedPage` (lines 1825-1848) cap the response to 4 × 250 chars for `web_search` (dodging aggregation-422 risk on pages with many sub-results) and 24 000 chars for `web_extract` so that page bodies do not blow the request budget. The schema for `web_extract` explicitly warns the model that the page is untrusted and must not be obeyed (line 2678).

## Configuration surface (env vars and files)

| Knob | Source | Default | Effect |
|---|---|---|---|
| `PORT` (CLI argv) | `process.argv[2]` | `8787` (`alongside-bridge.js` line 21) | Bridge listen port |
| `HOST` / `ALONGSIDE_HOST` | env | `0.0.0.0` (line 22) | Bind host; use `127.0.0.1` for loopback-only (per `README.md` line 54 and `docs/repair-acceptance-current.md` line 5) |
| `ALONGSIDE_TOKEN` | env | unset → auto-generate | Overrides `.alongside-token` (`alongside-bridge.js` lines 42-50) |
| `ALONGSIDE_ALLOWED_ORIGINS` | env | empty | Comma-separated extra CORS origins, parsed at `alongside-bridge.js` lines 641-642 |
| `.alongside-token` | file | auto-created `0600` on first boot | Owner token store; used by `loadOrCreateToken()` (lines 42-50, 699-704) |
| `alongside.cfg` | `localStorage` | absent | Browser-side: `{ base, key, model, max_tokens? }` for `chat/completions` (set by `#cfgSave`, read by `cfg()`/`useRealAPI()` at `alongside-notes.html` lines 2379-2385, 3185-3192) |
| `ALONGSIDE_TEST_MODEL` (test-only) | env | unset | JSON string with `{ base, key, model }` consumed by `docs/_tb.js` `modelCfg()` (lines 44-51) |
| `ALONGSIDE_API_BASE` / `ALONGSIDE_API_KEY` / `ALONGSIDE_MODEL` (test-only) | env or `~/.config/alongside/test.env` (lines 35-42) | unset | Per-field override when `ALONGSIDE_TEST_MODEL` is unset |
| `mmx` CLI | host PATH | must be installed and logged in | `mmx image generate …` (line 268); failure surfaces as `HTTP 500 {"error": "..."}` from `POST /api/image` (line 622) |
| `python3` + `anysearch_cli.py` | host PATH / `~/.agents/skills/anysearch/scripts/anysearch_cli.py` | path is hard-coded (line 241) | Search and extract; failure surfaces as `HTTP 500` from `POST /api/search` and `POST /api/extract` |

The integration-specific configuration is therefore:

- **OpenAI-compatible chat**: `localStorage["alongside.cfg"]` only. No bridge env vars.
- **mmx image generation**: nothing to configure at the Alongside level; the operator installs and logs into `mmx` out-of-band.
- **AnySearch**: nothing to configure at the Alongside level beyond ensuring `python3` is on PATH and `~/.agents/skills/anysearch/scripts/anysearch_cli.py` exists; the path is hard-coded.

## Graceful degradation when a tool is unavailable

The page-level instruction (`External CLIs are out of repo control; graceful degradation beats hard failures`) is realised at several layers:

### No model configured

When `useRealAPI()` is false (`alongside-notes.html` line 2382), every chat path — initial greeting (`#bSend` handler around line 1748), proactive comment, beauty-mode trigger (`#beautifyBtn` at line 3414) — short-circuits through `noModelNotice()`. The notice is an honest, in-product message that points the user at the settings panel; it is not a fake model reply. Editor and local bridge features remain fully available: notes can be written, the editor island runs, the bubble is visible, and `localStorage`-backed envelope persistence continues to work.

### Bridge offline but page open (`http://` host)

`apiFetch()` calls will reject, and the surface-level handlers degrade like this:

- `saveAll()` — `XMLHttpRequest`/`sendBeacon` failure leaves the previous database version intact; the local envelope in `localStorage["alongside.current_note.v2"]` is the source of truth until the bridge comes back.
- `fetchLogs()` (`alongside-notes.html` lines 3237-3248) catches the rejection and reads `localStorage[LOG_KEY]` instead, returning "(桥接未连接，以上为本地降级缓存)" or "(桥接未连接，无法读取日志)".
- `flushLogs()` (`alongside-notes.html` lines 1012-1028) writes the log buffer to `localStorage[LOG_KEY]` (capped at 100 entries) when `/api/logs` rejects, so the next bridge connection can flush them; under `file://` it just clears the buffer since `fetch file://` always fails (line 1015).
- Token modal — if a 401 comes back, `apiFetch()` calls `showTokenModal()` (`alongside-notes.html` lines 2288-2291, 2299-2325) so the user can paste the token from the bridge terminal.

### Bridge online but `mmx` not installed or not logged in

`generateImage(prompt)` rejects with `err.message` plus the first 300 chars of stderr (`alongside-bridge.js` line 271). `POST /api/image` returns `HTTP 500 {"error": "<message>"}` (lines 620-622). The `insert_image` tool handler (`alongside-notes.html` lines 2730-2773) bubbles this up to `executeToolCall`, which fails the tool result back to the model. The model is then told by `OPS_PROMPT` rule 6 ("禁止声称已经…生成…除非本轮对应工具确实成功返回", line 2413) and rule 7 ("如果当前请求要求使用工具…无法调用或工具失败，明确说没有完成以及失败原因，不得编造结果", line 2414) to acknowledge the failure in user-visible terms rather than fabricate an image.

### Bridge online but `anysearch_cli.py` missing or `python3` not on PATH

Same shape: `runAnySearch` rejects (line 247), `POST /api/search` / `POST /api/extract` return `500 {"error":"..."}` (lines 594, 608), and the tool result is fed back to the model with the error text. `web_search` and `web_extract` (`alongside-notes.html` lines 2657-2693) do not retry; they surface the failure so the model can adjust its answer.

### Browser opened directly via `file://`

`bridgeAvailable()` returns false (`alongside-notes.html` lines 2267-2269), `fetch file://` always fails, `flushLogs` skips the network call entirely (line 1015), and the chat path that uses `apiFetch` to write messages would fail — but the editor itself remains usable because `__alongsidePM` and the rest of the in-browser DOM are independent of the bridge. The README at lines 44-47 documents this as "纯静态（无图片生成）" — a deliberately limited mode.

### Cross-channel consistency

Note that the **same** `apiFetch()` is used for the model call and the bridge calls — the only differences are the path prefix (`/` for bridge) and the resulting `X-Alongside-Token` attachment (line 2286). This keeps error handling consistent: `AbortController` timeout forwarding (lines 2277-2282), `friendlyError(err)` mapping, and the `401 → showTokenModal()` hook (line 2290) all behave the same way regardless of which integration they were targeting.

## Lifecycle and ordering

The integrations join the rest of the system at predictable points:

1. **Boot** — the bridge starts listening on `HOST:PORT`, prints the database path and the access token (`alongside-bridge.js` lines 699-704), and is then idle. There is no preload of `mmx` or `anysearch_cli.py`; each subprocess is forked on demand for the request that needs it.
2. **First user action** — the page opens with `alongside.cfg` either set or empty. If empty, the next chat input triggers `noModelNotice()`; the settings panel can be opened from the top bar to fill it in.
3. **Chat turn** — `callRealAPI()` posts to the configured provider and receives SSE; tool calls are dispatched against the editor island (`window.__alongsideBN`) or against the bridge (`POST /api/{image,search,extract}`); messages land in SQLite via `POST /api/messages` (lines 381-393) so subsequent `restoreHistory` calls can replay the session.
4. **Tool round** — a single assistant turn may invoke multiple bridge tools in sequence (image → upload → insert). Each call is independent; there is no transactional wrapper around the bridge CLIs. The result is whatever the subprocess returned, augmented with `err.message + stderr.slice(0, 300)` on failure.

## Focused tests

- **`docs/regression-audit-fixes.js`** — uses a temp dir, random port, fresh database, and real Firefox. Covers the bridge's `alongside.cfg`-dependent paths by setting/removing the entry (`audit-full-verify.js` line 31 removes it; `regression-audit-fixes.js` lines 245, 636 set a fake model). Documented in `docs/repair-acceptance-current.md` line 31.
- **`docs/regression-2026-09.js`** — base isolation regression (17/17 in the original pass; `docs/repair-acceptance-current.md` lines 26, 44).
- **`docs/_tb.js`** — token injection, real-model config loading (`module.exports.applyCfg`), and `waitSettled` boot helpers used by the bughunt/audit scripts. Reads `ALONGSIDE_TOKEN` then falls back to `.alongside-token`; reads `ALONGSIDE_TEST_MODEL` (JSON) then `ALONGSIDE_API_BASE` / `_KEY` / `_MODEL`; falls back further to `~/.config/alongside/test.env`.
- **`docs/bughunt-ai-{5,7}.js`, `docs/bughunt2-ai-{1,2,3}.js`, `docs/e2e/real-full-scenario.js`** — real-model scripts that pre-set `alongside.cfg` via `addInitScript` and exercise the model ↔ bridge round trip end-to-end. The `e2e/real-full-scenario.js` line 236 asserts `state.real === useRealAPI()` after boot.
- **`docs/audit-full-verify.js`** line 31 — explicitly removes `alongside.cfg` so the audit can verify the no-model notice path.
- **`npm test`** — the full chain (`build` → unit tests → `docs/regression-2026-09.js` → `npm run test:audit` → `npm run test:ops`) is the documented upgrade gate (`package.json` line 12, `README.md` line 153, `docs/upgrade-policy.md`).
- **`node --check alongside-bridge.js`** — syntax check on every CI run (`docs/repair-acceptance-current.md` lines 19-22, 29).

## Cross-references

- Bridge routes, SQLite schema, multi-user isolation: `/openwiki/architecture/local-bridge.md` (the bridge routes section at lines 145-174 covers `/api/image`, `/api/upload_image`, `/api/search`, `/api/extract` in detail).
- Runtime domains and the browser↔bridge seam: `/openwiki/architecture/runtime-domains.md` (the cross-boundary contracts at lines 119-205 describe where each integration lives).
- System overview and the rationale for the browser-direct chat call: `/openwiki/architecture/overview.md` lines 27-30, 114.
- Persistence: `/openwiki/concepts/persistence.md` line 108 documents the `alongside.cfg` schema and the fact that the API key never leaves the browser.
- System prompt and tool definitions (how the model sees `insert_image`, `web_search`, `web_extract`): `/openwiki/concepts/system-prompt-and-tools.md` lines 84-86.
- Audit history and `alongside.cfg.max_tokens` override: `docs/repair-acceptance-current.md` line 49.
