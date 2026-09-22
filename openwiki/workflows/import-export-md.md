---
type: workflow
title: Markdown Import/Export & HTML/PNG Export
description: How downloadMD exports MD_HEAD-prefixed Markdown via window.__alongsidePM.docToMarkdown (reading BN editor.document, splitting standard blocks vs custom blocks, transforming BN highlight styles to literal ==text=={color} on the way out, stripping trailing \ from non-fence lines), how loadMDFile imports a user-picked .md via mdToNoteHTMLSafe after writing a local backup and re-importing through htmlToBlocks + normalizeLegacyHTML so legacy .art DOM unrolls into standard BN nodes, how exportPrettyHTML builds a self-contained HTML file from the current theme/CSS variables and inlines the live-rendered diagram SVGs, and how exportNotePNG rasterizes the same document through an offscreen iframe and an SVG foreignObject. Tracks what survives the round-trip and what does not, including the mermaid tree-layout carrier and the highlight style carrier.
tags: [markdown, import, export, html-export, png-export, alongside-md, alongside-notes, docToMarkdown, mdToNoteHTMLSafe, svg-foreignObject, blocknote-migration, normalizeLegacyHTML, mermaid-tree-layout, highlight-roundtrip]
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
  - id: openwiki-source-6cd3e5d30b45e69bc96285e5
    resource: repo://src/bn/md-import.js
  - id: openwiki-source-50c2bfd3468918f5fb2a3873
    resource: repo://test/md-import.test.js
generated: { by: "openwiki/0.5.2", at: "2026-09-21T22:54:41.023Z" }
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T22:54:41.023Z
---

# Markdown Import/Export & HTML/PNG Export

Alongside has four distinct export/import surfaces that all share the same single-source Markdown parser and the same editor document, but route through different pathways and produce different artifacts:

1. **Markdown export** (`downloadMD`, `alongside-notes.html` lines 4281-4297) — write the live editor document to a `.md` file prefixed with the version marker `MD_HEAD`, after stripping trailing `\` from non-fence lines.
2. **Markdown import** (`loadMDFile`, `alongside-notes.html` lines 4298-4317) — read a user-picked `.md` / `.markdown` / `.txt` file, back up the current workspace to a timestamped `localStorage` key, and replace the editor HTML through `mdToNoteHTMLSafe`.
3. **Pretty HTML export** (`exportPrettyHTML`, `alongside-notes.html` lines 4577-4587) — produce a self-contained single-file HTML that the user can open in any browser, embedding the current theme, CSS variables, and the live-rendered diagram SVGs inline. The builder is shared with PNG export so the two outputs are visually identical up to the rasterization step.
4. **PNG export** (`exportNotePNG`, `alongside-notes.html` lines 4590-4640) — rasterize the same document by rendering it inside an offscreen iframe, serializing to SVG via a `foreignObject`, and drawing into a `<canvas>`.

The two import surfaces (Markdown file, and the legacy archive path that uses the same parser) are routed through `src/bn/md-import.js` — the canonical, single-source Markdown parser. The two export surfaces (Markdown file, pretty HTML, PNG) all read from the BlockNote document via the `__alongsidePM` API (`src/bn/island.jsx` lines 495-610), which walks `editor.document` directly.

```mermaid
flowchart LR
  subgraph Out["Export side"]
    Doc["pmView.state.doc BlockNote blocks"]
    DocToMD["window.__alongsidePM.docToMarkdown island.jsx:495-575"]
    MDHead["MD_HEAD = alongside-notes v1"]
    FenceStrip["fence-aware trailing-backslash strip notes.html:4285-4289"]
    FileMD["downloadMD notes.html:4281-4297"]
    DocToHTML["window.__alongsidePM.docToHTML island.jsx:576-610"]
    Pretty["buildPrettyExportHTML notes.html:4508-4575"]
    HTMLOut["exportPrettyHTML notes.html:4577-4587"]
    PNGOut["exportNotePNG notes.html:4590-4640"]
    Doc --> DocToMD --> FenceStrip --> MDHead --> FileMD
    Doc --> DocToHTML --> Pretty
    Pretty --> HTMLOut
    Pretty --> PNGOut
  end
  subgraph In["Import side"]
    FilePicker["file input accept=.md,.markdown,.txt"]
    Backup["localStorage alongside.note.backup.timestamp"]
    Safe["mdToNoteHTMLSafe md-import.js:304-308"]
    SetHTML["setEditorHTML notes.html:1624-1671"]
    Norm["normalizeLegacyHTML island.jsx:1328-1385"]
    HtmlBlocks["htmlToBlocks island.jsx:1387-1430"]
    Legacy["upgradeLegacyMarkdown notes.html:1751-1781"]
    FilePicker --> Backup --> Safe --> SetHTML --> Norm --> HtmlBlocks
    Legacy --> Safe
  end
```

Caption: four endpoints (Markdown file, pretty HTML, PNG, and legacy archive upgrade) converge on the same single-source parser and the same editor-document APIs. Export reads from BN `editor.document`; import writes through `setEditorHTML`, then `htmlToBlocks` runs `normalizeLegacyHTML` to migrate any legacy `.art` transport DOM to standard BN nodes.

## Markdown export: `downloadMD`

`MD_HEAD` is the version marker that travels with every exported Markdown file (`alongside-notes.html` line 4275):

```js
const MD_HEAD = "<!-- alongside-notes v1 -->\n";
```

`noteToMarkdown` (`alongside-notes.html` lines 4276-4280) is a one-line wrapper around `window.__alongsidePM.docToMarkdown`. On any failure it falls back to a single newline rather than throwing — the export button must always produce a file, even an empty one, because the user expects feedback:

```js
function noteToMarkdown(){
  try{ return window.__alongsidePM.docToMarkdown(window.pmView.state.doc); }
  catch(e){ dlogErr("export", "PM 序列化失败: " + e.message); return "\n"; }
}
```

`downloadMD` (`alongside-notes.html` lines 4281-4297) walks the Markdown line-by-line, strips trailing `\` from any line **outside** a code-fence, then prepends `MD_HEAD` and saves the result as a `Blob` with MIME `text/markdown;charset=utf-8`. The fence-aware stripping matters because `docToMarkdown` emits CommonMark hard-break markers (`text\` at line end) for the AI round-trip, but a downloaded file is meant to be read by humans and external tools that would otherwise choke on stray backslashes. Fence toggling prevents the strip from eating code samples that legitimately end in `\` (shell continuations, etc.):

```js
function downloadMD(){
  let fence = false;
  const body = noteToMarkdown().split("\n").map(l => {
    if(/^\s*(```|~~~)/.test(l)) fence = !fence;
    return fence ? l : l.replace(/\\+$/, "");
  }).join("\n");
  const blob = new Blob([MD_HEAD + body], {type: "text/markdown;charset=utf-8"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = (NOTE_NAME.replace(/ · 草稿$/,"") || "alongside笔记") + ".md";
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("已存为 .md 文件");
}
```

The filename is derived from `NOTE_NAME` (with the trailing `· 草稿` suffix stripped), falling back to `alongside笔记`. The same `noteToMarkdown` is also the `content_md` field of the bridge save payload (`alongside-notes.html` line 1719 `persistCurrentWorkspace` plus the `toolSaveNote` `content_md` argument path), so what the user downloads is exactly what the bridge stores — but **without** the trailing-backslash stripping that `downloadMD` applies; the bridge keeps the `\` form so the AI round-trip stays lossless. The version-marker header that `downloadMD` prepends is the same string `mdToNoteHTML` discards on import (`src/bn/md-import.js` line 81), so the round-trip is stable across saves — the marker never survives into a re-imported file as visible content.

## Markdown import: `loadMDFile`

`loadMDFile` (`alongside-notes.html` lines 4298-4317) is invoked by the top-bar "导入 .md" button. It is a `confirm()`-guarded file input with three layered guarantees: confirm before overwrite, snapshot the current workspace before parsing, and use the safe parser that preserves literal `\n`:

```js
function loadMDFile(){
  if(!confirm("导入 Markdown 会覆盖当前工作区内容（会先在本浏览器创建一份本地备份），继续吗？")) return;
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".md,.markdown,.txt";
  inp.onchange = () => {
    const f = inp.files[0];
    if(!f) return;
    const r = new FileReader();
    r.onload = async () => {
      try{ localStorage.setItem("alongside.note.backup." + Date.now(), workspaceHTML()); }
      catch(e){ showToast("无法创建本地备份，已取消导入"); return; }
      await setEditorHTML(mdToNoteHTMLSafe(String(r.result)), "恢复旧版本");
      saveAll(); updateWatch();
      showToast("已读入「" + f.name + "」；原内容已本地备份");
    };
    r.onerror = () => showToast("文件读取失败，请重试");
    inp.click();
  };
}
```

The three guarantees each correspond to a failure class: the `confirm()` covers accidental clicks; the timestamped `alongside.note.backup.<ts>` key holds the pre-import HTML so the user can roll back manually by restoring one of these keys (the prefix sorts newest-first by timestamp); and `mdToNoteHTMLSafe` (rather than `mdToNoteHTML`) ensures that a user-authored literal `\n` in the file is not silently converted to a real newline during parsing — `test/md-import.test.js` lines 129-133 covers both halves of this contract. After parsing, `setEditorHTML(html, reason)` (`alongside-notes.html` lines 1624-1637) bumps `state.docEpoch`, sets the `state.systemReplacing` flag, and delegates to `setEditorHTMLInner` (lines 1638-1671). The inner function calls `window.__alongsidePM.setEditorHTML(html)` (`src/bn/island.jsx` lines 473-480) — which is a synchronous React remount — and awaits `__alongsidePM.settle()` (line 483) so that subsequent `workspaceHTML()` / `noteToMarkdown()` calls observe the new document. The settle wait is critical — without it, callers immediately after `loadMDFile` could read the old document and save the wrong content back to the database. `saveAll()` re-persists the workspace and arms the 5-second debounced bridge save.

## The single-source parser: `src/bn/md-import.js`

`src/bn/md-import.js` is the canonical home of the Markdown importer. The header comment (`src/bn/md-import.js` lines 1-8) spells out the rule the rest of the codebase relies on: **no forked implementation** between the synchronous classic-script bundle and any other consumer. The file exports five symbols (`src/bn/md-import.js` line 310):

- `escT(s)` — HTML-escapes `& < > " '` (`src/bn/md-import.js` lines 11-13). Every interpolation in the file routes through it.
- `artWrap(cls, tag, inner)` — produces the legacy `<div class="art …" contenteditable="false">` shell used for component blocks (`src/bn/md-import.js` lines 14-18).
- `inlineMD(s)` — the inline-only Markdown subset (`src/bn/md-import.js` lines 21-36): backtick code spans, `**bold**`, `*italic*`, `==highlight=={yellow|green|blue|pink|red|orange|purple}` with color suffix, escaped `<u>…</u>`, and link rules with a strict protocol whitelist.
- `mdToNoteHTML(md)` — the full block parser (`src/bn/md-import.js` lines 52-300). Returns the legacy `.art` HTML. Note: `inlineMD` at line 29 emits `<span data-style-type="backgroundColor" data-value="…">` for the seven supported highlight colors because BN recognizes that attribute pair as the canonical highlight carrier — old `<mark class="hl-*">` was discarded by BN and caused the "荧光笔消失/变淡" regression.
- `mdToNoteHTMLSafe(md)` — the file-loader safe variant (`src/bn/md-import.js` lines 304-308). Replaces literal `\\n` with the placeholder `\u0001ALN_NL\u0001` before parsing and restores it after, so a user-authored literal `\n` is not collapsed to a real newline.

The same source is loaded by three independent paths:

1. **Synchronous classic script** — `src/entry-md.js` is the esbuild IIFE entry that re-exports the five symbols plus `diffRevisionText` (`src/entry-md.js` lines 4-7) onto `window`. The build is `npm run build:md` (`package.json` line 10). The script tag is `<script src="./alongside-md.js"></script>` near the top of the host page (`alongside-notes.html` line 19), so the parser is available **before** the editor island's async `<script>` even appears in the DOM. `alongside-notes.html` line 3239 records the single-source rule: "artWrap/escT/inlineMD/mdToNoteHTML/mdToNoteHTMLSafe 已抽至 src/bn/md-import.js（单一来源），由 alongside-md.js 同步提供全局符号（岛加载前可用），源码唯一可编辑处在 src/bn/md-import.js".
2. **`node:test`** — `test/md-import.test.js` requires the module directly to exercise the parser without a DOM (`test/md-import.test.js` line 6). The 22 unit assertions cover escT, inlineMD XSS + highlight + link whitelist, fenced code (with `\` preserved inside fences), the mermaid tree-layout sentinel, table header link and bold preservation, heading-level mapping with `#`-without-text suppression, table escape and blank-row merging, all-empty-header fallback, isolated `|`-line preservation, placeholder row, action-item round-trip, multi-paragraph blockquote, `[!tip]` callout, `[!ALONGSIDE]` label injection defense and post-block paragraph regression, image protocol whitelist, mermaid fence escape, `【思维导图（缩进即层级）】` sentinel routing, version-marker comment dropping, `\n` preservation in the Safe variant, and `artWrap` shell construction.
3. **Editor island** — `src/bn/island.jsx` accesses the same parser indirectly via `htmlToBlocks` (`src/bn/island.jsx` lines 1387-1430) when reconstructing documents from saved HTML, and uses a sibling `withHighlightHTML` (`src/bn/island.jsx` lines 1261-1266) for the AI tool's markdown→blocks path. The AI path emits `<span style="background-color: …">` instead of the file path's `<span data-style-type="backgroundColor" data-value="…">` because BN 0.54 only honors the inline `style` attribute for highlights.

## Protocol vocabulary the Markdown is allowed to contain

The parser understands a vocabulary that is wider than standard Markdown. Each token is a piece of AI-readable Markdown the model is expected to write and that the parser knows how to project into a recognizable editor block. The full vocabulary and its safety rules are documented in `/openwiki/concepts/markdown-roundtrip.md`; the high-impact summary for the import/export workflow is:

- `[!ALONGSIDE]` opens a component block whose body dispatch (image / table / todo / mindmap / story) is decided by the first body line (`src/bn/md-import.js` lines 82-153). The label is HTML-escaped (`src/bn/md-import.js` line 83) so an injected label cannot produce raw markup — `test/md-import.test.js` lines 97-101 covers the `<img src=x onerror=alert(1)>` defense. Component termination is two-pronged: a `<!-- /ALONGSIDE -->` line, the next `> [!ALONGSIDE]` header, or a blank line (`src/bn/md-import.js` lines 88-91).
- `[!tip|warn|warning|note|info]` opens a callout with one of three tones (`tip`, `warn`, `note` — `warning` normalizes to `warn`, `info` to `note` at `src/bn/md-import.js` lines 207-209). The marker itself is never emitted as visible text — `test/md-import.test.js` lines 90-96 asserts the suppression and the lazy-continuation handling.
- `==highlight=={color}` and bare `==highlight==` become `<span data-style-type="backgroundColor" data-value="…">` (`src/bn/md-import.js` lines 29-30). The seven supported colors are `yellow|green|blue|pink|red|orange|purple`; bare yields `yellow` by default. The host page instead inlines the highlight as `<span style="background-color: …">` via `withHighlightHTML` (`src/bn/island.jsx` lines 1261-1266) because BlockNote 0.54 only honours inline `style` for highlights.
- ` ```mermaid ` fenced blocks become `<pre class="alongside-mermaid">` with the inner code HTML-escaped (`src/bn/md-import.js` lines 64-78, fence emitted at line 73). The tree-layout carrier is the literal line `<!-- alongside-diagram-layout: tree -->` placed immediately before a ` ```mermaid ` fence (`src/bn/md-import.js` lines 63, 67); on emission the receiving `<pre>` gets `data-layout="tree"`. `test/md-import.test.js` lines 41-46 asserts that the layout hint applies only to the adjacent fence and not to subsequent ones. The four tone CSS gradients live in the export stylesheet emitted by `buildPrettyExportHTML` (`alongside-notes.html` lines 4543-4546).
- `【思维导图（缩进即层级）】` sentinel starts a mindmap section whose body becomes `<pre class="alongside-mindmap">` (`src/bn/md-import.js` lines 282-287). `normalizeLegacyHTML` preserves it too, and `htmlToBlocks` constructs `{type:"mindmap"}` (`src/bn/island.jsx` line 1424).
- Tables, headings, blockquotes, lists, action items, horizontal rule, bare Markdown image, and plain paragraphs are handled by the standard branches (`src/bn/md-import.js` lines 159-296).

<!-- openwiki: broken internal link [http(s] file "http(s" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [/relative…] file "/relative…" does not exist. Fix the href or restore the target, then delete this comment. -->
The link protocol whitelist (`src/bn/md-import.js` lines 33-34) is the high-value safety invariant: `[text](http(s)://…)`, `[text](mailto:…)`, and `[text](/relative…)` survive as `<a>`; any other scheme — `javascript:`, `data:text/html`, case-varied `JaVaScRiPt:` — is rewritten to `text（javascript:…）` with no anchor at all. The same regex is reused for `<img src=…>` (`src/bn/md-import.js` lines 103, 277). The audit's P0/P1 XSS classes are closed by the tests at `test/md-import.test.js` lines 12-16 (inlineMD no `<script>`), lines 23-29 (link protocol whitelist), lines 97-101 (`[!ALONGSIDE]` label injection), and lines 102-105 (`[!ALONGSIDE]` post-block paragraph regression).

## What survives the Markdown round-trip and what does not

| Round-trip element | Outcome | Evidence |
|---|---|---|
| Version-marker header | Stripped on import (`<!-- alongside-notes v1 -->`), re-prepended on export — round-trip stable | `src/bn/md-import.js` line 81; `alongside-notes.html` line 4275 |
| Standard blocks (headings, paragraphs, lists, tables, blockquotes, action items, hr) | Survive both directions | `src/bn/md-import.js` lines 192-296 |
| `[!ALONGSIDE]` component blocks (image / table / todo / mindmap / story) | Survive as legacy `.art` HTML on import; on the editor-side path they collapse to standard BlockNote nodes via `normalizeLegacyHTML` | `src/bn/md-import.js` lines 82-153; `src/bn/island.jsx` lines 1341-1379 |
| `[!tip|warn|note]` callouts | Marker suppressed, tone preserved as `art.callout <tone>` on the import side; `normalizeLegacyHTML` collapses them to a `blockquote` with one `p` per callout line; on the live document the tone is carried by the BlockNote `quote` block | `src/bn/md-import.js` lines 203-216; `src/bn/island.jsx` lines 1367-1377 |
| `==highlight=={color}` inline mark | Export: BN `backgroundColor` style is rewritten to literal `==text=={color}` text before handing blocks to `blocksToMarkdownLossy` (because BN drops the style otherwise). Import via `md-import.js` (file path): literal `==text=={color}` → `<span data-style-type="backgroundColor" data-value="…">`. Import via `withHighlightHTML` (AI tool path): literal `==text=={color}` → `<span style="background-color: …">`. The two import shapes exist because BN 0.54 only honors the inline `style` attribute for highlights | `src/bn/island.jsx` lines 499-515 (export rewrite), 1261-1266 (AI path rewrite); `src/bn/md-import.js` lines 29-30 (file path) |
| ` ```mermaid ` fences with `<!-- alongside-diagram-layout: tree -->` hint | Carry through as `<pre class="alongside-mermaid" data-layout="tree">` on the HTML path; `docToMarkdown` re-emits the comment line before the fence; `htmlToBlocks` reads `data-layout` and constructs `{type:"diagram", props:{engine:"mermaid", layout:"tree"}}` | `src/bn/md-import.js` lines 63, 67, 73; `src/bn/island.jsx` lines 562 (md export), 599 (html export), 1147-1154 (md import via extractCustomBlocks), 1421-1423 (html import); `test/md-import.test.js` lines 41-46 |
| ` ```mermaid ` fences without layout hint | Carry through as plain `<pre class="alongside-mermaid">`; `docToMarkdown` flushes them as ` ```mermaid\n…\n``` `; `htmlToBlocks` constructs `{type:"diagram", props:{engine:"mermaid"}}` | `src/bn/md-import.js` lines 64-78; `src/bn/island.jsx` lines 562, 599, 1421 |
| `【思维导图（缩进即层级）】` sentinel | Markdown path: extracted as `{type:"mindmap"}` by `extractCustomBlocks`. HTML path via `mdToNoteHTML`: `<pre class="alongside-mindmap">` → `htmlToBlocks` constructs `{type:"mindmap"}`. The export-side mindmap lines are re-emitted as a ` ```mermaid mindmap ` fence (lossy: live editor stores indent-by-tab depth but `mindmapLinesToMermaid` re-derives relative levels from a depth-2 base) | `src/bn/md-import.js` lines 282-287; `src/bn/island.jsx` lines 564-565, 602, 1157-1162, 1424; `src/bn/island.jsx` lines 1171-1186 (mindmapLinesToMermaid) |
| Tables without separator row | Coalesced and a synthetic `\| --- \| --- \|` row is inserted at index 1 | `src/bn/md-import.js` lines 167-184 |
| Empty data rows in tables | Preserved — the user wanted a N×M table to fill in | `src/bn/md-import.js` lines 122-123, 180-181 |
| Empty header cells in tables | Auto-named `列N` | `src/bn/md-import.js` lines 121, 175 |
| Inline `<table>` highlights | Preserved because `docToMarkdown` walks `content.rows[].cells[]` itself (`tableToMd`) rather than relying on BN's table markdown serialization, which drops the cell `backgroundColor` style | `src/bn/island.jsx` lines 516-548 |
| `<script>` and other raw HTML | Escaped to text by `escT` before any inline rule runs | `src/bn/md-import.js` lines 11-13, 22; `test/md-import.test.js` lines 12-16 |
| `data:text/html` and `vbscript:` image sources | Demoted to `<div class="ph-box">` placeholder with a "图片源不可信，未加载" warning | `src/bn/md-import.js` lines 106-109 |
| `pre.alongside-mermaid` / `pre.alongside-mindmap` | preserved verbatim — `htmlToBlocks` recognizes them by class name and constructs `diagram`/`mindmap` BN blocks | `src/bn/island.jsx` lines 1417-1424 |
| Trailing `\` (CommonMark hard-break marker) | Kept in the AI round-trip form so BN's MD exporter output is stable, but `downloadMD` strips trailing `\` from any non-fence line of the file destined for humans (fence toggling prevents the strip from eating code samples) | `src/bn/island.jsx` lines 551 (`plain = blockSourceText`); `alongside-notes.html` lines 4285-4289 |
| Literal `\n` (backslash-n) | Preserved by `mdToNoteHTMLSafe`; collapsed to real newline by `mdToNoteHTML` (which exists for AI-modification paths that want the conversion) | `src/bn/md-import.js` lines 57, 304-308; `test/md-import.test.js` lines 129-133 |
| Isolated `#` (heading line with no text) | Discarded on import — model mid-edit clear does not leak hash marks as visible text | `src/bn/md-import.js` lines 196-198; `test/md-import.test.js` lines 52-62 |

After normalization, `htmlToBlocks` (`src/bn/island.jsx` lines 1387-1430) splits the document at `pre.alongside-mermaid|mindmap` boundaries and feeds each HTML segment to `editor.tryParseHTMLToBlocks`, appending the diagram/mindmap blocks at the right positions. The result is the live BN document — the editor never holds a `.art` subtree, so `docToMarkdown` can reconstruct the Markdown form by re-detecting which blocks are `diagram`/`mindmap` rather than reading a `.art` wrapper back.

The export side (`window.__alongsidePM.docToMarkdown`, `src/bn/island.jsx` lines 495-575) is intentionally a *narrower* vocabulary than the import side: consecutive standard blocks are flushed through `editor.blocksToMarkdownLossy`, a `diagram` block emits a ` ```mermaid ` fence around the plain-text content (line 562 emits a diagram fence with the tree-layout comment when `props.layout === "tree"`), and a `mindmap` block runs the lines through `mindmapLinesToMermaid` (`src/bn/island.jsx` lines 1171-1186) so it also emits ` ```mermaid mindmap ` (lines 564-565). The asymmetry is by design: the export is the smallest subset the model reliably parses, and the import is the richest subset the legacy art DOM could express.

## Post-import legacy DOM migration: `normalizeLegacyHTML`

When the imported HTML reaches the editor island, it first runs through `normalizeLegacyHTML` (`src/bn/island.jsx` lines 1328-1385), which is the migration step that retires the legacy `.art` transport DOM. The function is the bridge between the parser's output (which still produces `.art` HTML so the legacy upgrade paths keep working) and the live editor (which is now uniformly BlockNote):

| Legacy `.art` transport DOM | Migrated to |
|---|---|
| `div.art.tbl > table` | bare `table` (`src/bn/island.jsx` lines 1358-1360) |
| `div.art.mm > ul` | bare `ul` (the inner list) (`src/bn/island.jsx` lines 1361-1363) |
| `div.art.todo > .todo-row` | `ul > li > input[type=checkbox]` plus the row text (BN HTML checklist shape, `src/bn/island.jsx` lines 1345-1357) |
| `div.art.img > img` | bare `img` (`src/bn/island.jsx` lines 1364-1366) |
| `div.art.story > p` and `div.art.callout > .callout-line` | `blockquote > p` (one `p` per callout line, otherwise one `p` per inner `<p>`), with a `<p>` fallback if the body is plain text (`src/bn/island.jsx` lines 1367-1377) |
| `p.note-title`, `p.h`, `p.h2`, `p.h3`, `p.h4`, `p.h5`, `p.h6` | `h1`, `h1`, `h2`, `h3`, `h4`, `h5`, `h6` respectively (`src/bn/island.jsx` lines 1334-1340) — only mapping the heading class names that the parser emits prevents BN from collapsing them to plain paragraphs |
| `hr` | `p` (BN does not honour inline `hr` semantically as a block) (`src/bn/island.jsx` line 1380) |
| `pre.alongside-mermaid` / `pre.alongside-mindmap` | preserved verbatim — `htmlToBlocks` recognizes them by class name and constructs `diagram`/`mindmap` BN blocks (`src/bn/island.jsx` lines 1417-1424) |

After normalization, `htmlToBlocks` (`src/bn/island.jsx` lines 1387-1430) splits the document at `pre.alongside-mermaid|mindmap` boundaries and feeds each HTML segment to `editor.tryParseHTMLToBlocks`, appending the diagram/mindmap blocks at the right positions. The result is the live BN document — the editor never holds a `.art` subtree, so `docToMarkdown` can reconstruct the Markdown form by re-detecting which blocks are `diagram`/`mindmap` rather than reading a `.art` wrapper back. The migration is the structural commitment behind "组件降级为标准文档节点": once normalized, every round-trip flows through standard BN nodes, and the legacy `.art` shell becomes purely transport syntax that lives only between `mdToNoteHTML` and `htmlToBlocks`.

## Legacy archive upgrade: `upgradeLegacyMarkdown`

The same `mdToNoteHTMLSafe` is also the gateway for upgrading legacy archives found in `localStorage["alongside.note"]` (`alongside-notes.html` lines 1751-1758, called from `loadNote` at line 1777). The upgrade is conservative: it only fires when the seed string contains Markdown-shaped lines, and only replaces the seed when the parsed output contains a `class=` attribute — so a real HTML archive is never double-parsed into nonsense:

```js
function upgradeLegacyMarkdown(){
  const html = editorSeed;
  if(!html || !/(^|[>\n])(#{1,4}\s|[-*+]\s|\d+\.\s|>\s)/.test(html.replace(/<[^>]*>/g, "\n"))) return false;
  const upgraded = mdToNoteHTMLSafe(html.replace(/<[^>]*>/g, "\n"));
  if(!upgraded.includes("class=")) return false;
  editorSeed = upgraded;
  dlogRes("upgrade", "旧版 Markdown 遗留已重渲染");
  return true;
}
```

The `loadNote` caller (`alongside-notes.html` lines 1775-1781) catches the upgrade exception, shows a `已自动格式化旧版 Markdown 标记` toast on success, and never lets an upgrade failure corrupt the load.

## Pretty HTML export: `buildPrettyExportHTML` and `exportPrettyHTML`

The HTML and PNG export paths share a single document builder, `buildPrettyExportHTML` (`alongside-notes.html` lines 4508-4575). The function reads the current theme variables off the live document and inlines them into a CSS string so the exported file renders correctly in any browser without depending on the host's stylesheets:

```js
function buildPrettyExportHTML(){
    const bodyStyle = getComputedStyle(document.body);
    const v = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
                      bodyStyle.getPropertyValue(name).trim();
    const vars = ["--bg","--paper","--ink","--ink-2","--ink-3","--line","--accent","--accent-soft","--accent-line","--font","--font-serif"]
      .map(n => n + ":" + (bodyStyle.getPropertyValue(n).trim() || v(n))).join(";");
    const theme = document.body.dataset.theme || "auto";
    const title = NOTE_NAME || __alongsidePM.getTitleText(window.pmView) || "并肩笔记";
    const css = `:root{${vars}} /* … .note-title / .h / .h2-4 / blockquote / .art / .todo-row / callout / mark.hl-* rules … */`;
    const rawContent = __alongsidePM.docToHTML(window.pmView.state.doc);
    /* Mermaid 块：用编辑器里已渲染的真实 SVG 内联替换源码 pre（导出文件无需 mermaid 库）。
       DOM 中 .bn-diagram-block/.bn-mindmap-block 的文档序与导出 HTML 中 alongside-mermaid pre 顺序一一对应；
       尚未渲染出 SVG 的（如 mindmap 大纲块）退化为样式化源码块。 */
    const diagramDomBlocks = Array.from(document.querySelectorAll(".bn-diagram-block, .bn-mindmap-block"));
    let domIdx = 0;
    const richContent = rawContent.replace(/<pre class="alongside-mermaid"[^>]*>([\s\S]*?)<\/pre>/g, (m, src) => {
      const domBlock = diagramDomBlocks[domIdx++];
      const svg = domBlock && domBlock.classList.contains("bn-diagram-block")
        ? domBlock.querySelector(".bn-diagram-preview svg") : null;
      return svg
        ? '<figure class="mermaid-fig">' + svg.cloneNode(true).outerHTML + "</figure>"
        : m;
    });
    const hasTitle = __alongsidePM.getTitleText(window.pmView);
    const content = hasTitle ? richContent.replace(/<h1([^>]*)>/, '<p class="note-title"$1>').replace(/<\/h1>/, "</p>") : richContent;
    const head = hasTitle ? "" : '<p class="note-title">' + escT(title) + "</p>";
    const html = "<!doctype html><html lang=\"zh-CN\">…<body data-theme=\"" + theme + "\">" +
      "<main>" + head + content + "<footer>并肩 · 悬浮陪伴气泡</footer></main></body></html>";
    return { html, title };
}
```

Four details matter:

1. **The CSS variables come from the live document at export time** — so a user who switched to "night" theme gets a dark-exported HTML file, and a user on "paper" gets the light version. The same variable list (`--bg, --paper, --ink, --ink-2, --ink-3, --line, --accent, --accent-soft, --accent-line, --font, --font-serif`) is what the host's CSS uses on the page itself (`alongside-notes.html` lines 22-35), so the exported file is visually identical to what the user saw.
2. **`__alongsidePM.docToHTML` (`src/bn/island.jsx` lines 576-610)** is the BN-official HTML export with a custom split: standard blocks go through `blocksToHTMLLossy || blocksToHTML`, `diagram` blocks emit `<pre class="alongside-mermaid" data-layout="tree">` (only for the tree layout) with the source escaped, and `mindmap` blocks run their lines through `mindmapLinesToMermaid` and emit `<pre class="alongside-mermaid">` containing the resulting mermaid source (note: this means the mindmap is re-encoded as a mermaid fence — there is no separate `alongside-mindmap` class on the docToHTML side). When BN's HTML serializer is missing entirely, the function falls back to `<p class="bn-…">` projection per block (line 609).
3. **The live-rendered SVG inline replacement** (lines 4556-4566) walks the live DOM (`document.querySelectorAll(".bn-diagram-block, .bn-mindmap-block")`) and, for each `<pre class="alongside-mermaid">` in document order, replaces the source fence with `<figure class="mermaid-fig">…<svg>…</svg></figure>` cloned from the editor's already-rendered preview SVG. The export file therefore needs no mermaid library to display diagrams — they appear as static SVGs. Mindmap blocks fall through (no rendered SVG yet), so they keep their `<pre>` source view.
4. **The `<h1>` first block is rewritten to `<p class="note-title">`** because the BN export produces a heading for the title, but the exported stylesheet expects the title to carry `class="note-title"` (so it can use the larger font, the bottom border, and the serif font-family from `--font-serif`). If the document has no title text, the export prepends a `<p class="note-title">` carrying the `NOTE_NAME` or "并肩笔记" fallback.

`exportPrettyHTML` (`alongside-notes.html` lines 4577-4587) is the trivial wrapper that creates a `Blob` of type `text/html;charset=utf-8` and triggers a download with a sanitized filename (`title.replace(/[\\/:*?"<>|]/g, "_")` — backslash, slash, colon, asterisk, question, double-quote, less-than, greater-than, pipe are all replaced with underscore to stay portable across Windows/macOS/Linux filesystems). The `URL.revokeObjectURL` is delayed by `setTimeout(…, 4000)` so the browser has time to start the download before the object URL is invalidated.

## PNG export: `exportNotePNG` through offscreen iframe and SVG `foreignObject`

`exportNotePNG` (`alongside-notes.html` lines 4590-4640) reuses the same `buildPrettyExportHTML` document, then renders it through an offscreen iframe and rasterizes via SVG `foreignObject`. The pipeline is:

1. Build the document with `buildPrettyExportHTML()`.
2. Create an iframe positioned off-screen at `left:-99999px` with a fixed `width:820px` and `height:10px` (the height will grow as content lays out).
3. Wait for `frame.onload` with a 6-second timeout — the iframe's `srcdoc` is the generated HTML.
4. Wait one more `requestAnimationFrame` + 60 ms so the layout is settled before measuring.
5. Walk `frame.contentDocument.images` and convert any external `src` into a `data:` URL via `fetch().blob() + FileReader.readAsDataURL()`. SVG `foreignObject` rasterization forbids external resources, so images must be inlined.
6. Measure `fdoc.documentElement.scrollWidth` and `scrollHeight`. If the height exceeds `15000 px`, throw `笔记太长（约 …px），单张 PNG 上限 15000px，请改用 HTML 导出` — the SVG rasterizer has a hard ceiling.
7. Choose a `scale` of `2` when the area `w * h` is at most `12e6` pixels, else `1`. The 2x scale preserves text crispness for typical notes without exceeding canvas memory limits on very large documents.
8. Serialize the document element to XHTML via `XMLSerializer().serializeToString`.
9. Wrap in `<svg xmlns="http://www.w3.org/2000/svg" width="…" height="…"><foreignObject width="100%" height="100%">…</foreignObject></svg>`.
10. Load the SVG via an `<img>` element with `data:image/svg+xml;charset=utf-8,` + `encodeURIComponent(svg)`. Wait for `onload` / `onerror` with a 10-second timeout.
11. Draw the loaded image onto a `<canvas>` at `w * scale × h * scale`, then `canvas.toBlob(…, "image/png")`.
12. Trigger a download with the same sanitized filename rule. The success toast shows the final dimensions: `已导出 PNG（<width>×<height>）`.

The `try/finally` block guarantees `frame.remove()` runs whether the export succeeds or fails, so the offscreen iframe never lingers in the DOM. The frame is positioned off-screen with `position:fixed; left:-99999px` rather than `display:none` because a hidden iframe does not lay out its content, which would defeat the measurement step.

The two error paths surface to the user as `showToast` calls — `导出 PNG 失败：<message>` — and the toast surfaces the underlying cause (timeout, rasterization failure, height-cap exceeded). The PNG export does **not** retry or degrade: a failure is a failure, and the user is expected to fall back to `exportPrettyHTML`.

## The dropdown wiring

The export dropdown is the only entry point for HTML/PNG, and `loadMDFile` (for Markdown import) is paired with `downloadMD` (for Markdown export) as separate top-bar buttons. The dropdown (`alongside-notes.html` lines 4642-4652) toggles `#exportDrop` and dispatches per `data-exp` attribute:

```js
$("#exportHtmlBtn").addEventListener("click", e => { e.stopPropagation(); $("#exportDrop").classList.toggle("open"); });
$("#exportDrop").querySelectorAll("[data-exp]").forEach(btn => btn.addEventListener("click", async e => {
  e.stopPropagation();
  $("#exportDrop").classList.remove("open");
  if(btn.dataset.exp === "png") await exportNotePNG();
  else exportPrettyHTML();
}));
document.addEventListener("click", e => {
  const drop = $("#exportDrop");
  if(drop.classList.contains("open") && !drop.contains(e.target)) drop.classList.remove("open");
});
```

The `document.addEventListener("click")` handler closes the dropdown on outside-click, and `e.stopPropagation()` on the button click prevents the dropdown's own clicks from immediately re-closing it. The `#saveMdBtn` click handler is `$("#saveMdBtn").addEventListener("click", downloadMD)` at `alongside-notes.html` line 4504 — a single binding that pairs Markdown save with the top-bar button. The same dropdown also closes when the parent `<details class="document-actions">` element closes (`alongside-notes.html` lines 4653-4674).

## Failure modes and invariants worth knowing

- **The Safe parser is mandatory for file content.** `mdToNoteHTML` treats `\n` as a real newline (`src/bn/md-import.js` line 57), which is what AI output wants but the wrong thing for a user-authored file. `mdToNoteHTMLSafe` (`src/bn/md-import.js` lines 304-308) is the only correct entry point for `loadMDFile`, `loadNote`, `toolLoadNote`, and `restoreWorkspaceForSession` — `test/md-import.test.js` lines 129-133 covers the regression. Calling `mdToNoteHTML` directly on file content silently converts literal `\n` to line breaks.
- **`mdToNoteHTMLSafe` must keep the placeholder inert.** The PH string `\u0001ALN_NL\u0001` uses control characters that do not appear in any user-authored Markdown. If the placeholder is ever changed, the `String(md).replace(/\\n/g, PH)` step on line 306 and the `.split(PH).join("\\n")` restoration on line 307 must change in lockstep, or the round-trip will start eating user content.
- **`md-import.js` must be the only implementation.** The IIFE on `window` exposes five symbols plus `diffRevisionText` (`src/entry-md.js` lines 4-7). Any change must keep `escT`, `artWrap`, `inlineMD`, `mdToNoteHTML`, and `mdToNoteHTMLSafe` exported (`src/bn/md-import.js` line 310) and must keep the string-in / string-out signature. The editor island reaches the same source through the `htmlToBlocks` chain (`src/bn/island.jsx` lines 1387-1430) and through the AI tool's `mdToBlocks` chain (lines 1267-1298), both of which call back into the parser indirectly via `editor.tryParseHTMLToBlocks` and `extractCustomBlocks`. Do not fork the implementation into a separate editor-side bundle.
- **`downloadMD`'s fence-aware `\` strip is the line between AI Markdown and human Markdown.** The CommonMark hard-break marker (`text\` at line end) is the BN round-trip form the model wants; the file destined for a human does not. `alongside-notes.html` lines 4285-4289 walk the document line by line, toggling a `fence` flag on each ` ``` ` / `~~~ ` line, and strip trailing `\` from any non-fence line. Changing this without preserving fence toggling will eat legitimate code samples that end in `\`.
- **PNG export has a hard height cap of 15000 px.** `exportNotePNG` (`alongside-notes.html` line 4612) refuses documents taller than that and surfaces the limit in the toast. The user must fall back to `exportPrettyHTML` for very long notes. There is no auto-split or pagination.
- **External images must be reachable to PNG-rasterize.** If `fetch(img.src)` fails (CORS, offline, expired URL), the export silently leaves the original (now broken) `src` and the rasterized output will show a missing-image box. The fallback is `exportPrettyHTML`, which preserves the original URL and only fails when the browser itself cannot load it.
- **PNG scale drops to 1× for large documents.** When `w * h > 12e6`, the canvas falls back to 1× scale to avoid OOM (`alongside-notes.html` line 4613). The result is still lossless to the rendered DOM, just lower-DPI per pixel.
- **`buildPrettyExportHTML` is the only document builder.** The HTML and PNG paths share the same source so the two outputs are visually identical up to the rasterization step. A change to the export CSS or the document structure must be applied in one place.
- **The mermaid tree-layout carrier has three representations.** Markdown export uses the literal line `<!-- alongside-diagram-layout: tree -->` immediately above a ` ```mermaid ` fence (`src/bn/island.jsx` line 562). HTML export uses a `data-layout="tree"` attribute on the `<pre class="alongside-mermaid">` element (`src/bn/island.jsx` line 599). The Markdown import (`src/bn/md-import.js` lines 63, 67, 73) and HTML import (`src/bn/island.jsx` lines 1421-1423) both reconstruct the live `props.layout = "tree"`. The `test/md-import.test.js` lines 41-46 asserts that the comment applies only to the adjacent block.
- **Highlight round-trip uses two import shapes by design.** The file-import path emits `<span data-style-type="backgroundColor" data-value="…">` (`src/bn/md-import.js` lines 29-30) — the canonical BN highlight carrier. The AI tool's markdown→blocks path emits `<span style="background-color: …">` instead (`src/bn/island.jsx` lines 1261-1266) because BN 0.54 only honors the inline `style` attribute for highlights. The export side (`src/bn/island.jsx` lines 499-515) rewrites BN's `backgroundColor` style back into literal `==text=={color}` text before handing blocks to `blocksToMarkdownLossy`, which is the round-trip closure: BN drops the style otherwise, so the literal text is what survives.
- **The mindmap round-trip is lossy at the depth level.** `docToMarkdown` flattens the editor's tree into indented text and `mindmapLinesToMermaid` (`src/bn/island.jsx` lines 1171-1186) re-derives relative levels from a depth-2 base. As long as the user stays within the supported indentation pattern (2 spaces per level, no tabs) the round-trip is stable, but custom depths are normalized.
- **`docToMarkdown` is not symmetric with `mdToNoteHTML`.** The export is intentionally narrower than the import vocabulary. As long as the export vocabulary stays inside the import vocabulary, the round-trip is stable; the model prompt keeps the two aligned (see `/openwiki/concepts/markdown-roundtrip.md` for the asymmetric-vocabulary design).
- **The `confirm()` guard on `loadMDFile` is the only user-confirmation step.** A user who clicks through and then realizes the import was wrong has only the timestamped `alongside.note.backup.<ts>` keys to recover from. The prefix is sorted newest-first by the millisecond timestamp in the key, so the most recent backup is always the easiest to find.
- **`exportPrettyHTML` filename sanitization** replaces Windows-illegal characters (`\\/:*?"<>|`) but does not strip Unicode characters. A user with a title like "雨夜 · 读书笔记" gets a filename with the interpunct preserved — modern filesystems on all three major OSes handle that fine, and the sanitization only targets the seven ASCII characters that would otherwise break Windows path rules.

## Cross-references

- The parser's role in the two-process topology and the synchronous `alongside-md.js` script tag: `/openwiki/architecture/overview.md` lines 151-160, `/openwiki/operations/build-and-run.md` lines 83-98.
- The full Markdown round-trip semantics (vocabulary, dispatch, safety invariants, test coverage, post-import `.art` migration): `/openwiki/concepts/markdown-roundtrip.md`.
- Editor island surface (`__alongsidePM.docToMarkdown`, `__alongsidePM.docToHTML`, `__alongsidePM.setEditorHTML`, `__alongsidePM.settle`) and the live BlockNote document model: `/openwiki/architecture/editor-island.md`.
- The image-generation pipeline that uploads data URLs through `/api/upload_image` and inserts image blocks: `/openwiki/workflows/image-generation.md`.
- Bridge-row save payload (`content_md: noteToMarkdown()`) and the Single-flight chain that retries with version CAS: `/openwiki/workflows/save-and-cas.md`.
- The `loadNote → boot → restoreWorkspaceForSession` boot sequence that calls `setEditorHTML(dbHtml || mdToNoteHTMLSafe(note.content_md))` on the no-conflict path (`alongside-notes.html` line 5482): `/openwiki/workflows/startup-and-restore.md`.
- Audit findings on this surface: `docs/audit-report.md` lines 288-341 (P0/P1 in `[!ALONGSIDE]` boundary and title-level mapping); `docs/code-review-2026-09.md` (the picture-branch `i++` regression that swallowed the next block header).
