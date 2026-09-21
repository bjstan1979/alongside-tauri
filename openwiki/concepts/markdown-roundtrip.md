---
type: concept
title: Markdown Import & Export Round-Trip
description: How Alongside parses the AI-friendly Markdown protocol vocabulary into legacy art DOM (or BN blocks), how it normalizes tool-issued Markdown before applying edits, and how older .art transport HTML is migrated to standard BlockNote nodes on import.
tags: [markdown, import, export, round-trip, alongside-md, blocknote, ai-block-protocol, mermaid, mindmap, callout, highlight, legacy-dom]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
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
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Markdown Import & Export Round-Trip

Alongside speaks Markdown in two directions. The browser exports a note's BlockNote document as the protocol-shaped Markdown that the model is trained to read (`window.__alongsidePM.docToMarkdown`, `src/bn/island.jsx` lines 279-305), and imports Markdown fragments either from the user (file load, restored DB row, legacy localStorage archive) or from the model's `edit_workspace` tool (`alongside-notes.html` lines 3092, 3616, 3794, 3818; `src/bn/island.jsx` lines 906-937). The import surface lives in **one source module**, `src/bn/md-import.js`, which is bundled twice — once into the synchronous classic script `alongside-md.js` (so `mdToNoteHTMLSafe` is available before the editor island mounts, `src/entry-md.js` lines 1-6) and once into the editor island itself — and is consumed directly by `node:test` (`test/md-import.test.js` line 6). The single-source rule is enforced by the header comment in `src/bn/md-import.js` lines 1-8 and by the comment at `alongside-notes.html` lines 2357-2358 ("artWrap/escT/inlineMD/mdToNoteHTML/mdToNoteHTMLSafe 已抽至 src/bn/md-import.js（单一来源）").

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
  subgraph Out["Export side"]
    Doc["editor.document<br/>BlockNote blocks"]
    DocToMD["__alongsidePM.docToMarkdown<br/>island.jsx:279-305"]
    DiagramBlock["diagram / mindmap blocks<br/>→ mermaid fence"]
    PlainBlock["standard blocks<br/>→ BN blocksToMarkdownLossy"]
    Doc --> DocToMD
    DocToMD --> DiagramBlock
    DocToMD --> PlainBlock
  end
  subgraph In["Import side"]
    MDFile["loadMDFile<br/>notes.html:3081-3100"]
    Legacy["loadNote / restoreWorkspace<br/>notes.html:1245, 3616, 3794"]
    ToolEdit["edit_workspace markdown<br/>island.jsx mdToBlocks"]
    MdImport["src/bn/md-import.js<br/>mdToNoteHTMLSafe"]
    Norm["normalizeToolMarkdown<br/>island.jsx:831-896"]
    Extract["extractCustomBlocks<br/>island.jsx:782-807"]
    HTML2Blocks["htmlToBlocks<br/>island.jsx:1026-1067"]
    LegacyHTML["normalizeLegacyHTML<br/>island.jsx:967-1024"]
    MDFile --> MdImport
    Legacy --> MdImport
    ToolEdit --> Norm --> Extract
    Extract -->|"raw segments"| HTML2Blocks
    Extract -->|"custom blocks"| Doc
    Legacy --> HTML2Blocks
    Legacy --> HTML2Blocks
    MdImport -->|"art HTML"| LegacyHTML --> HTML2Blocks
  end
```

The two flows never share a copy: the export side reads the live BN document and emits a normalized Markdown string; the import side parses a Markdown string into either BN blocks (live editor) or legacy `.art` HTML (offline upgrade paths that run before the editor exists).

## The single-source module: `src/bn/md-import.js`

`src/bn/md-import.js` is the canonical home of the parser. It exports five functions (`src/bn/md-import.js` line 277):

- `escT(s)` — HTML-escapes `& < > " '` (`src/bn/md-import.js` lines 11-13). Every other function in the file routes untrusted text through it before concatenating into a DOM string.
- `artWrap(cls, tag, inner)` — produces the `<div class="art <cls>" contenteditable="false"><div class="art-tag">…</div>…</div>` shell used for components (`src/bn/md-import.js` lines 14-18).
<!-- openwiki: broken internal link [url] file "url" does not exist. Fix the href or restore the target, then delete this comment. -->
- `inlineMD(s)` — the inline-only Markdown subset (`src/bn/md-import.js` lines 21-33): backtick code spans, `**bold**`, `*italic*` (rejects asterisk lookalikes via `(^|[^*])\*([^*\s][^*]*)\*(?![*])`), `==highlight==` with optional `{yellow|green|blue|pink}` color suffix, escaped `<u>…</u>`, and link/image-by-`[text](url)` rules.
- `mdToNoteHTML(md)` — the block parser (`src/bn/md-import.js` lines 34-267). Returns the legacy `.art` HTML string the rest of the system historically used.
- `mdToNoteHTMLSafe(md)` — the file-loader safe variant (`src/bn/md-import.js` lines 271-275). Replaces `\\n` with the placeholder `\u0001ALN_NL\u0001` before parsing and restores it after, so a user-authored literal `\n` is not collapsed to a real newline. Used by `loadMDFile` (`alongside-notes.html` line 3092), `loadNote` (line 1245), `toolLoadNote` (line 3616), and `restoreWorkspaceForSession` (lines 3794, 3818).

The same file is loaded as:

1. **Synchronous classic script** — `src/entry-md.js` is the esbuild IIFE entry that re-exports the five symbols onto `window` (`src/entry-md.js` lines 4-6). The build is `npm run build:md` (`package.json` line 10). The script tag is `<script src="./alongside-md.js">` at the top of the host page (`alongside-notes.html` line 16) so the parser is available **before** the editor island's async `<script>` even appears in the DOM.
2. **Editor island** — `src/bn/island.jsx` re-imports the same module through its own bundling pipeline for its `mdToBlocks` / `normalizeToolMarkdown` / `htmlToBlocks` / `normalizeLegacyHTML` chain (`src/bn/island.jsx` lines 906-937, 831-896, 782-807, 1026-1067, 967-1024).
3. **`node:test`** — `test/md-import.test.js` requires the module directly to exercise the parser without a DOM (`test/md-import.test.js` line 6).

The header comment at `src/bn/md-import.js` lines 1-8 spells out the rule the rest of the codebase relies on: **do not fork the implementation** between the sync-loader and the editor-side usage.

## Protocol vocabulary the Markdown is allowed to contain

The vocabulary is what makes the round-trip survive the editor's structural collapse to plain HTML. Each token is a piece of AI-readable Markdown the model is expected to write and that the parser knows how to project into a recognizable editor block.

### `[!ALONGSIDE]` component blocks

The line `> [!ALONGSIDE] <label>` opens a component block whose body is the subsequent quote-prefixed lines, terminated either by `<!-- /ALONGSIDE -->` or by a blank line (`src/bn/md-import.js` lines 46-59). The label is HTML-escaped on import (`src/bn/md-import.js` line 47) so an injected label cannot produce raw markup — the regression test at `test/md-import.test.js` lines 73-77 asserts this with `<img src=x onerror=alert(1)>`. The body is dispatched by shape:

- **Image** — a single body line matching `![alt](src)` plus an optional `<!-- alongside-img-alt: … -->` line is rendered as an `art.img` block (`src/bn/md-import.js` lines 60-80). The src is protocol-whitelisted to `https?://`, root-relative `/…`, and `data:image/(png|jpe?g|gif|webp);base64,…` (line 67); anything else falls back to a `<div class="ph-box">` placeholder with a "图片源不可信，未加载" warning (lines 72-74) — the same fallback exercised by `test/md-import.test.js` lines 82-87.
- **Table** — `|`-prefixed body lines are filtered to drop the separator row and split into header + body rows, with `\|` escape handling and automatic "列N" naming for empty header cells (`src/bn/md-import.js` lines 81-95).
- **Todo** — every body line matches `^\s*-\s*\[[ xX]\]\s+` (lines 96-103). `done` becomes the `done` class on the rendered `<div class="todo-row">`; the regression test at `test/md-import.test.js` lines 54-59 covers the `[ ]`/`[x]` round-trip.
- **Mindmap** — every body line matches `^\s*-\s` but not the todo pattern (lines 103-114). Indent becomes nesting depth; output is a nested `<ul>` inside `art.mm`.
- **Story** — the catch-all (line 116) renders the body lines as `<p>` paragraphs inside `art.story`.

A historical P1 bug — `[!ALONGSIDE]` swallowing the paragraphs that follow the block — is regression-guarded by `test/md-import.test.js` lines 78-81. The picture-branch explicitly avoids the same trap by re-emitting body paragraphs (line 76) and skipping the spurious `i++` that ate the next block header (the comment at lines 77-78).

### `[!tip] / [!warn] / [!note] / [!info]` callout blocks

A line `> [!tip] 标题` (or `warn|warning|note|info`, with `warning` normalized to `warn` and `info` to `note` at `src/bn/md-import.js` lines 172-173) opens a callout. Subsequent `>` lines are merged into the body, with a tolerant fallback that picks up un-prefixed continuation lines until a new block-marker appears (lines 175-180). The render target is `<div class="art callout <tone>">` with each line as `<div class="callout-line">…</div>`, and the `[!tip]` marker itself is never emitted as visible text — `test/md-import.test.js` lines 66-72 asserts both the tone class and the marker suppression. The page's CSS for the three tones lives at `alongside-notes.html` lines 3304-3307 (`.art.tip / .art.warn / .art.note`).

A second, simpler callout path sits at `src/bn/md-import.js` lines 224-238: it emits `<blockquote class="tip|warn|note">` rather than `art.callout`, and is only reached when the first `[!tip|warn|note]` marker is *not* on a `> `-prefixed line. In practice the model-facing path goes through the first branch.

### `==highlight=={color}` inline mark

The inline format `inlineMD` (`src/bn/md-import.js` lines 21-33) replaces `==…=={yellow|green|blue|pink}` with `<mark class="hl-…">` and a bare `==…==` with `<mark class="hl-yellow">`. The CSS for the four tones is at `alongside-notes.html` lines 3308-3311 (linear-gradient underlines that match the AI 高亮 look). The `hl-<color>` form is the export shape used by the legacy art DOM; the live editor goes through a separate `withHighlightHTML` helper inside `src/bn/island.jsx` lines 900-905, which rewrites `==…=={…}` to `<span style="background-color: …">` because BlockNote 0.54 only honors the inline `style` attribute for the backgroundColor mark (the comment at lines 897-899 explains why `mark.hl-*` is not the editor-side target). Round-trip compatibility is preserved: the editor's export through `inlineMD` (which is shared with `artWrap`) emits `==…=={color}` again, and `test/md-import.test.js` lines 17-21 covers both the bare and color-suffix forms.

### ` ```mermaid ` fenced blocks

Lines ` ```mermaid ` … ` ``` ` become `<pre class="alongside-mermaid">` with the inner code HTML-escaped (`src/bn/md-import.js` lines 247-253). The `escT` pass escapes `<` to `<`, so `graph A-->B` becomes `graph A-->B` — verified by `test/md-import.test.js` lines 88-92. This pre is the **transport syntax** the editor uses to ferry mermaid text from Markdown to the `diagram` block: the parser strips the wrapper and the editor's `htmlToBlocks` (lines 1055-1062) rehydrates it as `{type:"diagram", props:{engine:"mermaid"}, content: src}`. `extractCustomBlocks` in `src/bn/island.jsx` lines 782-807 does the inverse on the **import** side: it lifts the fence out of the raw markdown and replaces it with a `diagram` block object directly, so the raw markdown around the fence is parsed by BlockNote's normal HTML importer (`src/bn/island.jsx` lines 909-930).

### `【思维导图（缩进即层级）】` sentinel

A line matching the literal sentinel starts a mindmap section whose body is every subsequent non-blank line until a fence or end of input (`src/bn/md-import.js` lines 256-261). The body becomes `<pre class="alongside-mindmap">…</pre>` with the lines HTML-escaped. As with mermaid, this is a transport syntax: the editor's `htmlToBlocks` reads the pre's textContent and constructs a `mindmap` block (`src/bn/island.jsx` lines 1055-1062). On the `edit_workspace` import side, `normalizeToolMarkdown` (lines 859-867) recognizes the same sentinel and converts the indented body into mermaid mindmap syntax through `mindmapLinesToMermaid` (lines 810-825); the function escapes the four mermaid node-shape characters `()[]{}` to full-width forms (`（）【】｛｝`) before joining, so a node label containing parentheses does not break parsing.

### Plain Markdown blocks

The remaining block patterns are standard Markdown, projected into HTML the BlockNote HTML importer understands:

- **Headings** (`# … ######`) — `h1/h2` map to `<p class="h">`, `###` to `<p class="h2">`, `####` to `<p class="h3">`, `#####` and beyond to `<p class="h4">` (`src/bn/md-import.js` lines 156-166). The clamp at `h4` is deliberate: a stray `#####` should not collapse to a plain paragraph, and an isolated `#` with no text is **discarded** (line 161) so the model's mid-edit clear doesn't leak hash marks as visible text (`test/md-import.test.js` lines 31-38).
- **Tables** — bare `|`-prefixed lines (not inside a component block) are coalesced by merging blank lines between pipe rows (lines 124-128) — this is the regression fix for the "table splits on blank line" bug documented in `docs/repair-acceptance-current.md` lines 52-56. The separator-row check is restricted to index 1 and must contain `-` or `:` so an empty data row (`| | |`) is never mistaken for a separator (lines 130-148). Empty header cells get `列N` names (line 139); short data rows are padded and long ones truncated to the header column count (lines 143-145). When there are zero data rows the table is given a placeholder `<tr><td>—</td>…</tr>` (line 148); the test at `test/md-import.test.js` lines 39-49 covers both the empty-header and empty-data branches.
- **Blockquotes** — contiguous `>` lines merge into one `<blockquote>` of `<p>` paragraphs (lines 184-189); the callout branch (lines 171-183) runs first and handles the `[!tip|…]` case.
- **Lists** — `- `, `* `, `+ `, and `1. ` indented lines are walked into a `<ul>`/`<ol>` stack with depth tracked from indentation (lines 207-223).
- **Action item lists** — lines starting with `- [ ] / - [x]` or the `☐`/`☑` glyphs become `<div class="art todo">` with completed items carrying `done` class (lines 192-205).
- **Horizontal rule** — `---` or `***` of length ≥ 3 becomes `<hr>` (line 167).
- **Bare Markdown image** — a single `![alt](src)` line on its own becomes `<img>` after the same protocol whitelist (`src/bn/md-import.js` lines 240-244).
- **Plain paragraphs** — anything else with text becomes `<p>` (lines 263-264). The version-marker comment `<!-- alongside-notes … -->` is dropped (line 45) so an export header is never reimported as visible text — `test/md-import.test.js` lines 98-102 asserts this.

## Inline safety: link protocol whitelist and the `javascript:` rejection

`inlineMD` (`src/bn/md-import.js` lines 21-33) and the bare-image parser (lines 240-244) enforce a strict protocol whitelist:

<!-- openwiki: broken internal link [http(s] file "http(s" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [/relative…] file "/relative…" does not exist. Fix the href or restore the target, then delete this comment. -->
- `[text](http(s)://…)`, `[text](mailto:…)`, and `[text](/relative…)` are emitted as `<a target="_blank" rel="noopener">` (line 30).
- Any other scheme — `javascript:`, `data:text/html`, `vbscript:`, case-varied `JaVaScRiPt:` — is rewritten to the literal text `text（javascript:…）` and emits no anchor (line 31). The same protocol regex is reused for `<img src=…>` (line 67, line 242).
- `<script>` and other raw HTML are escaped by `escT` before any inline rule runs (line 22), so `inlineMD('<script>alert(1)</script>')` returns `<script>alert(1)</script>` — covered by `test/md-import.test.js` lines 12-16.

The same tests at `test/md-import.test.js` lines 22-28 and 82-87 close the audit's open XSS holes (see `docs/audit-report.md` lines 288-290 for the original report on P0/P1 in this surface).

## The block-level dispatch: `> [!ALONGSIDE]` is a transport wrapper, not a live block

The most important thing about the round-trip is that the `> [!ALONGSIDE]` syntax, the callouts, the ` ```mermaid ` fences, and the `【思维导图（缩进即层级）】` sentinel **never appear in the editor document as themselves**. They are transmission syntax for carrying typed content through the Markdown pipe, and they collapse to standard BN nodes on import.

The unification happens in two places:

1. **Legacy HTML path** (`src/bn/island.jsx` lines 967-1024, `normalizeLegacyHTML`) — when `mdToNoteHTML` output (`.art.tbl`, `.art.mm`, `.art.story`, `.art.todo`, `.art.img`, `.art.callout`) is fed into a BN editor, it is unrolled into standard `<table>`, `<ul>`, `<blockquote>`, and `<input type="checkbox">` blocks. `p.note-title / p.h / p.h2 / p.h3 / p.h4` are mapped to `<h1>` … `<h4>` so BN does not eat them as paragraphs (lines 973-979). The `<pre class="alongside-mermaid|mindmap">` blocks are kept verbatim because `htmlToBlocks` recognizes them by class name (lines 1031, 1056).
2. **Markdown path** (`src/bn/island.jsx` lines 906-937, `mdToBlocks`) — model-issued Markdown from `edit_workspace` runs through `normalizeToolMarkdown` (lines 831-896), then through `extractCustomBlocks` (lines 782-807), and then through BlockNote's `tryParseHTMLToBlocks(withHighlightHTML(remaining))` for the standard Markdown between fences.

The single-architecture decision recorded in `docs/repair-acceptance-current.md` lines 73-79 ("组件降级为标准文档节点") is what makes this possible: every `art` payload now maps to a standard node, the live document never contains an `art` DOM, and `docToMarkdown` (`src/bn/island.jsx` lines 279-305) reconstructs the Markdown form by re-detecting which blocks are `diagram`/`mindmap` and emitting ` ```mermaid ` fences around them while letting BN's lossy serializer handle the rest. The block identity (id) is preserved across a single-block replace (`src/bn/island.jsx` lines 419-425, `updateBlock` preserves the BN id, see `openwiki/concepts/contracts.md` lines 95-97).

## The two import call sites and what each does

The four places in `alongside-notes.html` that call `mdToNoteHTMLSafe` (`alongside-notes.html` lines 1245, 3092, 3616, 3794, 3818) reflect four different import scenarios with subtly different needs:

| Call site | Caller | Source | What it does |
|---|---|---|---|
| `upgradeLegacyMarkdown` (`alongside-notes.html` lines 1242-1250) | `loadNote` (line 1268) | HTML in `localStorage["alongside.note"]` (legacy archive) | Strips all tags, runs `mdToNoteHTMLSafe`, replaces `editorSeed` only if any class= appears; shows a "已自动格式化旧版 Markdown 标记" toast |
| `loadMDFile` (`alongside-notes.html` lines 3081-3100) | `#saveMdBtn` → top-bar download; opposite side via the import button (line 3085) | User-chosen `.md/.markdown/.txt` file via FileReader | Backs up the current workspace to `localStorage["alongside.note.backup.<ts>"]`, calls `setEditorHTML(mdToNoteHTMLSafe(text))`, then `saveAll()` |
| `toolLoadNote` (`alongside-notes.html` line 3616) | `load_note` model tool | Bridge row fetched from `POST /api/notes/get` | Prefers `note.content_md` and falls back to `note.content_html`; result is wrapped in `commitWorkspace` which calls `setEditorHTML` and updates session/UID/version |
| `restoreWorkspaceForSession` (`alongside-notes.html` lines 3794, 3818) | `boot` (line 3830) | Bridge row at startup | Compares `localStorage` draft to the bridge row (lines 3795-3816), surfaces a conflict prompt with "保留本地草稿" / "用数据库版本" actions, then `setEditorHTML(dbHtml || mdToNoteHTMLSafe(note.content_md))` |

The `setEditorHTML` that receives the parsed HTML runs the island's `htmlToBlocks` (`src/bn/island.jsx` lines 1026-1067), which applies `normalizeLegacyHTML` first (so any `.art.*` blocks carried over from older notes are migrated to standard nodes) and then splits the document into BN-importable HTML chunks plus the custom-block `<pre>` segments.

The `edit_workspace` import path is different. It does not go through `mdToNoteHTMLSafe`; it goes through `normalizeToolMarkdown` and `extractCustomBlocks` directly (`src/bn/island.jsx` lines 906-937) and then constructs BN block objects in-place. This is because `edit_workspace` ops arrive one at a time and need to land as live BN blocks for id-stable insertion, not as a whole-document HTML blob.

## Tool-issued Markdown normalization: `normalizeToolMarkdown`

Because the model's `edit_workspace` Markdown comes from a non-deterministic source, the island runs it through `normalizeToolMarkdown` (`src/bn/island.jsx` lines 831-896) before any parsing. Three repairs happen:

1. **`> [!ALONGSIDE] 导图` quote-prefixed calls** — the legacy `> [!ALONGSIDE]` mindmap vocabulary is translated into a ` ```mermaid ` fence, with indented `- ` bullets becoming mermaid nodes at the right relative depth (`src/bn/island.jsx` lines 840-858). If the wrapped body is actually a `|`-prefixed table it is unwrapped back into plain pipe rows (lines 853-854), so a model that mistakenly wraps a table in `[!ALONGSIDE]` still produces a table rather than a corrupt mindmap.
2. **`> [!tip|warn|warning|note|info] title`** — the marker is rewritten to `> **title**`, dropping the marker while preserving the title text and a tone-neutral quote (lines 869-876). Inside the BN quote block the tone is carried as a class but the `[!tip]` text is never written into the document, so the marker does not leak into the visible note.
3. **Tables without a separator row** — contiguous `|`-prefixed lines are gathered (with blank lines absorbed the same way `mdToNoteHTML` does) and a synthetic `| --- | --- | …` row is inserted at index 1 based on the column count of the first row (lines 878-891). This is the back-half of the table tolerance documented in `docs/repair-acceptance-current.md` lines 52-56.

The combined effect is that `normalizeToolMarkdown` accepts three Markdown shapes for the same content — `[!ALONGSIDE] mindmap` body, `【思维导图（缩进即层级）】` body, and a bare ` ```mermaid mindmap` fence — and produces a single normalized form (` ```mermaid mindmap `) that the editor can parse.

## From live document to Markdown: `docToMarkdown`

`window.__alongsidePM.docToMarkdown` (`src/bn/island.jsx` lines 279-305) is the inverse of the import pipeline. The implementation walks `editor.document`, splitting the array at the boundary of every `diagram` or `mindmap` block:

- Consecutive standard blocks are flushed together through `editor.blocksToMarkdownLossy` (or `blocksToMarkdown`), which gives the standard Markdown shape with list/table structure intact.
- A `diagram` block emits a ` ```mermaid ` fence wrapping the plain-text content of the block (line 296).
- A `mindmap` block runs the lines through `mindmapLinesToMermaid` (lines 298-299) so it also emits a ` ```mermaid mindmap ` fence — the historical block shape unifies to the Mermaid form, matching what `normalizeToolMarkdown` expects on the next import.

The output is the parts joined by `\n\n` with a trailing `\n`. The page's `noteToMarkdown()` (`alongside-notes.html` lines 3067-3070) is a one-line wrapper around this for the `downloadMD` button (line 3073) and the save-snapshot path (`alongside-notes.html` line 1132). The export path then prepends `MD_HEAD = "<!-- alongside-notes v1 -->\n"` (`alongside-notes.html` line 3066) — the very same marker that `mdToNoteHTML` discards on import (`src/bn/md-import.js` line 45), so the round-trip is stable across saves.

`window.__alongsideBN.blockToMarkdown(b)` (`src/bn/island.jsx` lines 565-580) is the per-block variant used by the host's `edit_workspace` runner for post-edit segment previews. It applies the same `diagram → mermaid fence` and `mindmap → mermaid mindmap` rules per block, with the same `mindmapLinesToMermaid` shape-escape for `()[]{}`.

## Focus the tests live in

`test/md-import.test.js` is the unit layer for the legacy `.art` parser (the file at `src/bn/md-import.js`). The thirteen assertions exercise the high-risk surfaces: HTML escape (`escT`), inline rules (`inlineMD` bold/italic/code/highlight), the link protocol whitelist with `javascript:` rejection, heading-level mapping with the `#`-without-text suppression, table escape `B\|C`, table-with-blank-row merging, the all-empty-header fallback to `列1/列2`, the placeholder-row insertion when the body is empty, the standalone `|` line preserved as a paragraph, action-item `[ ]`/`[x]` rendering with completion preserved, multi-paragraph blockquote without swallowing the post-block body, `[!tip]` callout with the marker suppressed, `[!ALONGSIDE]` label injection defense (an `<img src=x onerror=…>` label that must not survive as HTML), the same `[!ALONGSIDE]` post-block paragraph regression, the image protocol whitelist (both allowed `/images/…` and denied `javascript:…`), mermaid fence escape (`graph A-->B`), the `【思维导图（缩进即层级）】` sentinel routing into the `<pre class="alongside-mindmap">`, the version-marker comment being dropped, `mdToNoteHTMLSafe` preserving literal `\n` while the unsafe `mdToNoteHTML` collapses `\\n` to real newlines, and `artWrap` producing the `<div class="art todo">` shell with the delete button (`test/md-import.test.js` lines 9-117).

The editor-side markdown pipeline has its own end-to-end coverage through the regression suite. `docs/regression-2026-09.js` lines 39, 126, 130 call `mdToNoteHTMLSafe` against produced pipe tables and verify the DOM; the `agent-browser` flow at `docs/repair-acceptance-current.md` lines 65-71 verifies that all six component types (checklist, table, mindmap, callout, story, image) survive a real-model `edit_workspace` cycle. The "组件降级为标准文档节点" acceptance record at `docs/repair-acceptance-current.md` lines 73-79 is the contract that ties the live editor's structural collapse to the parser's transport syntax.

## Failure modes and invariants worth knowing

- **Literal `\n` is preserved only through the Safe variant.** `mdToNoteHTML` treats `\n` as a real newline (line 39), which is the right thing for AI-tool output but the wrong thing for a file the user wrote. The Safe wrapper (`src/bn/md-import.js` lines 271-275) is mandatory for `loadMDFile`, `loadNote`, `toolLoadNote`, and `restoreWorkspaceForSession`; calling `mdToNoteHTML` directly on file content silently converts literal backslash-n to line breaks (`test/md-import.test.js` lines 105-109 is the regression).
- **The block parser must not run on content that already has a `class=` attribute.** `upgradeLegacyMarkdown` (`alongside-notes.html` lines 1242-1250) only replaces the seed when `mdToNoteHTMLSafe(html.replace(/<[^>]*>/g, "\n"))` returns something containing `class=`; otherwise it leaves the seed alone, so a real HTML archive is not double-parsed into nonsense.
- **`[!ALONGSIDE]` body termination is two-pronged.** A `<!-- /ALONGSIDE -->` line or the next `> [!ALONGSIDE]` header or a blank line all close the block (`src/bn/md-import.js` lines 51-54). The blank-line path was added after a regression where the component block kept consuming the paragraphs that followed it (`docs/code-review-2026-09.md` line 42 is the fix record, `test/md-import.test.js` lines 78-81 is the guard).
- **Inline `<script>` and `javascript:` URLs do not survive.** Every text path runs through `escT` first, and the link/image protocol regex only allows `http(s)`/`mailto`/root-relative/`data:image/(png|jpe?g|gif|webp);base64,…` (`src/bn/md-import.js` lines 30-31, 67, 242). The audit's P0/P1 XSS classes are closed by the tests at `test/md-import.test.js` lines 12-16, 22-28, 73-77, 82-87.
- **`# alone` and `## alone` are silently dropped.** A heading line with no text does not produce any block (`src/bn/md-import.js` lines 161-162). This was added so a model clearing a note mid-edit cannot leak hash marks as visible text (`test/md-import.test.js` lines 31-38).
- **`docToMarkdown` is not symmetric with `mdToNoteHTML`.** The export goes through BN's lossy serializer plus a custom-block fence inserter; the import understands a richer vocabulary (component labels, callout tones, `==highlight=={color}`). This is by design — the export is the smallest subset that the model reliably parses, and the import is the richest subset the legacy art DOM could express. As long as the export vocabulary stays inside the import vocabulary, the round-trip is stable; the model prompt keeps the two aligned (`docs/repair-acceptance-current.md` line 70 records the DB-content-shape requirement, line 79 records that the audit confirms the loop).
- **`md-import.js` is consumed by two build paths and one test path.** Any change must keep `escT`, `artWrap`, `inlineMD`, `mdToNoteHTML`, and `mdToNoteHTMLSafe` exported (`src/bn/md-import.js` line 277) and must keep them accepting the string in / string out signature the IIFE exposes on `window` (`src/entry-md.js` lines 4-6). Do not fork the implementation into the editor-side bundle — `src/bn/island.jsx` imports the same source through its own bundling path (`src/bn/island.jsx` lines 906-937, 967-1067 reference the same functions).

## Cross-references

- Editor island surface (`__alongsidePM`, `__alongsideBN`) and block-protocol projection: `/openwiki/architecture/editor-island.md`, `/openwiki/concepts/contracts.md`.
- Markdown importer's role in the two-process topology and the synchronous `alongside-md.js` script tag: `/openwiki/architecture/overview.md` lines 151-160, `/openwiki/architecture/runtime-domains.md` lines 88, 242.
- The "组件降级为标准文档节点" decision that justifies why the legacy `.art` parser exists alongside the standard-block parser: `docs/repair-acceptance-current.md` lines 73-79.
- Audit findings on this surface: `docs/audit-report.md` lines 288-341 (P0/P1 in `[!ALONGSIDE]` boundary and title-level mapping), `docs/code-review-2026-09.md` line 42 (the picture-branch `i++` regression).
