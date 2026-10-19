#!/usr/bin/env node
"use strict";
/* 首启导入无损回归（TASK-21 H1 / TASK-27 H5）：Electron 首启收编 <数据目录>\import\ 旧数据时，
   任一文件搬不动（跨卷 EXDEV / 被占用 / 权限）都绝不能触发 rmSync 清空 import 目录，
   且必须弹错误框告知用户，不得静默丢数据。
   用例本体在 test/adopt-import.test.js（node:test，含 mock electron 驱动真实
   electron/main.js 的 adoptImportedData、mkdtemp 临时目录，不碰真实数据目录）。
   本脚本按 docs/regression-*.js 惯例提供独立入口，转跑该套件并透传退出码。 */
const { spawnSync } = require("child_process");
const path = require("path");

/* 冗余转发器：用例本体 adopt-import.test.js 已被 `npm run test:unit`
   （node --test test/*.test.js）覆盖，本文件只是历史独立入口，保留以便按旧文档手动调用；
   不重复接入 test:chain（否则同一批断言跑两遍）。 */
const r = spawnSync(process.execPath, ["--test", path.join(__dirname, "..", "test", "adopt-import.test.js")], { stdio: "inherit" });
if (r.error) { console.error("无法启动测试进程：" + r.error.message); process.exit(1); }
process.exit(r.status ?? 1);
