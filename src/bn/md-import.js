/* Markdown → 工作区 HTML 导入解析器（单一来源）。
   由两条产物路径共享，禁止在任何一侧再写副本：
   1. esbuild 打进 alongside-md.js（src/entry-md.js）：页面经典 <script> 同步加载，
      因为页面启动期（编辑器岛加载前）就要用它升级旧版 Markdown 存档；
   2. node:test 直接 require 本模块做单测（test/md-import.test.js）。
   编辑器岛不需要它：岛的 markdown→blocks 链路（mdToBlocks）自包含。
   安全约定：所有插值必经 escT/inlineMD 转义；链接与图片源走协议白名单；
   组件标签（> [!ALONGSIDE] 等）的 label 全转义防导入注入。 */

/* HTML 转义：本模块内部与页面导出路径共用（同名全局由 alongside-md.js 提供） */
function escT(s){
  return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}
function artWrap(cls, tag, inner){
  return '<div class="art ' + cls + '" contenteditable="false"><div class="art-tag">' + tag + ' · 并肩' +
    '<button class="art-del" title="删除这个块" contenteditable="false"><i class="ph ph-x"></i></button>' +
    '</div>' + inner + "</div>";
}
/* 行内 Markdown：**粗体** *斜体* `代码` [文字](链接)。
   全部输出转义后的安全 HTML，写进 contenteditable 可直接显示和编辑。 */
function inlineMD(s){
  let t = escT(s);
  t = t.replace(/`([^`]+)`/g, "<code>$1</code>");
  t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  t = t.replace(/(^|[^*])\*([^*\s][^*]*)\*(?![*])/g, "$1<em>$2</em>");
  /* 删除线：BN 导出 ~~文字~~；不识别会当字面量落进正文（样式无声丢失） */
  t = t.replace(/~~([^~]+)~~/g, "<s>$1</s>");
  /* 高亮 ==句子=={color}：输出 BN 原生背景样式 span（import 侧识别 data-style-type，
     渲染走 ui-overrides 深色板）。旧版输出 <mark class="hl-*"> 会被 BN 导入丢弃
     ——高亮落库后变纯文本，是"荧光笔消失/变淡"的根因之一 */
  t = t.replace(/==([^=]+)==\{(yellow|green|blue|pink|red|orange|purple)\}/g, '<span data-style-type="backgroundColor" data-value="$2">$1</span>');   // 带色后缀
  t = t.replace(/==([^=]+)==/g, '<span data-style-type="backgroundColor" data-value="yellow">$1</span>');
  t = t.replace(/&lt;u&gt;([\s\S]*?)&lt;\/u&gt;/g, "<u>$1</u>");
  // 链接协议白名单：仅 http(s)/mailto/相对路径 保留 <a>，其余只留文字（防 javascript: 等注入）
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+|\/[^)\s]*|#alongside\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1（$2）");
  return t;
}
/* 行尾反斜杠 = 硬换行（CommonMark；agent 生成常带，BN 导出硬换行也是此形态）。
   导入端把 行尾\ 与下一行合并为 <br> 连接（剥一个 \ 作换行标记，其余保留字面量），
   否则 \ 以文字形态落进正文，且导出再补一条 → 每刷新一次多一条（用户实测）。
   \u0002 占位在 inlineMD 之后还原成 <br>（直接写 <br> 会被 escT 转义；不能用 \u0001——mdToNoteHTMLSafe 的字面量 \n 保护占位符 \u0001ALN_NL\u0001 会撞车）。 */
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
const hbHtml = l => inlineMD(l).replace(/\u0002/g, "<br>");
function mdToNoteHTML(md){
  const out = [];
  // 容忍模型把 JSON 的 note 值里的 \n 当真实换行转义后出现的残留转义。
  // P2-7：loadMDFile/toolLoadNote 路径会先给真实反斜杠n打占位符（mdToNoteHTMLSafe），
  // 避免用户本想写字面量 \n 时被强转为真实换行；只有 AI 修改路径才容错转换。
  md = md.replace(/\\n/g, "\n");
  const lines = md.split(/\n/);
  let i = 0;
  while(i < lines.length){
    const L = lines[i];
    // Parse fences before any heading/list/inline rule: code is literal text.
    if(/^<!-- alongside-diagram-layout: (tree|radial) -->$/.test(L.trim()) && /^```mermaid\s*$/.test((lines[i + 1] || "").trim())){ i++; continue; }
    const fence = L.match(/^ {0,3}(`{3,}|~{3,})([^`]*)$/);
    if(fence){
      const marker = fence[1][0], length = fence[1].length, info = fence[2].trim();
      const layout = /^<!-- alongside-diagram-layout: (tree|radial) -->$/.exec((lines[i - 1] || "").trim())?.[1];
      const code = [];
      i++;
      const close = new RegExp("^ {0,3}" + marker + "{" + length + ",}\\s*$");
      while(i < lines.length && !close.test(lines[i])) code.push(lines[i++]);
      if(i < lines.length) i++;
      if(info === "mermaid") out.push('<pre class="alongside-mermaid"' + (layout ? ' data-layout="' + layout + '"' : '') + '>' + escT(code.join("\n")) + '</pre>');
      else{
        const language = (info.match(/^[\w+-]+/) || [""])[0];
        out.push('<pre><code' + (language ? ' class="language-' + escT(language) + '"' : '') + '>' + escT(code.join("\n")) + '</code></pre>');
      }
      continue;
    }
    // 版本注释头：解析时丢弃，绝不能当成正文段落（曾泄漏为一条记录）
    if(/<!--\s*alongside-notes/.test(L)){ i++; continue; }
    if(L.startsWith("> [!ALONGSIDE]")){
      const label = escT(L.replace("> [!ALONGSIDE]", "").trim()) || "组件";   // P1-3：label 全转义，防导入 MD 注入
      i++;
      const body = [];
      let tableLines = [];
      while(i < lines.length && !lines[i].startsWith("> [!ALONGSIDE]")){
        if(/^<!--\s*\/ALONGSIDE\s*-->$/.test(lines[i].trim())){ i++; break; }
        // 新格式有显式结束标记；旧格式由首个空行终止，防止把组件后的普通正文吞入组件。
        if(!lines[i].trim()){ i++; break; }
        const stripQ = lines[i].replace(/^\s*>\s?/, "");   // 引用前缀剥离：模型在 md 里用 > 包裹块内容
        if(/^\s*\|/.test(stripQ)) tableLines.push(stripQ);
        else if(stripQ.trim()) body.push(stripQ);
        i++;
      }
      // P0-2：图片 art 块往返——导入端识别 ![](src) 行
      const imgLine = body.find(b => /^!\[[^\]]*\]\(([^)\s]+)\)$/.test(b));
      if(imgLine){
        const src = imgLine.match(/^!\[[^\]]*\]\(([^)\s]+)\)$/)[1];
        // alt 注释只在本块 body 内找（docToMarkdown 把 alt 紧跟图片行导出），避免多图串扰
        const altM = body.find(l => /^<!-- alongside-img-alt: /.test(l));
        const alt = altM ? altM.replace(/^<!-- alongside-img-alt: /, "").replace(/ -->$/, "") : label;
        if(/^(https?:\/\/|\/+|data:image\/(png|jpe?g|gif|webp);base64,)/i.test(src)){
          const imgHtml = '<img src="' + escT(src) + '" alt="' + escT(alt) + '">' + (alt ? '<div class="art-caption">' + escT(alt) + '</div>' : "");
          out.push(artWrap("img", label, imgHtml));
        } else {
          // 协议白名单外（含 javascript: 等）：降级为占位框，绝不渲染
          out.push(artWrap("img", label + "（图片源不可信，未加载）",
            '<div class="ph-box"><div><i class="ph ph-warning"></i><br>原 src 未加载（仅允许 http/本地 /images 路径）</div></div>'));
        }
        // 图片块之后的正文不吞：渲染为普通段落（P0-1 同源问题在 img 分支的防御）
        body.filter(b => b !== imgLine && !/^<!--/.test(b)).forEach(b => out.push("<p>" + inlineMD(b) + "</p>"));
        // 注意：此处不再 i++ —— 内层 while 已把 i 停在下一个 `> [!ALONGSIDE]` 头部行，
        // 多余的自增会吞掉下一块的标签头导致其内容被错误分支解析
        continue;
      }
      if(tableLines.length >= 2){
        const rows = tableLines.filter(r => !/^\s*\|?[-\s|]+\|?\s*$/.test(r));
        const tr = (r, rowIndex) => {
          let cells = r.trim().replace(/\\\|/g, "\u0000").replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.replace(/\u0000/g, "|").trim());
          if(rowIndex === 0) cells = cells.map((c, i) => c || "列" + (i + 1));   /* 空表头自动起名 */
          const tag = rowIndex === 0 ? "th" : "td";
          /* 空数据行保留：用户点名要 N×M 表格时模型给空占位，用户自己填 */
          return "<tr>" + cells.map(c=>"<"+tag+">"+escT(c)+"</"+tag+">").join("") + "</tr>";
        };
        const trs = rows.map(tr);
        if(!rows.length){
          /* 全部行都被空行过滤命中（如全空白占位表）：按 2 列空表降级，不再 rows[0].match 崩溃 */
          trs.push("<tr><td>—</td><td>—</td></tr>");
        } else if(rows.length < 2){
          const nCols = Math.max(1, (rows[0].match(/\|/g) || []).length - 1);
          trs.push("<tr>" + "<td>—</td>".repeat(nCols) + "</tr>");   /* 完全没有数据行时补占位 */
        }
        out.push(artWrap("tbl", label, '<table contenteditable="true">' + trs.filter(Boolean).join("") + "</table>"));
      } else if(body.length && body.every(b => /^\s*-\s*\[[ xX]\]\s+/.test(b))){
        const html = body.map(b => {
          const m = b.match(/^\s*-\s*\[([ xX])\]\s+(.*)$/);
          const done = m[1].toLowerCase() === "x";
          return '<div class="todo-row' + (done ? " done" : "") + '"><span class="todo-box"></span><span class="todo-txt">' + escT(m[2]) + "</span></div>";
        }).join("");
        out.push(artWrap("todo", label, html));
      } else if(body.length && body.every(b => /^\s*-\s/.test(b))){
        let html = "<ul>", depth = 0;
        body.forEach(b => {
          const m = b.match(/^(\s*)-\s(.*)$/);
          const d = Math.floor(m[1].length / 2);
          while(depth < d){ html += "<ul>"; depth++; }
          while(depth > d){ html += "</ul>"; depth--; }
          html += "<li>" + escT(m[2]) + "</li>";
        });
        while(depth-- > 0) html += "</ul>";
        html += "</ul>";
        out.push(artWrap("mm", label, html));
      } else {
        out.push(artWrap("story", label, '<div contenteditable="true">' + body.map(b=>"<p>"+escT(b)+"</p>").join("") + "</div>"));
      }
      continue;
    }
    // ---- 完整 Markdown 块级支持 ----
    // 裸 Markdown 表格（| 开头的行）：收敛为表格块。
    // 容错：模型常在表格行之间夹空行——只要后面还有 | 行就继续收集，不被空行拆散
    if(/^\s*\|/.test(L)){
      const tblLines = [];
      while(i < lines.length){
        if(/^\s*\|/.test(lines[i])){ tblLines.push(lines[i]); i++; continue; }
        if(!lines[i].trim() && /^\s*\|/.test(lines[i+1] || "")){ i++; continue; }   // 行间空行：后面还是 | 行则跳过
        break;
      }
      if(tblLines.length >= 2){
        /* 分隔行只认紧跟表头的第 2 行：全空单元格的数据行（| | |）与分隔行同形，
           不能把后面的行也当分隔行过滤掉（空表曾被整表滤空导致崩溃） */
        const rows = tblLines.filter((r, idx) => !(idx === 1 && /^\s*\|?[\s:|-]+\|?\s*$/.test(r) && /[-:]/.test(r)));
        // 单元格转义还原：\| 是字面竖线；首尾定界竖线可省略（CommonMark 兼容）
        const parseRow = r => r.trim()
          .replace(/\\\|/g, "\u0000")
          .replace(/^\|/, "").replace(/\|$/, "")
          .split("|").map(c => c.replace(/\u0000/g, "|").trim());
        const headsRow = rows[0];
        if(!headsRow){ out.push(artWrap("tbl", "表格 · 并肩插入", '<table contenteditable="true"><tr><td>—</td></tr></table>')); continue; }   // 全空占位表降级（ label 是组件分支作用域的变量，裸表格分支不存在——原写法一碰即 ReferenceError）
        const heads = parseRow(headsRow).map((h, i) => h.trim() || "列" + (i + 1));   /* 空表头自动起名：人类友好 */
        let inner = "<tr><th>" + heads.map(inlineMD).join("</th><th>") + "</th></tr>";
        rows.slice(1).forEach(r => {
          let cells = parseRow(r);
          while(cells.length < heads.length) cells.push("");   /* 列对齐：不足补空 */
          cells = cells.slice(0, heads.length);                 /* 多余截断 */
          /* 空数据行保留：用户点名要 N×M 表格时模型给的就是空占位，用户要自己填（表格可编辑） */
          inner += "<tr><td>" + cells.map(c => inlineMD(c)).join("</td><td>") + "</td></tr>";
        });
        if(rows.length < 2) inner += "<tr>" + heads.map(() => "<td>—</td>").join("") + "</tr>";   /* 完全没有数据行时补占位，渲染不空洞 */
        out.push(artWrap("tbl", "表格 · 并肩插入", '<table contenteditable="true">' + inner + "</table>"));
      } else {
        // 孤立的 | 行（凑不成表格）：保留为正文段落，不再静默丢弃
        tblLines.forEach(l => out.push("<p>" + inlineMD(l) + "</p>"));
      }
      continue;
    }
    const hm = L.match(/^(#{1,6})(?:\s+(.*))?$/);
    if(hm){
      // 传输层与编辑器的标题等级一一对应，避免每次恢复都把标题提升一级。
      // 孤立 #（无标题文字，模型清空笔记时常见）不产生任何块，避免 # 号泄漏为可见正文
      const text = (hm[2] || "").trim();
      if(!text){ i++; continue; }
      const cls = hm[1].length === 1 ? "h" : "h" + hm[1].length;
      out.push('<p class="' + cls + '">' + inlineMD(text) + "</p>");
      i++; continue;
    }
    if(/^(-{3,}|\*{3,})\s*$/.test(L)){ out.push("<hr>"); i++; continue; }
    if(/^\s*&gt;\s|^\s*>\s/.test(L)){
      // 引用块：连续 > 行合并
      // callout 提示块：> [!tip]/[!warn]/[!note] 标题 —— 收敛为带色调的 art 块
      if(/^\s*>\s*\[!(tip|warn|warning|note|info)\]/i.test(L)){
        const toneRaw = L.match(/\[!(\w+)\]/i)[1].toLowerCase();
        const tone = toneRaw === "warning" ? "warn" : toneRaw === "info" ? "note" : toneRaw;
        const cTitle = escT(L.replace(/^\s*>\s*\[!\w+\]\s*/i, "")) || ({ tip: "提示", warn: "注意", note: "备注" })[tone];
        const cLines = [];
        i++;
        while(i < lines.length && /^\s*>\s?/.test(lines[i])){ cLines.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
        if(!cLines.length){   // 容错：无 > 前缀的懒惰续行（空行或新块标记终止）
          while(i < lines.length && lines[i].trim() && !/^\s*[-*+#>|]/.test(lines[i])){ cLines.push(lines[i]); i++; }
        }
        out.push(artWrap("callout " + tone, cTitle, hbMerge(cLines.filter(l => l.trim())).map(l => '<div class="callout-line">' + hbHtml(l) + "</div>").join("")));
        continue;
      }
      const quoteLines = [];
      while(i < lines.length && /^\s*>\s?/.test(lines[i])){
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push("<blockquote>" + hbMerge(quoteLines).map(q => "<p>" + hbHtml(q) + "</p>").join("") + "</blockquote>");
      continue;
    }
    // 裸 Markdown 行动清单（- [ ] / - [x] / ☐ / ☑ 开头的连续行）：收敛为 art.todo（保留完成态）
    if(/^\s*(?:[-*+]\s+\[[ xX]\]\s+|☐|☑)\s*/.test(L)){
      const todoLines = [];
      while(i < lines.length && /^\s*(?:[-*+]\s+\[[ xX]\]\s+|☐|☑)\s*/.test(lines[i])){
        const done = /^\s*(?:[-*+]\s+\[[xX]\]|☑)/.test(lines[i]);
        todoLines.push((done ? "☑ " : "☐ ") + lines[i].replace(/^\s*(?:[-*+]\s+\[[ xX]\]\s+|☐|☑)\s*/, "").trim()); i++;
      }
      if(todoLines.length){
        out.push(artWrap("todo", "行动清单 · 并肩插入", todoLines.map(t => {
          const done = t.startsWith("☑");
          return '<div class="todo-row' + (done ? " done" : "") + '"><span class="todo-box"></span><span class="todo-txt">' + escT(t.replace(/^[☐☑]\s*/, "")) + "</span></div>";
        }).join("")));
        continue;
      }
    }
    if(/^\s*[-*+]\s+/.test(L) || /^\s*\d+\.\s+/.test(L)){
      // 列表（无序/有序，支持嵌套）
      let listHTML = "";
      const stack = [];   // "ul" | "ol"
      while(i < lines.length && (/^\s*[-*+]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))){
        const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        const indent = Math.floor(m[1].replace(/\t/g, "  ").length / 2);
        const type = /\d/.test(m[2]) ? "ol" : "ul";
        while(stack.length < indent + 1){ listHTML += "<" + type + ">"; stack.push(type); }
        while(stack.length > indent + 1){ listHTML += "</" + stack.pop() + ">"; }
        listHTML += "<li>" + inlineMD(m[3]) + "</li>";
        i++;
      }
      while(stack.length) listHTML += "</" + stack.pop() + ">";
      out.push(listHTML);
      continue;
    }
    if(/^\s*>/.test(L)){
      // 引用块：连续 > 行；首行 [!tip|warn|note] 视为提示块 tone
      const qLines = [];
      while(i < lines.length && /^\s*>/.test(lines[i])){
        qLines.push(lines[i].replace(/^\s*>\s?/, "")); i++;
      }
      const toneM = (qLines[0] || "").match(/^\[!(tip|warn|note)\]\s*(.*)$/);
      if(toneM){
        qLines.shift();
        if(toneM[2].trim()) qLines.unshift(toneM[2]);
        out.push('<blockquote class="' + toneM[1] + '">' + hbMerge(qLines.filter(Boolean)).map(l => "<p>" + hbHtml(l) + "</p>").join("") + "</blockquote>");
      } else {
        out.push("<blockquote>" + hbMerge(qLines.filter(Boolean)).map(l => "<p>" + hbHtml(l) + "</p>").join("") + "</blockquote>");
      }
      continue;
    }
    // 标准 Markdown 图片行（独立成行的 ![alt](src)）：协议白名单校验后输出 <img>（BN 导入为 image 块）
    const imgM = L.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if(imgM && /^(https?:\/\/|\/+|data:image\/(png|jpe?g|gif|webp);base64,)/i.test(imgM[2])){
      out.push('<img src="' + escT(imgM[2]) + '" alt="' + escT(imgM[1]) + '">');
      i++; continue;
    }
    // 思维导图头（【思维导图（缩进即层级）】）：后续缩进行 → 结构化 pre（BN 导入为 mindmap 块）
    if(/^【思维导图（缩进即层级）】\s*$/.test(L.trim())){
      const body = [];
      i++;
      while(i < lines.length && lines[i].trim()){ body.push(lines[i]); i++; }
      out.push('<pre class="alongside-mindmap">' + escT(body.join("\n")) + "</pre>");
      continue;
    }
    if(L.trim()){
      /* 行尾 \ 与后续普通文本行合并为硬换行段（lookahead：遇空行/块级起始即止） */
      let buf = L;
      while(/\\$/.test(buf) && i + 1 < lines.length && lines[i + 1].trim() && !/^\s*(#{1,6}\s|>|\||```|!\[|[-*+]\s|\d+\.\s|\[!)/.test(lines[i + 1])){
        i++; buf = hbJoin(buf, lines[i]);
      }
      out.push("<p>" + hbHtml(buf) + "</p>");
    }
    i++;
  }
  return out.join("\n");
}
/* P2-7：文件加载路径的字面量 \n 保留版。
   先把真实反斜杠+ n 换成占位符，避免 mdToNoteHTML 的容错转换把用户
   本来就想写的字面量 \n 强转为真实换行；渲染完再还原。 */
function mdToNoteHTMLSafe(md){
  const PH = "\u0001ALN_NL\u0001";
  const guarded = String(md).replace(/\\n/g, PH);
  return mdToNoteHTML(guarded).split(PH).join("\\n");
}

module.exports = { escT, artWrap, inlineMD, mdToNoteHTML, mdToNoteHTMLSafe };
