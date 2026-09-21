---
type: workflow
title: Markdown Import/Export & HTML/PNG Export
description: How downloadMD exports MD_HEAD-prefixed Markdown via window.__alongsidePM.docToMarkdown, how loadMDFile imports a user-picked .md via mdToNoteHTMLSafe after writing a local backup, how exportPrettyHTML builds a self-contained HTML file from the current theme/CSS variables, and how exportNotePNG rasterizes the same document through an offscreen iframe and an SVG foreignObject. Tracks what survives the round-trip and what does not.
tags: [markdown, import, export, html-export, png-export, alongside-md, alongside-notes, docToMarkdown, mdToNoteHTMLSafe, svg-foreignObject]
verified:
  - by: openwiki/0.5.2
    at: 2026-09-21T08:34:59.147Z
sources:
  - id: openwiki-source-9ead39cc41581e8e8f64b446
    resource: repo://alongside-notes.html
  - id: openwiki-source-509692890104785145c7cc2f
    resource: repo://src/bn/island.jsx
generated: { by: "openwiki/0.5.2", at: "2026-09-21T08:34:59.147Z" }
---

# Markdown Import/Export & HTML/PNG Export

Alongside has four distinct export/import surfaces that all share the same single-source Markdown parser and the same editor document, but route through different pathways and produce different artifacts:

1. **Markdown export** (`downloadMD`, `alongside-notes.html` line 3072) — write the live editor document to a `.md` file prefixed with the version marker `MD_HEAD`.
2. **Markdown import** (`loadMDFile`, `alongside-notes.html` line 3081) — read a user-picked `.md` / `.markdown` / `.txt` file, back up the current workspace to a timestamped `localStorage` key, and replace the editor HTML through `mdToNoteHTMLSafe`.
3. **Pretty HTML export** (`exportPrettyHTML`, `alongside-notes.html` line 3325) — produce a self-contained single-file HTML that the user can open in any browser, embedding the current theme and CSS variables inline.
4. **PNG export** (`exportNotePNG`, `alongside-notes.html` line 3338) — rasterize the same document by rendering it inside an offscreen iframe, serializing to SVG via a `foreignObject`, and drawing into a `<canvas>`.

The two import surfaces (Markdown file, and the legacy archive path that uses the same parser) are routed through `src/bn/md-import.js` — the canonical, single-source Markdown parser. The two export surfaces (Markdown file, pretty HTML, PNG) all read from the ProseMirror/BlockNote document via the `__alongsidePM` API.

<!-- openwiki: mermaid parse failed and this diagram was converted to a text fence so it does not break rendering. Fix the diagram source and restore the mermaid fence. Parser error: Heuristic: an unescaped angle bracket inside a label breaks rendering; rephrase the label. -->
```text
flowchart LR
  subgraph Out["Export side"]
    Doc["pmView.state.doc<br/>BlockNote blocks"]
    DocToMD["window.__alongsidePM.docToMarkdown<br/>island.jsx:279-305"]
    MDHead["MD_HEAD = alongside-notes v1"]
    FileMD["downloadMD<br/>notes.html:3072-3079"]
    DocToHTML["window.__alongsidePM.docToHTML<br/>island.jsx:306-312"]
    Pretty["buildPrettyExportHTML<br/>notes.html:3273-3323"]
    HTMLOut["exportPrettyHTML<br/>notes.html:3325-3335"]
    PNGOut["exportNotePNG<br/>notes.html:3338-3388"]
    Doc --> DocToMD --> MDHead --> FileMD
    Doc --> DocToHTML --> Pretty
    Pretty --> HTMLOut
    Pretty --> PNGOut
  end
  subgraph In["Import side"]
    FilePicker["file input<br/>accept=.md,.markdown,.txt"]
    Backup["localStorage<br/>alongside.note.backup.timestamp"]
    Safe["mdToNoteHTMLSafe<br/>md-import.js:271-275"]
    SetHTML["setEditorHTML<br/>notes.html:1154-1184"]
    Legacy["upgradeLegacyMarkdown<br/>notes.html:1242-1250"]
    FilePicker --> Backup --> Safe --> SetHTML
    Legacy --> Safe
  end
```

Caption: four endpoints (Markdown file, pretty HTML, PNG, and legacy archive upgrade) converge on the same single-source parser and the same editor-document APIs. Export reads from `pmView.state.doc`; import writes through `setEditorHTML`.

## Markdown export: `downloadMD`

`MD_HEAD` is the version marker that travels with every exported Markdown file (`alongside-notes.html` line 3066):

```js
const MD_HEAD = "<!-- alongside-notes v1 -->\n";
```

`noteToMarkdown` (`alongside-notes.html` lines 3067-3071) is a one-line wrapper around `window.__alongsidePM.docToMarkdown(pmView.state.doc)`. On any failure it falls back to a single newline rather than throwing — the export button must always produce a file, even an empty one, because the user expects feedback:

```js
function noteToMarkdown(){
  try{ return window.__alongsidePM.docToMarkdown(window.pmView.state.doc); }
  catch(e){ dlogErr("export", "PM 序列化失败: " + e.message); return "\n"; }
}
```

`downloadMD` (`alongside-notes.html` lines 3072-3079) prepends `MD_HEAD` and saves the result as a `Blob` with MIME `text/markdown;charset=utf-8`. The filename is derived from `NOTE_NAME` (with the trailing `· 草稿` suffix stripped), falling back to `alongside笔记.md`:

```js
function downloadMD(){
  const blob = new Blob([MD_HEAD + noteToMarkdown()], {type: "text/markdown;charset=utf-8"});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = (NOTE_NAME.replace(/ · 草稿$/,"") || "alongside笔记") + ".md";
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("已存为 .md 文件");
}
```

The same `noteToMarkdown` is also the `content_md` field of the bridge save payload (`alongside-notes.html` line 1132 and `alongside-notes.html` line 3666), so what the user downloads is exactly what the bridge stores. The version-marker header that `downloadMD` prepends is the same string `mdToNoteHTML` discards on import (`src/bn/md-import.js` line 45), so the round-trip is stable across saves — the marker never survives into a re-imported file as visible content.

## Markdown import: `loadMDFile`

`loadMDFile` (`alongside-notes.html` lines 3081-3100) is invoked by the top-bar "存为 .md" / "导入 .md" buttons. It is a `confirm()`-guarded file input with three layered guarantees: confirm before overwrite, snapshot the current workspace before parsing, and use the safe parser that preserves literal `\n`:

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
      await setEditorHTML(mdToNoteHTMLSafe(String(r.result)));
      saveAll(); updateWatch();
      showToast("已读入「" + f.name + "」；原内容已本地备份");
    };
    r.onerror = () => showToast("文件读取失败，请重试");
    r.readAsText(f);
  };
  inp.click();
}
```

The three guarantees each correspond to a failure class: the `confirm()` covers accidental clicks; the timestamped `alongside.note.backup.<ts>` key holds the pre-import HTML so the user can roll back manually by restoring one of these keys (the prefix sorts newest-first by timestamp); and `mdToNoteHTMLSafe` (rather than `mdToNoteHTML`) ensures that a user-authored literal `\n` in the file is not silently converted to a real newline during parsing — `test/md-import.test.js` lines 105-109 covers both halves of this contract. After parsing, `setEditorHTML(html)` (`alongside-notes.html` lines 1154-1184) bumps `state.docEpoch` and, when the BlockNote editor is mounted, delegates to `window.__alongsidePM.setEditorHTML(html)` and awaits `settle()` so that subsequent `workspaceHTML()` / `noteToMarkdown()` calls observe the new document. `saveAll()` (lines 1220-1238) re-persists and arms the 5-second debounced bridge save.

## The single-source parser: `src/bn/md-import.js`

`src/bn/md-import.js` is the canonical home of the Markdown importer. The header comment (`src/bn/md-import.js` lines 1-8) spells out the rule the rest of the codebase relies on: **no forked implementation** between the synchronous classic-script bundle and any other consumer. The file exports five symbols (`src/bn/md-import.js` line 277):

- `escT(s)` — HTML-escapes `& < > " '` (`src/bn/md-import.js` lines 11-13). Every interpolation in the file routes through it.
- `artWrap(cls, tag, inner)` — produces the legacy `<div class="art …" contenteditable="false">` shell used for component blocks (`src/bn/md-import.js` lines 14-18).
- `inlineMD(s)` — the inline-only Markdown subset (`src/bn/md-import.js` lines 21-33): backtick code spans, `**bold**`, `*italic*`, `==highlight=={yellow|green|blue|pink}` with color suffix, escaped `<u>…</u>`, and link rules with a strict protocol whitelist.
- `mdToNoteHTML(md)` — the full block parser (`src/bn/md-import.js` lines 34-267). Returns the legacy `.art` HTML.
- `mdToNoteHTMLSafe(md)` — the file-loader safe variant (`src/bn/md-import.js` lines 271-275). Replaces literal `\\n` with the placeholder `\u0001ALN_NL\u0001` before parsing and restores it after, so a user-authored literal `\n` is not collapsed to a real newline.

The same source is loaded by three independent paths:

1. **Synchronous classic script** — `src/entry-md.js` is the esbuild IIFE entry that re-exports the five symbols onto `window` (`src/entry-md.js` lines 4-6). The build is `npm run build:md` (`package.json` line 10). The script tag is `<script src="./alongside-md.js">` at the top of the host page (`alongside-notes.html` line 16), so the parser is available **before** the editor island's async `<script>` even appears in the DOM. `alongside-notes.html` line 2357-2358 records the single-source rule: "artWrap/escT/inlineMD/mdToNoteHTML/mdToNoteHTMLSafe 已抽至 src/bn/md-import.js（单一来源），由 alongside-md.js 同步提供全局符号（岛加载前可用），源码唯一可编辑处在 src/bn/md-import.js".
2. **`node:test`** — `test/md-import.test.js` requires the module directly to exercise the parser without a DOM (`test/md-import.test.js` line 6). The 17 unit assertions cover escT, inlineMD XSS + highlight + link whitelist, heading-level mapping with `#`-without-text suppression, table escape and blank-row merging, all-empty-header fallback, placeholder row, action-item round-trip, multi-paragraph blockquote, `[!tip]` callout, `[!ALONGSIDE]` label injection defense and post-block paragraph regression, image protocol whitelist, mermaid fence escape, `【思维导图（缩进即层级）】` sentinel routing, version-marker comment dropping, `\n` preservation in the Safe variant, and `artWrap` shell construction.
3. **Editor island** — `src/bn/island.jsx` re-imports the same module through its own bundling pipeline for the live editor's `normalizeLegacyHTML` (`src/bn/island.jsx` lines 967-1024) and `htmlToBlocks` (lines 1026-1067) chains, which unroll the legacy `.art.*` DOM into standard BlockNote nodes on import.

## Protocol vocabulary the Markdown is allowed to contain

The parser understands a vocabulary that is wider than standard Markdown. Each token is a piece of AI-readable Markdown the model is expected to write and that the parser knows how to project into a recognizable editor block. The full vocabulary and its safety rules are documented in `/openwiki/concepts/markdown-roundtrip.md`; the high-impact summary for the import/export workflow is:

- `[!ALONGSIDE]` opens a component block whose body dispatch (image / table / todo / mindmap / story) is decided by the first body line (`src/bn/md-import.js` lines 46-117). The label is HTML-escaped (`src/bn/md-import.js` line 47) so an injected label cannot produce raw markup — `test/md-import.test.js` lines 73-77 covers the `<img src=x onerror=alert(1)>` defense. Component termination is two-pronged: a `<!-- /ALONGSIDE -->` line, the next `> [!ALONGSIDE]` header, or a blank line (`src/bn/md-import.js` lines 51-54).
- `[!tip|warn|warning|note|info]` opens a callout with one of three tones (`tip`, `warn`, `note` — `warning` normalizes to `warn`, `info` to `note` at `src/bn/md-import.js` lines 172-173). The marker itself is never emitted as visible text — `test/md-import.test.js` lines 66-72 asserts the suppression.
- `==highlight=={color}` and bare `==highlight==` become `<mark class="hl-…">` (`src/bn/md-import.js` lines 26-27). The four tone CSS gradients are at `alongside-notes.html` lines 3308-3311.
- ` ```mermaid ` fenced blocks become `<pre class="alongside-mermaid">` with the inner code HTML-escaped (`src/bn/md-import.js` lines 247-253). `test/md-import.test.js` lines 88-92 asserts `graph A-->B` becomes `graph A--&gt;B`. The pre is the transport syntax that carries mermaid text from Markdown to a `diagram` block.
- `【思维导图（缩进即层级）】` sentinel starts a mindmap section whose body becomes `<pre class="alongside-mindmap">` (`src/bn/md-import.js` lines 256-261).
- Tables, headings, blockquotes, lists, action items, horizontal rule, bare Markdown image, and plain paragraphs are handled by the standard branches.

<!-- openwiki: broken internal link [http(s] file "http(s" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [/relative…] file "/relative…" does not exist. Fix the href or restore the target, then delete this comment. -->
The link protocol whitelist (`src/bn/md-import.js` lines 30-31) is the high-value safety invariant: `[text](http(s)://…)`, `[text](mailto:…)`, and `[text](/relative…)` survive as `<a>`; any other scheme — `javascript:`, `data:text/html`, case-varied `JaVaScRiPt:` — is rewritten to `text（javascript:…）` with no anchor at all. The same regex is reused for `<img src=…>` (`src/bn/md-import.js` lines 67, 242). The audit's P0/P1 XSS classes are closed by the tests at `test/md-import.test.js` lines 12-16, 22-28, 73-77, 82-87.

## What survives the Markdown round-trip and what does not

| Round-trip element | Outcome | Evidence |
|---|---|---|
| Version-marker header | Stripped on import, re-prepended on export — round-trip stable | `src/bn/md-import.js` line 45; `alongside-notes.html` line 3066 |
| Standard blocks (headings, paragraphs, lists, tables, blockquotes, action items, hr) | Survive both directions | `src/bn/md-import.js` lines 156-167, 184-189, 192-205, 207-223 |
| `[!ALONGSIDE]` component blocks (image / table / todo / mindmap / story) | Survive as legacy `.art` HTML on import; on the editor-side path they collapse to standard BlockNote nodes via `normalizeLegacyHTML` | `src/bn/md-import.js` lines 46-117; `src/bn/island.jsx` lines 980-1017 |
| `[!tip|warn|note]` callouts | Marker suppressed, tone preserved as `art.callout <tone>` on the import side; on the live document the tone is carried by the BlockNote `quote` block | `src/bn/md-import.js` lines 171-183 |
| `==highlight=={color}` inline mark | Renders as `<mark class="hl-…">` on import; live editor rewrites to `<span style="background-color: …">` because BlockNote 0.54 only honors the inline `style` attribute | `src/bn/island.jsx` lines 897-905 |
| ` ```mermaid ` fences | Carry through as `<pre class="alongside-mermaid">`; the live editor rehydrates as `{type:"diagram", props:{engine:"mermaid"}}` | `src/bn/md-import.js` lines 247-253; `src/bn/island.jsx` lines 1055-1062 |
| `【思维导图（缩进即层级）】` sentinel | Carry through as `<pre class="alongside-mindmap">`; the live editor rehydrates as `{type:"mindmap"}` | `src/bn/md-import.js` lines 256-261; `src/bn/island.jsx` lines 1055-1062 |
| Link protocol whitelist | `http(s) / mailto / /relative / data:image/(png|jpe?g|gif|webp);base64,…` only; everything else collapses to plain text | `src/bn/md-import.js` lines 30-31, 67, 242 |
| Literal `\n` (backslash-n) | Preserved by `mdToNoteHTMLSafe`; collapsed to real newline by `mdToNoteHTML` | `src/bn/md-import.js` lines 271-275; `test/md-import.test.js` lines 105-109 |
| Isolated `#` (heading line with no text) | Discarded on import — model mid-edit clear does not leak hash marks as visible text | `src/bn/md-import.js` lines 161-162; `test/md-import.test.js` lines 31-38 |
| Tables without separator row | Coalesced and a synthetic `\| --- \| --- \|` row is inserted at index 1 | `src/bn/md-import.js` lines 130-148 |
| Empty data rows in tables | Preserved — the user wanted a N×M table to fill in | `src/bn/md-import.js` lines 145, 87 |
| Empty header cells in tables | Auto-named `列N` | `src/bn/md-import.js` lines 85, 139 |
| `<script>` and other raw HTML | Escaped to text by `escT` before any inline rule runs | `src/bn/md-import.js` lines 11-13, 22; `test/md-import.test.js` lines 12-16 |
| `data:text/html` and `vbscript:` image sources | Demoted to `<div class="ph-box">` placeholder with a "图片源不可信，未加载" warning | `src/bn/md-import.js` lines 70-74 |

The export side (`window.__alongsidePM.docToMarkdown`, `src/bn/island.jsx` lines 279-305) is intentionally a *narrower* vocabulary than the import side: consecutive standard blocks are flushed through `editor.blocksToMarkdownLossy`, a `diagram` block emits a ` ```mermaid ` fence around the plain-text content (line 296), and a `mindmap` block runs the lines through `mindmapLinesToMermaid` (lines 298-299, lines 810-825) so it also emits ` ```mermaid mindmap `. The asymmetry is by design: the export is the smallest subset the model reliably parses, and the import is the richest subset the legacy art DOM could express.

## Legacy archive upgrade: `upgradeLegacyMarkdown`

The same `mdToNoteHTMLSafe` is also the gateway for upgrading legacy archives found in `localStorage["alongside.note"]` (`alongside-notes.html` lines 1242-1250). The upgrade is conservative: it only fires when the seed string contains Markdown-shaped lines, and only replaces the seed when the parsed output contains a `class=` attribute — so a real HTML archive is never double-parsed into nonsense:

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

The `loadNote` caller (`alongside-notes.html` lines 1251-1276) catches the upgrade exception, shows a `已自动格式化旧版 Markdown 标记` toast on success, and never lets an upgrade failure corrupt the load.

## Pretty HTML export: `buildPrettyExportHTML` and `exportPrettyHTML`

The HTML and PNG export paths share a single document builder, `buildPrettyExportHTML` (`alongside-notes.html` lines 3273-3323). The function reads the current theme variables off the live document and inlines them into a CSS string so the exported file renders correctly in any browser without depending on the host's stylesheets:

```js
function buildPrettyExportHTML(){
    const bodyStyle = getComputedStyle(document.body);
    const v = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
                      bodyStyle.getPropertyValue(name).trim();
    const vars = ["--bg","--paper","--ink","--ink-2","--ink-3","--line","--accent","--accent-soft","--accent-line","--font","--font-serif"]
      .map(n => n + ":" + (bodyStyle.getPropertyValue(n).trim() || v(n))).join(";");
    const theme = document.body.dataset.theme || "auto";
    /* … CSS string with .note-title / .h / .h2-4 / blockquote / .art / .todo-row / callout / mark.hl-* rules … */
    const rawContent = __alongsidePM.docToHTML(window.pmView.state.doc);
    const hasTitle = __alongsidePM.getTitleText(window.pmView);
    const content = hasTitle ? rawContent.replace(/<h1([^>]*)>/, '<p class="note-title"$1>').replace(/<\/h1>/, "</p>") : rawContent;
    const head = hasTitle ? "" : '<p class="note-title">' + escT(title) + "</p>";
    const html = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">…</head><body data-theme=\"" + theme + "\">" +
      "<main>" + head + content + "<footer>并肩 · 悬浮陪伴气泡</footer></main></body></html>";
    return { html, title };
}
```

Three details matter:

1. **The CSS variables come from the live document at export time** — so a user who switched to "night" theme gets a dark-exported HTML file, and a user on "paper" gets the light version. The same variable list (`--bg, --paper, --ink, --ink-2, --ink-3, --line, --accent, --accent-soft, --accent-line, --font, --font-serif`) is what the host's CSS uses on the page itself (`alongside-notes.html` lines 19-32), so the exported file is visually identical to what the user saw.
2. **`__alongsidePM.docToHTML` (`src/bn/island.jsx` lines 306-312)** is the BN official HTML export (lossy; recovery prefers `content_md`). It uses `blocksToHTMLLossy` or `blocksToHTML`, falling back to a `<p class="bn-…">` projection per block if those APIs are missing.
3. **The `<h1>` first block is rewritten to `<p class="note-title">`** because the BN export produces a heading for the title, but the exported stylesheet expects the title to carry `class="note-title"` (so it can use the larger font, the bottom border, and the serif font-family from `--font-serif`). If the document has no title text, the export prepends a `<p class="note-title">` carrying the `NOTE_NAME` or "并肩笔记" fallback.

`exportPrettyHTML` (`alongside-notes.html` lines 3325-3335) is the trivial wrapper that creates a `Blob` of type `text/html;charset=utf-8` and triggers a download with a sanitized filename (`title.replace(/[\\/:*?"<>|]/g, "_")` — backslash, slash, colon, asterisk, question, double-quote, less-than, greater-than, pipe are all replaced with underscore to stay portable across Windows/macOS/Linux filesystems). The `URL.revokeObjectURL` is delayed by `setTimeout(…, 4000)` so the browser has time to start the download before the object URL is invalidated.

## PNG export: `exportNotePNG` through offscreen iframe and SVG `foreignObject`

`exportNotePNG` (`alongside-notes.html` lines 3338-3388) reuses the same `buildPrettyExportHTML` document, then renders it through an offscreen iframe and rasterizes via SVG `foreignObject`. The pipeline is:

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

The export dropdown is the only entry point for HTML/PNG, and `loadMDFile` (for Markdown import) is paired with `downloadMD` (for Markdown export) as separate top-bar buttons. The dropdown (`alongside-notes.html` lines 3389-3400) toggles `#exportDrop` and dispatches per `data-exp` attribute:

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

The `document.addEventListener("click")` handler closes the dropdown on outside-click, and `e.stopPropagation()` on the button click prevents the dropdown's own clicks from immediately re-closing it. The `#saveMdBtn` click handler is `$("#saveMdBtn").addEventListener("click", downloadMD)` at `alongside-notes.html` line 3269 — a single binding that pairs Markdown save with the top-bar button.

## Failure modes and invariants worth knowing

- **The Safe parser is mandatory for file content.** `mdToNoteHTML` treats `\n` as a real newline (line 39), which is what AI output wants but the wrong thing for a user-authored file. `mdToNoteHTMLSafe` (`src/bn/md-import.js` lines 271-275) is the only correct entry point for `loadMDFile`, `loadNote`, `toolLoadNote`, and `restoreWorkspaceForSession` — `test/md-import.test.js` lines 105-109 covers the regression. Calling `mdToNoteHTML` directly on file content silently converts literal `\n` to line breaks.
- **`mdToNoteHTMLSafe` must keep the placeholder inert.** The PH string `\u0001ALN_NL\u0001` uses control characters that do not appear in any user-authored Markdown. If the placeholder is ever changed, the `String(md).replace(/\\n/g, PH)` step on line 273 and the `.split(PH).join("\\n")` restoration on line 274 must change in lockstep, or the round-trip will start eating user content.
- **`md-import.js` must be the only implementation.** The IIFE on `window` exposes five symbols (`src/entry-md.js` lines 4-6). Any change must keep `escT`, `artWrap`, `inlineMD`, `mdToNoteHTML`, and `mdToNoteHTMLSafe` exported (`src/bn/md-import.js` line 277) and must keep the string-in / string-out signature. The editor island re-imports the same source through its own bundling path (`src/bn/island.jsx` lines 906-937, 967-1067 reference the same functions). Do not fork the implementation into a separate editor-side bundle.
- **PNG export has a hard height cap of 15000 px.** `exportNotePNG` (`alongside-notes.html` line 3360) refuses documents taller than that and surfaces the limit in the toast. The user must fall back to `exportPrettyHTML` for very long notes. There is no auto-split or pagination.
- **External images must be reachable to PNG-rasterize.** If `fetch(img.src)` fails (CORS, offline, expired URL), the export silently leaves the original (now broken) `src` and the rasterized output will show a missing-image box. The fallback is `exportPrettyHTML`, which preserves the original URL and only fails when the browser itself cannot load it.
- **PNG scale drops to 1× for large documents.** When `w * h > 12e6`, the canvas falls back to 1× scale to avoid OOM (`alongside-notes.html` line 3361). The result is still lossless to the rendered DOM, just lower-DPI per pixel.
- **`buildPrettyExportHTML` is the only document builder.** The HTML and PNG paths share the same source so the two outputs are visually identical up to the rasterization step. A change to the export CSS or the document structure must be applied in one place.
- **`docToMarkdown` is not symmetric with `mdToNoteHTML`.** The export is intentionally narrower than the import vocabulary. As long as the export vocabulary stays inside the import vocabulary, the round-trip is stable; the model prompt keeps the two aligned (see `/openwiki/concepts/markdown-roundtrip.md` for the asymmetric-vocabulary design).
- **The `confirm()` guard on `loadMDFile` is the only user-confirmation step.** A user who clicks through and then realizes the import was wrong has only the timestamped `alongside.note.backup.<ts>` keys to recover from. The prefix is sorted newest-first by the millisecond timestamp in the key, so the most recent backup is always the easiest to find.
- **`exportPrettyHTML` filename sanitization** replaces Windows-illegal characters (`\\/:*?"<>|`) but does not strip Unicode characters. A user with a title like "雨夜 · 读书笔记" gets a filename with the interpunct preserved — modern filesystems on all three major OSes handle that fine, and the sanitization only targets the seven ASCII characters that would otherwise break Windows path rules.

## Cross-references

- The parser's role in the two-process topology and the synchronous `alongside-md.js` script tag: `/openwiki/architecture/overview.md` lines 151-160, `/openwiki/operations/build-and-run.md` lines 83-98.
- The full Markdown round-trip semantics (vocabulary, dispatch, safety invariants, test coverage): `/openwiki/concepts/markdown-roundtrip.md`.
- Editor island surface (`__alongsidePM.docToMarkdown`, `__alongsidePM.docToHTML`) and the live BlockNote document model: `/openwiki/architecture/editor-island.md`.
- Audit findings on this surface: `docs/audit-report.md` lines 288-341 (P0/P1 in `[!ALONGSIDE]` boundary and title-level mapping); `docs/code-review-2026-09.md` line 42 (the picture-branch `i++` regression that swallowed the next block header).
