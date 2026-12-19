/* Markdown 导入解析器单测（src/bn/md-import.js）。
   该模块历史上完全依赖 E2E 黑盒（曾出过 P1 表格吞正文缺陷），本文件补齐单测层：
   XSS 转义、协议白名单、表格/清单/引用/组件块解析、字面量 \n 保留。 */
const assert = require("node:assert/strict");
const test = require("node:test");
const { escT, artWrap, inlineMD, mdToNoteHTML, mdToNoteHTMLSafe } = require("../../src/bn/md-import.js");

/* ---------- 转义 ---------- */
test("escT 转义全部危险字符", () => {
  assert.equal(escT(`a&b<c>d"e'f`), "a&amp;b&lt;c&gt;d&quot;e&#39;f");
});
test("inlineMD 不放行裸 HTML", () => {
  const out = inlineMD('<script>alert(1)</script>');
  assert.ok(!out.includes("<script>"), out);
  assert.ok(out.includes("&lt;script&gt;"), out);
});
test("inlineMD 行内样式：粗体/斜体/代码/高亮", () => {
  assert.equal(inlineMD("**b** *i* `c`"), "<strong>b</strong> <em>i</em> <code>c</code>");
  /* 高亮输出 BN 原生背景样式 span（<mark> 会被 BN 导入丢弃——高亮落库消失的根因修复） */
  assert.ok(inlineMD("==重点==").includes('<span data-style-type="backgroundColor" data-value="yellow">重点</span>'));
  assert.ok(inlineMD("==重点=={blue}").includes('<span data-style-type="backgroundColor" data-value="blue">重点</span>'));
});
test("inlineMD 删除线：~~文字~~ 转 BN 可解析的 <s>（样式往返依赖，丢了就成字面量）", () => {
  assert.equal(inlineMD("普通~~删除内容~~恢复"), "普通<s>删除内容</s>恢复");
  assert.equal(inlineMD("波浪号 ~~~ 单个不成对"), "波浪号 ~~~ 单个不成对");
});
test("inlineMD 链接协议白名单：javascript: 降级为纯文字", () => {
  const ok = inlineMD("[点我](https://example.com)");
  assert.ok(ok.includes('<a href="https://example.com"'), ok);
  const bad = inlineMD("[点我](javascript:alert(1))");
  assert.ok(!bad.includes("<a "), bad);
  assert.ok(bad.includes("点我（javascript:"), bad);
});

/* ---------- 块级解析 ---------- */
test("普通代码围栏不解析内部 Markdown，保留语言、换行和转义", () => {
  const out = mdToNoteHTMLSafe('```python\n# 注释\n  print("<safe>")\n\\n\n```\n正文');
  assert.ok(out.includes('<pre><code class="language-python"># 注释\n  print(&quot;&lt;safe&gt;&quot;)\n\\n</code></pre>'), out);
  assert.ok(!out.includes('class="h"'), out);
  assert.ok(out.endsWith('<p>正文</p>'), out);
  assert.equal(mdToNoteHTMLSafe('````text\n```\n# literal\n````'), '<pre><code class="language-text">```\n# literal</code></pre>');
  assert.equal(mdToNoteHTMLSafe('~~~js\nconst a = 1;\n~~~'), '<pre><code class="language-js">const a = 1;</code></pre>');
  assert.equal(mdToNoteHTMLSafe('```\n<script>x</script>'), '<pre><code>&lt;script&gt;x&lt;/script&gt;</code></pre>');
});
test("导图布局元信息仅作用于紧邻的 Mermaid 块", () => {
  const out = mdToNoteHTMLSafe('<!-- alongside-diagram-layout: tree -->\n```mermaid\nmindmap\n root((主题))\n```\n\n```mermaid\nmindmap\n root((另一个))\n```');
  assert.equal(out.match(/data-layout="tree"/g).length, 1);
  assert.ok(!out.includes('<!--'), out);
  assert.ok(out.endsWith('<pre class="alongside-mermaid">mindmap\n root((另一个))</pre>'), out);
});
test("显式放射布局导入不被新的树形默认值覆盖", () => {
  const out = mdToNoteHTMLSafe('<!-- alongside-diagram-layout: radial -->\n```mermaid\nmindmap\n root((主题))\n```');
  assert.ok(out.includes('data-layout="radial"'), out);
  assert.ok(!out.includes('<!--'), out);
});
test("表格表头也保留安全链接和粗体", () => {
  const out = mdToNoteHTMLSafe('| [来源](https://example.com) | **标题** |\n| --- | --- |\n| a | b |');
  assert.ok(out.includes('<th><a href="https://example.com"'), out);
  assert.ok(out.includes('<th><strong>标题</strong></th>'), out);
});
test("标题层级映射与孤立 # 丢弃", () => {
  const out = mdToNoteHTML("# 大标题\n### 小节\n##### 更细\n#\n正文");
  assert.ok(out.includes('<p class="h">大标题</p>'), out);
  assert.ok(out.includes('<p class="h3">小节</p>'), out);
  assert.ok(out.includes('<p class="h5">更细</p>'), out);
  for(let level=1;level<=6;level++){
    assert.ok(mdToNoteHTML('#'.repeat(level)+' 标题').includes('class="'+(level===1?'h':'h'+level)+'"'));
  }
  assert.ok(!/(^|\n)<p>[^<]*#/.test(out), "孤立 # 不得泄漏为正文: " + out);
  assert.ok(out.includes("<p>正文</p>"), out);
});
test("表格：转义竖线、空表头自动命名、行间空行不拆散", () => {
  const out = mdToNoteHTML("| A | B\\|C |\n| --- | --- |\n| 1 | 2 |\n\n| 3 | 4 |");
  assert.ok(out.includes("<th>A</th>"), out);
  assert.ok(out.includes("<th>B|C</th>"), out);
  assert.equal(out.split("<tr>").length - 1, 3, "行间空行后的 | 行应并入同一表格: " + out);
});
test("表格：全空表头起名列1/列2，无数据行补占位", () => {
  const out = mdToNoteHTML("| | |\n| --- | --- |");
  assert.ok(out.includes("<th>列1</th><th>列2</th>"), out);
  assert.ok(out.includes("<td>—</td>"), out);
});
test("孤立 | 行保留为段落不静默丢弃", () => {
  const out = mdToNoteHTML("| 孤行没有表格");
  assert.ok(out.includes("| 孤行没有表格"), out);
});
test("行动清单保留完成态", () => {
  const out = mdToNoteHTML("- [ ] 待办\n- [x] 已完成");
  assert.ok(out.includes("todo-row done"), out);
  assert.ok(out.includes("todo-row\"><span"), out);
  assert.ok(out.includes("已完成"), out);
});
test("引用块多段落合并且不吞后续正文", () => {
  const out = mdToNoteHTML("> 第一段\n> 第二段\n\n后续正文");
  assert.ok(out.includes("<blockquote>"), out);
  assert.ok(out.includes("第一段") && out.includes("第二段"), out);
  assert.ok(out.includes("<p>后续正文</p>"), out);
});
test("callout 提示块：[!tip]/[!warn]/[!note] 与懒惰续行", () => {
  const out = mdToNoteHTML("> [!tip] 小提示\n> 一行内容\n\n普通段");
  assert.ok(out.includes("callout tip"), out);
  assert.ok(out.includes("小提示"), out);
  assert.ok(out.includes("callout-line"), out);
  assert.ok(!out.includes("[!tip]"), "标记不得泄漏进正文: " + out);
});
test("[!ALONGSIDE] 组件 label 全转义（导入注入防护）", () => {
  const out = mdToNoteHTML('> [!ALONGSIDE] <img src=x onerror=alert(1)>\n> - 中心\n');
  assert.ok(!out.includes("<img src=x"), out);
  assert.ok(out.includes("&lt;img"), out);
});
test("[!ALONGSIDE] 组件后的正文不被吞（历史 P1 回归）", () => {
  const out = mdToNoteHTML("> [!ALONGSIDE] 导图\n> - 中心\n\n组件后的正文");
  assert.ok(out.includes("<p>组件后的正文</p>"), "旧格式空行终止后正文必须保留: " + out);
});
test("图片源协议白名单：白名单内渲染、javascript: 降级占位", () => {
  const okOut = mdToNoteHTML("![描述](/images/img-1.png)");
  assert.ok(okOut.includes('<img src="/images/img-1.png"'), okOut);
  const bad = mdToNoteHTML("![描述](javascript:alert(1))");
  assert.ok(!bad.includes("<img"), "白名单外图片绝不能渲染 img: " + bad);
});
test("mermaid 围栏转义为结构化 pre 且内容转义", () => {
  const out = mdToNoteHTML("```mermaid\ngraph A-->B\n```");
  assert.ok(out.includes('<pre class="alongside-mermaid">'), out);
  assert.ok(out.includes("graph A--&gt;B"), out);
});
test("思维导图哨兵词解析为 mindmap pre", () => {
  const out = mdToNoteHTML("【思维导图（缩进即层级）】\n中心\n  分支");
  assert.ok(out.includes('<pre class="alongside-mindmap">'), out);
  assert.ok(out.includes("分支"), out);
});
test("版本注释头被丢弃不泄漏为正文", () => {
  const out = mdToNoteHTML("<!-- alongside-notes v1 -->\n正文");
  assert.ok(!out.includes("alongside-notes v1"), out);
  assert.ok(out.includes("<p>正文</p>"), out);
});

/* ---------- 字面量 \n 保留（Safe 版） ---------- */
test("mdToNoteHTMLSafe 保留字面量 \\n，普通版容错转换", () => {
  assert.ok(mdToNoteHTMLSafe("字面量\\n不换行").includes("字面量\\n不换行"));
  const plain = mdToNoteHTML("第一行\\n第二行");
  assert.ok(plain.includes("第二行") && !plain.includes("\\n"), plain);
});

/* ---------- artWrap ---------- */
test("artWrap 生成删除按钮的组件外壳", () => {
  const w = artWrap("todo", "行动清单 · 并肩插入", "<div>x</div>");
  assert.ok(w.includes('class="art todo"'), w);
  assert.ok(w.includes("art-del"), w);
  assert.ok(w.endsWith("<div>x</div></div>"), w);
});

/* ---------- CJK 标点强调 / GFM 表格 / Frontmatter / BlockNote HTML ---------- */
const { markdownToBlockNoteHTML } = require("../../src/bn/md-import.js");

test("CJK 标点相邻粗体/斜体正常解析（Typora 级别兼容）", () => {
  const s1 = inlineMD("两者的优势取决于**靶点症状的认知特征、信息加工阶段以及个体的心理特征。**");
  assert.ok(s1.includes("<strong>靶点症状的认知特征、信息加工阶段以及个体的心理特征。</strong>"), s1);
  const s2 = inlineMD("**处理不可证伪的“未来灾变”与“存在性议题”：**针对万一");
  assert.ok(s2.includes("<strong>处理不可证伪的“未来灾变”与“存在性议题”：</strong>针对万一"), s2);
  const s3 = inlineMD("**高反刍（Rumination）、高强迫特质人群：**此类来访者");
  assert.ok(s3.includes("<strong>高反刍（Rumination）、高强迫特质人群：</strong>此类来访者"), s3);
});

test("行内代码内部不被粗体/高亮正则污染", () => {
  const out = inlineMD("用法 `**not bold**` 与 `==not hl==` 保持原样");
  assert.ok(out.includes("<code>**not bold**</code>"), out);
  assert.ok(out.includes("<code>==not hl==</code>"), out);
  assert.ok(!out.includes("<strong>"), out);
});

test("YAML Frontmatter 剥离且不误伤正文分隔线", () => {
  const withFm = mdToNoteHTMLSafe("---\ntitle: 测试笔记\ntags: [ACT, CBT]\n---\n\n# 正文标题\n\n---\n\n末尾");
  assert.ok(!withFm.includes("tags:"), withFm);
  assert.ok(withFm.includes('<p class="h">正文标题</p>'), withFm);
  assert.ok(withFm.includes("<hr>"), withFm);
  const justHr = mdToNoteHTMLSafe("---\n普通段落");
  assert.ok(justHr.includes("<hr>"), justHr);
});

test("无首尾竖线 GFM 表格、对齐与单元格 <br> 换行", () => {
  const out = mdToNoteHTMLSafe("维度 | 认知重构 | 认知解离\n:--- | :---: | ---:\n**机制** | 第一行<br>第二行 | 低负荷");
  assert.ok(out.includes('<th style="text-align:left">维度</th>'), out);
  assert.ok(out.includes('<th style="text-align:center">认知重构</th>'), out);
  assert.ok(out.includes('<th style="text-align:right">认知解离</th>'), out);
  assert.ok(out.includes("<strong>机制</strong>"), out);
  assert.ok(out.includes("第一行<br>第二行"), out);
});

test("待办清单与引用式链接保留行内富文本", () => {
  const todo = mdToNoteHTMLSafe("- [x] 完成**核心对比**并查看[文档][doc]\n\n[doc]: https://example.com");
  assert.ok(todo.includes("<strong>核心对比</strong>"), todo);
  assert.ok(todo.includes('<a href="https://example.com"'), todo);
});

test("markdownToBlockNoteHTML 支持 CJK 粗体、高亮、任务列表与表格 <br>", () => {
  const html = markdownToBlockNoteHTML("## **认知解离（ACT）**\n\n- [x] **已验证** ==重点=={green}\n\n| 列A | 列B |\n| --- | --- |\n| 行1<br>行2 | **粗体** |");
  assert.ok(html.includes("<strong>认知解离（ACT）</strong>"), html);
  assert.ok(html.includes('<input type="checkbox" checked>'), html);
  assert.ok(html.includes('style="background-color: green"'), html);
  assert.ok(html.includes("行1<br>行2"), html);
});

test("mdToNoteHTMLSafe 与 markdownToBlockNoteHTML 回归：&gt; 不死循环、高亮内行内代码、行内三反引号、data:image", async () => {
  const gtHtml = mdToNoteHTMLSafe("&gt; hello");
  assert.ok(gtHtml.includes("hello"), gtHtml);
  const hlCode = markdownToBlockNoteHTML("==高亮里的 `code` 文本==");
  assert.ok(!hlCode.includes("\u0003CODE"), hlCode);
  assert.ok(hlCode.includes("<code>code</code>"), hlCode);
  const inlineTicks = markdownToBlockNoteHTML("```foo``` 说明\n\n==重点==");
  assert.ok(inlineTicks.includes('style="background-color: yellow"'), inlineTicks);
  const refTicks = mdToNoteHTMLSafe("```foo``` 说明\n\n[链接][id]\n\n[id]: https://example.com");
  assert.ok(refTicks.includes('<a href="https://example.com"'), refTicks);
  const dataImg = markdownToBlockNoteHTML("![pic](data:image/png;base64,iVBORw0KGgo=)");
  assert.ok(dataImg.includes('<img src="data:image/png;base64,iVBORw0KGgo="'), dataImg);
  const dataLink = markdownToBlockNoteHTML("[click](data:image/png;base64,iVBORw0KGgo=)");
  assert.ok(!dataLink.includes('href="data:'), dataLink);
  const { rowsFromMarkdownTable } = await import("../../src/bn/core/table-paste.js");
  assert.equal(rowsFromMarkdownTable("| A | B |\n| --- | --- |\n| 1 | 2 |\n\n## 后续段落\n不能丢"), null);
  assert.deepEqual(rowsFromMarkdownTable("\n| A | B |\n| --- | --- |\n| 1 | 2 |\n"), [["A", "B"], ["1", "2"]]);
});

test("表格粘贴保留转义竖线，拒绝把有正文的行当成分隔符吞掉", async () => {
  const { rowsFromMarkdownTable } = await import("../../src/bn/core/table-paste.js");
  assert.deepEqual(rowsFromMarkdownTable("| 名称 | 值 |\n| :--- | ---: |\n| a\\|b | c |"), [["名称", "值"], ["a|b", "c"]]);
  assert.equal(rowsFromMarkdownTable("| A | B |\n| --- | 这段必须保留 |"), null);
});
