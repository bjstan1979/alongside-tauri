/* Markdown → 工作区 HTML 导入解析器（单一来源）。
   由三条路径共享，禁止在任何一侧再写副本：
   1. esbuild 打进 alongside-md.js（src/entry-md.js）：页面经典 <script> 同步加载；
   2. 编辑器岛（src/bn/island.jsx）：AI 写入与剪贴板 Markdown 粘贴共用同一 CJK+GFM 解析内核；
   3. node:test 直接 require 本模块做单测（test/unit/md-import.test.js）。
   安全约定：markdown-it 关闭 html:false 防 XSS；链接与图片源走协议白名单；
   组件标签（> [!ALONGSIDE] 等）的 label 全转义防导入注入。 */

const MarkdownIt = require("markdown-it");
const cjkFriendlyMod = require("markdown-it-cjk-friendly");
const cjkFriendly = cjkFriendlyMod.default || cjkFriendlyMod;

const SAFE_LINK_RE = /^(?:https?:|mailto:|\/(?!\/)|#)/i;
const SAFE_IMG_RE = /^(?:https?:\/\/|\/(?!\/)|data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,)/i;
const UNSAFE_URL_CHARS_RE = /[\u0000-\u0020\\]|%(?:0[0-9a-f]|1[0-9a-f]|5c)/i;

function isSafeLink(url){
  const s = String(url || "").trim();
  return !!s && SAFE_LINK_RE.test(s) && !UNSAFE_URL_CHARS_RE.test(s);
}
function isSafeImage(url){
  const s = String(url || "").trim();
  return !!s && SAFE_IMG_RE.test(s) && !UNSAFE_URL_CHARS_RE.test(s);
}

/* 共用 markdown-it + CJK 友好强调引擎：修复 CommonMark 在中文引号/括号/标点处
   （如 **处理不可证伪的“未来灾变”与“存在性议题”：**、**高反刍（Rumination）：**）
   无法识别加粗/斜体的顽疾，同时原生支持 GFM 删除线、转义、嵌套样式与行内代码保护。 */
const mdEngine = new MarkdownIt({ html: false, breaks: false, linkify: true, typographer: false });
mdEngine.use(cjkFriendly);
const defaultValidateLink = mdEngine.validateLink.bind(mdEngine);
mdEngine.validateLink = url => defaultValidateLink(url) && isSafeLink(url);
mdEngine.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const href = token.attrGet("href") || "";
  if(isSafeLink(href)){
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noopener");
  }
  return self.renderToken(tokens, idx, options);
};

/* HTML 转义：本模块内部与页面导出路径共用（同名全局由 alongside-md.js 提供） */
function escT(s){
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}
function artWrap(cls, tag, inner){
  return '<div class="art ' + cls + '" contenteditable="false"><div class="art-tag">' + tag + ' · 并肩' +
    '<button class="art-del" title="删除这个块" contenteditable="false"><i class="ph ph-x"></i></button>' +
    '</div>' + inner + "</div>";
}

function maskInlineCode(src, codeTokens){
  return src.replace(/(`+)([^\n]*?[^`])\1(?!`)/g, m => {
    const id = "\u0003CODE" + codeTokens.length + "\u0003";
    codeTokens.push(m);
    return id;
  });
}
function unmaskInlineCode(src, codeTokens){
  let out = src;
  for(let i = 0; i < codeTokens.length; i++){
    out = out.split("\u0003CODE" + i + "\u0003").join(codeTokens[i]);
  }
  return out;
}

/* 行内 Markdown：**粗体** *斜体* ~~删除线~~ ==高亮== <u>下划线</u> `代码` [文字](链接)。 */
function inlineMD(s, opts){
  const allowBr = !!(opts && opts.allowBr);
  const bnHighlightStyle = !!(opts && opts.bnHighlightStyle);
  const env = (opts && opts.env) || {};
  let raw = String(s == null ? "" : s);
  if(!raw) return "";

  const codeTokens = [];
  raw = maskInlineCode(raw, codeTokens);

  const htmlTokens = [];
  const stashHtml = html => {
    const id = "\u0004HTML" + htmlTokens.length + "\u0004";
    htmlTokens.push(html);
    return id;
  };

  const renderHl = (inner, color) => {
    const innerHtml = inlineMD(unmaskInlineCode(inner, codeTokens), opts);
    if(bnHighlightStyle) return stashHtml('<span style="background-color: ' + color + '">' + innerHtml + "</span>");
    return stashHtml('<span data-style-type="backgroundColor" data-value="' + color + '">' + innerHtml + "</span>");
  };
  raw = raw.replace(/==([^=\n]+?)==\{(yellow|green|blue|pink|red|orange|purple)\}/g, (_, t, c) => renderHl(t, c));
  raw = raw.replace(/==([^=\n]+?)==/g, (_, t) => renderHl(t, "yellow"));

  raw = raw.replace(/<u>([\s\S]*?)<\/u>/gi, (_, inner) => {
    return stashHtml("<u>" + inlineMD(unmaskInlineCode(inner, codeTokens), opts) + "</u>");
  });

  if(allowBr){
    raw = raw.replace(/<br\s*\/?>/gi, () => stashHtml("<br>"));
  }

  raw = raw.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g, (full, label, url) => {
    if(isSafeImage(url)) return stashHtml('<img src="' + escT(url) + '" alt="' + escT(label) + '">');
    return escT(label);
  });
  raw = raw.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g, (full, label, url) => {
    if(!isSafeLink(url)) return stashHtml(escT(label) + "（" + escT(url) + "）");
    return full;
  });

  raw = unmaskInlineCode(raw, codeTokens);
  let out = mdEngine.renderInline(raw, env);
  for(let i = 0; i < htmlTokens.length; i++){
    out = out.split("\u0004HTML" + i + "\u0004").join(htmlTokens[i]);
  }
  return out;
}

const HB = "\u0002";
const hbJoin = (a, b) => a.replace(/\\+$/, m => "\\".repeat(m.length - 1)) + HB + b;
const hbMerge = lines => {
  const out = [];
  for(const l of lines){
    if(out.length && /\\$/.test(out[out.length - 1])) out[out.length - 1] = hbJoin(out[out.length - 1], l);
    else out.push(l);
  }
  return out;
};
const hbHtml = (l, opts) => inlineMD(l, opts).replace(/\u0002/g, "<br>");

function stripFrontmatter(lines){
  if(lines.length < 3 || lines[0].trim() !== "---") return lines;
  let close = -1;
  let hasKey = false;
  const limit = Math.min(lines.length, 60);
  for(let k = 1; k < limit; k++){
    const t = lines[k].trim();
    if(t === "---" || t === "..."){ close = k; break; }
    if(/^[A-Za-z0-9_\-\u4e00-\u9fff]+\s*:/.test(t)) hasKey = true;
  }
  if(close > 1 && hasKey) return lines.slice(close + 1);
  return lines;
}

function extractLinkRefs(lines){
  const refs = {};
  const kept = [];
  let inFence = false, fenceChar = "", fenceLen = 0;
  for(const line of lines){
    const fm = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(fm){
      if(!inFence){
        if(!(fm[1][0] === "`" && fm[2].includes("`"))){
          inFence = true; fenceChar = fm[1][0]; fenceLen = fm[1].length;
          kept.push(line);
          continue;
        }
      }else{
        if(fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^\s*$/.test(fm[2])) inFence = false;
        kept.push(line);
        continue;
      }
    }
    if(!inFence){
      const rm = line.match(/^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/);
      if(rm && isSafeLink(rm[2])){
        refs[rm[1].trim().toUpperCase()] = { href: rm[2], title: rm[3] || rm[4] || rm[5] || "" };
        continue;
      }
    }
    kept.push(line);
  }
  return { lines: kept, env: Object.keys(refs).length ? { references: refs } : {} };
}

function parseTableSep(line){
  const trimmed = line.trim();
  if(!trimmed || !trimmed.includes("-") || !/^\|?[\s:|-]+\|?$/.test(trimmed)) return null;
  const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim());
  if(!cells.length || !cells.every(c => /^:?-{1,}:?$/.test(c))) return null;
  return cells.map(c => {
    const l = c.startsWith(":"), r = c.endsWith(":");
    if(l && r) return "center";
    if(r) return "right";
    if(l) return "left";
    return null;
  });
}

function parseTableCells(r){
  return r.trim()
    .replace(/\\\|/g, "\u0005")
    .replace(/^\|/, "").replace(/\|$/, "")
    .split("|")
    .map(c => c.replace(/\u0005/g, "|").trim());
}

function isTableRowCandidate(line){
  return !!(line && line.trim() && (/^\s*\|/.test(line) || line.includes("|")));
}

function mdToNoteHTML(md){
  const out = [];
  md = String(md == null ? "" : md).replace(/\r\n?/g, "\n").replace(/\\n/g, "\n");
  const rawLines = stripFrontmatter(md.split(/\n/));
  const { lines, env } = extractLinkRefs(rawLines);
  const inlineOpts = { env };
  const cellOpts = { env, allowBr: true };
  let i = 0;
  while(i < lines.length){
    const L = lines[i];
    if(/^<!-- alongside-diagram-layout: (tree|radial) -->$/.test(L.trim()) && /^(?:`{3,}|~{3,})\s*mermaid(?:\s.*)?$/i.test((lines[i + 1] || "").trim())){ i++; continue; }
    const fence = L.match(/^ {0,3}(`{3,}|~{3,})([^`]*)$/);
    if(fence){
      const marker = fence[1][0], length = fence[1].length, info = fence[2].trim();
      const layout = /^<!-- alongside-diagram-layout: (tree|radial) -->$/.exec((lines[i - 1] || "").trim())?.[1];
      const code = [];
      i++;
      const close = new RegExp("^ {0,3}" + marker + "{" + length + ",}\\s*$");
      while(i < lines.length && !close.test(lines[i])) code.push(lines[i++]);
      if(i < lines.length) i++;
      if(/^mermaid(?:\s|$)/i.test(info)) out.push('<pre class="alongside-mermaid"' + (layout ? ' data-layout="' + layout + '"' : "") + ">" + escT(code.join("\n")) + "</pre>");
      else{
        const language = (info.match(/^[\w+#.-]+/) || [""])[0];
        out.push("<pre><code" + (language ? ' class="language-' + escT(language) + '"' : "") + ">" + escT(code.join("\n")) + "</code></pre>");
      }
      continue;
    }
    if(/<!--\s*alongside-notes/.test(L)){ i++; continue; }
    if(L.startsWith("> [!ALONGSIDE]")){
      const label = escT(L.replace("> [!ALONGSIDE]", "").trim()) || "组件";
      i++;
      const body = [];
      const tableLines = [];
      while(i < lines.length && !lines[i].startsWith("> [!ALONGSIDE]")){
        if(/^<!--\s*\/ALONGSIDE\s*-->$/.test(lines[i].trim())){ i++; break; }
        if(!lines[i].trim()){ i++; break; }
        const stripQ = lines[i].replace(/^\s*>\s?/, "");
        if(/^\s*\|/.test(stripQ)) tableLines.push(stripQ);
        else if(stripQ.trim()) body.push(stripQ);
        i++;
      }
      const imgLine = body.find(b => /^!\[[^\]]*\]\(([^)\s]+)\)$/.test(b));
      if(imgLine){
        const src = imgLine.match(/^!\[[^\]]*\]\(([^)\s]+)\)$/)[1];
        const altM = body.find(l => /^<!-- alongside-img-alt: /.test(l));
        const alt = altM ? altM.replace(/^<!-- alongside-img-alt: /, "").replace(/ -->$/, "") : label;
        if(isSafeImage(src)){
          const imgHtml = '<img src="' + escT(src) + '" alt="' + escT(alt) + '">' + (alt ? '<div class="art-caption">' + escT(alt) + "</div>" : "");
          out.push(artWrap("img", label, imgHtml));
        } else {
          out.push(artWrap("img", label + "（图片源不可信，未加载）",
            '<div class="ph-box"><div><i class="ph ph-warning"></i><br>原 src 未加载（仅允许 http/本地 /images 路径）</div></div>'));
        }
        body.filter(b => b !== imgLine && !/^<!--/.test(b)).forEach(b => out.push("<p>" + inlineMD(b, inlineOpts) + "</p>"));
        continue;
      }
      if(tableLines.length >= 2){
        const rows = tableLines.filter((r, idx) => !(idx === 1 && parseTableSep(r)));
        const tr = (r, rowIndex) => {
          let cells = parseTableCells(r);
          if(rowIndex === 0) cells = cells.map((c, idx) => c || "列" + (idx + 1));
          const tag = rowIndex === 0 ? "th" : "td";
          return "<tr>" + cells.map(c => "<" + tag + ">" + inlineMD(c, cellOpts) + "</" + tag + ">").join("") + "</tr>";
        };
        const trs = rows.map(tr);
        if(!rows.length) trs.push("<tr><td>—</td><td>—</td></tr>");
        else if(rows.length < 2){
          const nCols = Math.max(1, parseTableCells(rows[0]).length);
          trs.push("<tr>" + "<td>—</td>".repeat(nCols) + "</tr>");
        }
        out.push(artWrap("tbl", label, '<table contenteditable="true">' + trs.filter(Boolean).join("") + "</table>"));
      } else if(body.length && body.every(b => /^\s*-\s*\[[ xX]\]\s+/.test(b))){
        const html = body.map(b => {
          const m = b.match(/^\s*-\s*\[([ xX])\]\s+(.*)$/);
          const done = m[1].toLowerCase() === "x";
          return '<div class="todo-row' + (done ? " done" : "") + '"><span class="todo-box"></span><span class="todo-txt">' + inlineMD(m[2], inlineOpts) + "</span></div>";
        }).join("");
        out.push(artWrap("todo", label, html));
      } else if(body.length && body.every(b => /^\s*-\s/.test(b))){
        let html = "<ul>", depth = 0;
        body.forEach(b => {
          const m = b.match(/^(\s*)-\s(.*)$/);
          const d = Math.floor(m[1].length / 2);
          while(depth < d){ html += "<ul>"; depth++; }
          while(depth > d){ html += "</ul>"; depth--; }
          html += "<li>" + inlineMD(m[2], inlineOpts) + "</li>";
        });
        while(depth-- > 0) html += "</ul>";
        html += "</ul>";
        out.push(artWrap("mm", label, html));
      } else {
        out.push(artWrap("story", label, '<div contenteditable="true">' + body.map(b => "<p>" + inlineMD(b, inlineOpts) + "</p>").join("") + "</div>"));
      }
      continue;
    }
    const startsWithPipe = /^\s*\|/.test(L);
    const unprefixedGfmTable = !startsWithPipe && L.includes("|") && i + 1 < lines.length && !!parseTableSep(lines[i + 1]);
    if(startsWithPipe || unprefixedGfmTable){
      const tblLines = [];
      while(i < lines.length){
        if(startsWithPipe ? /^\s*\|/.test(lines[i]) : isTableRowCandidate(lines[i])){ tblLines.push(lines[i]); i++; continue; }
        if(startsWithPipe && !lines[i].trim() && /^\s*\|/.test(lines[i + 1] || "")){ i++; continue; }
        break;
      }
      if(tblLines.length >= 2){
        const aligns = parseTableSep(tblLines[1]);
        const rows = tblLines.filter((r, idx) => !(idx === 1 && aligns));
        const headsRow = rows[0];
        if(!headsRow){ out.push(artWrap("tbl", "表格 · 并肩插入", '<table contenteditable="true"><tr><td>—</td></tr></table>')); continue; }
        const heads = parseTableCells(headsRow).map((h, idx) => h.trim() || "列" + (idx + 1));
        const alignAttr = idx => (aligns && aligns[idx] ? ' style="text-align:' + aligns[idx] + '"' : "");
        let inner = "<tr>" + heads.map((h, idx) => "<th" + alignAttr(idx) + ">" + inlineMD(h, cellOpts) + "</th>").join("") + "</tr>";
        rows.slice(1).forEach(r => {
          let cells = parseTableCells(r);
          while(cells.length < heads.length) cells.push("");
          cells = cells.slice(0, heads.length);
          inner += "<tr>" + cells.map((c, idx) => "<td" + alignAttr(idx) + ">" + inlineMD(c, cellOpts) + "</td>").join("") + "</tr>";
        });
        if(rows.length < 2) inner += "<tr>" + heads.map((_, idx) => "<td" + alignAttr(idx) + ">—</td>").join("") + "</tr>";
        out.push(artWrap("tbl", "表格 · 并肩插入", '<table contenteditable="true">' + inner + "</table>"));
      } else {
        tblLines.forEach(l => out.push("<p>" + inlineMD(l, inlineOpts) + "</p>"));
      }
      continue;
    }
    if(L.trim() && i + 1 < lines.length && /^ {0,3}(=+|-+)\s*$/.test(lines[i + 1]) && !/^\s*(?:[-*+]|\d+[.)]|>|#)/.test(L)){
      const cls = lines[i + 1].trim().startsWith("=") ? "h" : "h2";
      out.push('<p class="' + cls + '">' + inlineMD(L.trim(), inlineOpts) + "</p>");
      i += 2; continue;
    }
    const hm = L.match(/^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/);
    if(hm && /^ {0,3}#{1,6}(?:\s|$)/.test(L)){
      const text = (hm[2] || "").trim();
      if(!text){ i++; continue; }
      const cls = hm[1].length === 1 ? "h" : "h" + hm[1].length;
      out.push('<p class="' + cls + '">' + inlineMD(text, inlineOpts) + "</p>");
      i++; continue;
    }
    if(/^ {0,3}(?:(-\s*){3,}|(\*\s*){3,}|(_\s*){3,})$/.test(L)){ out.push("<hr>"); i++; continue; }
    if(/^\s*>/.test(L)){
      if(/^\s*>\s*\[!(tip|warn|warning|note|info|important|caution)\]/i.test(L)){
        const toneRaw = L.match(/\[!(\w+)\]/i)[1].toLowerCase();
        const tone = (toneRaw === "warning" || toneRaw === "caution") ? "warn"
          : (toneRaw === "info" || toneRaw === "important") ? "note" : toneRaw;
        const cTitle = escT(L.replace(/^\s*>\s*\[!\w+\]\s*/i, "")) || ({ tip: "提示", warn: "注意", note: "备注" })[tone];
        const cLines = [];
        i++;
        while(i < lines.length && /^\s*>\s?/.test(lines[i])){ cLines.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
        if(!cLines.length){
          while(i < lines.length && lines[i].trim() && !/^\s*[-*+#>|]/.test(lines[i])){ cLines.push(lines[i]); i++; }
        }
        out.push(artWrap("callout " + tone, cTitle, hbMerge(cLines.filter(l => l.trim())).map(l => '<div class="callout-line">' + hbHtml(l, inlineOpts) + "</div>").join("")));
        continue;
      }
      const quoteLines = [];
      while(i < lines.length && /^\s*>/.test(lines[i])){
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push("<blockquote>" + hbMerge(quoteLines.filter(l => l.trim() || quoteLines.length === 1)).map(q => "<p>" + hbHtml(q, inlineOpts) + "</p>").join("") + "</blockquote>");
      continue;
    }
    if(/^\s*(?:[-*+]\s+\[[ xX]\]\s+|☐|☑)\s*/.test(L)){
      const todoLines = [];
      while(i < lines.length && /^\s*(?:[-*+]\s+\[[ xX]\]\s+|☐|☑)\s*/.test(lines[i])){
        const done = /^\s*(?:[-*+]\s+\[[xX]\]|☑)/.test(lines[i]);
        todoLines.push((done ? "☑ " : "☐ ") + lines[i].replace(/^\s*(?:[-*+]\s+\[[ xX]\]\s+|☐|☑)\s*/, "").trim());
        i++;
      }
      if(todoLines.length){
        out.push(artWrap("todo", "行动清单 · 并肩插入", todoLines.map(t => {
          const done = t.startsWith("☑");
          return '<div class="todo-row' + (done ? " done" : "") + '"><span class="todo-box"></span><span class="todo-txt">' + inlineMD(t.replace(/^[☐☑]\s*/, ""), inlineOpts) + "</span></div>";
        }).join("")));
        continue;
      }
    }
    if(/^\s*[-*+]\s+/.test(L) || /^\s*\d+[.)]\s+/.test(L)){
      let listHTML = "";
      const stack = [];
      while(i < lines.length){
        const cur = lines[i];
        const m = cur.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if(!m) break;
        const indent = Math.floor(m[1].replace(/\t/g, "  ").length / 2);
        const type = /\d/.test(m[2]) ? "ol" : "ul";
        let itemText = m[3];
        i++;
        while(i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*(?:[-*+]\s+|\d+[.)]\s+|```|~~~|>|\|)/.test(lines[i])){
          itemText = /\\$/.test(itemText) ? hbJoin(itemText, lines[i].trim()) : (itemText + " " + lines[i].trim());
          i++;
        }
        while(stack.length > indent + 1){ listHTML += "</" + stack.pop() + ">"; }
        if(stack.length === indent + 1 && stack[stack.length - 1] !== type){
          listHTML += "</" + stack.pop() + ">";
        }
        while(stack.length < indent + 1){ listHTML += "<" + type + ">"; stack.push(type); }
        listHTML += "<li>" + hbHtml(itemText, inlineOpts) + "</li>";
      }
      while(stack.length) listHTML += "</" + stack.pop() + ">";
      out.push(listHTML);
      continue;
    }
    const imgM = L.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)$/);
    if(imgM && isSafeImage(imgM[2])){
      out.push('<img src="' + escT(imgM[2]) + '" alt="' + escT(imgM[1]) + '">');
      i++; continue;
    }
    if(/^【思维导图（缩进即层级）】\s*$/.test(L.trim())){
      const body = [];
      i++;
      while(i < lines.length && lines[i].trim()){ body.push(lines[i]); i++; }
      out.push('<pre class="alongside-mindmap">' + escT(body.join("\n")) + "</pre>");
      continue;
    }
    if(L.trim()){
      let buf = L;
      while(/\\$/.test(buf) && i + 1 < lines.length && lines[i + 1].trim() && !/^\s*(#{1,6}\s|>|\||```|~~~|!\[|[-*+]\s|\d+[.)]\s|\[!)/.test(lines[i + 1])){
        i++; buf = hbJoin(buf, lines[i]);
      }
      out.push("<p>" + hbHtml(buf, inlineOpts) + "</p>");
    }
    i++;
  }
  return out.join("\n");
}

function mdToNoteHTMLSafe(md){
  const PH = "\u0001ALN_NL\u0001";
  const guarded = String(md).replace(/\\n/g, PH);
  return mdToNoteHTML(guarded).split(PH).join("\\n");
}

const bnMdEngine = new MarkdownIt({ html: false, breaks: false, linkify: true, typographer: false });
bnMdEngine.use(cjkFriendly);
bnMdEngine.validateLink = url => defaultValidateLink(url) && (isSafeLink(url) || isSafeImage(url));
bnMdEngine.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const href = token.attrGet("href") || "";
  if(!isSafeLink(href)){
    const hi = token.attrIndex("href");
    if(hi >= 0) token.attrs.splice(hi, 1);
    return self.renderToken(tokens, idx, options);
  }
  return mdEngine.renderer.rules.link_open(tokens, idx, options, env, self);
};
bnMdEngine.core.ruler.after("inline", "bn_task_lists", state => {
  for(let idx = 2; idx < state.tokens.length; idx++){
    const tok = state.tokens[idx], first = tok.children && tok.children[0];
    if(tok.type !== "inline" || state.tokens[idx - 1].type !== "paragraph_open"
      || state.tokens[idx - 2].type !== "list_item_open" || !first || first.type !== "text") continue;
    const m = /^\[([ xX])\]\s+/.exec(first.content);
    if(!m) continue;
    first.content = first.content.slice(m[0].length);
    const cb = new state.Token("html_inline", "", 0);
    cb.content = '<input type="checkbox"' + (m[1] !== " " ? " checked" : "") + "> ";
    tok.children.unshift(cb);
  }
});

function markdownToBlockNoteHTML(md){
  const text = String(md == null ? "" : md).replace(/\r\n?/g, "\n");
  const stripped = stripFrontmatter(text.split("\n")).join("\n");
  const hlTokens = [];
  const stashHl = (inner, color, codeTokens) => {
    const id = "\u0005HL" + hlTokens.length + "\u0005";
    const restored = codeTokens ? unmaskInlineCode(inner, codeTokens) : inner;
    hlTokens.push('<span style="background-color: ' + (color || "yellow") + '">' + inlineMD(restored, { bnHighlightStyle: true }) + "</span>");
    return id;
  };
  const brTokens = [];
  const stashBr = () => {
    const id = "\u0005BR" + brTokens.length + "\u0005";
    brTokens.push("<br>");
    return id;
  };
  const lines = stripped.split("\n");
  let inFence = false, fenceChar = "", fenceLen = 0;
  const processed = lines.map(line => {
    const fm = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if(fm){
      if(!inFence){
        if(!(fm[1][0] === "`" && fm[2].includes("`"))){
          inFence = true; fenceChar = fm[1][0]; fenceLen = fm[1].length;
          return line;
        }
      }else{
        if(fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^\s*$/.test(fm[2])) inFence = false;
        return line;
      }
    }
    if(inFence) return line;
    const codeTokens = [];
    let s = maskInlineCode(line, codeTokens);
    s = s.replace(/==([^=<>{}\n]+)==\{(yellow|green|blue|pink|red|orange|purple)\}/g, (_, t, c) => stashHl(t, c, codeTokens));
    s = s.replace(/==([^=<>{}\n]+)==/g, (_, t) => stashHl(t, "yellow", codeTokens));
    if(s.includes("|")) s = s.replace(/<br\s*\/?>/gi, stashBr);
    return unmaskInlineCode(s, codeTokens);
  }).join("\n");

  let html = bnMdEngine.render(processed);
  for(let k = 0; k < hlTokens.length; k++) html = html.split("\u0005HL" + k + "\u0005").join(hlTokens[k]);
  for(let k = 0; k < brTokens.length; k++) html = html.split("\u0005BR" + k + "\u0005").join(brTokens[k]);
  return html;
}

module.exports = { escT, artWrap, inlineMD, mdToNoteHTML, mdToNoteHTMLSafe, markdownToBlockNoteHTML };
