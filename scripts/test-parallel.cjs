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
/* 单组硬超时：没有它，任一子进程挂起（浏览器 launch 卡住、HTTP 等不到响应、
   Playwright route 永久 pending）都会让整批永久等待——实测曾卡 34 分钟无输出。
   超时后 SIGTERM→SIGKILL 收掉并保留尾部输出，把「永久挂」变成「可见失败」。
   默认 10 分钟：最慢组（test:tasks 92s、test:pages 70s）留足 6 倍余量。 */
const TIMEOUT_MS = Math.max(60000, Number(process.env.TEST_SUITE_TIMEOUT_MS) || 600000);

function run(name) {
  return new Promise(resolve => {
    const started = Date.now();
    /* detached：让子进程自成进程组。npm 只是中间层，直接 kill(npm.pid) 之后
       node/浏览器等孙进程会继承着 stdout/stderr pipe 继续存活，`close` 事件
       永不触发——超时也会变成永久等待（实测挂 200s 不返回）。
       成组杀（process.kill(-pid)）才能真正收掉整棵树。 */
    const detached = process.platform !== 'win32';
    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', name], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    let output = '';
    const collect = chunk => { output += chunk; if (output.length > 400000) output = output.slice(-400000); };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    let timedOut = false, settled = false;
    const killTree = signal => {
      try {
        if (detached && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch { /* 进程组已不存在 */ }
    };
    const settle = (ok, extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ name, ok, ms: Date.now() - started, output: extra ? output + '\n' + extra : output });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree('SIGTERM');
      /* 5s 后强杀整组；之后不等 close（孙进程可能仍握着 pipe），直接以失败结算。 */
      setTimeout(() => { killTree('SIGKILL'); settle(false, '[test-parallel] 超时 ' + Math.round(TIMEOUT_MS / 1000) + 's 未结束，已强制终止整组（TEST_SUITE_TIMEOUT_MS 可调）'); }, 5000).unref();
    }, TIMEOUT_MS);
    child.on('error', error => settle(false, String(error?.stack || error)));
    child.on('close', code => settle(!timedOut && code === 0, ''));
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
