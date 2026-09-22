---
type: workflow
title: Image Generation — Anchor → mmx → Save → Insert
description: How the insert_image tool resolves an anchor to a BlockNote block id, delegates image generation to the mmx CLI through the local bridge, swaps the base64 data URL for a disk-backed /images/<file> path, and inserts a BN image block after the anchor.
tags: [image-generation, mmx, blocknote, anchor, bridge, insert_image, dataurl, fallback, undo]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
---

# Image Generation — Anchor → mmx → Save → Insert

When the model decides the user wants an image, it emits an `assistant(tool_calls)` entry whose function name is `insert_image` with two arguments — `anchor_text` (a location hint) and `prompt` (a Chinese-language scene description). A single tool round then crosses three process boundaries: the browser (editor island + native host), the Node bridge, and the host `mmx` subprocess. The end result is one BlockNote `image` block sitting at the resolved location, backed by a file under `images/` that the bridge serves auth-free through the whitelist regex.

The whole round is implemented in `alongside-notes.html` lines 3875-3918 with two helper functions and two bridge routes. It is intentionally **not** routed through the model provider — the host calls the bridge directly while the model watches via the tool result.

## One-round sequence

```mermaid
sequenceDiagram
    participant M as Model
    participant H as Host (alongside-notes.html)
    participant PM as alongsidePM
    participant BN as alongsideBN
    participant Br as alongside-bridge.js
    participant mmx as mmx CLI

    M->>H: tool_call insert_image(anchor_text, prompt)
    H->>PM: pmCalcImageAnchor(anchorPos, paraText.slice(0,24))
    PM-->>H: ok blockId or failure
    H->>Br: POST /api/image, body has prompt, timeout 260s
    Br->>mmx: execFile mmx image generate with out, quiet, non-interactive, timeout 240
    mmx-->>Br: PNG file on disk
    Br->>Br: readFile plus base64 plus unlink tmp
    Br-->>H: dataUrl of form data:image/png base64
    H->>Br: POST /api/upload_image with dataUrl
    Br->>Br: regex validate, write images/img-<ts>-<rand>.<ext>
    Br-->>H: url of form /images/<name>
    H->>BN: getBlock(blockId) returns ref or null
    H->>BN: insertBlocks image block props url caption, ref, after
    BN-->>H: block inserted
    H->>H: saveAll plus updateWatch plus mascotTalk plus showToast
    H-->>M: tool_result ok, summary 图片已生成并插入工作区
```

*Caption: One tool round crosses the browser, the bridge, and the `mmx` subprocess; only the bridge and the editor island touch disk.*

## Step-by-step

### 1. Anchor resolution

`insert_image.run(args)` (`alongside-notes.html` lines 3887-3917) first translates the `anchor_text` argument into a BlockNote block id:

- The literal strings `"锚点1"` / `"锚点 1"` map to `anchorPos = 1`; `"锚点2"` / `"锚点 2"` map to `anchorPos = 2`. The OPS prompt (`alongside-notes.html` line 3423) tells the model that "用户提到锚点N时，取该锚点段落的原文" — the anchor is the user's reference, and the model's argument is the text the user can see on screen.
- The host delegates to `window.__alongsidePM.pmCalcImageAnchor(anchorPos, anchorText.slice(0, 24))` (`src/bn/island.jsx` lines 661-676). When `anchorPos` is `1` or `2`, the helper looks up `ctx.anchors.a` / `ctx.anchors.b` (the persistent anchor slots set by `Ctrl+click` on a block — see `/openwiki/workflows/anchors-focus-formatting.md`) and verifies the id is still present in `editor.document` via the recursive `findBlockDeep` walk (`src/bn/island.jsx` lines 194-201). When `anchorPos` is null, the helper scans the document for the first 24 characters of the anchor text inside each block's `content` plain-text representation (the `Array.isArray(b.content) ? … : ""` guard at `src/bn/island.jsx` line 670 prevents a non-textual block from throwing).
- A miss returns `{ ok: false }`; the tool reports `找不到锚点或定位段落` and stops before calling the bridge. The bridge is **not** contacted on a missed anchor — generation is expensive, so a missing anchor aborts cleanly.

### 2. Bridge image generation

When `pmCalcImageAnchor` returns `{ ok: true, blockId }`, `insert_image.run` calls `generateImageAtBridge(prompt)` (`alongside-notes.html` lines 3207-3217). That helper does `apiFetch("/api/image", { method: "POST", body: { prompt }, timeoutMs: 260000 })`; the inline comment at line 3212 notes "后端 mmx 自身超时 250s，前端须比它长".

The bridge side is `generateImage(prompt)` (`alongside-bridge.js` lines 335-349):

```text
mmx image generate --prompt <prompt> --out <tmpfile.png> --quiet --non-interactive --timeout 240
```

with `tmpfile = os.tmpdir()/alongside-img-<ts>-<rand>.png` and subprocess `timeout: 250000` ms, `maxBuffer: 10 * 1024 * 1024` bytes. The inner `--timeout 240` is in seconds (mmx's own clock); the bridge's `250000 ms` is the outer `execFile` envelope so a stuck subprocess is reaped before the host gives up.

`POST /api/image` (`alongside-bridge.js` lines 868-879) is the public wrapper. It truncates the prompt to 2000 characters (`String(prompt).slice(0, 2000)`, line 872), logs `image OK: <first 60 chars>` or `image FAIL: <first 200 chars>` for operator correlation, and on success returns `{ dataUrl }` of the form `data:image/png;base64,…`. The `tmpfile` is `unlink`'d in both the success and error branches so the system temp directory never accumulates artifacts (lines 341, 343). The `/api/image` route deliberately omits `USER` from its handler signature (`async ({ req, res })`) because `mmx` itself does not need it — token enforcement still runs at the dispatcher (lines 920-924).

The bridge page documents this as one of three CLI delegations (`/openwiki/architecture/local-bridge.md` lines 263-269) and the external-tools page records the cross-process split (`/openwiki/integrations/external-tools.md` lines 86-103). The integration table at `/openwiki/integrations/external-tools.md` line 134 also notes that mmx must be installed and logged in out-of-band; there is no Alongside-side configuration beyond the binary being on `$PATH`.

### 3. DataUrl → `/images/` swap

The `dataUrl` returned by `/api/image` is roughly the size of the PNG plus ~33% overhead. Storing it directly in a BlockNote `image` block would make the note's serialized Markdown bloat the `localStorage` envelope and the SQLite `notes.content_md` column. The audit records this as `P1-3: 避免 dataUrl 撑爆 localStorage` (`alongside-bridge.js` line 351). To avoid that, the host immediately calls `POST /api/upload_image` with `{ dataUrl }` (`alongside-notes.html` lines 3898-3904).

The bridge side is `saveDataUrlImage(dataUrl)` (`alongside-bridge.js` lines 352-369):

1. The regex `/^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/` is enforced up front; anything else rejects with `无效的 dataUrl` (line 355).
2. `jpeg` is normalised to `jpg` for the on-disk extension (line 356); the buffer is `Buffer.from(payload, "base64")` (line 358); an empty buffer rejects with `空图片数据` (line 359).
3. The directory `images/` is created with `mkdir { recursive: true }` (line 361) — `IMG_DIR = path.join(ROOT, "images")` at line 25 — and the file is `images/img-<ts>-<rand>.<ext>`.
4. The response is the public path `/images/<name>` (line 365).

`POST /api/upload_image` (`alongside-bridge.js` lines 882-893) is the route wrapper; it logs `upload_image OK: /images/<name>` on success and `upload_image FAIL: <first 150 chars>` on failure.

The swap is best-effort: `try { … } catch(e2) {}` around the `apiFetch` call (`alongside-notes.html` lines 3898-3904) means an upload failure silently falls back to the original data URL as the image source. The image still renders — just with the larger payload inline. This matches the failure philosophy of `/openwiki/integrations/external-tools.md` lines 142-164: external CLIs are out of repo control, and graceful degradation beats hard failures.

### 4. Block insertion

After the upload, `insert_image.run` (`alongside-notes.html` lines 3905-3908) does:

```js
const ref = window.__alongsideBN.getBlock(calc.blockId);
if(!ref) return { ok:false, tool:"insert_image", error: "锚点块已被删除" };
await withToolMutation(() => window.__alongsideBN.insertBlocks(
  [{ type: "image", props: { url: imgSrc, caption: prompt } }],
  ref, "after"
));
```

Three things to notice:

- **Re-check the anchor against the live document.** The `pmCalcImageAnchor` check ran before the round trip; the document may have changed in the meantime. `__alongsideBN.getBlock(id)` (`src/bn/island.jsx` line 940) wraps `editor.getBlock(String(id))` in the same `withEditor` envelope as the rest of the protocol surface — it returns the block object or `null`. If the user (or another tool in the same round) deleted that block, `insert_image` fails with `锚点块已被删除` rather than inserting an orphan next to nothing.
- **`type: "image"` is a BN built-in.** It uses the stock BN `image` block spec (one of the 16 block types the schema validates against at `src/bn/advanced-blocks.js` lines 477-494); alongside only adds `diagram` and `mindmap` on top of `defaultBlockSpecs` (`src/bn/advanced-blocks.js` lines 416-420). The `image → {url, caption}` shape is the protocol projection in `src/bn/ai-protocol.js` line 37 (`/openwiki/concepts/ai-block-protocol.md` line 47). The caption is set to the prompt so the block has a meaningful alt-text fallback when the image fails to load.
- **`insertBlocks` is a raw BN passthrough** exposed on `window.__alongsideBN` at `src/bn/island.jsx` line 942: `(blocks, reference, pos) => withEditor(editor => editor.insertBlocks(blocks, reference, pos), [])`. The third argument `"after"` is the BlockNote `pos` value: insert immediately after the reference block. Wrapping the call in `withToolMutation(() => ...)` (`alongside-notes.html` line 2746) bumps `state.toolMutationDepth` and sets `state.toolExecuting = true`, which is the signal that suppresses editor-history snapshoting during AI-driven writes — the same wrapper used by `applyWorkspaceOps` for `edit_workspace`. After the call returns, `state.toolMutationDepth` decrements in the matching `finally` block.

After insertion the host calls `saveAll(); updateWatch(); mascotTalk(); showToast("图片已插入")` (`alongside-notes.html` line 3909). `saveAll` debounces the SQLite `POST /api/notes` save so the inserted image block reaches the database within the standard 5 s window; `showToast` is what the user sees.

The protocol layer additionally enforces that **`update_block` may not demote an `image` block to a different type** without it being in the safe list — but `insert_image` uses `insertBlocks` and never patches, so this rule does not apply (`src/bn/island.jsx` line 990; `/openwiki/concepts/ai-block-protocol.md` lines 47, 89).

## Tool surface as the model sees it

The `TOOL_REGISTRY.insert_image` schema (`alongside-notes.html` lines 3875-3886) is what the model reads to decide whether and how to call the tool:

```js
insert_image: {
  schema: {
    description: "在笔记指定位置插入一张AI生成的图片。用户想要图片时调用。画面描述由你根据用户意图和笔记内容创作。",
    parameters: {
      type: "object",
      properties: {
        anchor_text: { type: "string", description: "笔记中用于定位的原文片段（逐字复制，保证唯一），图片将插在这段之后" },
        prompt: { type: "string", description: "画面描述：场景、主体、氛围，中文，根据用户意图和笔记内容创作" }
      },
      required: ["anchor_text", "prompt"]
    }
  },
  async run(args){ ... }
}
```

The OPS prompt tells the model *when* to use it and *how* to phrase the prompt (`alongside-notes.html` line 3423):

> "用户想要图片时，调用 insert_image。anchor_text 是定位片段（用户提到锚点N时，取该锚点段落的原文），prompt 是你根据用户意图和笔记内容创作的画面描述。"

The OPS prompt also forbids the model from naming the tool in user-visible copy (`alongside-notes.html` line 3398 — rule 1: "用户不是程序员；edit_workspace、insert_image 这些工具是软件提供的，永远不要向用户提起工具名和格式") and from claiming success without a successful tool result (`alongside-notes.html` line 3403 — rule 6: "禁止声称已经搜索、保存、打开、插入、修改、删除、移动、生成或记住，除非本轮对应工具确实成功返回"). When the round succeeds, the host returns `summary: "图片已生成并插入工作区"`; the user's conversational confirmation lives downstream in the `assistant(final)` message after the model sees that result. The expected tone is set at `alongside-notes.html` line 3430: "改动完成后的确认语要口语化，例如「拆好了」「图加上了」，不要提及任何格式或工具."

`insert_image` is also enumerated in `DOC_TOOLS` (`alongside-notes.html` line 2744, alongside `edit_workspace` and `set_title`), which means every successful round — including image inserts, which have no proposal/preview semantics — writes a revision entry through `writeRevision(...)` in `executeToolCall` (lines 2768-2774) keyed by `state.activeTurn` and `state.activeRequest`. The audit trail therefore covers image generation by default; a model cannot insert an image without the ledger knowing.

## State lifecycle and undo

`insert_image` does **not** push to `lastSnapshot`. `lastSnapshot` is declared at `alongside-notes.html` line 3221 (`let lastSnapshot = null;`); the `undoWorkspaceChange()` consumer is defined at `alongside-notes.html` lines 3223-3235 and reads it back to feed `setEditorHTML`, which awaits `settle()` so the rolled-back document is committed before the database write races in. The only writer is the `edit_workspace` success path: `snapshotBefore = workspaceHTML();` at line 3509 captures the full document before the eleven `applyWorkspaceOps` ops run, and `lastSnapshot = snapshotBefore;` at line 3529 stores it. `applyWorkspaceOps` itself lives at `src/bn/island.jsx` line 703 and is the only path that is given a user-visible "撤销修改" button (`alongside-notes.html` line 2847).

The image-block insertion is a one-shot primitive: if the user wants to remove it, they select the block and press `Backspace`, the same way they would any other block. The round-trip is also not transactional across the bridge and the editor — `apiFetch("/api/image")` succeeds, then `/api/upload_image` succeeds, then `insertBlocks` runs. Any failure between those three steps leaves the workspace in an intermediate state: a generated PNG that never made it into a block, or an image block whose URL is still the inline dataUrl because the upload failed. The tool layer's `{ok:false, error:...}` shape is the model's cue to either retry or report the failure to the user (OPS rule 6 at line 3403 and rule 7 at line 3404).

## Configuration

| Knob | Source | Default | Effect |
|---|---|---|---|
| `mmx` CLI | host `$PATH` | must be installed and logged in | `mmx image generate …` invoked by `POST /api/image`; failure surfaces as `HTTP 500 {"error":"..."}` (`alongside-bridge.js` lines 341, 876-877) |
| `ALONGSIDE_HOST` / `HOST` | env / CLI | `0.0.0.0` | The browser fetches `location.protocol + "//" + location.host` (`alongside-notes.html` line 3151 via `BRIDGE_URL`) so the bridge must be reachable from the browser origin; `127.0.0.1` is loopback-only |
| `ALONGSIDE_TOKEN` / `.alongside-token` | env / file | auto-created `0600` | The `apiFetch` helper attaches `X-Alongside-Token` on every bridge `/api/*` call (`alongside-notes.html` line 3163); `mmx` itself does not need a user identity |
| `images/` directory | filesystem | absent | Created on first `POST /api/upload_image`; gitignored; served via the auth-free whitelist regex `/^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/` (`alongside-bridge.js` line 943) |

There is no Alongside-side prompt template, style switch, or model selection for image generation — the model picks the scene from `args.prompt` and mmx handles the rest. Adding a new provider would be a `generateImage` rewrite in `alongside-bridge.js`, not a host change.

## Failure modes

Three documented failure modes map to the three process hops:

1. **Anchor missing or wrong** — `pmCalcImageAnchor` returns `{ ok: false }` because neither anchor slot is set and no block matches the 24-char prefix. The tool reports `找不到锚点或定位段落` and stops. No bridge call is made. This is by design — the bridge is expensive.

2. **mmx failure (binary missing, not logged in, timeout, OOM)** — `execFile` rejects with the first 300 characters of stderr (`alongside-bridge.js` line 341); `POST /api/image` returns `HTTP 500 { error: "<message>" }` (lines 876-877). The host's `generateImageAtBridge` throws, `insert_image.run` catches it (`alongside-notes.html` lines 3912-3913), and the tool result is `{ ok:false, error: "图片生成失败：<message>" }`. OPS rule 7 (line 3404) requires the model to acknowledge the failure in user-visible terms. The dataUrl never reaches the host, so no `/images/` file is created.

3. **Upload / dataUrl save failure** — `saveDataUrlImage` rejects with one of `无效的 dataUrl`, `空图片数据`, or the underlying `fs` error (`alongside-bridge.js` lines 355-359). `POST /api/upload_image` returns `HTTP 500`. The host's `try { … } catch(e2) {}` around the upload call (`alongside-notes.html` lines 3898-3904) **silently falls back to the inline dataUrl** — the image still renders, just without the disk-side benefits. A separate failure that is not silently caught: the second-look anchor check `__alongsideBN.getBlock(calc.blockId)` (`alongside-notes.html` lines 3906-3907) returns `锚点块已被删除` if the block vanished between anchor resolution and insertion; in that case no image block is inserted even though `/api/image` and `/api/upload_image` both succeeded.

A fourth, non-deterministic risk lives at the `mmx` subprocess boundary: a successful generation is whatever `mmx image generate --prompt …` decides to produce. There is no schema or content validation in Alongside; the host takes the PNG bytes verbatim and the model has no way to reject a generation it considers poor. If the round succeeds, OPS rule 6 (line 3403) forbids claiming any subjective quality beyond "图片已生成".

## Where this fits the round-trip

`insert_image` is one of the eleven tools the host wires to the editor island (`/openwiki/concepts/system-prompt-and-tools.md`). It sits in the `bridge + editor` branch of the tool dispatcher: it does not modify the workspace through `applyWorkspaceOps` like `edit_workspace`, but it does touch the workspace through `__alongsideBN.insertBlocks` (wrapped in `withToolMutation`) like a primitive edit. The general round-trip — `user → assistant(tool_calls) → tool(result) → assistant(final)` — applies identically, and the `historyOverride` path used by the post-tool follow-up call (`alongside-notes.html` lines 2828-2830) means a partial `insert_image` round (e.g. generation succeeded, anchor vanished) still records an `assistant(tool_calls)` plus its matching `tool(result)` row so the model never sees a stale claim of "图加上了".

## Cross-references

- Bridge `/api/image` and `/api/upload_image` route catalogue and `images/` whitelist: `/openwiki/architecture/local-bridge.md` lines 225-228, 263-269, 294, 302.
- The two-process split (browser ↔ bridge ↔ mmx) and graceful degradation paths: `/openwiki/integrations/external-tools.md` lines 17-45, 86-103, 142-164.
- Anchor slots and the `pmCalcImageAnchor` resolver: `/openwiki/workflows/anchors-focus-formatting.md`, and the resolver body at `src/bn/island.jsx` lines 660-676.
- `__alongsideBN.insertBlocks` and the `image` block projection: `/openwiki/concepts/ai-block-protocol.md` lines 47, 89; `__alongsideBN.insertBlocks` definition at `src/bn/island.jsx` line 942.
- `lastSnapshot` and undo semantics: `/openwiki/workflows/ai-tool-roundtrip.md`, `alongside-notes.html` lines 3221 (declaration), 3223-3235 (consumer), 3509-3529 (writer).
- Tool registry schema and the OPS prompt's user-language guard: `/openwiki/concepts/system-prompt-and-tools.md`.
- `images/` directory semantics and gitignore rationale: `/openwiki/concepts/persistence.md`.
