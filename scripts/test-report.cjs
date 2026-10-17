#!/usr/bin/env node
"use strict";
/* test-report：容错测试链执行器。
   package.json 的 "test" 链是唯一事实来源——本脚本解析并逐段执行，
   不复制段清单。与旧链（&&，一段挂全断、挂死即永久悬挂）不同：
   - 一段失败/超时不阻断后续段（结尾统一汇总，退出码反映是否有失败）；
   - 每段硬超时（默认 300s，TEST_REPORT_TIMEOUT 秒可调）：spawn 独立
     进程组（detached），超时 kill(-pid) 整组回收——headless Chrome、
     bridge 子进程随组一起死，不再泄漏；
   - 每段输出仅保留尾部，失败/超时时打印现场，成功时静默。 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const REPO_ROOT = path.join(__dirname, '..');
/* 注意读 test:chain 而非 test："test" 已指向本脚本自身（npm test 入口）。
   2026-10-07 事故：误读 pkg.scripts.test 导致无限自我 spawn，进程/线程数
   2 分多钟内撑爆 herdr-server cgroup 的 pids 上限（TasksMax=23993），
   herdr panic 退出，systemd 按 KillMode=control-group 连 pi 会话一起杀光。 */
const chain = resolveChain(process.argv[2]);
if (!chain || !chain.script) {
  console.error(`test-report: package.json 缺少有效的测试链脚本（请求: ${process.argv[2] || 'test:chain'}）`);
  process.exit(2);
}
if (/test-report\.cjs/.test(chain.script)) {
  console.error(`test-report: 链 "${chain.key}" 引用了本脚本自身，拒绝执行（防递归）`);
  process.exit(2);
}

function resolveChain(name) {
  const scripts = pkg.scripts || {};
  const requested = name || process.env.TEST_CHAIN || 'test:chain';
  const candidates = [
    requested,
    requested.endsWith(':chain') ? null : `${requested}:chain`,
    requested === 'test:full' ? 'test:chain' : null,
  ].filter(Boolean);

  for (const key of candidates) {
    const val = scripts[key];
    if (typeof val === 'string' && !/test-report\.cjs/.test(val)) {
      return { key, script: val };
    }
  }
  return { key: requested, script: scripts[requested] || null };
}

function timeoutMs(value = process.env.TEST_REPORT_TIMEOUT) {
  const seconds = value === undefined ? 300 : Number(value);
  if(!Number.isFinite(seconds) || seconds <= 0 || seconds * 1000 > 2147483647)
    throw Error('TEST_REPORT_TIMEOUT must be a positive finite number within the timer range');
  return seconds * 1000;
}

/* 顶层 && 切分（引号感知；段内嵌套 && 属于子命令整体，不在此层展开） */
function segmentsOf(str) {
  const segs = []; let cur = '', q = null;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '&' && str[i + 1] === '&') { segs.push(cur.trim()); cur = ''; i++; continue; }
    cur += c;
  }
  if (cur.trim()) segs.push(cur.trim());
  return segs;
}

function runSegment(cmd, { timeout = timeoutMs(), shell = true } = {}) {
  return new Promise(resolve => {
    const t0 = Date.now();
    /* detached=true 建独立进程组：超时或收尾时 -pid 一锅端，防 Chrome/bridge 泄漏 */
    const child = spawn(cmd, { shell, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: process.env });
    let out = '', err = '';
    child.stdout.on('data', b => { out += b; if (out.length > 400000) out = out.slice(-200000); });
    child.stderr.on('data', b => { err += b; if (err.length > 400000) err = err.slice(-200000); });
    let timedOut = false, settled = false, grace;
    const killGroup = () => {
      if(!child.pid) return;
      if(process.platform === 'win32') {
        try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
      }else { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
      try { child.kill('SIGKILL'); } catch {}
    };
    const finish = (code, signal) => {
      if(settled) return;
      settled = true; clearTimeout(timer); clearTimeout(grace);
      killGroup(); // Reap this segment's descendants, never unrelated processes.
      child.stdout.destroy(); child.stderr.destroy();
      resolve({ cmd, code, signal, timedOut, ms: Date.now() - t0, out, err });
    };
    const timer = setTimeout(() => {
      timedOut = true; killGroup();
      // Escaped descendants may retain pipe handles; do not wait forever for close.
      grace = setTimeout(() => finish(null, 'SIGKILL'), 1000);
    }, timeout);
    child.on('error', e => { err += e.message; finish(1, null); });
    child.on('exit', (code, signal) => {
      killGroup();
      grace = setTimeout(() => finish(code, signal), 1000);
    });
    child.on('close', finish);
  });
}

function tail(s, n) {
  const lines = s.split('\n').filter(l => l.trim());
  return lines.slice(-n).join('\n');
}

const fmtS = ms => (ms / 1000).toFixed(1) + 's';

// Cleanup is scoped to groups spawned by runSegment. A matching command name
// and cwd cannot prove ownership, so never sweep existing user processes.
module.exports = { segmentsOf, runSegment, timeoutMs, resolveChain };
if(require.main === module) (async () => {
  const SEGMENT_TIMEOUT_MS = timeoutMs();
  const segs = segmentsOf(chain.script);
  console.log(`test-report (${chain.key}): ${segs.length} 段，每段硬超时 ${SEGMENT_TIMEOUT_MS / 1000}s（TEST_REPORT_TIMEOUT 可调）`);
  const results = [];
  for (let i = 0; i < segs.length; i++) {
    const cmd = segs[i];
    process.stdout.write(`▶ [${i + 1}/${segs.length}] ${cmd}\n`);
    const r = await runSegment(cmd);
    results.push(r);
    if (r.timedOut) {
      console.log(`✗ 超时 [${i + 1}/${segs.length}] ${cmd}（>${fmtS(r.ms)}，进程组已回收）`);
      console.log('--- stdout 尾部 ---\n' + (tail(r.out, 40) || '(空)'));
      console.log('--- stderr 尾部 ---\n' + (tail(r.err, 40) || '(空)'));
    } else if (r.code !== 0) {
      console.log(`✗ 失败 [${i + 1}/${segs.length}] ${cmd}（exit=${r.code}${r.signal ? ' signal=' + r.signal : ''}，${fmtS(r.ms)}）`);
      console.log('--- stdout 尾部 ---\n' + (tail(r.out, 40) || '(空)'));
      console.log('--- stderr 尾部 ---\n' + (tail(r.err, 40) || '(空)'));
    } else {
      console.log(`✓ [${i + 1}/${segs.length}] ${fmtS(r.ms)}`);
    }
  }
  const failed = results.filter(r => !r.timedOut && r.code !== 0);
  const timedOut = results.filter(r => r.timedOut);
  const totalMs = results.reduce((s, r) => s + r.ms, 0);
  console.log('\n===== test-report 汇总 =====');
  console.log(`段数 ${results.length}：通过 ${results.length - failed.length - timedOut.length}，失败 ${failed.length}，超时 ${timedOut.length}；总耗时 ${fmtS(totalMs)}`);
  if (failed.length || timedOut.length) {
    console.log('需重跑的段：');
    for (const r of [...timedOut, ...failed]) console.log('  ' + r.cmd);
    process.exitCode = 1;
  } else {
    console.log('全部通过');
  }
})().catch(e => { console.error('test-report 自身异常：', e); process.exit(2); });
