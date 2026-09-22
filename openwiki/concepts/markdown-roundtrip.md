---
type: concept
title: Markdown Import & Export Round-Trip
description: How Alongside parses the AI-friendly Markdown protocol vocabulary into legacy art DOM or BlockNote nodes, how it normalizes tool-issued Markdown before applying edits, how older .art transport HTML is migrated to standard BlockNote nodes on import, and how the docToMarkdown/blockToMarkdown exporters reconstruct a round-trippable AI-readable Markdown form from the live BN document.
tags: [markdown, import, export, round-trip, alongside-md, blocknote, ai-block-protocol, mermaid, mindmap, callout, highlight, legacy-dom, normalize-legacy]
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-5a4462093d49fe98918a9698
    resource: repo://docs/audit-report.md
  - id: openwiki-source-20ee389e00599480074c5db4
    resource: repo://docs/repair-acceptance-current.md
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
  - id: openwiki-source-6cd3e5d30b45e69bc96285e5
    resource: repo://src/bn/md-import.js
  - id: openwiki-source-6d3d6f9f4d4eb505dfed5992
    resource: repo://src/entry-md.js
  - id: openwiki-source-50c2bfd3468918f5fb2a3873
    resource: repo://test/md-import.test.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Markdown Import & Export Round-Trip

Alongside speaks Markdown in two directions. The browser exports a note's BlockNote document as the protocol-shaped Markdown that the model is trained to read (`window.__alongsidePM.docToMarkdown`, `src/bn/island.jsx` lines 471-543) and imports Markdown fragments either from the user (file load, restored DB row, legacy localStorage archive, history preview, revision restore) or from the model's `edit_workspace` tool (`src/bn/island.jsx` lines 1225-1256, `applyWorkspaceOps` at lines 672-789). The import surface lives in **one source module**, `src/bn/md-import.js`, which is bundled once into the synchronous classic script `alongside-md.js` (so `mdToNoteHTMLSafe` is available before the editor island mounts, `src/entry-md.js` lines 1-7) and is consumed directly by `node:test` (`test/md-import.test.js` line 6). The single-source rule is enforced by the header comment in `src/bn/md-import.js` lines 1-8 and reaffirmed by the host page comment at `alongside-notes.html` lines 3231-3236 ("artWrap/escT/inlineMD/mdToNoteHTML/mdToNoteHTMLSafe 已抽至 src/bn/md-import.js（单一来源），由 alongside-md.js 同步提供全局符号（岛加载前可用），源码唯一可编辑处在 src/bn/md-import.js").

```mermaid
flowchart LR
  subgraph Out["Export side"]
    Doc["editor.document - BlockNote blocks"]
    DocToMD["__alongsidePM.docToMarkdown - island.jsx 471-543"]
    BlockToMD["__alongsideBN.blockToMarkdown - island.jsx 870-885"]
    DiagramBlock["diagram or mindmap blocks - mermaid fence"]
    PlainBlock["standard blocks - BN blocksToMarkdownLossy"]
    TableBlock["table blocks - hand-rolled pipe serializer"]
    Doc --> DocToMD --> DiagramBlock
    Doc --> DocToMD --> PlainBlock
    Doc --> DocToMD --> TableBlock
    Doc --> BlockToMD
  end
  subgraph In["Import side"]
    MDFile["loadMDFile - notes.html 4296-4315"]
    LegacyUp["upgradeLegacyMarkdown - notes.html 1748-1758"]
    ToolLoad["toolLoadNote - notes.html 5208-5233"]
    Restore["restoreWorkspaceForSession - notes.html 5435-5474"]
    RevPreview["revisionPreview - notes.html 4675-4695"]
    RevRestore["revision restore - notes.html 4773-4783"]
    MdImport["src/bn/md-import.js mdToNoteHTMLSafe"]
    Norm["normalizeToolMarkdown - island.jsx 1150-1215"]
    Extract["extractCustomBlocks - island.jsx 1101-1126"]
    WhileH["withHighlightHTML - island.jsx 1219-1224"]
    HTML2Blocks["htmlToBlocks - island.jsx 1345-1388"]
    LegacyHTML["normalizeLegacyHTML - island.jsx 1286-1343"]
    MDFile --> MdImport
    LegacyUp --> MdImport
    ToolLoad --> MdImport
    Restore --> MdImport
    RevPreview --> MdImport
    RevRestore --> MdImport
    MdImport --> LegacyHTML --> HTML2Blocks
  end
  subgraph Tool["Tool-issued Markdown path"]
    EditWS["edit_workspace - applyWorkspaceOps island.jsx 672-789"]
    MdToBlocks["mdToBlocks - island.jsx 1225-1256"]
    EditWS --> MdToBlocks --> Norm --> Extract
    Extract --> WhileH
  end
```

*Export side reads `editor.document`; the three import paths converge on `mdToNoteHTMLSafe` for HTML/markdown strings, while the tool-issued path runs the Markdown through `normalizeToolMarkdown` → `extractCustomBlocks` → `withHighlightHTML` and assembles live BN blocks. The legacy HTML migrator `normalizeLegacyHTML` sits between `mdToNoteHTMLSafe` and the editor's HTML parser.*

The two flows never share a copy: the export side reads the live BN document and emits a normalized Markdown string; the import side parses a Markdown string into either BN blocks (live editor) or legacy `.art` HTML (offline upgrade paths that run before the editor exists), then `normalizeLegacyHTML` unrolls any `.art` subtree into standard BN nodes so the live document never carries a `.art` wrapper.

## The single-source module: `src/bn/md-import.js`

`src/bn/md-import.js` is the canonical home of the parser. The module exports five functions (`src/bn/md-import.js` line 301):

- `escT(s)` — HTML-escapes `& < > " '` (`src/bn/md-import.js` lines 11-13). Every other function in the file routes untrusted text through it before concatenating into a DOM string.
- `artWrap(cls, tag, inner)` — produces the `<div class="art <cls>" contenteditable="false"><div class="art-tag">…</div>…</div>` shell used for components (`src/bn/md-import.js` lines 14-18). The shell now lives only as transport syntax; the live document never contains an `.art` DOM because `normalizeLegacyHTML` rewrites it on import.
- `inlineMD(s)` — the inline-only Markdown subset (`src/bn/md-import.js` lines 21-36): backtick code spans, `**bold**`, `*italic*` (rejects asterisk lookalikes via `(^|[^*])\*([^*\s][^*]*)\*(?![*])`), `==highlight=={yellow|green|blue|pink|red|orange|purple}` (or bare `==…==` falling back to yellow), the `<u>…</u>` escape, and the link rules.
- `mdToNoteHTML(md)` — the block parser (`src/bn/md-import.js` lines 52-291). Returns the legacy `.art` HTML string.
- `mdToNoteHTMLSafe(md)` — the file-loader safe variant (`src/bn/md-import.js` lines 295-299). Replaces `\n` with the placeholder `\u0001ALN_NL\u0001` before parsing and restores it after, so a user-authored literal `\n` is not collapsed to a real newline. Used by every file/DB/legacy/revision import path; calling the unsafe `mdToNoteHTML` on file content silently converts literal backslash-n to line breaks.

The same source module is loaded three ways:

1. **Synchronous classic script** — `src/entry-md.js` is the esbuild IIFE entry that re-exports the five symbols plus `diffRevisionText` onto `window` (`src/entry-md.js` lines 1-7). The build is `npm run build:md` (`package.json` line 10). The script tag is `<script src="./alongside-md.js">` near the top of the host page (`alongside-notes.html` line 18, without `defer`) so the parser is available **before** the editor island's async `<script>` even appears in the DOM.
2. **Editor island** — `src/bn/island.jsx` reaches the same parser through the same `window` symbols exposed by `alongside-md.js`, and uses it for the legacy `.art` migration in `normalizeLegacyHTML` (lines 1286-1343) and the pre-`htmlToBlocks` HTML rewrite (`src/bn/island.jsx` lines 1345-1388).
3. **`node:test`** — `test/md-import.test.js` requires the module directly to exercise the parser without a DOM (`test/md-import.test.js` line 6).

The header comment at `src/bn/md-import.js` lines 1-8 spells out the rule the rest of the codebase relies on: **do not fork the implementation** between the sync-loader and any other consumer. The host page comment at `alongside-notes.html` lines 3231-3236 reiterates that the only editable source is `src/bn/md-import.js`.

## Protocol vocabulary the Markdown is allowed to contain

The vocabulary is what makes the round-trip survive the editor's structural collapse to plain HTML. Each token is a piece of AI-readable Markdown the model is expected to write and that the parser knows how to project into a recognizable editor block. Four tokens — `[!ALONGSIDE]` component blocks, `[!tip|warn|warning|note|info]` callouts, ` ```mermaid ` fences, and the `【思维导图（缩进即层级）】` sentinel — are **transport syntax** that never appears in the editor document as itself; they collapse to standard BN nodes on import.

### `[!ALONGSIDE]` component blocks

The line `> [!ALONGSIDE] <label>` opens a component block whose body is the subsequent quote-prefixed lines, terminated either by `<!-- /ALONGSIDE -->` or by the next blank line / next `> [!ALONGSIDE]` header (`src/bn/md-import.js` lines 64-77). The label is HTML-escaped on import (`src/bn/md-import.js` line 65) so an injected label cannot produce raw markup — the regression test at `test/md-import.test.js` lines 77-81 asserts this with `<img src=x onerror=alert(1)>`. The body is dispatched by shape:

- **Image** — a single body line matching `![alt](src)` plus an optional `<!-- alongside-img-alt: … -->` line is rendered as an `art.img` block (`src/bn/md-import.js` lines 78-98). The src is protocol-whitelisted to `https?://`, root-relative `/…`, and `data:image/(png|jpe?g|gif|webp);base64,…` (line 85); anything else falls back to a `<div class="ph-box">` placeholder with a "图片源不可信，未加载" warning (lines 88-91) — the same fallback exercised by `test/md-import.test.js` lines 86-91.
- **Table** — `|`-prefixed body lines are filtered to drop the separator row and split into header + body rows, with `\|` escape handling and automatic "列N" naming for empty header cells (`src/bn/md-import.js` lines 99-113).
- **Todo** — every body line matches `^\s*-\s*\[[ xX]\]\s+` (lines 114-120). `done` becomes the `done` class on the rendered `<div class="todo-row">`; the regression test at `test/md-import.test.js` lines 58-63 covers the `[ ]`/`[x]` round-trip.
- **Mindmap** — every body line matches `^\s*-\s` but not the todo pattern (lines 121-132). Indent becomes nesting depth; output is a nested `<ul>` inside `art.mm`.
- **Story** — the catch-all (line 133) renders the body lines as `<p>` paragraphs inside `art.story`.

A historical P1 bug — `[!ALONGSIDE]` swallowing the paragraphs that follow the block — is regression-guarded by `test/md-import.test.js` lines 82-85. The picture-branch explicitly avoids the same trap by re-emitting body paragraphs (line 94) and skipping the spurious `i++` that ate the next block header (the comment at lines 95-96). The picture-branch inline alt comment is scoped to the body (`src/bn/md-import.js` lines 82-84) so multi-image blocks cannot cross-borrow alts.

### `[!tip] / [!warn] / [!note] / [!info]` callout blocks

A line `> [!tip] 标题` (or `warn|warning|note|info`, with `warning` normalized to `warn` and `info` to `note` at `src/bn/md-import.js` lines 188-190) opens a callout. Subsequent `>` lines are merged into the body, with a tolerant fallback that picks up un-prefixed continuation lines until a new block-marker appears (lines 192-197). The render target is `<div class="art callout <tone>">` with each line as `<div class="callout-line">…</div>`, and the `[!tip]` marker itself is never emitted as visible text — `test/md-import.test.js` lines 70-76 asserts both the tone class and the marker suppression. After `normalizeLegacyHTML`, the callout collapses into a plain `<blockquote>` whose paragraphs are the callout lines; the tone is then re-carried by the BlockNote `quote` block on the editor side (`src/bn/island.jsx` lines 1325-1335).

A second, simpler callout path sits at `src/bn/md-import.js` lines 241-255: it emits `<blockquote class="tip|warn|note">` rather than `art.callout`, and is only reached when the first `[!tip|warn|note]` marker is *not* on a `> `-prefixed line. In practice the model-facing path goes through the first branch.

### `==highlight=={color}` inline mark

The inline format `inlineMD` (`src/bn/md-import.js` lines 21-36) replaces `==…=={yellow|green|blue|pink|red|orange|purple}` with `<span data-style-type="backgroundColor" data-value="$2">$1</span>` and a bare `==…==` with `<span data-style-type="backgroundColor" data-value="yellow">$1</span>` (lines 29-30). The block comment at lines 26-28 explains why the legacy `<mark class="hl-*">` form was abandoned: BlockNote 0.54 discards it on import and the highlight silently degrades to plain text — "荧光笔消失/变淡"的根因之一.

The editor-side path goes through a separate helper inside `src/bn/island.jsx` lines 1219-1224 (`withHighlightHTML`). Because BlockNote's own `markdownToHTML` does not understand `==…=={color}`, `withHighlightHTML` runs that converter first and then post-processes the HTML to `<span style="background-color: …">` — BlockNote 0.54 only honours the inline `style` attribute for the backgroundColor mark. The color set in this branch is intentionally narrower (`yellow|green|blue|pink` only, lines 1222-1223) because the BlockNote color palette is narrower than the legacy `.art` shell's was. Round-trip compatibility is preserved: the editor's export through `__alongsidePM.docToMarkdown` (lines 471-543) rewrites `backgroundColor` back to literal `==…=={color}` text before sending it to `blocksToMarkdownLossy`, so a re-import via `withHighlightHTML` will pick up the same highlight. `test/md-import.test.js` lines 17-22 covers both the bare and color-suffix forms.

### ` ```mermaid ` fenced blocks

Lines ` ```mermaid ` … ` ``` ` become `<pre class="alongside-mermaid">` with the inner code HTML-escaped (`src/bn/md-import.js` lines 263-270). The `escT` pass escapes `<` to `&lt;`, so `graph A-->B` becomes `graph A--&gt;B` — verified by `test/md-import.test.js` lines 92-96. This pre is the **transport syntax** the editor uses to ferry mermaid text from Markdown to the `diagram` block: `extractCustomBlocks` in `src/bn/island.jsx` lines 1101-1126 lifts the fence out of the raw markdown on the `edit_workspace` side and replaces it with a `diagram` block object directly (`src/bn/island.jsx` lines 1107-1113); on the `mdToNoteHTMLSafe` side, `normalizeLegacyHTML` keeps the `<pre>` verbatim (line 1339) and `htmlToBlocks` rehydrates it as `{type:"diagram", props:{engine:"mermaid", layout?:"tree"}, content: src}` (`src/bn/island.jsx` lines 1374-1382).

### `【思维导图（缩进即层级）】` sentinel

A line matching the literal sentinel starts a mindmap section whose body is every subsequent non-blank line until a fence or end of input (`src/bn/md-import.js` lines 272-278). The body becomes `<pre class="alongside-mindmap">…</pre>` with the lines HTML-escaped. As with mermaid, this is transport syntax: `htmlToBlocks` reads the pre's textContent and constructs a `mindmap` block (`src/bn/island.jsx` line 1382). On the `edit_workspace` import side, `normalizeToolMarkdown` (lines 1150-1215) recognizes the same sentinel at lines 1178-1186 and converts the indented body into mermaid mindmap syntax through `mindmapLinesToMermaid` (lines 1129-1144); the function escapes the four mermaid node-shape characters `()[]{}` to full-width forms (`（）【】｛｝`) before joining, so a node label containing parentheses does not break parsing.

### Plain Markdown blocks

The remaining block patterns are standard Markdown, projected into HTML the BlockNote HTML importer understands:

- **Headings** (`# … ######`) — the level mapping is one-to-one and authoritative: `#→<p class="h">`, `##→<p class="h2">`, `###→<p class="h3">`, `####→<p class="h4">`, `#####→<p class="h5">`, `######→<p class="h6">` (`src/bn/md-import.js` lines 174-183). The mapping is regression-guarded by the level-1-to-6 loop at `test/md-import.test.js` lines 37-39 and verified with three explicit assertions at lines 34-36 (`#` → `h`, `###` → `h3`, `#####` → `h5`). An isolated `#` with no text is **discarded** (line 179) so the model's mid-edit clear doesn't leak hash marks as visible text (test lines 32-42).
- **Tables** — bare `|`-prefixed lines (not inside a component block) are coalesced by merging blank lines between pipe rows (lines 142-147) — this is the regression fix for the "table splits on blank line" bug documented in `docs/repair-acceptance-current.md` lines 52-56. The separator-row check is restricted to index 1 and must contain `-` or `:` so an empty data row (`| | |`) is never mistaken for a separator (lines 149-151). Empty header cells get `列N` names (line 157); short data rows are padded and long ones truncated to the header column count (lines 161-162). When there are zero data rows the table is given a placeholder `<tr><td>—</td>…</tr>` (line 166); the test at `test/md-import.test.js` lines 43-57 covers the empty-header, escape-`\|`, blank-row merging, and placeholder-row branches.
- **Blockquotes** — contiguous `>` lines merge into one `<blockquote>` of `<p>` paragraphs (lines 201-207); the callout branch (lines 188-200) runs first and handles the `[!tip|…]` case.
- **Lists** — `- `, `* `, `+ `, and `1. ` indented lines are walked into a `<ul>`/`<ol>` stack with depth tracked from indentation (lines 224-239).
- **Action item lists** — bare `- [ ] / - [x]` or `☐`/`☑`-glyph lines become `<div class="art todo">` with completed items carrying `done` class (lines 209-222).
- **Horizontal rule** — `---` or `***` of length ≥ 3 becomes `<hr>` (line 184); `normalizeLegacyHTML` later rewrites it to `<p>` because BN does not honour an inline `<hr>` block (line 1338).
- **Bare Markdown image** — a single `![alt](src)` line on its own becomes `<img>` after the same protocol whitelist (`src/bn/md-import.js` lines 257-262).
- **Plain paragraphs** — anything else with text becomes `<p>` (lines 280-287). The version-marker comment `<!-- alongside-notes … -->` is dropped (line 63) so an export header is never reimported as visible text — `test/md-import.test.js` lines 102-106 asserts this.

## Inline safety: link protocol whitelist and the `javascript:` rejection

`inlineMD` (`src/bn/md-import.js` lines 21-36) and the bare-image parser (lines 257-262) enforce a strict protocol whitelist:

<!-- openwiki: broken internal link [http(s] file "http(s" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [/relative…] file "/relative…" does not exist. Fix the href or restore the target, then delete this comment. -->
- `[text](http(s)://…)`, `[text](mailto:…)`, and `[text](/relative…)` are emitted as `<a target="_blank" rel="noopener">` (line 33).
- Any other scheme — `javascript:`, `data:text/html`, `vbscript:`, case-varied `JaVaScRiPt:` — is rewritten to the literal text `text（javascript:…）` and emits no anchor (line 34). The audit-report reproduces this exact vector at `docs/audit-report.md` lines 277-281 with the `link_text（javascript:alert(1)）` collapse.
- `<script>` and other raw HTML are escaped by `escT` before any inline rule runs (line 22), so `inlineMD('<script>alert(1)</script>')` returns `<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>`-shaped text — covered by `test/md-import.test.js` lines 12-16.

The same tests at `test/md-import.test.js` lines 23-29 and 86-91 close the audit's open XSS holes (see `docs/audit-report.md` lines 244-288 for the original report on P0/P1 in this surface). The `[!ALONGSIDE]` label injection vector (audit lines 268-272) is closed at `src/bn/md-import.js` line 65 by escaping the label with `escT` before handing it to `artWrap`.

## The block-level dispatch: `> [!ALONGSIDE]` is a transport wrapper, not a live block

The most important thing about the round-trip is that the `> [!ALONGSIDE]` syntax, the callouts, the ` ```mermaid ` fences, and the `【思维导图（缩进即层级）】` sentinel **never appear in the editor document as themselves**. They are transmission syntax for carrying typed content through the Markdown pipe, and they collapse to standard BN nodes on import.

The unification happens in two places:

1. **Legacy HTML path** (`src/bn/island.jsx` lines 1286-1343, `normalizeLegacyHTML`) — when `mdToNoteHTML` output (`.art.tbl`, `.art.mm`, `.art.story`, `.art.todo`, `.art.img`, `.art.callout`) is fed into a BN editor, it is unrolled into standard `<table>`, `<ul>`, `<blockquote>`, and `<input type="checkbox">` blocks. Six heading classes are mapped (`note-title→h1`, `h→h1`, `h2→h2`, `h3→h3`, `h4→h4`, `h5→h5`, `h6→h6`, `src/bn/island.jsx` lines 1292-1298) so BN does not eat them as paragraphs. The `<pre class="alongside-mermaid|mindmap">` blocks are kept verbatim because `htmlToBlocks` recognizes them by class name (lines 1349-1388). The `<hr>` tag is rewritten to `<p>` because BN's HTML importer does not surface a `hr` block (line 1338).
2. **Markdown path** (`src/bn/island.jsx` lines 1225-1256, `mdToBlocks`) — model-issued Markdown from `edit_workspace` runs through `normalizeToolMarkdown` (lines 1150-1215), then through `extractCustomBlocks` (lines 1101-1126), then through `editor.tryParseHTMLToBlocks(withHighlightHTML(remaining))` for the standard Markdown between fences.

The single-architecture decision recorded in `docs/repair-acceptance-current.md` lines 73-79 ("组件降级为标准文档节点") is what makes this possible: every `art` payload now maps to a standard node, the live document never contains an `art` DOM, and `docToMarkdown` (`src/bn/island.jsx` lines 471-543) reconstructs the Markdown form by re-detecting which blocks are `diagram`/`mindmap` and emitting ` ```mermaid ` fences around them while letting BN's lossy serializer handle the rest. The block identity (id) is preserved across a single-block replace (`src/bn/island.jsx` lines 706-711, where `editor.updateBlock(target, ...)` keeps the BN id; see also `applyWorkspaceOps` returning BN-native ids from `__alongsideBN.get_blocks`).

## The call sites of `mdToNoteHTMLSafe` and what each does

`mdToNoteHTMLSafe` is the only safe entry point for Markdown strings whose source might be user-authored (`loadMDFile`), legacy-archived (`upgradeLegacyMarkdown`), server-supplied (`toolLoadNote`, `restoreWorkspaceForSession`), or preview-shaped (`revisionPreview`, revision restore). Each site has a subtly different source, with subtly different guarantees:

| Call site | Source | What it does |
|---|---|---|
| `upgradeLegacyMarkdown` (`alongside-notes.html` lines 1748-1758) | HTML in `localStorage["alongside.note"]` (legacy archive) | Strips all tags via `html.replace(/<[^>]*>/g, "\n")`, runs `mdToNoteHTMLSafe`, replaces `editorSeed` only if the regex `/(^|[>\n])(#{1,4}\s\|[-*+]\s\|\d+\.\s\|>\s)/` matches the tag-stripped input **and** the output contains a `class=` attribute; shows a "已自动格式化旧版 Markdown 标记" toast on hit (line 1777). |
| `loadMDFile` (`alongside-notes.html` lines 4296-4315) | User-chosen `.md/.markdown/.txt` file via `FileReader` | Backs up the current workspace to `localStorage["alongside.note.backup.<ts>"]`, calls `setEditorHTML(mdToNoteHTMLSafe(text), "恢复旧版本")`, then `saveAll()` and `updateWatch()`. |
| `toolLoadNote` (`alongside-notes.html` lines 5208-5233) | Bridge row fetched from `POST /api/notes/get` (the `load_note` model tool) | Prefers `note.content_md` and falls back to `note.content_html` (line 5218); wraps the result in `commitWorkspace` which calls `setEditorHTML` and updates session/UID/version. |
| `restoreWorkspaceForSession` (`alongside-notes.html` lines 5435-5474) | Bridge row at startup | Computes `dbHtml = note.content_md ? mdToNoteHTMLSafe(note.content_md) : (note.content_html \|\| "")` (line 5440); compares to local draft via md-vs-md normalized equality (lines 5441-5447); on conflict, surfaces a prompt with "保留本地草稿" / "用数据库版本" actions (lines 5454-5466); on no-conflict calls `setEditorHTML(dbHtml \|\| mdToNoteHTMLSafe(note.content_md \|\| ""), "恢复会话工作区")` (line 5470). |
| `revisionPreview` (`alongside-notes.html` lines 4675-4695) | Saved-revision content_md (history viewer) | Builds a non-editable preview DOM by running `mdToNoteHTMLSafe`, rewriting `p.h*` class headings to real `<hN>`, removing edit-only attributes, and turning `<img>` into text-labeled links. Does **not** write to the editor. |
| Revision restore (`alongside-notes.html` lines 4773-4783) | `/api/note-revisions/restore` reply | Pre-validates `mdToNoteHTMLSafe(r.content_md)` is safe, then on a successful CAS response passes the HTML into `commitWorkspace(...)` for the editor. |

The `setEditorHTML` that receives the parsed HTML runs the island's `htmlToBlocks` (`src/bn/island.jsx` lines 1345-1388), which applies `normalizeLegacyHTML` first (so any `.art.*` blocks carried over from older notes are migrated to standard nodes) and then splits the document into BN-importable HTML chunks plus the custom-block `<pre>` segments.

The `edit_workspace` import path is different. It does not go through `mdToNoteHTMLSafe`; it goes through `normalizeToolMarkdown` and `extractCustomBlocks` directly (`src/bn/island.jsx` lines 1150-1215 and 1101-1126) and then constructs BN block objects in-place via `mdToBlocks` (lines 1225-1256). This is because `edit_workspace` ops arrive one at a time and need to land as live BN blocks for id-stable insertion, not as a whole-document HTML blob.

## Tool-issued Markdown normalization: `normalizeToolMarkdown`

Because the model's `edit_workspace` Markdown comes from a non-deterministic source, the island runs it through `normalizeToolMarkdown` (`src/bn/island.jsx` lines 1150-1215) before any parsing. Four repairs happen:

1. **`> [!ALONGSIDE] 导图` quote-prefixed calls** — the legacy `> [!ALONGSIDE]` mindmap vocabulary is translated into a ` ```mermaid mindmap ` fence, with indented `- ` bullets becoming mermaid nodes at the right relative depth (`src/bn/island.jsx` lines 1158-1177). If the wrapped body is actually a `|`-prefixed table it is unwrapped back into plain pipe rows (lines 1170-1173), so a model that mistakenly wraps a table in `[!ALONGSIDE]` still produces a table rather than a corrupt mindmap.
2. **`【思维导图（缩进即层级）】` legacy sentinel** — translated to the same ` ```mermaid mindmap ` fence (lines 1178-1186) so historical snapshots re-import without surprise.
3. **`> [!tip|warn|warning|note|info] title`** — the marker is rewritten to `> **title**`, dropping the marker while preserving the title text and a tone-neutral quote (lines 1187-1195). The tone is mapped to a Chinese title (`tip→提示`, `warn|warning→注意`, `note|info→说明`); inside the BN quote block the tone survives as a tone property on the BN `quote` block, so the marker does not leak into the visible note.
4. **Tables without a separator row** — contiguous `|`-prefixed lines are gathered (with blank lines absorbed the same way `mdToNoteHTML` does) and a synthetic `| --- | --- | …` row is inserted at index 1 based on the column count of the first row (lines 1196-1209). This is the back-half of the table tolerance documented in `docs/repair-acceptance-current.md` lines 52-56.

The combined effect is that `normalizeToolMarkdown` accepts three Markdown shapes for the same content — `[!ALONGSIDE] mindmap` body, `【思维导图（缩进即层级）】` body, and a bare ` ```mermaid mindmap` fence — and produces a single normalized form (` ```mermaid mindmap `) that the editor can parse.

## From live document to Markdown: `docToMarkdown` and `blockToMarkdown`

`window.__alongsidePM.docToMarkdown` (`src/bn/island.jsx` lines 471-543) is the inverse of the import pipeline. The implementation walks `editor.document`, splitting the array at the boundary of every `diagram` or `mindmap`/`table` block:

- **Highlight serialization**: `hlItems` (lines 479-485) recursively walks `content` arrays, strips the `backgroundColor` style, and rewrites the text as literal `==句子=={color}`. This pre-pass is necessary because `blocksToMarkdownLossy` would silently drop the `backgroundColor` style — the loop covers tables (`content.rows[].cells[]`) so table-cell highlights also round-trip (`src/bn/island.jsx` lines 491-516).
- **Tables**: hand-rolled pipe-row serializer (`tableToMd`, lines 495-517) handles the same problem with different geometry — BN's table markdown export ignores content clones and drops table-cell highlights, so the function reads `b.content.rows[].cells[].content[]` directly and reassembles `| a | b |` rows with cell-local `==highlight=={color}` / `**bold**` / `*italic*` / `` `code` `` and `\|` escape.
- **Custom blocks**: a `diagram` block emits a ` ```mermaid ` fence wrapping the plain-text content of the block (line 531); a `mindmap` block runs the lines through `mindmapLinesToMermaid` (lines 1129-1144, called at 533-534) so it also emits a ` ```mermaid mindmap ` fence — the historical block shape unifies to the Mermaid form, matching what `normalizeToolMarkdown` expects on the next import.
- **Standard blocks**: every other block type is buffered and flushed through `editor.blocksToMarkdownLossy` (or `blocksToMarkdown`) so list/table/heading structure is preserved.

The output is the parts joined by `\n\n` with a trailing `\n`. The page's `noteToMarkdown()` (`alongside-notes.html` lines 4274-4278) is a one-line wrapper around this for the `downloadMD` button (lines 4279-4295), the `saveAll`/`revision` snapshot paths (lines 1601, 1718, 2401, 2475, 3974), and the `commitWorkspace` payload's `content_md` (line 5283). The export path then prepends `MD_HEAD = "<!-- alongside-notes v1 -->\n"` (`alongside-notes.html` line 4273) — the very same marker that `mdToNoteHTML` discards on import (`src/bn/md-import.js` line 63), so the round-trip is stable across saves. The `downloadMD` post-pass (`alongside-notes.html` lines 4280-4287) also strips trailing `\` line-break markers from non-fence lines (turning them into real newlines for human readers), keeping fences untouched so mermaid/shell `\` syntax is not corrupted.

`window.__alongsideBN.blockToMarkdown(b)` (`src/bn/island.jsx` lines 870-885) is the per-block variant used by the host's `edit_workspace` runner for post-edit segment previews and by the system-prompt snapshot path. It applies the same `diagram → mermaid fence` and `mindmap → mermaid mindmap` rules per block, with the same `mindmapLinesToMermaid` shape-escape for `()[]{}`. The comment at lines 868-869 explains the design: BN's default per-block markdown serializer renders the React component UI text ("⊞ 图表" / "预览分栏源码") which would erase the actual mermaid source on the next import.

## Focus the tests live in

`test/md-import.test.js` is the unit layer for the legacy `.art` parser (the file at `src/bn/md-import.js`). The 17 assertions exercise the high-risk surfaces: HTML escape (`escT`), inline rules (`inlineMD` bold/italic/code/highlight/links), the link protocol whitelist with `javascript:` rejection, heading-level mapping across levels 1-6 with the `#`-without-text suppression, table escape `\|`, table-with-blank-row merging, the all-empty-header fallback to `列1/列2`, the placeholder-row insertion when the body is empty, the standalone `|` line preserved as a paragraph, action-item `[ ]`/`[x]` rendering with completion preserved, multi-paragraph blockquote without swallowing the post-block body, `[!tip]` callout with the marker suppressed, `[!ALONGSIDE]` label injection defense (an `<img src=x onerror=…>` label that must not survive as HTML), the same `[!ALONGSIDE]` post-block paragraph regression, the image protocol whitelist (both allowed `/images/…` and denied `javascript:…`), mermaid fence escape (`graph A-->B`), the `【思维导图（缩进即层级）】` sentinel routing into the `<pre class="alongside-mindmap">`, the version-marker comment being dropped, `mdToNoteHTMLSafe` preserving literal `\n` while the unsafe `mdToNoteHTML` collapses `\\n` to real newlines, and `artWrap` producing the `<div class="art todo">` shell with the delete button (`test/md-import.test.js` lines 9-121).

The editor-side markdown pipeline has its own end-to-end coverage through the regression suite. `docs/regression-2026-09.js` calls `mdToNoteHTMLSafe` against produced pipe tables and verifies the DOM; the `agent-browser` flow at `docs/repair-acceptance-current.md` lines 65-71 verifies that all six component types (checklist, table, mindmap, callout, story, image) survive a real-model `edit_workspace` cycle. The "组件降级为标准文档节点" acceptance record at `docs/repair-acceptance-current.md` lines 73-79 is the contract that ties the live editor's structural collapse to the parser's transport syntax.

## Failure modes and invariants worth knowing

- **Literal `\n` is preserved only through the Safe variant.** `mdToNoteHTML` treats `\n` as a real newline (`src/bn/md-import.js` line 57), which is the right thing for AI-tool output but the wrong thing for a file the user wrote. The Safe wrapper (`src/bn/md-import.js` lines 295-299) is mandatory for every file/DB/legacy/revision import path; calling `mdToNoteHTML` directly on file content silently converts literal backslash-n to line breaks (`test/md-import.test.js` lines 109-113 is the regression).
- **The block parser must not run on content that already has a `class=` attribute.** `upgradeLegacyMarkdown` (`alongside-notes.html` lines 1748-1758) only replaces the seed when the tag-stripped input matches the Markdown punctuation regex **and** the parsed output contains a `class=` attribute; otherwise it leaves the seed alone, so a real HTML archive is not double-parsed into nonsense.
- **`[!ALONGSIDE]` body termination is two-pronged.** A `<!-- /ALONGSIDE -->` line or the next `> [!ALONGSIDE]` header or a blank line all close the block (`src/bn/md-import.js` lines 69-72). The blank-line path was added after a regression where the component block kept consuming the paragraphs that followed it; `test/md-import.test.js` lines 82-85 is the guard.
- **Inline `<script>` and `javascript:` URLs do not survive.** Every text path runs through `escT` first, and the link/image protocol regex only allows `http(s)`/`mailto`/root-relative/`data:image/(png|jpe?g|gif|webp);base64,…` (`src/bn/md-import.js` lines 33-34, 85, 261). The audit's P0/P1 XSS classes (`docs/audit-report.md` lines 244-288) are closed by the tests at `test/md-import.test.js` lines 12-16, 23-29, 77-81, 86-91.
- **Isolated `#` headings are silently dropped.** A heading line with no text does not produce any block (`src/bn/md-import.js` lines 178-179). This was added so a model clearing a note mid-edit cannot leak hash marks as visible text (`test/md-import.test.js` lines 32-42).
- **Heading levels map 1-to-1, not clamped.** `#→h`, `##→h2`, `###→h3`, `####→h4`, `#####→h5`, `######→h6` (`src/bn/md-import.js` lines 174-183). There is no clamp to `h4` and no `###→h2` shift — the test loop at `test/md-import.test.js` lines 37-39 asserts the 1-to-1 mapping for all six levels.
- **Two highlight shapes, two color sets.** The legacy `.art` HTML transport emits `<span data-style-type="backgroundColor" data-value="…">` for `yellow|green|blue|pink|red|orange|purple` (`src/bn/md-import.js` lines 29-30). The editor-side HTML rewrite emits `<span style="background-color: …">` for `yellow|green|blue|pink` only (`src/bn/island.jsx` lines 1219-1224). Both honor the bare `==…==` default-yellow case; the live editor's `docToMarkdown` rewrites `backgroundColor` styles back to literal `==…=={color}` before serialization (`src/bn/island.jsx` lines 479-485), so the round-trip through `withHighlightHTML` is stable for the four-color set.
- **`docToMarkdown` is not symmetric with `mdToNoteHTML`.** The export goes through BN's lossy serializer plus a custom-block fence inserter; the import understands a richer vocabulary (component labels, callout tones, the seven-color `==highlight=={color}` form, raw image whitelist). This is by design — the export is the smallest subset that the model reliably parses, and the import is the richest subset the legacy art DOM could express. As long as the export vocabulary stays inside the import vocabulary, the round-trip is stable; the model prompt keeps the two aligned (`docs/repair-acceptance-current.md` line 70 records the DB-content-shape requirement, line 79 records that the audit confirms the loop).
- **`md-import.js` is consumed by one build path and one test path.** Any change must keep `escT`, `artWrap`, `inlineMD`, `mdToNoteHTML`, and `mdToNoteHTMLSafe` exported (`src/bn/md-import.js` line 301) and must keep them accepting the string-in / string-out signature the IIFE exposes on `window` (`src/entry-md.js` lines 4-6). Do not fork the implementation into the editor-side bundle — the editor island reaches the same source through the global bridge registered by `alongside-md.js`, and the host-page comment at `alongside-notes.html` lines 3231-3236 reiterates that the only editable source is `src/bn/md-import.js`.
- **Bridge-row recovery prefers `content_md` over `content_html`.** `toolLoadNote` and `restoreWorkspaceForSession` both pick `note.content_md` first and fall back to `note.content_html` only when MD is missing (`alongside-notes.html` lines 5218, 5440). The rationale (comment at lines 5437-5439): the MD form contains the fence vocabulary and round-trips losslessly; the HTML form is a derived, lossy field that historically degraded custom blocks into their UI placeholder text.
- **`mdToNoteHTMLSafe`'s placeholder must stay inert.** The `\u0001ALN_NL\u0001` string uses control characters that never appear in user-authored Markdown (`src/bn/md-import.js` line 296). If the placeholder is ever changed, the `.replace(/\\n/g, PH)` step on line 297 and the `.split(PH).join("\\n")` restoration on line 298 must change in lockstep, or user content will be eaten. The hard-break `\u0002` placeholder used by `hbJoin` / `hbMerge` / `hbHtml` (`src/bn/md-import.js` lines 41-51) is a different marker and was specifically chosen (line 40 comment) so it cannot collide with the literal-`\n` placeholder.

## Cross-references

- Editor island surface (`__alongsidePM`, `__alongsideBN`) and block-protocol projection: `/openwiki/architecture/editor-island.md`, `/openwiki/concepts/contracts.md`, `/openwiki/concepts/ai-block-protocol.md`.
- Markdown importer's role in the two-process topology and the synchronous `alongside-md.js` script tag: `/openwiki/architecture/overview.md` lines 151-160, `/openwiki/architecture/runtime-domains.md` lines 88, 242.
- File/PNG/HTML export paths that wrap the same `docToMarkdown` and `docToHTML` outputs: `/openwiki/workflows/import-export-md.md`.
- The "组件降级为标准文档节点" decision that justifies why the legacy `.art` parser exists alongside the standard-block parser: `docs/repair-acceptance-current.md` lines 73-79.
- Audit findings on this surface: `docs/audit-report.md` lines 244-288 (P0/P1 XSS, `[!ALONGSIDE]` label injection, link `javascript:`); `docs/code-review-2026-09.md` (the picture-branch `i++` regression).
