#!/usr/bin/env node
/* 并肩 · 修复验证脚本（round-trip / XSS / 编辑协议）
   验证对象：P0-2 图片往返、P2-2 标题对称、P1-3 注入面（label + 链接 + img src 白名单）。
   用法：node docs/fix-verify.js   全部通过退出码 0。 */
"use strict";
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "alongside-notes.html"), "utf8");
const script = html.split("<script>")[1].split("</script>")[0];

/* ---- brace-balanced 函数切片（与 audit-verify.js 同源） ---- */
function sliceFn(src, sig) {
  const start = src.indexOf(sig);
  if (start < 0) throw new Error("找不到函数: " + sig);
  let depth = 0, started = false, prev = "";
  let i = start;
  while (i < src.length) {
    const ch = src[i], next = src[i + 1];
    if (ch === "/" && next === "/") { const nl = src.indexOf("\n", i); i = nl < 0 ? src.length : nl; continue; }
    if (ch === "/" && next === "*") { i = src.indexOf("*/", i) + 2; continue; }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch; i++;
      while (i < src.length) {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      prev = "s"; continue;
    }
    if (ch === "/" && /[(=,:;!&|?+\-*\/\s]/.test(prev)) {
      i++;
      while (i < src.length) {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === "[") { while (i < src.length && src[i] !== "]") { if (src[i] === "\\") i++; i++; } continue; }
        if (src[i] === "/") { i++; break; }
        if (src[i] === "\n") break;
        i++;
      }
      prev = "r"; continue;
    }
    if (ch === "{") { depth++; started = true; }
    else if (ch === "}") { depth--; if (started && depth === 0) return src.slice(start, i + 1); }
    if (!/\s/.test(ch)) prev = ch;
    i++;
  }
  throw new Error("大括号未闭合: " + sig);
}

const FN_NAMES = ["firstChars", "esc", "escT", "inlineMD", "mdToNoteHTML", "artWrap", "mdToNoteHTMLSafe"];
const PRELUDE = `
const NOTE_NAME = "x";
const editor = { childNodes: [], children: [], querySelector: () => null,
                 querySelectorAll: () => [], textContent: "" };
`;
const body = FN_NAMES.map(n => sliceFn(script, "function " + n + "(")).join("\n\n");
const mod = { exports: {} };
new Function("module", "exports", PRELUDE + body + "\nmodule.exports = {" + FN_NAMES.join(",") + "};")(mod, mod.exports);
const M = mod.exports;

let pass = 0, fail = 0;
function check(id, desc, cond, actual) {
  if (cond) { pass++; console.log("  ✅ " + id + "  " + desc); }
  else { fail++; console.log("  ❌ " + id + "  " + desc + (actual !== undefined ? "\n       实际：" + String(actual).slice(0, 200) : "")); }
}
function head(t) { console.log("\n─".repeat(60) + "\n" + t + "\n" + "─".repeat(60)); }

/* ============ P1-3 注入面 ============ */
head("P1-3 导入 Markdown 注入面");
check("P1-3a", "art label 中 HTML 被转义", !/<img/.test(M.mdToNoteHTML("> [!ALONGSIDE] <img src=x onerror=alert(1)>\n| a | b |")));
check("P1-3b", "art label 不注入 <script>", !/<script>/.test(M.mdToNoteHTML("> [!ALONGSIDE] x</div><script>alert(1)</" + "script><div>\n| a | b |")));
check("P1-3c", "javascript: 链接被拒绝", !/href="javascript:/i.test(M.mdToNoteHTML("[点我](javascript:alert(1))")));
check("P1-3d", "data: 链接被拒绝", !/href="data:/i.test(M.mdToNoteHTML("[x](data:text/html;base64,PHNjcmlwdD4=)")));
check("P1-3f", "协议大小写绕过被拒绝", !/href="JaVaScRiPt:/i.test(M.mdToNoteHTML("[x](JaVaScRiPt:alert)")));

/* ============ P0-2 图片往返 ============ */
head("P0-2 图片 art 块往返");
{
  // 模拟导出端产出（noteToMarkdown 的 img 分支逻辑）
  const src = "/images/img_abc123.png";
  const alt = "夕阳下的海岸";
  const exported = "> [!ALONGSIDE] 图片 · 并肩生成，可改\n![](" + src + ")\n<!-- alongside-img-alt: " + alt + " -->\n\n正文A";
  const h = M.mdToNoteHTML(exported);
  check("P0-2a", "导入后含 <img> 且 src 保留", h.includes('src="' + src + '"'), h.slice(0, 240));
  check("P0-2b", "导入后 alt 保留", h.includes('alt="' + alt + '"'), h.slice(0, 240));
  check("P0-2c", "导入为 img 类 art 块（不再吞掉正文）", /class="art img"/.test(h) && /正文A/.test(h), h.slice(0, 240));

  // 恶意 src 协议 → 不渲染
  const bad = M.mdToNoteHTML("> [!ALONGSIDE] 图片\n![](javascript:alert(1))\n\n正文B");
  check("P0-2d", "javascript: src 不渲染为 <img>", !/<img/.test(bad), bad.slice(0, 200));
  const bad2 = M.mdToNoteHTML("> [!ALONGSIDE] 图片\n![](data:text/html;base64,PHNjcmlwdD4=)\n\n正文C");
  check("P0-2e", "非图片 data: src 不渲染为 <img>", !/<img/.test(bad2), bad2.slice(0, 200));

  // http 外链图片可以渲染
  const okHttp = M.mdToNoteHTML("> [!ALONGSIDE] 图片\n![](https://example.com/a.png)\n\n正文D");
  check("P0-2f", "https 图片正常渲染", /<img src="https:\/\/example\.com\/a\.png"/.test(okHttp), okHttp.slice(0, 200));
}

/* ============ P2-2 标题对称 ============ */
head("P2-2 标题映射对称（往返不降级）");
check("P2-2a", "### → h2", /class="h2"/.test(M.mdToNoteHTML("### 三")));
check("P2-2b", "#### → h3", /class="h3"/.test(M.mdToNoteHTML("#### 四")));
check("P2-2c", "##### → h4（不掉出标题体系）", /class="h4"/.test(M.mdToNoteHTML("##### 五")));
check("P2-2d", "## → h", /class="h"/.test(M.mdToNoteHTML("## 二")) && !/class="h2"/.test(M.mdToNoteHTML("## 二")));

/* ============ 回归：导出端标题映射（静态检查） ============ */
head("导出端对称映射静态检查");
{
  // noteToMarkdown 已切换为 PM docToMarkdown（src/pm/editor.js）——检查新实现
  const pm = require("fs").readFileSync("src/pm/editor.js", "utf8");
  check("EXP-1", "导出 heading → ###（h2）", pm.includes('"#".repeat(lv)'));
  check("EXP-2", "导出表格 → 管道表格", pm.includes('cells.join(" | ")'));
  check("EXP-3", "导出 todo → - [ ] / - [x]", pm.includes('- [ ] ') && pm.includes('- [x] '));
  check("EXP-4", "导出含图片分支（![](src) + alt 注释）", pm.includes('![](') && pm.includes('alongside-img-alt'));
}

console.log("\n" + "═".repeat(60));
console.log("通过 " + pass + " / 失败 " + fail);
process.exit(fail ? 1 : 0);
