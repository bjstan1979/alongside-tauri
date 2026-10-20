#!/usr/bin/env node
"use strict";
/* test-report：容错测试链执行器。
   package.json 的 "test" 链是唯一事实来源——本脚本解析并逐段执行，
   不复制段清单。与旧链（&&，一段挂全断、挂死即永久悬挂）不同：
   - 一段失败/超时不阻断后续段（结尾统一汇总，退出码反映是否有失败）；
   - 每段硬超时（默认 300s，TEST_REPORT_TIMEOUT 秒可调）：spawn 独立
     进程组（detached），通过 IPC 登记嵌套运行器的独立组，超时或
     SIGINT/SIGTERM 时先 TERM 再 KILL，仅回收本段拥有的进程；
   - 每段输出仅保留尾部，失败/超时时打印现场，成功时静默。 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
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

/* 段超时的默认值按链而定（TEST_REPORT_TIMEOUT 覆盖，不走 shell 前缀，Windows 上同样生效）。
   重构后一段不再是「一个回归脚本」而是「一个域」（最多 13 个套件），300s 会误杀正常运行的域；
   真正的挂起检测下沉到更紧的两层：run-tests.cjs 单目标 20 分钟、test/_domain.js 单套件 300s，
   两层都按进程组回收。本层只做最后兜底，所以放宽到 30 分钟（快档/冒烟档仍保持 10 分钟）。 */
const CHAIN_TIMEOUT_S = { 'test:chain': 1800 };
function timeoutMs(value = process.env.TEST_REPORT_TIMEOUT, chainKey) {
  const fallback = CHAIN_TIMEOUT_S[chainKey] || 600;
  const seconds = value === undefined ? fallback : Number(value);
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

const activeSegments = new Set();
const ownerAcks = new Map();
let ownerSequence = 0;
let interrupted = false;
function ownerMessage(message) {
  const resolve = ownerAcks.get(message?.runnerAck);
  if (resolve) { ownerAcks.delete(message.runnerAck); resolve(); }
}
function registerWithOwner(pid) {
  if (!process.env.ALONGSIDE_TEST_OWNER || !process.send || !process.connected) return Promise.resolve();
  const request = `${process.pid}:report:${++ownerSequence}`;
  return new Promise((resolve, reject) => {
    ownerAcks.set(request, resolve);
    process.send({ runnerGroup: pid, request }, error => {
      if (error) { ownerAcks.delete(request); reject(error); }
    });
  });
}
function interrupt(signal) {
  if (interrupted) return;
  interrupted = true;
  const code = signal === 'SIGINT' ? 130 : 143;
  Promise.all([...activeSegments].map(stop => stop(null, signal))).then(() => process.exit(code));
}
const onInt = () => interrupt('SIGINT');
const onTerm = () => interrupt('SIGTERM');
function listenForOwnership() {
  if (activeSegments.size) return;
  process.on('message', ownerMessage);
  process.channel?.unref();
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
}
function releaseOwnership() {
  if (activeSegments.size) return;
  process.removeListener('message', ownerMessage);
  process.removeListener('SIGINT', onInt);
  process.removeListener('SIGTERM', onTerm);
  ownerAcks.clear();
}

function runSegment(cmd, { timeout = timeoutMs(), shell = true } = {}) {
  return new Promise(resolve => {
    const t0 = Date.now();
    listenForOwnership();
    // Node runners inherit the shell's IPC descriptor and register detached
    // groups before starting suites. Preserve separate stdout/stderr streams.
    const child = spawn(cmd, { shell, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      detached: process.platform !== 'win32', env: { ...process.env, ALONGSIDE_TEST_OWNER: '1' } });
    const groups = new Set();
    let out = '', err = '';
    child.stdout.on('data', b => { out += b; if (out.length > 400000) out = out.slice(-200000); });
    child.stderr.on('data', b => { err += b; if (err.length > 400000) err = err.slice(-200000); });
    let timedOut = false, settled = false;
    let finished;
    const done = new Promise(r => { finished = r; });
    const killGroups = signal => {
      for (const pid of groups) {
        if (process.platform === 'win32') {
          try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 500 }); } catch {}
        } else { try { process.kill(-pid, signal); } catch {} }
      }
    };
    const finish = (code, signal) => {
      if (settled) return done;
      settled = true; clearTimeout(timer);
      killGroups('SIGTERM');
      // Exit, not close, starts teardown: descendants may retain the pipes.
      setTimeout(() => {
        killGroups('SIGKILL');
        setTimeout(() => {
          child.stdout.destroy(); child.stderr.destroy();
          if (child.connected) child.disconnect();
          activeSegments.delete(finish);
          releaseOwnership();
          resolve({ cmd, code, signal, timedOut, ms: Date.now() - t0, out, err });
          finished();
        }, 50);
      }, 200);
      return done;
    };
    activeSegments.add(finish);
    const timer = setTimeout(() => {
      timedOut = true; finish(null, 'SIGKILL');
    }, timeout);
    child.on('spawn', () => {
      groups.add(child.pid);
      registerWithOwner(child.pid).catch(e => { err += e.message; finish(1, null); });
    });
    child.on('message', message => {
      if (!Number.isInteger(message?.runnerGroup) || message.runnerGroup <= 0) return;
      groups.add(message.runnerGroup);
      if (settled) { killGroups('SIGKILL'); return; }
      registerWithOwner(message.runnerGroup).then(() => {
        if (!settled && child.connected) child.send({ runnerAck: message.request }, () => {});
      }, e => { err += e.message; finish(1, null); });
    });
    child.on('error', e => { err += e.message; finish(1, null); });
    child.on('exit', finish);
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
  const SEGMENT_TIMEOUT_MS = timeoutMs(undefined, chain.key);
  const segs = segmentsOf(chain.script);
  console.log(`test-report (${chain.key}): ${segs.length} 段，每段硬超时 ${SEGMENT_TIMEOUT_MS / 1000}s（TEST_REPORT_TIMEOUT 可调）`);
  const results = [];
  for (let i = 0; i < segs.length; i++) {
    if (interrupted) break;
    const cmd = segs[i];
    process.stdout.write(`▶ [${i + 1}/${segs.length}] ${cmd}\n`);
    const r = await runSegment(cmd, { timeout: SEGMENT_TIMEOUT_MS });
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
