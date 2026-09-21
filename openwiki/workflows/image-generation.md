---
type: "Reference"
title: "Image Generation — `insert_image` → mmx → `/images/` → BN image block"
openwiki_generated: true
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-d9700505a7ad3997a5599f1d
    resource: repo://alongside-bridge.js
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---


# Image Generation — `insert_image` → mmx → `/images/` → BN image block

When the model decides the user wants an image, it emits an `assistant(tool_calls)` entry whose function name is `insert_image` with two arguments — `anchor_text` (a location hint) and `prompt` (a Chinese-language scene description). A single tool round then crosses three process boundaries: the browser (editor island + native host), the Node bridge, and the host `mmx` subprocess. The end result is one BlockNote `image` block sitting at the resolved location, backed by a file under `images/` that the bridge serves auth-free through the whitelist regex.

The whole round is implemented in `alongside-notes.html` lines 2730-2773 with three helper functions and two bridge routes. It is intentionally **not** routed through the model provider — the host calls the bridge directly while the model watches via the tool result.

## One-round sequence

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: a semicolon inside a label breaks rendering; rephrase the label. -->
```text
sequenceDiagram
    participant M as Model
    participant H as Host (alongside-notes.html)
    participant PM as __alongsidePM
    participant BN as __alongsideBN
    participant Br as alongside-bridge.js
    participant mmx as mmx CLI

    M->>H: tool_call insert_image(anchor_text, prompt)
    H->>PM: pmCalcImageAnchor(anchorPos, paraText.slice(0,24))
    PM-->>H: {ok, blockId} | {ok:false}
    H->>Br: POST /api/image {prompt} (timeout 260s)
    Br->>mmx: execFile("mmx", ["image","generate","--prompt",...,"--out",tmp,"--quiet","--non-interactive","--timeout","240"])
    mmx-->>Br: PNG file on disk
    Br->>Br: readFile + base64 + unlink(tmp)
    Br-->>H: {dataUrl: data:image/png;base64,…}
    H->>Br: POST /api/upload_image {dataUrl}
    Br->>Br: regex validate, write images/img-<ts>-<rand>.<ext>
    Br-->>H: {url: /images/<name>}
    H->>BN: getDocument().find(id===blockId)
    H->>BN: insertBlocks([{type:"image", props:{url, caption:prompt}}], ref, "after")
    BN-->>H: block inserted
    H->>H: saveAll() + updateWatch() + mascotTalk() + showToast
    H-->>M: tool_result {ok, summary:"图片已生成并插入工作区"}
```

*Caption: One tool round crosses the browser, the bridge, and the `mmx` subprocess; only the bridge and the editor island touch disk.*

## Step-by-step

### 1. Anchor resolution

`insert_image.run(args)` (`alongside-notes.html` lines 2742-2749) first translates the `anchor_text` argument into a BlockNote block id:

- The literal strings `"锚点1"` / `"锚点 1"` map to `anchorPos = 1`; `"锚点2"` / `"锚点 2"` map to `anchorPos = 2`. The OPS prompt (`alongside-notes.html` line 2429) tells the model that "用户提到锚点N时，取该锚点段落的原文" — the anchor is the user's reference, and the model's argument is the text the user can see on screen.
- The host delegates to `window.__alongsidePM.pmCalcImageAnchor(anchorPos, anchorText.slice(0, 24))` (`src/bn/island.jsx` lines 343-358). When `anchorPos` is `1` or `2`, the helper looks up `ctx.anchors.a` / `ctx.anchors.b` (the persistent anchor slots set by `Ctrl+click` on a block — see `/openwiki/workflows/anchors-focus-formatting.md`) and verifies the id is still present in `editor.document`. When `anchorPos` is null, the helper scans the document for the first 24 characters of the anchor text inside its `content` plain-text representation.
- A miss returns `{ ok: false }`; the tool reports `找不到锚点或定位段落` and stops before calling the bridge. The bridge is **not** contacted on a missed anchor — generation is expensive, so a missing anchor aborts cleanly.

### 2. Bridge image generation

When `pmCalcImageAnchor` returns `{ ok: true, blockId }`, `insert_image.run` calls `generateImageAtBridge(prompt)` (`alongside-notes.html` lines 2326-2336). That helper does `apiFetch("/api/image", { method: "POST", body: { prompt }, timeoutMs: 260000 })`.

The bridge side is `generateImage(prompt)` (`alongside-bridge.js` lines 264-279):

```text
mmx image generate --prompt <prompt> --out <tmpfile.png> --quiet --non-interactive --timeout 240
```

with `tmpfile = os.tmpdir()/alongside-img-<ts>-<rand>.png` and subprocess `timeout: 250000` ms, `maxBuffer: 10 * 1024 * 1024` bytes. The inner `--timeout 240` is in seconds (mmx's own clock); the bridge's `250000 ms` is the outer `execFile` envelope so a stuck subprocess is reaped before the host gives up.

`POST /api/image` (`alongside-bridge.js` lines 613-624) is the public wrapper. It truncates the prompt to 2000 characters (`String(prompt).slice(0, 2000)`, line 617), logs `image OK: <first 60 chars>` or `image FAIL: <first 200 chars>` for operator correlation, and on success returns `{ dataUrl }` of the form `data:image/png;base64,…`. The `tmpfile` is `unlink`'d in both the success and error branches so the system temp directory never accumulates artifacts (lines 271, 273). The `/api/image` route deliberately omits `USER` from its handler signature because `mmx` itself does not need it (`alongside-bridge.js` lines 173, 613-624) — token enforcement still runs at the dispatcher (lines 661-666).

The bridge page documents this as one of three CLI delegations (`/openwiki/architecture/local-bridge.md` lines 186-196) and the external-tools page records the cross-process split (`/openwiki/integrations/external-tools.md` lines 31-34, 84-101). The integration table at `/openwiki/integrations/external-tools.md` line 132 also notes that mmx must be installed and logged in out-of-band; there is no Alongside-side configuration beyond the binary being on `$PATH`.

### 3. DataUrl → `/images/` swap

The `dataUrl` returned by `/api/image` is roughly the size of the PNG plus ~33% overhead. Storing it directly in a BlockNote `image` block would make the note's serialized Markdown bloat the `localStorage` envelope and the SQLite `notes.content_md` column. The audit records this as `P1-3: 避免 dataUrl 撑爆 localStorage` (`alongside-bridge.js` lines 281-282, 196). To avoid that, the host immediately calls `POST /api/upload_image` with `{ dataUrl }` (`alongside-notes.html` lines 2754-2759).

The bridge side is `saveDataUrlImage(dataUrl)` (`alongside-bridge.js` lines 282-298):

1. The regex `/^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/` is enforced up front; anything else rejects with `无效的 dataUrl` (line 285).
2. `jpeg` is normalised to `jpg` for the on-disk extension (line 286); the buffer is `Buffer.from(payload, "base64")` (line 288); an empty buffer rejects with `空图片数据` (line 289).
3. The directory `images/` is created with `mkdir { recursive: true }` (line 291) — `IMG_DIR = path.join(ROOT, "images")` at line 27 — and the file is `images/img-<ts>-<rand>.<ext>`.
4. The response is the public path `/images/<name>` (line 295).

`POST /api/upload_image` (`alongside-bridge.js` lines 627-638) is the route wrapper; it logs `upload_image OK: /images/<name>` on success and `upload_image FAIL: <first 150 chars>` on failure.

The swap is best-effort: `try { … } catch(e2) {}` around the `apiFetch` call (`alongside-notes.html` lines 2753-2759) means an upload failure silently falls back to the original data URL as the image source. The image still renders — just with the larger payload inline. This matches the failure philosophy of `/openwiki/integrations/external-tools.md` lines 142-164: external CLIs are out of repo control, and graceful degradation beats hard failures.

### 4. Block insertion

After the upload, `insert_image.run` (`alongside-notes.html` lines 2761-2763) does:

```js
const ref = window.__alongsideBN.getDocument().find(b => b.id === calc.blockId);
if(!ref) return { ok:false, tool:"insert_image", error: "锚点块已被删除" };
window.__alongsideBN.insertBlocks(
  [{ type: "image", props: { url: imgSrc, caption: prompt } }],
  ref, "after"
);
```

Three things to notice:

- **Re-check the anchor against the live document.** The `pmCalcImageAnchor` check ran before the round trip; the document may have changed in the meantime. The `find(b => b.id === blockId)` after the upload is the second chance — if the user (or another tool in the same round) deleted that block, `insert_image` fails with `锚点块已被删除` rather than inserting an orphan next to nothing.
- **`type: "image"` is a BN built-in.** It uses the stock BN `image` block spec (one of the 16 block types the schema validates against at `src/bn/advanced-blocks.js` lines 346-374); alongside only adds `diagram` and `mindmap` on top of `defaultBlockSpecs` (line 287-291). The `image → {url, caption}` shape is the protocol projection in `src/bn/ai-protocol.js` (`openwiki/concepts/ai-block-protocol.md` line 32). The caption is set to the prompt so the block has a meaningful alt-text fallback when the image fails to load.
- **`insertBlocks` is a raw BN passthrough** exposed on `window.__alongsideBN` at `src/bn/island.jsx` line 583: `(blocks, reference, pos) => withEditor(editor => editor.insertBlocks(blocks, reference, pos), [])`. The third argument `"after"` is the BlockNote `pos` value: insert immediately after the reference block.

After insertion the host calls `saveAll(); updateWatch(); mascotTalk(); showToast("图片已插入")` (`alongside-notes.html` line 2764-2765). `saveAll` debounces the SQLite `POST /api/notes` save so the inserted image block reaches the database within the standard 5 s window; `showToast` is what the user sees.

The protocol layer additionally enforces that **`update_block` may not demote an `image` block to a different type** without it being in the safe list — but `insert_image` uses `insertBlocks` and never patches, so this rule does not apply (`src/bn/island.jsx` lines 648-652; `/openwiki/concepts/ai-block-protocol.md` line 72).

## Tool surface as the model sees it

The `TOOL_REGISTRY.insert_image` schema (`alongside-notes.html` lines 2730-2740) is what the model reads to decide whether and how to call the tool:

```js
insert_image: {
  schema: {
    description: "在笔记指定位置插入一张AI生成的图片。用户想要图片时调用。画面描述由你根据用户意图和笔记内容创作。",
    parameters: {
      type: "object",
      properties: {
        anchor_text: { type: "string", description: "笔记中用于定位的原文片段（逐字复制，保证唯一），图片将插在这段之后" },
        prompt:      { type: "string", description: "画面描述：场景、主体、氛围，中文，根据用户意图和笔记内容创作" }
      },
      required: ["anchor_text", "prompt"]
    }
  },
  async run(args){ ... }
}
```

The OPS prompt tells the model *when* to use it and *how* to phrase the prompt (`alongside-notes.html` line 2429):

> "用户想要图片时，调用 insert_image。anchor_text 是定位片段（用户提到锚点N时，取该锚点段落的原文），prompt 是你根据用户意图和笔记内容创作的画面描述。"

The OPS prompt also forbids the model from naming the tool in user-visible copy (`alongside-notes.html` line 2408) and from claiming success without a successful tool result (line 2413, OPS rule 6). When the round succeeds, the host returns `summary: "图片已生成并插入工作区"`; the user's conversational confirmation lives downstream in the `assistant(final)` message after the model sees that result. The expected tone is set at `alongside-notes.html` line 2439: "改动完成后的确认语要口语化，例如「拆好了」「图加上了」，不要提及任何格式或工具."

## State lifecycle and undo

`insert_image` does **not** push to `lastSnapshot`. `lastSnapshot` (`alongside-notes.html` line 2340) is reserved for the eleven `edit_workspace` ops that go through `applyWorkspaceOps` and may need a user-visible undo button (`alongside-notes.html` lines 2534, 3852-3858). The image-block insertion is a one-shot primitive: if the user wants to remove it, they select the block and press `Backspace`, the same way they would any other block. The round-trip is also not transactional across the bridge and the editor — `apiFetch("/api/image")` succeeds, then `/api/upload_image` succeeds, then `insertBlocks` runs. Any failure between those three steps leaves the workspace in an intermediate state: a generated PNG that never made it into a block, or an image block whose URL is still the inline dataUrl because the upload failed. The tool layer's `{ok:false, error:...}` shape is the model's cue to either retry or report the failure to the user (OPS rules 6-7 at lines 2413-2414).

## Configuration

| Knob | Source | Default | Effect |
|---|---|---|---|
| `mmx` CLI | host `$PATH` | must be installed and logged in | `mmx image generate …` invoked by `POST /api/image`; failure surfaces as `HTTP 500 {"error":"..."}` (`alongside-bridge.js` lines 268, 622) |
| `ALONGSIDE_HOST` / `HOST` | env / CLI | `0.0.0.0` | The browser fetches `location.protocol + "//" + location.host` (`alongside-notes.html` line 2266) so the bridge must be reachable from the browser origin; `127.0.0.1` is loopback-only |
| `ALONGSIDE_TOKEN` / `.alongside-token` | env / file | auto-created `0600` | The `apiFetch` helper attaches `X-Alongside-Token` on every `/api/*` call (`alongside-notes.html` line 2286); `mmx` itself does not need a user identity |
| `images/` directory | filesystem | absent | Created on first `POST /api/upload_image`; gitignored; served via the auth-free whitelist regex `/^\/images\/[A-Za-z0-9][A-Za-z0-9._-]*$/` (`alongside-bridge.js` line 686) |

There is no Alongside-side prompt template, style switch, or model selection for image generation — the model picks the scene from `args.prompt` and mmx handles the rest. Adding a new provider would be a `generateImage` rewrite in `alongside-bridge.js`, not a host change.

## Failure modes

Three documented failure modes map to the three process hops:

1. **Anchor missing or wrong** — `pmCalcImageAnchor` returns `{ ok: false }` because neither anchor slot is set and no block matches the 24-char prefix. The tool reports `找不到锚点或定位段落` and stops. No bridge call is made. This is by design — the bridge is expensive.

2. **mmx failure (binary missing, not logged in, timeout, OOM)** — `execFile` rejects with the first 300 characters of stderr (`alongside-bridge.js` line 271); `POST /api/image` returns `HTTP 500 { error: "<message>" }`. The host's `generateImageAtBridge` throws, `insert_image.run` catches it (`alongside-notes.html` lines 2767-2769), and the tool result is `{ ok:false, error: "图片生成失败：<message>" }`. OPS rule 7 (line 2414) requires the model to acknowledge the failure in user-visible terms. The dataUrl never reaches the host, so no `/images/` file is created.

3. **Upload / dataUrl save failure** — `saveDataUrlImage` rejects with one of `无效的 dataUrl`, `空图片数据`, or the underlying `fs` error (`alongside-bridge.js` lines 285-298). `POST /api/upload_image` returns `HTTP 500`. The host's `try { … } catch(e2) {}` around the upload call (`alongside-notes.html` lines 2753-2759) **silently falls back to the inline dataUrl** — the image still renders, just without the disk-side benefits. A separate failure that is not silently caught: the second-look anchor check (`alongside-notes.html` lines 2761-2762) returns `锚点块已被删除` if the block vanished between anchor resolution and insertion; in that case no image block is inserted even though `/api/image` and `/api/upload_image` both succeeded.

A fourth, non-deterministic risk lives at the `mmx` subprocess boundary: a successful generation is whatever `mmx image generate --prompt …` decides to produce. There is no schema or content validation in Alongside; the host takes the PNG bytes verbatim and the model has no way to reject a generation it considers poor. If the round succeeds, OPS rule 6 (line 2413) forbids claiming any subjective quality beyond "图片已生成".

## Where this fits the round-trip

`insert_image` is one of the eleven tools the host wires to the editor island (`/openwiki/concepts/system-prompt-and-tools.md` line 87). It sits in the `bridge + editor` branch of the tool dispatcher: it does not modify the workspace through `applyWorkspaceOps` like `edit_workspace`, but it does touch the workspace through `__alongsideBN.insertBlocks` like a primitive edit. The accompanying sequence diagram in `/openwiki/workflows/ai-tool-roundtrip.md` lines 26-79 includes `insert_image` in the "other workspace tools" branch (line 58) — `__alongsideBN.insertBlocks` — rather than the `applyWorkspaceOps` branch. The general round-trip — `user → assistant(tool_calls) → tool(result) → assistant(final)` — applies identically, and the four-message discipline enforced by `fetchHistory` (`alongside-notes.html` lines 2835-2837) means a partial `insert_image` round (e.g. generation succeeded, anchor vanished) still records an `assistant(tool_calls)` plus its matching `tool(result)` row so the model never sees a stale claim of "图加上了".

## Cross-references

- Bridge `/api/image` and `/api/upload_image` route catalogue and `images/` whitelist: `/openwiki/architecture/local-bridge.md` lines 170-171, 186-196, 220-228.
- The two-process split (browser ↔ bridge ↔ mmx) and graceful degradation paths: `/openwiki/integrations/external-tools.md` lines 17-45, 84-101, 142-164.
- Anchor slots and the `pmCalcImageAnchor` resolver: `/openwiki/workflows/anchors-focus-formatting.md` lines 19-23, 75-77, and the resolver body at `src/bn/island.jsx` lines 343-358.
- `__alongsideBN.insertBlocks` and the `image` block projection: `/openwiki/concepts/ai-block-protocol.md` lines 32, 70-72; `__alongsideBN.insertBlocks` definition at `src/bn/island.jsx` line 583.
- `lastSnapshot` and undo semantics: `/openwiki/workflows/ai-tool-roundtrip.md` lines 54-56.
- Tool registry schema and the OPS prompt's user-language guard: `/openwiki/concepts/system-prompt-and-tools.md` lines 75-91.
- `images/` directory semantics and gitignore rationale: `/openwiki/concepts/persistence.md` lines 79-86, 131, 164.
