#!/usr/bin/env node
"use strict";
/* 测试临时目录清理：回归套件在 os.tmpdir() 下建带项目前缀的隔离实例;
   失败的套件常常跳过 finally 清理，长期累积会吃掉磁盘并让后续套件随机失败。
   默认只清理超过 2 小时（TTL_MINUTES 可调）的目录，避免打断正在运行的套件；
   加 --all 清空全部，加 --dry 只报告不删除。
   用法：
     node scripts/clean-test-tmp.cjs            # 清理 2 小时前的残留
     node scripts/clean-test-tmp.cjs --all      # 全部清理（不要在跑测试时用）
     node scripts/clean-test-tmp.cjs --dry       # 只统计
     node scripts/clean-test-tmp.cjs --ttl 30    # 自定义 TTL（分钟）
*/
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const args = process.argv.slice(2);
const all = args.includes("--all");
const dry = args.includes("--dry");
const ttlIndex = args.indexOf("--ttl");
const ttlMinutes = ttlIndex >= 0 ? Number(args[ttlIndex + 1]) : Number(process.env.TEST_TMP_TTL_MINUTES || 120);
if (!Number.isFinite(ttlMinutes) || ttlMinutes < 0) {
  console.error("--ttl 需要非负分钟数");
  process.exit(2);
}

/* 只认本项目的隔离目录前缀，避免误删其他人的临时文件。 */
const PREFIXES = ["alongside-", "ocr-electron-", "ocr-browser-", "alongside-freshness-"];
const tmp = os.tmpdir();
const deadline = Date.now() - ttlMinutes * 60000;

function sizeOf(target) {
  let total = 0;
  const walk = dir => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) total += fs.statSync(full).size;
      } catch { /* 竞态删除或权限问题：跳过，不中断统计 */ }
    }
  };
  walk(target);
  return total;
}

let names = [];
try { names = fs.readdirSync(tmp); } catch (error) {
  console.error("无法读取临时目录：" + (error?.message || error));
  process.exit(1);
}

const candidates = [];
for (const name of names) {
  if (!PREFIXES.some(prefix => name.startsWith(prefix))) continue;
  const full = path.join(tmp, name);
  let stat;
  try { stat = fs.statSync(full); } catch { continue; }
  if (!stat.isDirectory()) continue;
  if (!all && stat.mtimeMs > deadline) continue;
  candidates.push({ name, full, mtimeMs: stat.mtimeMs });
}

if (!candidates.length) {
  console.log(`test:clean：没有${all ? "" : `超过 ${ttlMinutes} 分钟的`}残留目录。`);
  process.exit(0);
}

let bytes = 0;
for (const entry of candidates) bytes += sizeOf(entry.full);
const mb = (bytes / 1024 / 1024).toFixed(1);

if (dry) {
  console.log(`test:clean（演练）：将删除 ${candidates.length} 个目录，约 ${mb} MB。`);
  for (const entry of candidates.slice(0, 20)) console.log("  " + entry.name);
  if (candidates.length > 20) console.log(`  … 另有 ${candidates.length - 20} 个`);
  process.exit(0);
}

let removed = 0, failed = 0;
for (const entry of candidates) {
  try { fs.rmSync(entry.full, { recursive: true, force: true, maxRetries: 3 }); removed++; }
  catch (error) {
    failed++;
    if (failed <= 3) console.error("  删除失败 " + entry.name + "：" + (error?.message || error));
  }
}
console.log(`test:clean：删除 ${removed} 个目录，约 ${mb} MB` + (failed ? `；${failed} 个失败（可能仍在使用）` : "。"));
process.exit(failed ? 1 : 0);
