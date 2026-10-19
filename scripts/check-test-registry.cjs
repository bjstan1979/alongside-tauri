#!/usr/bin/env node
"use strict";
/* 测试入口登记门禁：test/ 下每个 .js 必须能被某条路径执行到，或显式登记为手动工具。
   背景：仓库曾有 11 个测试文件既不在 npm 脚本里、也不匹配 `node --test test/*.test.js`
   的 glob——它们永远不会运行，却给出"有测试覆盖"的错觉，其中两个在基线提交上就已经失败。
   本脚本把"文件是否可达"变成可执行检查：
     1) 被某个 npm script 引用（含 scripts/*.cjs 里的套件列表）
     2) 匹配单元测试 glob（*.test.js）
     3) 以 _ 开头的共享 helper
     4) 在本文件的 MANUAL 表里显式登记（手动验收材料 / 待重写 / 基准工具）
   新增测试文件时若不满足 1-3，必须在 MANUAL 里登记用途与原因，否则本门禁失败。
   这保证"没有测试会被静默遗忘"，而不是强迫所有脚本都进 test:chain。 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const TEST_DIR = path.join(ROOT, "test");

/* 显式登记：不进自动门禁，但有人知道它是什么、怎么跑。
   每项必须写 reason —— 没有理由的豁免就是下一个孤儿。 */
const MANUAL = {
  "benchmark-perf.js": "性能基线工具（120 篇笔记），按需对照 docs/perf-baseline.md",
  "e2e-human-features.js": "真人视角走查素材，含真实打字时序，偏慢，不进链",
  "e2e-lifecycle-ai.js": "真实模型生命周期手动验收，需 test.env 配置",
  "ocr-electron.js": "真实 Electron 主进程外链拦截，需桌面会话，耗时不可控",
  "regression-adopt-import.js": "adopt-import.test.js 的历史独立入口，单元 glob 已覆盖同一批断言",
  "regression-mmx-real.js": "真实 mmx CLI 语音链路，依赖本机二进制，缺失时跳过",
  "regression-multipage-proposals.js": "与「待审提案期间禁止翻页」规则冲突，待按现行契约重写",
  "regression-workspace-ui.js": "移动端 24vh 断言与当前双栏布局不一致，修好断言后再接入",
  "revisions-recent.js": "修订账本只读抽查工具，人工排障用，无自动化断言",
};

/* 收集所有 npm script 正文 + 跑批器里的套件名引用。 */
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
let scriptText = Object.values(pkg.scripts || {}).join("\n");
for (const file of ["test-parallel.cjs", "test-report.cjs", "check-push-suites.cjs"]) {
  const full = path.join(ROOT, "scripts", file);
  if (fs.existsSync(full)) scriptText += "\n" + fs.readFileSync(full, "utf8");
}

const problems = [];
const files = fs.readdirSync(TEST_DIR).filter(name => name.endsWith(".js")).sort();
const stats = { total: files.length, unit: 0, scripted: 0, helper: 0, manual: 0 };

for (const name of files) {
  if (/^_/.test(name)) { stats.helper++; continue; }
  if (name.endsWith(".test.js")) { stats.unit++; continue; }
  if (scriptText.includes(name)) { stats.scripted++; continue; }
  if (MANUAL[name]) { stats.manual++; continue; }
  problems.push({
    name,
    message: "既不在 npm 脚本 / 跑批器里，也不是 *.test.js 或 _helper，且未在 MANUAL 登记",
  });
}

/* 反向检查：MANUAL 里登记了但文件已不存在的条目，也要清理，避免僵尸豁免。 */
for (const name of Object.keys(MANUAL)) {
  if (!fs.existsSync(path.join(TEST_DIR, name))) {
    problems.push({ name, message: "MANUAL 登记的文件已不存在，请删除该条登记" });
  }
}

if (problems.length) {
  console.error("测试入口登记门禁失败：");
  for (const problem of problems) console.error(`  ✗ test/${problem.name}：${problem.message}`);
  console.error("\n修复：接入 npm script，或在本文件 MANUAL 表登记用途与原因。");
  process.exit(1);
}

console.log(
  `测试入口登记：${stats.total} 个文件 · 单元 glob ${stats.unit} · 脚本引用 ${stats.scripted} · ` +
  `helper ${stats.helper} · 手动登记 ${stats.manual}`,
);
