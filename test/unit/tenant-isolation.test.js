'use strict';
/* 租户隔离防回流：新增 SQL 必须自带 user 条件，或显式标注 /* tenant:system *​/。
   存量债务在 scripts/tenant-audit-baseline.json，逐条清理后基线只减不增。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scan, loadBaseline } = require('../../scripts/tenant-audit.cjs');

test('租户 SQL 审计：没有新增未带 user 条件的租户表访问', () => {
  const baseline = loadBaseline();
  const fresh = scan().filter(item => !baseline.entries[item.hash]);
  assert.deepEqual(fresh.map(item => `${item.file}:${item.line} ${item.sql}`), []);
});

test('租户审计基线可继续缩减，不允许出现无效条目', () => {
  const baseline = loadBaseline();
  const current = new Set(scan().map(item => item.hash));
  const stale = Object.entries(baseline.entries).filter(([hash]) => !current.has(hash));
  assert.deepEqual(stale.map(([, item]) => `${item.file}:${item.line}`), []);
});
