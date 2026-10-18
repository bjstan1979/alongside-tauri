#!/usr/bin/env node
'use strict';
/* 并行回归跑批器：每个 npm script 独立进程、独立临时库/端口；默认并发 2，
   可用 TEST_CONCURRENCY=1..4 调整。任一失败时保留该套件末尾输出并以非零退出。
   用法：node scripts/test-parallel.cjs test:pages test:bookshelves ...
         TEST_SUITES=test:pages,test:bookshelves node scripts/test-parallel.cjs */
const { spawn } = require('node:child_process');

const suites = (process.argv.slice(2).join(',') || process.env.TEST_SUITES || '').split(',').map(s => s.trim()).filter(Boolean);
if (!suites.length) {
  console.error('用法: node scripts/test-parallel.cjs <npm-script> [npm-script ...]');
  console.error('例: TEST_CONCURRENCY=2 node scripts/test-parallel.cjs test:pages test:bookshelves');
  process.exit(2);
}
const limit = Math.max(1, Math.min(4, Number(process.env.TEST_CONCURRENCY) || 2));
const TAIL = 60;

function run(name) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', name], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    let output = '';
    const collect = chunk => { output += chunk; if (output.length > 400000) output = output.slice(-400000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', error => resolve({ name, ok: false, ms: Date.now() - started, output: String(error?.stack || error) }));
    child.on('close', code => resolve({ name, ok: code === 0, ms: Date.now() - started, output }));
  });
}

(async () => {
  const queue = [...suites];
  const results = [];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (;;) {
      const name = queue.shift();
      if (!name) return;
      const result = await run(name);
      results.push(result);
      console.log((result.ok ? '✓ ' : '✗ ') + name + ' (' + (result.ms / 1000).toFixed(1) + 's)');
      if (!result.ok) console.error(result.output.split('\n').slice(-TAIL).join('\n'));
    }
  });
  await Promise.all(workers);
  const failed = results.filter(result => !result.ok);
  const total = results.reduce((sum, result) => sum + result.ms, 0);
  console.log('\n并行跑批：' + results.length + ' 组，并发 ' + limit + '，失败 ' + failed.length + '，累计 ' + (total / 1000).toFixed(1) + 's');
  process.exit(failed.length ? 1 : 0);
})();
