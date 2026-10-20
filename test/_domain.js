"use strict";
/* 域套件：把同一功能域的多个回归脚本收进一个文件，共享一个浏览器进程。

   结构：每个套件是一个 (require, __dirname, __filename) => {…} 函数，函数体就是原来的独立脚本，
   一字未改；三个参数把相对路径语义还原到 test/ 根目录，所以 require('./_harness')、
   path.join(__dirname,'..') 等写法照旧可用，__filename 指向套件原来的文件名（证据目录命名不变）。

   隔离不变：每个套件仍在独立子进程里执行（独立桥接、临时库、端口、process.exit 语义），
   只有浏览器进程是共享的——域运行器用 chromium.launchServer() 起一个浏览器，经
   ALONGSIDE_BROWSER_WS 交给子进程，_tb.launchBrowser() 用 connect() 接入；每个套件
   newPage() 得到自己的 BrowserContext，close() 时只断开并回收自己的上下文。
   套件自带启动参数（args、headless:false 等）或直接调用 chromium/firefox.launch 时不共享，照旧自起。

   用法：
     node test/browser/<域>.js                      跑全部套件（共享浏览器）
     node test/browser/<域>.js --suite a,b          只跑指定套件
     node test/browser/<域>.js --list               列出套件名
     node test/browser/<域>.js --suite a -- --bless 把 -- 之后的参数原样交给套件（process.argv[2…]）
   环境变量：
     TEST_SUITE_TIMEOUT_MS   单个套件硬超时（默认 300000），超时整组进程回收
     ALONGSIDE_SHARE_BROWSER=0  不共享浏览器（排查共享带来的干扰时用）
     TEST_VERBOSE=1          成功的套件也打印完整输出（只跑一个套件时默认如此） */
const path = require("node:path");
const Module = require("node:module");
const { spawn } = require("node:child_process");

const OWNER = "ALONGSIDE_TEST_OWNER";
const active = new Set();
const pendingBrowserLaunches = new Set();
let interrupted = 0;
let listening = false;
let sequence = 0;
const acknowledgements = new Map();

function positiveInteger(value, fallback, label, max = 2147483647) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > max) {
    throw new Error(`${label} must be a positive integer <= ${max}`);
  }
  return Number(value);
}

function ownershipListeners() {
  if (listening) return;
  listening = true;
  process.on("message", message => {
    if (message?.runnerAck) {
      const resolve = acknowledgements.get(message.runnerAck);
      if (resolve) { acknowledgements.delete(message.runnerAck); resolve(); }
    }
  });
  process.channel?.unref();
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
    process.on(signal, () => {
      if (interrupted) return;
      interrupted = code;
      // A pending Playwright launch owns a browser before it exposes the handle.
      // Let its own launch timeout settle before imposing the teardown deadline.
      let deadline, finished = false;
      Promise.allSettled([...pendingBrowserLaunches]).then(() => {
        if (!finished) deadline = setTimeout(() => process.exit(code), 1000);
      });
      Promise.all([...active].map(stop => stop(code))).then(() => {
        finished = true;
        clearTimeout(deadline);
        process.exit(code);
      });
    });
  }
}

function registerWithOwner(pid) {
  if (!process.env[OWNER] || !process.send || !process.connected) return Promise.resolve();
  const id = `${process.pid}:${++sequence}`;
  return new Promise((resolve, reject) => {
    acknowledgements.set(id, resolve);
    process.send({ runnerGroup: pid, request: id }, error => {
      if (error) { acknowledgements.delete(id); reject(error); }
    });
  });
}

/* Each detached group is registered with every enclosing runner before its suite
   starts. The outer owner can therefore reap nested groups even if an inner
   runner ignores TERM or dies. Completion is based on exit/error, not close:
   inherited stdio held by a grandchild must not postpone teardown. */
function ownedNodeGate() {
  // Stay in the registered process group, but let Node itself parse CLI flags.
  // Relay ownership requests/acks so detached descendants still reach every owner.
  let child;
  const relay = (target, message) => {
    if (!target?.connected) return process.exit(1);
    target.send(message, error => { if (error) process.exit(1); });
  };
  process.once("disconnect", () => process.exit(1));
  process.on("message", message => {
    if (message?.runnerStart && !child) {
      child = require("node:child_process").spawn(process.execPath,
        JSON.parse(process.env.ALONGSIDE_TEST_ARGV), {
          stdio: ["ignore", "inherit", "inherit", "ipc"],
        });
      child.on("message", message => relay(process, message));
      child.on("error", error => { console.error(error); process.exit(1); });
      child.on("exit", (code, signal) => {
        if (signal) console.error(`signal ${signal}`);
        process.exit(code ?? 1);
      });
    } else if (message?.runnerAck) relay(child, message);
  });
}

function runOwned(argv, { cwd, env = process.env, timeoutMs, verbose = false, executable = process.execPath } = {}) {
  ownershipListeners();
  if (interrupted) return Promise.resolve({ ok: false, code: interrupted, ms: 0, tail: "interrupted", timedOut: false });
  return new Promise(resolve => {
    const started = Date.now();
    const groups = new Set();
    let out = "", timedOut = false, finishing = false, timer, child;
    const collect = chunk => {
      if (verbose) process.stdout.write(chunk);
      out = (out + chunk).slice(-400000);
    };
    const kill = signal => {
      for (const pid of groups) {
        if (process.platform === "win32") {
          // taskkill /T, unlike child.kill(), includes the Windows process tree.
          const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
          killer.on("error", error => collect(`taskkill: ${error.message}`));
          const deadline = setTimeout(() => killer.kill(), 500);
          killer.on("exit", () => clearTimeout(deadline));
        } else {
          try { process.kill(-pid, signal); } catch (error) { if (error.code !== "ESRCH") collect(String(error)); }
        }
      }
    };
    let finished;
    const done = new Promise(r => { finished = r; });
    const finish = (code, error) => {
      if (finishing) return done;
      finishing = true;
      clearTimeout(timer);
      if (error) collect(String(error.message || error));
      kill("SIGTERM");
      // Keep this deadline referenced: cleanup is part of completion, not best effort.
      setTimeout(() => {
        kill("SIGKILL");
        setTimeout(() => {
          child?.stdout?.destroy(); child?.stderr?.destroy();
          if (child?.connected) child.disconnect();
          active.delete(stop);
          const result = { ok: code === 0 && !error && !timedOut, code, timedOut,
            ms: Date.now() - started, tail: out.trimEnd().split("\n").slice(-60).join("\n") };
          resolve(result); finished();
        }, 50);
      }, 200);
      return done;
    };
    const stop = code => finish(code);
    active.add(stop);
    try {
      // Nested launch is gated on the ancestor's ownership acknowledgement.
      const nested = !!env[OWNER] && !!process.send;
      const gate = `(${ownedNodeGate.toString()})()`;
      child = spawn(executable, nested ? ["-e", gate] : argv, {
        cwd, env: { ...env, [OWNER]: "1", ...(nested ? { ALONGSIDE_TEST_ARGV: JSON.stringify(argv) } : {}) },
        detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      child.stdout?.on("data", collect); child.stderr?.on("data", collect);
      child.on("message", message => {
        if (!Number.isInteger(message?.runnerGroup) || message.runnerGroup <= 0) return;
        groups.add(message.runnerGroup);
        if (finishing) { kill("SIGKILL"); return; }
        registerWithOwner(message.runnerGroup).then(() => {
          if (child.connected) child.send({ runnerAck: message.request }, () => {});
        }, error => finish(null, error));
      });
      child.on("spawn", () => {
        groups.add(child.pid);
        if (finishing) { kill("SIGKILL"); return; }
        if (nested) registerWithOwner(child.pid).then(() => {
          if (!finishing && child.connected) child.send({ runnerStart: true }, error => { if (error) finish(null, error); });
        }, error => finish(null, error));
      });
      child.on("error", error => finish(null, error));
      child.on("exit", (code, signal) => finish(code, signal ? new Error(`signal ${signal}`) : null));
      timer = setTimeout(() => { timedOut = true; finish(null, new Error("timeout")); }, timeoutMs);
    } catch (error) { finish(null, error); }
  });
}

const TEST_DIR = __dirname;
const RUN_ONE = "--run-one";

function defineDomain(mod, options, suites) {
  const names = Object.keys(suites);
  for (const name of names) {
    const s = suites[name];
    if (!s || typeof s.run !== "function" || typeof s.origin !== "string") {
      throw new Error(`${path.basename(mod.filename)}：套件 ${name} 需要 { origin, run }`);
    }
  }
  /* sources：每个套件函数体的源码文本（Function.prototype.toString）。
     门禁按套件块而不是按文件检查（夹具复用等），不需要再解析整个域文件。 */
  mod.exports = {
    suites: names,
    origins: Object.fromEntries(names.map(n => [n, suites[n].origin])),
    sources: Object.fromEntries(names.map(n => [n, String(suites[n].run)])),
    options,
  };
  if (require.main !== mod) return;            // 被 require（静态门禁读取套件表）时不执行
  const argv = process.argv.slice(2);
  if (argv[0] === RUN_ONE) {
    if (!argv[1] || (argv.length > 2 && argv[2] !== "--")) throw new Error("invalid --run-one arguments");
    return runInChild(suites, argv[1], argv.slice(2));
  }
  if (argv.length === 1 && argv[0] === "--list") { console.log(names.join("\n")); return; }
  runDomain(mod.filename, options, names, argv).then(code => { process.exitCode = code; },
    err => { console.error(err); process.exitCode = 1; });
}

/* 子进程：把执行环境还原成「node test/<origin> [参数]」后执行套件函数。 */
function runInChild(suites, name, rest) {
  const suite = suites[name];
  if (!suite) { console.error(`未知套件：${name}`); process.exit(2); }
  const origin = path.join(TEST_DIR, suite.origin);
  const dash = rest.indexOf("--");
  process.argv = [process.argv[0], origin, ...(dash >= 0 ? rest.slice(dash + 1) : [])];
  suite.run(Module.createRequire(origin), TEST_DIR, origin);
}

function pickSuites(names, argv) {
  const dash = argv.indexOf("--");
  const head = dash < 0 ? argv : argv.slice(0, dash);
  if (head.length && (head.length !== 2 || head[0] !== "--suite")) throw new Error("expected --suite <names> or --list; suite arguments require --");
  const wanted = head.length ? head[1].split(",").map(s => s.trim()) : names;
  if (!wanted.length || wanted.some(s => !s)) throw new Error("--suite requires nonempty suite names");
  const unknown = wanted.filter(w => !names.includes(w));
  if (unknown.length) throw new Error(`未知套件：${unknown.join("、")}（可用：${names.join("、")}）`);
  return wanted;
}

async function runDomain(file, options, names, argv) {
  const selected = pickSuites(names, argv);
  const dash = argv.indexOf("--");
  const passThrough = dash >= 0 ? argv.slice(dash) : [];
  const verbose = process.env.TEST_VERBOSE === "1" || selected.length === 1;
  const timeoutMs = positiveInteger(process.env.TEST_SUITE_TIMEOUT_MS, 300000, "TEST_SUITE_TIMEOUT_MS");
  ownershipListeners();
  const env = { ...process.env };
  let closeBrowser;
  if (options.browser && !env.ALONGSIDE_BROWSER_WS && env.ALONGSIDE_SHARE_BROWSER !== "0") {
    // Own the launch promise before yielding: a signal may arrive after Chromium
    // starts but before launchBrowserServer returns its BrowserServer handle.
    let closing;
    const launch = Promise.resolve().then(() => require("./_tb").launchBrowserServer({
      // Domain ownership must win over Playwright's signal-triggered process.exit.
      handleSIGINT: false, handleSIGTERM: false,
    }));
    pendingBrowserLaunches.add(launch);
    const launched = () => pendingBrowserLaunches.delete(launch);
    launch.then(launched, launched);
    closeBrowser = () => closing ||= (async () => {
      let server;
      try { server = await launch; } catch { return; }
      let timer;
      try {
        await Promise.race([
          Promise.resolve().then(() => server.close()).catch(() => {}),
          new Promise(resolve => { timer = setTimeout(resolve, 500); }),
        ]);
      } finally {
        clearTimeout(timer);
        // close() can hang or reject. Do not leave the owned browser running.
        const browser = server.process();
        if (browser && browser.exitCode === null && browser.signalCode === null) {
          try { browser.kill("SIGKILL"); } catch {}
        }
      }
    })().finally(() => active.delete(closeBrowser));
    active.add(closeBrowser);
    try {
      const server = await launch;
      if (!interrupted) env.ALONGSIDE_BROWSER_WS = server.wsEndpoint();
    } catch (e) {
      console.warn(`共享浏览器启动失败，各套件自行启动：${e.message}`);
    }
  }
  const label = path.relative(path.join(TEST_DIR, ".."), file);
  const results = [];
  try {
    for (const name of selected) {
      if (interrupted) break;
      const r = await runChild(file, name, passThrough, env, timeoutMs, verbose);
      results.push({ name, ...r });
      const secs = (r.ms / 1000).toFixed(1);
      if (r.ok) {
        console.log(`  ✓ ${name} (${secs}s)`);
      } else {
        console.log(`  ✗ ${name} ${r.timedOut ? `超时（>${timeoutMs / 1000}s）` : `退出码 ${r.code}`} (${secs}s)`);
        if (!verbose) console.log(r.tail.replace(/^/gm, "    │ "));
      }
    }
  } finally {
    if (closeBrowser) await closeBrowser();
  }
  const failed = results.filter(r => !r.ok);
  const total = (results.reduce((n, r) => n + r.ms, 0) / 1000).toFixed(1);
  console.log(`${label}：${results.length - failed.length}/${results.length} 通过（${total}s）` +
    (failed.length ? `；失败：${failed.map(r => r.name).join("、")}` : ""));
  return failed.length ? 1 : 0;
}

function runChild(file, name, passThrough, env, timeoutMs, verbose) {
  return runOwned([file, RUN_ONE, name, ...passThrough], {
    cwd: path.join(TEST_DIR, ".."), env, timeoutMs, verbose,
  });
}

module.exports = { defineDomain, runOwned, runChild, positiveInteger, pickSuites };
