---
type: concept
title: AI Block Protocol — Projection, BN ↔ Proto, and the Frozen Engine
description: The block_design.md v0.1 protocol that lets agents read and mutate a BlockNote document through typed blocks while the editor owns rendering, layout, and persistence.
tags: [ai-block-protocol, blocknote, semantic-blocks, projection, transaction-engine, frozen, alongsidebn, layout-invariant, version-cas]
sources:
  - id: openwiki-source-29f6d63d6da9c67d9cb84a47
    resource: repo://docs/block_design.md
  - id: openwiki-source-e3e55ef2e47ca3fb3eb99e5a
    resource: repo://docs/design-decisions.md
  - id: openwiki-source-c8deeb32b5568eb7345831e5
    resource: repo://src/bn/advanced-blocks.js
  - id: openwiki-source-79e728721640c53343b83c51
    resource: repo://src/bn/ai-protocol.js
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
  - id: openwiki-source-bdd2a5a096fbf34376a81148
    resource: repo://test/ai-protocol-projection.test.js
  - id: openwiki-source-9f6b0b937d5b6844478e3642
    resource: repo://test/ai-protocol.test.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# AI Block Protocol: Projection, Tools, Frozen Engine

The AI Block Protocol is the thin seam between the LLM agent and the BlockNote-based editor. It defines a flat block shape (`{id, type, data}`), a minimal tool surface (seven core verbs), and a semantic guarantee: agents express **intent** on a tree of typed blocks, the runtime owns **rendering, layout, validation, and persistence** (`docs/block_design.md` lines 18-22). Two structural invariants back the design (`docs/block_design.md` lines 1053-1083):

- **Agents never touch layout**. Node coordinates, viewport, CSS, and React props are runtime concerns; the protocol strips them before serializing blocks to the model (`src/bn/ai-protocol.js` lines 893-1079).
- **Human and AI manipulate the same semantic object**. Editing a paragraph, dragging a mindmap node, and patching `data.text` from a tool all converge on the block's persisted `data` — there is no separate "AI artifact" regenerated over the user's edits.

The runtime lives in `src/bn/ai-protocol.js`. It is intentionally split into two halves with different operational status (`src/bn/ai-protocol.js` lines 1-16; `docs/design-decisions.md` §11 lines 85-91):

- **Projection layer (in production)** — `bnBlockToProto`, `protoBlockToBN`, `applyProtoPatch`, the semantic-operation helpers (mindmap / flowchart / chart), and `toAIContext` consumed by the live `__alongsideBN` tool surface (`src/bn/ai-protocol.js` lines 23-107, 251-885; `src/bn/island.jsx` lines 865-1081).
- **`AIProtocolEngine` (FROZEN, 2026-09)** — `proposeTransaction` / `commitTransaction` / `undoTransaction` / `undoLastAI` and the optimistic-version CAS machinery (`src/bn/ai-protocol.js` lines 1129-1536). Never wired into the editor. The freeze exists because the production edit path already runs through `island.jsx` `applyWorkspaceOps` (snapshot + full-document rollback on failure, `src/bn/island.jsx` lines 668-789); keeping a parallel engine in source meant the unit tests passed while the code was unproven in production, and the engine's tree/graph data shapes for `flowchart`, `chart`, and `todo` did not match the actual `diagram` block storage (Mermaid plain text) in the editor (`docs/design-decisions.md` §11 lines 85-91). The freeze banner reads "本节引擎未接入生产链路（编辑走 island.jsx applyWorkspaceOps）; 冻结期间不新增能力、不修小鲴；重启前先读 docs/design-decisions.md 对应条目做双轨合并设计" (`src/bn/ai-protocol.js` lines 1122-1127).

## Projection layer: BN block ↔ protocol block

BlockNote's native block has `{id, type, content: InlineContent[], props: {...}, children?: Block[]}`. The protocol flattens this to `{id, type, data}` with type-specific `data` shapes (`src/bn/ai-protocol.js` lines 23-50):

| BN type | Protocol `data` shape |
| --- | --- |
| `heading` | `{text, level}` |
| `checkListItem` | `{text, checked}` (boolean-coerced) |
| `diagram` | `{engine, source}` — engine defaults to `mermaid`, source is the plain-text code |
| `mindmap` | `{text}` — the Mermaid source code; the tree shape is reconstructed by the runtime |
| `image` | `{url, caption}` |
| `codeBlock` | `{text, language}` |
| `table` | `{rows: string[][]}` |
| `quote`, `bulletListItem`, `numberedListItem`, `paragraph` | `{text}` |
| everything else | `{text}` |

For `diagram` and `mindmap`, the inline-content array can contain Tiptap "break" nodes (hard breaks, e.g. from pathological edits or legacy imports). A local helper maps any non-text node whose `type` contains `"break"` back to `"\n"` before joining the text (`src/bn/ai-protocol.js` lines 24-30). Without this normalization, a multi-line Mermaid source carried into the protocol would silently lose lines in `data.source` / `data.text`. The same reversal lives in `blockSourceText` (`src/bn/advanced-blocks.js` lines 87-96) and is consumed by the AI-readable export path (`src/bn/island.jsx` lines 520, 551, 870-885) so the export path never drops a newline either.

`bnBlockToProto(block, includeData)` returns `{id, type}` only when `includeData === false` — useful for a cheap "what blocks exist?" tool call (`src/bn/ai-protocol.js` lines 23-32). Nested `children` are recursed with `includeData` propagated (`src/bn/ai-protocol.js` line 48).

`protoBlockToBN(p, keepId)` is the inverse. `keepId` is forwarded to the produced BN block so `update_block` keeps the same identity (`src/bn/ai-protocol.js` line 89). One branch is **load-bearing**: the table case rebuilds `tableContent → tableRow → tableCell` from `data.rows: string[][]` (`src/bn/ai-protocol.js` lines 65-85). Without this branch, `protoBlockToBN` fell through to the default `paragraph` branch on table data, which meant `update_block` on a table silently collapsed the whole table to an empty paragraph. The fix is locked in by `test/ai-protocol-projection.test.js` lines 94-111.

`applyProtoPatch(protoBlock, patch)` writes keys prefixed with `data.` or `props.` to the corresponding nested object, and writes anything else at the top level (`src/bn/ai-protocol.js` lines 93-107). This is what makes `update_block({patch: {"data.text": "new"}})` a non-destructive partial mutation — the protocol never asks the agent to send a full replacement.

```mermaid
flowchart LR
    subgraph BN["BlockNote document"]
        B["bn block: id, type, content, props, children"]
    end
    subgraph Proj["Projection layer in production"]
        F1["bnBlockToProto"]
        F2["protoBlockToBN keepId"]
        F3["applyProtoPatch"]
    end
    subgraph Protocol["Protocol block shape"]
        P["id, type, data (text / rows / level / etc.)"]
    end

    B -->|"bnBlockToProto includeData"| P
    P -->|"protoBlockToBN keepId"| B
    P -->|"applyProtoPatch"| P
```

The diagram above shows that the protocol's `{id, type, data}` block is just a serialization view of the BN document — no separate "AI document" exists, which is the architectural intent from `docs/block_design.md` lines 1053-1083.

## Tool surface: seven core verbs on `window.__alongsideBN`

The seven core tools live on `window.__alongsideBN` (`src/bn/island.jsx` lines 865-1081), each wrapping BN block-editor calls and using the projection helpers. None of them manage array indices — every reference is a stable block id, which is why human reordering of the document does not break agent intent (`docs/block_design.md` lines 218-229).

- **`get_blocks({ids?, includeData?})`** (`src/bn/island.jsx` lines 926-935). Filters `editor.document` by `ids` if provided; defaults to the whole document. `includeData` defaults to `true`; `false` returns `{id, type}` only.
- **`insert_block({position: {before, after}, block: {type, data}})`** (`src/bn/island.jsx` lines 938-956). Uses `_protoToBN` then `editor.insertBlocks([bnBlock], reference, pos)`. Defaults to "after the last block" if `position` is empty. Returns the inserted block projected back through `_protoBlock` so the caller sees the canonical id.
- **`update_block({id, patch})`** (`src/bn/island.jsx` lines 959-975). Projects the target block, applies `applyProtoPatch`, rebuilds via `protoBlockToBN(b, id)` so the id is preserved, then calls `editor.updateBlock`. **Refuses type demotion on unpatchable types** — the safe list is `["paragraph","heading","quote","checkListItem","bulletListItem","numberedListItem","codeBlock","diagram","mindmap","image","table"]`; if the patch would change a block whose current type is *not* in that list (notably `file`, `video`, `audio`, `toggleListItem`), the call returns `{ok:false, error:"块 ... 不支持 update_block 修改"}` because `protoBlockToBN` has no constructor branch for those types and the change would silently drop the block onto the default `paragraph` branch (`src/bn/island.jsx` lines 967-971).
- **`delete_block({id})`** (`src/bn/island.jsx` lines 978-984). `editor.removeBlocks([b])` after locating the block.
- **`move_block({id, position: {before, after}})`** (`src/bn/island.jsx` lines 988-1008). BlockNote 0.54 has no direct move API, so this is implemented as `removeBlocks([b])` + `insertBlocks([{...b}], dest, "before"|"after")` + `updateBlock(ins, {id: origId})` to restore identity. If the destination block disappears between the two steps (an interleaving that should not occur in practice), the source block is restored to the document head and the call returns `{ok:false, error:"移动后目标块丢失，已恢复原位"}`.
- **`transform_block({id, targetType})`** (`src/bn/island.jsx` lines 1011-1032). Changes the block's representation form (paragraph → mindmap, paragraph → diagram, paragraph ↔ heading/quote/checklist/list/codeBlock). Single-block transform uses `updateBlock` so the id is preserved, satisfying `docs/block_design.md` §8 "Runtime completes the dance" — the agent does not have to delete + create + re-id.
- **`batch({operations})`** (`src/bn/island.jsx` lines 1036-1080). Deep-clones `editor.document` into a snapshot via `JSON.parse(JSON.stringify(...))`, then runs a two-pass loop. The first pass **pre-flights** every operation — target existence for `update_block`/`delete_block`/`move_block`/`transform_block`, `block.type` presence for `insert_block`, and self-move guard for `move_block` — and aborts immediately with `{ok:false, error, failedIndex}` if any op fails the pre-flight (no mutation has run yet). The second pass executes each op through the per-op methods; on any execution failure or thrown exception the snapshot is restored through `editor.replaceBlocks(editor.document, snapshot)` and the call returns `{ok:false, error, failedIndex, results}`. Success returns `{ok:true, results}`.

The shape of `position` is deliberately a directional anchor, not a numeric index (`docs/block_design.md` lines 124-168). This is what lets a user reorder paragraphs in the editor without invalidating the next batch of AI edits — the agent's "after `block_123`" intent still points at the same block.

## Block types and the registry

The protocol seeds eleven core types on module load: `paragraph`, `heading`, `quote`, `callout`, `todo`, `table`, `image`, `mindmap`, `flowchart`, `chart`, `divider` (`src/bn/ai-protocol.js` lines 1090-1116). Extensions register via `registerBlock({type, schema, renderer, editor, ai, toAIContext, defaultData})` (`src/bn/ai-protocol.js` lines 189-215) — the design contract is that the agent protocol does not change when new types are added; tools are added dynamically and only when the agent is about to use them (`docs/block_design.md` lines 704-741, 892-927).

The `ai` flag on each entry controls three capabilities: `readable`, `creatable`, `editable`. `getAIBlockTypes({readable, creatable, editable})` returns the matching subset (`src/bn/ai-protocol.js` lines 233-243). `resetRegistry()` re-seeds the eleven core types — used by tests to ensure isolation (`src/bn/ai-protocol.js` lines 1118-1120; `test/ai-protocol.test.js` lines 414-451).

## Semantic operations on structured blocks

The protocol layers higher-level verbs on top of `update_block` for the structured block types, so agents do not have to author deep JSON paths they would not otherwise understand.

**Mindmap** (`src/bn/ai-protocol.js` lines 251-492). Four verbs, all of which treat the mindmap as a `{root: MindmapNode}` tree:

- `mindmap_add_node(block, {parentId, text, style, id?, expectedVersion?})` pushes a new child to `parentId`'s `children` array; generates an `n_<random>` id if not supplied.
- `mindmap_update_node(block, {nodeId, patch, expectedVersion?})` writes `patch.text` and merges `patch.style` (existing keys not overwritten).
- `mindmap_delete_node(block, {nodeId, expectedVersion?})` splices the node from its `parent.children` and clears its own layout override; throws if `nodeId` is the root.
- `mindmap_move_node(block, {nodeId, newParentId, afterNodeId?, expectedVersion?})` detaches and re-inserts with cycle detection — moving `branchA` into one of its own descendants throws `Cycle detected. Cannot move node "branchA" into its own descendant "<id>"`. Layout overrides of siblings/other nodes are **never** touched.

The invariant tested in `test/ai-protocol.test.js` lines 225-262 — manual `layoutOverrides` set by the user (e.g. `{n1: {x: 150, y: -80}}`) survive `mindmap_add_node` and `mindmap_update_node` unchanged, and `runtimeState.viewport.zoom` is preserved — is what makes the design work: agents edit text, layout survives.

**Flowchart** (`src/bn/ai-protocol.js` lines 498-768). Data is `{nodes: [{id, text, kind}], edges: [{id, from, to, label?}]}`. Operations: `flowchart_add_node`, `flowchart_update_node`, `flowchart_delete_node` (cascades — edges incident to the deleted node are removed), `flowchart_add_edge`, `flowchart_delete_edge`. `kind` is one of `process | decision | start | end`; unknown values fall back to `process`. Three runtime converters materialize the tree into a layout format:

- `flowchartToMermaid(data)` → `flowchart TD` source with shape syntax per `kind` (`src/bn/ai-protocol.js` lines 604-635).
- `flowchartToGraphviz(data)` → DOT source with `shape=box|ellipse|diamond` (`src/bn/ai-protocol.js` lines 640-667).
- `flowchartToLayout(data, layoutOverrides)` → `{nodes: [{id, text, kind, position, isManualLayout}], edges}` for React Flow (`src/bn/ai-protocol.js` lines 673-768). Manual overrides are preserved verbatim with `isManualLayout: true`; auto layout is computed by BFS layering.

The BFS layering is **first-arrival only** — a node's layer is set on the first time it is reached and never updated (`src/bn/ai-protocol.js` lines 708-715). This was a regression fix from the 2026-09 review. A cyclic edge `a → b → a` would, under "allow update to higher layer" semantics, push `a` and `b` to layer 2 forever, draining the queue and hanging the layout call. With first-arrival, cyclic edges terminate and a single non-cycle successor still gets its expected layer (`test/ai-protocol.test.js` lines 785-811).

**Chart** (`src/bn/ai-protocol.js` lines 775-885). `chartToEChartsOption(chartData)` validates the data (`bar | line | pie | scatter | radar`, non-empty `series[].values`), then synthesizes the full ECharts option (axes, legend, tooltip, animation). `pie` and `radar` map `x[]` to indicator names and `series[0].values` to the slice/series data. The agent sends clean semantic data; the runtime owns the ECharts vocabulary so the model context is not polluted with axis/grid/series-styling noise (`docs/block_design.md` lines 668-700).

## `toAIContext`: stripping the runtime so the model only sees semantics

`toAIContext(block)` (`src/bn/ai-protocol.js` lines 893-1079) is the agent-visible serialization that the model sends and receives. It strips everything an agent should not depend on:

- For `mindmap`: prunes each node to `{id, text, children}` — no `style`, no layout coordinates. Summary is `"<root.text>，共 N 个节点"`.
- For `table`: keeps `{columns, rows}` with `id/name/type` and `id/cells`, deep-cloned.
- For `todo`: computes `"待办清单：<done>/<total> 已完成"`.
- For `flowchart`: keeps `{nodes: [{id, text, kind}], edges: [{id, from, to, label?}]}` and computes `"流程图：<n> 个节点，<m> 条连线"`.
- For `chart`: keeps `{type, title, x[], series: [{name, values}]}` and computes `"<type> 图表[：<title>]，<n> 个系列"` (the title segment is included only when present).
- For everything else: falls back to a deep clone of `data` with `layoutOverrides`, `viewport`, `zoom`, `pan`, `dom`, `coordinates` explicitly deleted.

`documentToAIContext(blocks)` runs `toAIContext` over a whole document array and drops `null` results (`src/bn/ai-protocol.js` lines 1081-1084).

This is what enforces the "agent doesn't touch layout" invariant at the protocol layer — even if the runtime leaks `viewport` or `layoutOverrides` onto the live block, the agent never sees them.

## Optimistic concurrency with `expectedVersion`

The protocol uses optimistic concurrency control per block (`src/bn/ai-protocol.js` lines 155-181; `docs/block_design.md` lines 789-818). Every block carries a `version` (default 1). Any mutation through `checkAndIncrementVersion(block, expectedVersion)`:

- If `expectedVersion` is provided and does not equal `block.version`, throws `VersionConflictError` with `error: "version_conflict"`, `code: "version_conflict"`, `blockId`, `expectedVersion`, and `currentVersion` (`src/bn/ai-protocol.js` lines 155-167).
- If `expectedVersion` matches (or is null/undefined), sets `block.version = currentVersion + 1` and updates `meta.updatedAt`.

`getBlocks()` / `getBlock()` in the engine `deepClone` results so the caller cannot accidentally commit on the in-memory block (`src/bn/ai-protocol.js` lines 1143-1152). When a conflict fires, the agent is expected to re-read the block, re-plan the change, and retry — silent overwrite is forbidden (`docs/block_design.md` lines 815-818).

The mindmap and flowchart semantic operations respect `expectedVersion` and route through `checkAndIncrementVersion` so an agent cannot update a mindmap node while a user has modified the parent block (`src/bn/ai-protocol.js` lines 339-492, 505-599). `test/ai-protocol.test.js` lines 572-610 verifies the throw, the in-flight document staying uncorrupted, and the version counter advancing only on a successful update.

## Frozen transaction engine (2026-09)

The `AIProtocolEngine` (`src/bn/ai-protocol.js` lines 1129-1536) is the in-memory block model that bundles `proposeTransaction` → `commitTransaction` / `rejectTransaction` plus `undoTransaction` / `undoLastAI` and a `redoStack`. It is a complete unit-test-passing implementation (9 top-level tests with 22 nested `t.test()` cases in `test/ai-protocol.test.js`, plus 2 cycle-regression top-level tests at the end) but has never been wired into the editor — its `flowchart` / `chart` / `todo` data shapes did not match the actual `diagram` block storage (Mermaid plain text) in BlockNote, and the production edit path goes through `island.jsx` `applyWorkspaceOps` (snapshot + full-document rollback on failure) instead (`docs/design-decisions.md` §11 lines 85-91).

```mermaid
stateDiagram-v2
    [*] --> Empty: new AIProtocolEngine
    Empty --> Pending: proposeTransaction
    Pending --> Committed: staged.commit
    Pending --> Rejected: staged.reject
    Pending --> Pending: another proposeTransaction
    Committed --> Committed: another proposeTransaction
    Committed --> Undone: undoTransaction or undoLastAI
    Undone --> Undone: another undoTransaction
    Committed --> [*]: never wired
    note right of Undone
      redoStack is populated by undoTransaction
      but no redo method ever pops it.
    end note
```

The state diagram above shows the engine's full lifecycle as implemented (`src/bn/ai-protocol.js` lines 1342-1536). None of these transitions reach the live editor — every state change happens on `this.blocks`, the engine's own in-memory array.

The freeze is recorded by a `⚠️ FROZEN（2026-09 决策）` banner at the top of the engine section (`src/bn/ai-protocol.js` lines 1122-1127) and reinforced by `docs/design-decisions.md` §11 lines 85-91: "引擎写完了、49 个单测护着，但从未接入真实编辑器" — the engine is well-tested but unproven in production, and shipping both `applyWorkspaceOps` and `AIProtocolEngine` would let them drift. The safety net is `test/ai-protocol.test.js`, which must remain green so the engine can be revived when the dual-track merge design is done.

What the engine actually does (preserved verbatim, do not patch for live use without the merge design):

- `_executeOp(targetBlocks, op)` dispatches 16 operations: `insert_block`, `update_block`, `delete_block`, `move_block`, `transform_block`, four `mindmap_*`, five `flowchart_*` (`src/bn/ai-protocol.js` lines 1161-1337).
- `proposeTransaction({actor, operations, description})` deep-clones the block list, dry-runs every operation on the clone (throws if any validation/version check fails), then computes a diff preview with `added[]`, `updated[]`, `deleted[]` and a heuristic `isLargeEdit` flag (`added + updated + deleted >= 3 || deleted >= 2 || any transform_block`) (`src/bn/ai-protocol.js` lines 1342-1411).
- `commitTransaction(id)` swaps `this.blocks` for the simulated clone, records `snapshotBefore` / `snapshotAfter`, pushes onto `undoStack`, clears `redoStack` (`src/bn/ai-protocol.js` lines 1413-1450).
- `rejectTransaction(id)` deletes the staged entry without touching `this.blocks` (`src/bn/ai-protocol.js` lines 1452-1460).
- `executeTransaction({previewMode: true})` routes to `proposeTransaction`; otherwise stages and immediately commits (`src/bn/ai-protocol.js` lines 1465-1473).
- `undoTransaction(transactionId)` and `undoLastAI()` restore `this.blocks = deepClone(txRecord.snapshotBefore)`, push the inverse onto `redoStack` (`src/bn/ai-protocol.js` lines 1479-1527). `canUndoAI()` returns `true` if any reversible `actor==='ai'` record exists. (Note: `redoStack` is populated but never read; no redo method is implemented.)

The key design choice the freeze preserves is that **human input and AI input share the same semantic block model** even though two transaction systems touch it. The production path uses `applyWorkspaceOps` because it sits directly on BlockNote; the engine preserves the "Undo AI change" atomic-rollback story as a reference implementation.

## Layout invariant and human edit preservation

The "Agent expresses intent; runtime owns layout" promise (`docs/block_design.md` lines 18-22) is enforced in three places:

1. **`toAIContext` strips layout** so the model never sees or learns to depend on it (`src/bn/ai-protocol.js` lines 893-1079).
2. **Semantic operations on mindmaps and flowcharts read-modify-write only the targeted node** — sibling `layoutOverrides`, viewport, and zoom are never reassigned (`src/bn/ai-protocol.js` lines 251-492, 498-768; `test/ai-protocol.test.js` lines 225-262).
3. **`update_block` patches by path** instead of replacing the block (`src/bn/ai-protocol.js` lines 93-107; `docs/block_design.md` lines 174-200) — human edits to other fields of the same block are preserved.

The cost of violating any of these is captured by the table gotcha above: when `protoBlockToBN` did not have a `table` branch, a single `update_block` call against a table collapsed the whole table to an empty paragraph, because the projection silently substituted a `paragraph` block whose `content` did not exist on the original (`src/bn/ai-protocol.js` lines 65-85; `test/ai-protocol-projection.test.js` lines 94-111). The same class of bug would apply to any future block type whose projection is added to `bnBlockToProto` but not mirrored in `protoBlockToBN`.

## Focused tests

Two test files pin down the surface in this page (`test/ai-protocol-projection.test.js`, `test/ai-protocol.test.js`):

- **Projection** (`test/ai-protocol-projection.test.js`, 13 tests). `bnBlockToProto` for `heading` / `checkListItem` / `diagram` / `table` (verifies `string[][]` shape) / nested `children` / `includeData=false`. `protoBlockToBN` for `checkListItem` with `keepId`, unknown-type demotion to `paragraph`, the table round-trip (the bug-fix), `divider`, and table fallback for non-array `rows`. `applyProtoPatch` for `data.*`, `props.*`, and top-level keys. Plus a BN → protocol → BN round-trip test for `diagram`.
- **Engine + semantics** (`test/ai-protocol.test.js`, 9 top-level tests with 22 nested `t.test()` cases, plus 2 cycle-regression top-level tests at the end). Mindmap add/update/delete/move with layout-invariant assertion, deep-cycle rejection, root-protection on delete and move. Flowchart operations with cascade edge deletion and `flowchartToLayout` preserving manual overrides. `chartToEChartsOption` for bar and pie + invalid-type rejection. Registry CRUD plus `getAIBlockTypes` filtering by `readable/creatable/editable`. `toAIContext` pruning `runtimeState`, `layoutOverrides`, `viewport`, `style`, `canvasRef`. `VersionConflictError` on mismatched `expectedVersion` (block stays uncorrupted). `proposeTransaction`/`commitTransaction`/`rejectTransaction` round-trip with diff preview. `undoLastAI` restores exact blocks and versions. BFS-layering termination on cyclic edges (2026-09 regression guard).

The engine tests are part of the freeze contract — they must stay green while the engine is offline, so that whoever does the dual-track merge design has a working safety net to verify against (`docs/design-decisions.md` §11 line 91).

## Cross-references

- Protocol specification (sections referenced by this page): `docs/block_design.md` lines 1-1142.
- Frozen-engine decision and rationale: `docs/design-decisions.md` §11 lines 85-91.
- `__alongsideBN` consumer wiring and full method list: `src/bn/island.jsx` lines 865-1081.
- Editor island architecture and the host-side tool layer that calls `__alongsideBN`: `/openwiki/architecture/editor-island.md`.
- Production edit pipeline (`applyWorkspaceOps` snapshot-rollback path): `src/bn/island.jsx` lines 668-789.
- `blockSourceText` helper that exports diagram/mindmap source: `src/bn/advanced-blocks.js` lines 87-96; consumed at `src/bn/island.jsx` lines 520, 551, 870-885.
