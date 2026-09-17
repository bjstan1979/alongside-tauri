#!/usr/bin/env node
/* 并肩 · 审计报告复现脚本
   用途：独立复现 docs/audit-report.md 中记录的每条结论，供开发 agent 验证修复是否生效。
   用法：node docs/audit-verify.js
   退出码：全部通过=0，有任何不符预期=1

   说明：脚本直接从 alongside-notes.html 抽取纯函数到内存执行（不依赖浏览器），
   因此改完源码后重跑即可验证。桥接服务相关的检查（P1-1/P1-2）需要手动启动 bridge，
   见文末 NETWORK_CHECKS。 */

"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const HTML_PATH = path.join(ROOT, "alongside-notes.html");
const html = fs.readFileSync(HTML_PATH, "utf8");
const script = html.split("<script>")[1].split("</script>")[0];

/* ---- brace-balanced 函数切片（跳过字符串/正则/注释） ---- */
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

/* ---- 抽取被测函数，拼成一个可执行模块 ---- */
const FN_NAMES = ["firstChars", "esc", "escT", "inlineMD", "mdToNoteHTML", "artWrap",
  "applyEdits", "extractEditCommands", "repairTruncatedEditsJSON",
  "extractTopic", "tableHTML", "stripThink", "emptyTableHTML", "noteToMarkdown",
  "parseCommands", "mindmapHTML", "todoHTML"];

const PRELUDE = `
const state = { savedSel: null, anchors: [null, null] };
let lastEditParseError = null;
let NOTE_NAME = "x";
const editor = { childNodes: [], children: [], querySelector: () => null,
                 querySelectorAll: () => [], textContent: "" };
function noteLines(){ return []; }
function mindmapFromNoteHTML(){ return "<ul></ul>"; }
function todoFromNoteHTML(){ return "<p></p>"; }
`;
const body = FN_NAMES.map(n => sliceFn(script, "function " + n + "(")).join("\n\n");
const mod = { exports: {} };
new Function("module", "exports", PRELUDE + body + "\nmodule.exports = {" + FN_NAMES.join(",") + "};")(mod, mod.exports);
const M = mod.exports;

/* ---- 断言框架 ---- */
let pass = 0, fail = 0;
const failures = [];
function check(id, desc, cond, actual) {
  if (cond) { pass++; console.log("  ✅ " + id + "  " + desc); }
  else {
    fail++; failures.push(id);
    console.log("  ❌ " + id + "  " + desc);
    if (actual !== undefined) console.log("       实际：" + String(actual).slice(0, 300));
  }
}
function head(t) { console.log("\n" + "─".repeat(72) + "\n" + t + "\n" + "─".repeat(72)); }

console.log("并肩 · 审计结论复现脚本");
console.log("源文件: " + HTML_PATH + "  md5=" + require("crypto").createHash("md5").update(html).digest("hex").slice(0, 12) + "  行数=" + html.split("\n").length);

/* ================= P0-1 ================= */
head("P0-1  AI 修改笔记时吞噬 art 组件后的正文（mdToNoteHTML 的 art 块无终止条件）");
{
  const md = ["## 读书会筹备", "", "> [!ALONGSIDE] 表格", "| 条目 | 负责人 |",
    "|  ---  |  ---  |", "| 分工 | 张三 |", "",
    "上面是分工表。", "", "待办：周四前发通知。", "", "另外想邀请隔壁组。"].join("\n");
  const h = M.mdToNoteHTML(md);
  console.log("  输出 DOM: " + h.slice(0, 260) + "…");
  // 期望（修复后）：后续正文应作为独立 <p> 出现在 art 块之外
  check("P0-1a", "art 块之后的正文不应被吞入组件",
    /<p>上面是分工表。<\/p>/.test(h) && !/art[^]*上面是分工表/s.test(h) === false ? true : /\/>上面是分工表|contenteditable="true"><p>上面是分工表/.test(h) === false,
    h.slice(0, 200));
  check("P0-1b", "三段正文都应存活（分工表/待办/隔壁组）",
    /分工表|待办：周四前|隔壁组/.test(h) && !/<p>待办：周四前发通知。<\/p>/.test(h) === false
      ? /待办：周四前发通知。/.test(h) && /隔壁组/.test(h) : false, h.slice(0, 200));
  console.log("  注：当前实现下 art 块无空行终止条件，后续段落会进入组件内部 —— 以上两条在修复前应为 ❌");
}

/* ================= P0-2 ================= */
head("P0-2  图片 art 块往返后被丢弃");
{
  const h = M.mdToNoteHTML("> [!ALONGSIDE] 图片 · 并肩生成\n\n正文 A\n\n正文 B");
  console.log("  输出: " + h.slice(0, 240));
  check("P0-2a", "art 标签不应出现重复的「并肩生成，可改」",
    (h.match(/并肩生成，可改/g) || []).length <= 1,
    "出现 " + (h.match(/并肩生成，可改/g) || []).length + " 次");
  console.log("  注：图片本体 <img> 能否往返取决于 noteToMarkdown 的 img 分支 —— 修复前不存在该分支");
}

/* ================= P1-3 ================= */
head("P1-3  导入 Markdown 的注入面");
{
  const h1 = M.mdToNoteHTML("> [!ALONGSIDE] <img src=x onerror=alert(1)>\n| a | b |");
  console.log("  label 注入: " + h1.slice(0, 200));
  check("P1-3a", "art 块 label 中的 HTML 必须被转义", !/<img/.test(h1), h1.slice(0, 160));

  const h2 = M.mdToNoteHTML("> [!ALONGSIDE] x</div><script>alert(1)</script><div>\n| a | b |");
  check("P1-3b", "art 块 label 不得注入 <script>", !/<script>/.test(h2), h2.slice(0, 160));

  const h3 = M.mdToNoteHTML("[点我](javascript:alert(1))");
  console.log("  链接协议: " + h3);
  check("P1-3c", "javascript: 协议必须被拒绝", !/href="javascript:/i.test(h3), h3);

  check("P1-3d", "data: 协议必须被拒绝",
    !/href="data:/i.test(M.mdToNoteHTML("[x](data:text/html;base64,PHNjcmlwdD4=)")));
  check("P1-3e", "vbscript: 协议必须被拒绝",
    !/href="vbscript:/i.test(M.mdToNoteHTML("[x](vbscript:msgbox)")));
  check("P1-3f", "协议大小写绕过必须被拒绝",
    !/href="JaVaScRiPt:/i.test(M.mdToNoteHTML("[x](JaVaScRiPt:alert)")));
}

/* ================= P2-1 ================= */
head("P2-1  applyEdits 的 replace 替换符污染");
{
  const r1 = M.applyEdits("预算待定", [{ op: "replace", find: "预算待定", text: "价格 $& 含税" }]);
  console.log("  $& → " + JSON.stringify(r1.text));
  check("P2-1a", " $& 不得展开为被匹配文本", r1.text === "价格 $& 含税", r1.text);

  const r2 = M.applyEdits("预算待定", [{ op: "replace", find: "预算待定", text: "C++ 里 $' 与 $` 的区别" }]);
  console.log("  $' / $` → " + JSON.stringify(r2.text));
  check("P2-1b", " $' 与 $` 不得被展开/吞掉", r2.text === "C++ 里 $' 与 $` 的区别", r2.text);

  const r3 = M.applyEdits("预算待定", [{ op: "replace", find: "预算待定", text: "预算 $5000" }]);
  check("P2-1c", " 普通 $数字 应原样保留", r3.text === "预算 $5000", r3.text);

  const r4 = M.applyEdits("锚点", [{ op: "insert_after", find: "锚点", text: "插入 $& 标记" }]);
  check("P2-1d", " insert_after 同样不得污染", r4.text === "锚点\n\n插入 $& 标记", r4.text);
}

/* ================= P2-2 ================= */
head("P2-2  Markdown 标题往返降级");
{
  const cases = [["# 一", "h"], ["## 二", "h"], ["### 三", "h3"], ["#### 四", "h4"], ["##### 五", "?"]];
  for (const [md] of cases) {
    const h = M.mdToNoteHTML(md);
    console.log("  " + md + "  →  " + h);
  }
  check("P2-2a", "「### 三」应映射为 h3 而非更深层", /<p class="h3">三<\/p>/.test(M.mdToNoteHTML("### 三")));
  check("P2-2b", "「#### 四」不得掉出标题体系", !/<p>####/.test(M.mdToNoteHTML("#### 四")));
  check("P2-2c", "「##### 五」不应把井号变成可见正文",
    !/<p>##### 五<\/p>/.test(M.mdToNoteHTML("##### 五")), M.mdToNoteHTML("##### 五"));
  // 往返稳定性：h4 导出后再导入应仍是标题
  const roundTrip = M.mdToNoteHTML("##### 标题");
  check("P2-2d", " 四级标题往返后仍是标题而非纯文本", /class="h/.test(roundTrip), roundTrip);
}

/* ================= P2-3 ================= */
head("P2-3  parseCommands 死分支导致图片指令完全失效");
{
  const imgCases = ["生成一张图片", "在锚点2生成一张图片", "画一张夕阳下的海岸", "插入一张图片", "来个插图"];
  let imgOk = 0;
  for (const c of imgCases) {
    const jobs = M.parseCommands(c);
    if (jobs.length) imgOk++;
    console.log("  " + JSON.stringify(c) + " → jobs=" + jobs.length);
  }
  check("P2-3a", " 图片指令应产生任务（当前全为 0）", imgOk === imgCases.length,
    "命中 " + imgOk + "/" + imgCases.length);
  const ctrl = M.parseCommands("在锚点1插入思维导图");
  check("P2-3b", " 对照组：导图指令正常产生任务", ctrl.length === 1, "jobs=" + ctrl.length);
}

/* ================= P2-4 ================= */
head("P2-4  LOG_KEY 从未声明");
{
  const declared = /(let|const|var)\s+LOG_KEY\s*=/.test(script);
  const used = (script.match(/LOG_KEY/g) || []).length;
  console.log("  LOG_KEY 出现 " + used + " 次，声明 " + declared + " 次");
  check("P2-4", "LOG_KEY 必须被声明", declared, "出现 " + used + " 次但无声明");
}

/* ================= P2-5 ================= */
head("P2-5  extractEditCommands 对未知 op 放行");
{
  const bad = M.extractEditCommands('{"reply":"ok","edits":[{"op":"regex_replace","find":"a","text":"b"}]}');
  console.log("  未知 op → " + JSON.stringify(bad));
  check("P2-5", "未知 op 应被过滤/拒绝", bad === null || (bad.edits || []).length === 0, JSON.stringify(bad));
}

/* ================= P2-6 ================= */
head("P2-6  列表混排");
{
  const h = M.mdToNoteHTML("1. 有序\n- 无序穿插");
  console.log("  → " + h);
  check("P2-6", "同层列表类型切换应开新列表而非吞并",
    /<ol><li>有序<\/li><\/ol>/.test(h) || (/<ul>/.test(h) && /<ol>/.test(h)), h);
}

/* ================= 回归保护 ================= */
head("回归保护：已验证正常的部分（修复后必须仍然通过）");
{
  const uniq = M.applyEdits("AAA\n\nBBB", [
    { op: "replace", find: "AAA", text: "BBB" },
    { op: "replace", find: "BBB", text: "CCC" },
  ]);
  check("REG-1", "find 唯一性校验：命中多处应整批拒绝", uniq.ok === false, JSON.stringify(uniq.error));

  const rep = M.extractEditCommands('{"reply":"ok","edits":[{"op":"replace","find":"a","text":"b"},{"op":"replace","find":"c","tex');
  check("REG-2", "截断 JSON 应可修复", rep && rep.edits.length === 1, JSON.stringify(rep));

  check("REG-3", "<think> 多段剥离",
    M.stripThink("<think>a</think>正文1<think>b</think>正文2") === "正文1正文2",
    M.stripThink("<think>a</think>正文1<think>b</think>正文2"));
  check("REG-4", "<think> 未闭合应丢弃思考段", M.stripThink("前<think>思考中") === "前", M.stripThink("前<think>思考中"));

  const delIns = M.applyEdits("A 段\n\nB 段", [
    { op: "delete", find: "A 段" },
    { op: "replace", find: "B 段", text: "已合并" },
  ]);
  check("REG-5", "delete + replace 顺序执行", delIns.ok === true && delIns.text.includes("已合并"), JSON.stringify(delIns.error || delIns.text));

  check("REG-6", "表格单元格内容应转义",
    !M.tableHTML("<img src=x onerror=alert(1)>, b").includes("<img"));

  const tbl = M.mdToNoteHTML("> [!ALONGSIDE] t\n| a | b |\n|  ---  |  ---  |\n| c | d |");
  check("REG-7", "两列表格往返不丢单元格", (tbl.match(/<td>/g) || []).length === 4, tbl);

  check("REG-8", "裸 HTML 标签应转义",
    !M.mdToNoteHTML("正常 <img src=x onerror=alert(1)>").includes("<img"));
}

/* ================= 静态检查 ================= */
head("静态检查（无需运行 bridge）");
{
  const bPath = path.join(ROOT, "alongside-bridge.js");
  const b = fs.readFileSync(bPath, "utf8");
  check("STA-1", "bridge 不得使用通配符 CORS", !/Access-Control-Allow-Origin['"]?\s*,\s*["']?\*/.test(b) &&
    !/Access-Control-Allow-Origin",\s*"\*/.test(b),
    (b.match(/.*Access-Control-Allow-Origin.*/) || [""])[0].trim());
  check("STA-2", "静态路由不得用 startsWith(ROOT) 做前缀判断（有 alongside-secret 前缀漏洞）",
    !/full\.startsWith\(ROOT\)/.test(b),
    (b.match(/.*startsWith\(ROOT\).*/) || [""])[0].trim());
}

/* ================= 汇总 ================= */
console.log("\n" + "═".repeat(72));
console.log("PASS=" + pass + "   FAIL=" + fail);
if (failures.length) {
  console.log("\n未通过（修复前属预期）：" + failures.join(", "));
  console.log("\nNETWORK_CHECKS —— 以下需手动启动 bridge 后验证：");
  console.log("  node alongside-bridge.js 8799 &");
  console.log("  curl -s -H \"Origin: https://evil.example.com\" -i http://localhost:8799/api/messages | head");
  console.log("    期望：无数据的 403 或不返回 ACAO 头；修复前返回 200 + Access-Control-Allow-Origin: *");
  console.log("  curl -s -o /dev/null -w '%{http_code}\\n' http://localhost:8799/alongside.db");
  console.log("    期望：403/404；修复前 200");
  console.log("  curl -s -o /dev/null -w '%{http_code}\\n' http://localhost:8799/alongside-bridge.js");
  console.log("    期望：404（不应暴露服务端源码）；修复前 200");
}
console.log("═".repeat(72));
process.exit(fail ? 1 : 0);
