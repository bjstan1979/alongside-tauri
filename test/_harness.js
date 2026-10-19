"use strict";
/* 共享测试夹具：一次调用把「临时目录 + 静态资源 + 隔离桥接 + 浏览器 + API 助手 + 清理」
   组装好，替代各套件里 100 多份复制粘贴的引导代码。

   设计取舍：
   - 静态资源默认用**符号链接**指向仓库，而不是 cpSync。实测：全量 copy 68ms/次，
     symlink 0.7ms/次；50 个套件各自复制 37MB（vendor+bn-assets）单轮约 1.8GB 纯 I/O。
     桥接的静态服务用 fs.open 读文件，符号链接对它透明（实测 css/pm/font/vendor 全 200）。
   - 端口用 _ports.freePort()（bind 探测 + 进程内租约），就绪用 waitForBridge() 校验 token，
     而不是「拿到任意 200 就算好」——后者可能连到并行套件的 bridge 并报出无关的 401。
   - 清理走 t.after()，失败路径也不会泄漏（旧代码有 60 个套件不清理，累积了 41GB）。
   - 进程退出兜底：忘记 stop() 的桥接会被 exit 钩子收掉，夹具目录一并删除；
     ALONGSIDE_TEST_KEEP=1 保留夹具、=0 连证据目录一起清（默认保留证据目录）。
     注意 SIGKILL 不触发 exit 钩子——那种情况下靠 test-parallel 的进程组终止。
   - 只做「组装」，不藏断言：调用方拿到 fs 路径、base、token、api()、page 自己断言。

   典型用法（node:test）：
     const {freePort, waitForBridge} = require('./_ports');
     test('...', async t => {
       const h = await harness.setup(t, { token: 'my-suite', seed: { guide: true }, page: true });
       await h.api('notes', { title: 'x', content_md: 'y' });
       const page = await h.openPage();
       ...
     });

   典型用法（独立脚本，自带 try/finally）：
     const h = await harness.create({ token: 'riso-ui', page: true });
     try { ... } finally { await h.close(); }
*/
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { freePort, waitForBridge } = require("./_ports");
const serverFiles = require("./_server-files");

const ROOT = path.resolve(__dirname, "..");

/* 存活登记 + 退出兜底：套件忘记 stop()（或 assert 直接终止进程、信号退出）时，
   桥接会变成孤儿继续占着端口与内存。实测一轮并行跑批后留下 29 个孤儿桥接与
   419 个夹具目录（4.6GB）。父进程退出时统一收掉；需要留现场时设 ALONGSIDE_TEST_KEEP=1。 */
const liveBridges = new Set();
const createdDirs = new Set();
let exitHookInstalled = false;
function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  const sweep = () => {
    for (const child of liveBridges) { try { child.kill("SIGKILL"); } catch { /* 已退出 */ } }
    liveBridges.clear();
    if (process.env.ALONGSIDE_TEST_KEEP === "1") return;
    for (const dir of createdDirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ } }
    createdDirs.clear();
  };
  process.once("exit", sweep);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { sweep(); process.exit(130); });
}

/* 夹具内容：默认只放「根级 alongside-* 资源 + 浏览器资产」，够绝大多数套件用。
   需要纯服务端（不拷 vendor/bn-assets）时用 kind:'server'；只需要根模块时用 kind:'modules'。 */
const KINDS = {
  full: serverFiles.ALL,             // alongside-* + bn-assets + vendor + package.json
  files: serverFiles.FILES,          // alongside-* + package.json（无资产目录）
  server: serverFiles.FILES,         // 语义别名：服务端跑得起来即可
  modules: serverFiles.ROOT_MODULES, // 只有 alongside-*.js（API 级测试）
};

/* 受管临时目录：给不走 fixtureDir 的套件（EXEMPT 的 desktop/longrun、证据目录）
   用同一个 exit 钩子登记，避免它们各自写一份清理代码或干脆不清理。
   keep:true 表示排障现场（默认保留，除非 ALONGSIDE_TEST_KEEP=0）。 */
function tempDir(prefix = "alongside-tmp-", { keep = false } = {}) {
  installExitHook();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (!keep || process.env.ALONGSIDE_TEST_KEEP === "0") createdDirs.add(dir);
  return dir;
}

/* 链接/复制夹具。默认 symlink；link:false 时退回 cpSync（少数需要写文件的场景）。 */
function materialize(target, names, { link = true } = {}) {
  fs.mkdirSync(target, { recursive: true });
  for (const name of names) {
    const source = path.join(ROOT, name);
    if (!fs.existsSync(source)) continue;
    const destination = path.join(target, name);
    if (link) {
      try { fs.symlinkSync(source, destination); continue; }
      catch { /* 某些文件系统（部分 Windows/网络盘）不支持符号链接，退回复制 */ }
    }
    fs.cpSync(source, destination, { recursive: true });
  }
}

/* 建一个夹具目录（不启桥接、不起浏览器）。 */
function fixtureDir({ kind = "full", prefix = "alongside-harness-", link = true } = {}) {
  installExitHook();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  materialize(dir, KINDS[kind] || KINDS.full, { link });
  createdDirs.add(dir);
  return dir;
}

/* 起一个隔离桥接并等到它用自己的 token 应答。
   关键：ALONGSIDE_DATA_DIR 必须指向夹具目录。不传的话桥接会把 db/token/images
   落进 cwd（也就是夹具目录），但**偏好与笔记来自哪里取决于数据目录**——漏掉这一项
   会让排障时的进程读到开发机真实数据库（实测曾把 stone 主题和真实书架读进测试）。 */
async function startBridge({ cwd, token, port, env = {}, nodeArgs = [], readyPath, readyKind = "json", timeoutMs = 20000, stdio = "ignore", probe = true }) {
  /* 铁律：ALONGSIDE_DATA_DIR 必须显式传入（本函数已强制）。
     symlink 夹具里 alongside-bridge.js 指向仓库源码，桥接的 __dirname 解析到
     真实工作区 → DATA=ROOT=工作区 → 套件会读写开发数据库（2026-10-19 实测：
     regression-cross-note/inbox 在真实库写下 4 篇笔记 + 3 个书架）。
     env 显式传值不经过 __dirname，从根上断开这条路径。 */
  /* （强制注入在下方 env 展开之后再做，防调用方 env 覆盖） */
  const { spawn } = require("node:child_process");
  const chosen = port || await freePort();
  const child = spawn(process.execPath, [...nodeArgs, path.join(cwd, "alongside-bridge.js"), String(chosen)], {
    cwd,
    env: {
      ...process.env,
      ALONGSIDE_HOST: "127.0.0.1",
      /* token 为 undefined 时不设该键：桥接回落到读 .alongside-token 文件
        （regression-audit-fixes 需要这条路径来测「启动收紧已有宽权限凭据」）。 */
      ...(token === undefined ? {} : { ALONGSIDE_TOKEN: token }),
      /* 空串必须显式覆盖：继承外层 shell 的 ALONGSIDE_TLS_* 会让桥接尝试 HTTPS 并失败。 */
      ALONGSIDE_TLS_KEY: "",
      ALONGSIDE_TLS_CERT: "",
      ALONGSIDE_HTTPS_PORT: "",
      ALONGSIDE_HTTP_DISABLED: "0",
      ...env,
      /* 铁律强制注入（放在最后：不可被调用方 env 覆盖，见上方根因说明）。 */
      ALONGSIDE_DATA_DIR: env.ALONGSIDE_DATA_DIR !== undefined ? env.ALONGSIDE_DATA_DIR : cwd,
    },
    stdio: typeof stdio === "string" ? [stdio, stdio, stdio] : stdio,
  });
  const base = "http://127.0.0.1:" + chosen;
  /* token undefined：桥接从 .alongside-token 文件读令牌（首启时生成），这里轮询
     读回同一个文件用于探活——文件由桥接启动后写出，不能在 spawn 后同步读。 */
  let probeToken = token;
  if (token === undefined) {
    const tokenPath = path.join(cwd, ".alongside-token");
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try { probeToken = fs.readFileSync(tokenPath, "utf8").trim(); if (probeToken) break; } catch { /* 尚未生成 */ }
      if (Date.now() > deadline) throw new Error("桥接未在时限内生成 .alongside-token: " + tokenPath);
      await new Promise(r => setTimeout(r, 100));
    }
  }
  /* probe:false 用于刻意关掉 HTTP 监听（ALONGSIDE_HTTP_DISABLED=1）的套件：
     此时 http 探活必然失败，由调用方用 HTTPS/证书自己判就绪。 */
  try {
    if (probe) await waitForBridge({ base, token: probeToken, timeoutMs, ...(readyPath ? { path: readyPath } : {}), kind: readyKind });
  } catch (error) {
    try { child.kill("SIGTERM"); } catch { /* 已经退出 */ }
    throw error;
  }
  /* 优雅停止：SIGTERM → 最多等 3s → SIGKILL。各套件此前各自复制这段
     （migrate/bookshelves/longrun 都是同一形状），统一在这里实现。 */
  liveBridges.add(child);
  child.once("exit", () => liveBridges.delete(child));
  const stop = async () => {
    liveBridges.delete(child);
    if (child.exitCode !== null || child.signalCode) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try { child.kill("SIGTERM"); } catch { return; }
    const escalate = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* 已退出 */ } }, 3000);
    try { await exited; } finally { clearTimeout(escalate); }
  };
  return { child, base, port: chosen, token: probeToken, stop };
}

/* 带 token 的 API 助手。默认返回解析后的 JSON，非 2xx 抛错并带上状态与正文。 */
function apiClient(base, token) {
  const call = async (route, body, options = {}) => {
    const { method, headers, expect = "json", raw = false } = options;
    const init = {
      method: method || (body === undefined ? "GET" : "POST"),
      headers: { "X-Alongside-Token": token, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(headers || {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    };
    const response = await fetch(base + "/api/" + route, init);
    if (raw) return response;
    const text = await response.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch { /* 非 JSON 响应保留原文 */ }
    if (!response.ok && !options.allowError) {
      const detail = typeof data === "string" ? data.slice(0, 300) : JSON.stringify(data).slice(0, 300);
      throw Object.assign(new Error("API " + route + " -> " + response.status + " " + detail), { status: response.status, data });
    }
    return expect === "text" ? text : data;
  };
  return call;
}

/* 浏览器：复用 Playwright 启动逻辑（Chrome → 内置 Chromium 回退）。 */
async function launchBrowser(options = {}) {
  const tb = require("./_tb");
  return tb.launchBrowser(options);
}

/* 在浏览器里开一个已完成 token 注入的页面。
   defaults: viewport 1440x960、reducedMotion reduce、阻断外部网络（可关）、注入桥接 token。 */
async function openPage(browser, { base, token, path: pagePath = "/alongside-notes.html", viewport, blockExternal = true, readyTimeout = 25000, initScript, waitSettled = true } = {}) {
  const tb = require("./_tb");
  const page = await browser.newPage({ viewport: viewport || { width: 1440, height: 960 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await tb(page, token);
  await page.addInitScript((t) => {
    localStorage.setItem("alongside.mode", "quiet");
    void t;
  }, token);
  if (initScript) await page.addInitScript(initScript);
  if (blockExternal) {
    await page.route(/^https?:\/\//, route => {
      const origin = new URL(route.request().url()).origin;
      return origin === new URL(base).origin ? route.continue() : route.abort();
    });
  }
  await page.goto(base + pagePath, { waitUntil: "domcontentloaded" });
  if (waitSettled) {
    await page.waitForFunction(
      () => window.__alongsideBN?.ready?.() && window.pmView && !document.querySelector("#tokModal"),
      null,
      { timeout: readyTimeout },
    );
  }
  page.errors = errors;
  return page;
}

/* node:test 场景：自动注册清理，返回一站式句柄。
   选项：
     token      必填，套件唯一令牌
     kind       夹具内容（full/files/server/modules）
     link       静态资源用符号链接（默认 true）
     seed       { guide:true } 直接标记引导已完成（绝大多数套件需要）
     api        额外 API 调用：[['notes', {...}], ...]
     browser    起 Playwright 浏览器
     page       起浏览器并开好页面（隐含 browser:true）
     viewport   页面视口
     env        额外环境变量
*/
async function setup(t, options = {}) {
  const {
    token, kind = "full", link = true, prefix, seed, api: seedCalls, browser: wantBrowser, page: wantPage,
    viewport, env, readyPath, readyKind, stdio, blockExternal, initScript,
  } = options;
  if (!token) throw new Error("harness.setup 需要 token");
  const dir = fixtureDir({ kind, link, prefix });
  const bridge = await startBridge({ cwd: dir, token, env, readyPath, readyKind, stdio });
  const api = apiClient(bridge.base, token);
  const cleanups = [];
  let browser = null;

  const close = async () => {
    for (const cleanup of cleanups.reverse()) { try { await cleanup(); } catch { /* 清理失败不应掩盖测试结果 */ } }
    if (browser) { try { await browser.close(); } catch { /* 浏览器可能已崩溃 */ } browser = null; }
    if (bridge.child.exitCode === null && bridge.child.signalCode === null) {
      const exited = new Promise(resolve => bridge.child.once("exit", resolve));
      try { bridge.child.kill("SIGTERM"); } catch { /* 已退出 */ }
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  if (t?.after) t.after(close);

  const handle = {
    ...bridge,
    dir,
    api,
    close,
    onCleanup(fn) { cleanups.push(fn); },
    /* 截图/指标等诊断产物：不随夹具删除（失败后要能回看），由 `npm run test:clean`
       按 TTL 统一回收；目录名带 alongside- 前缀，正是清理脚本的识别范围。 */
    /* 证据目录（截图/日志）默认保留供排障，设 ALONGSIDE_TEST_KEEP=0 时随进程清理 */
    artifacts(namespace = "alongside-artifacts-") {
      installExitHook();
      const out = fs.mkdtempSync(path.join(os.tmpdir(), namespace));
      if (process.env.ALONGSIDE_TEST_KEEP !== "0") createdDirs.delete(out);
      else createdDirs.add(out);
      console.log("Artifacts: " + out);
      return out;
    },
    async openPage(pageOptions = {}) {
      if (!browser) browser = await launchBrowser();
      return openPage(browser, { base: bridge.base, token, viewport, blockExternal, initScript, ...pageOptions });
    },
    async getBrowser() {
      if (!browser) browser = await launchBrowser();
      return browser;
    },
    /* 原始 fetch：鉴权边界测试需要「自己检查状态码」，不能被 api() 的抛错打断。
       token 传 null 表示不带令牌（验证 401），传字符串则覆盖默认令牌。 */
    raw(route, body, { token: override = token, ...init } = {}) {
      const headers = {};
      if (override) headers["X-Alongside-Token"] = override;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      return fetch(bridge.base + "/api/" + route, {
        method: init.method || (body === undefined ? "GET" : "POST"),
        headers: { ...headers, ...(init.headers || {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    },
    /* 敏感路径断言助手：根级服务端模块不允许被静态服务。 */
    serverOnlyJs: serverFiles.SERVER_ONLY_JS,
    rootModules: serverFiles.ROOT_MODULES,
  };

  if (seed?.guide !== false) { try { await api("guide", { welcomed: true }); } catch { /* 旧桥接可能没有该接口 */ } }
  for (const [route, body] of seedCalls || []) await api(route, body);
  if (wantPage) handle.page = await handle.openPage();
  else if (wantBrowser) await handle.getBrowser();

  return handle;
}

/* 独立脚本场景：不依赖 node:test，返回同样的句柄；调用方负责 close()。 */
async function create(options = {}) {
  return setup(null, options);
}

/* 响应式契约助手：14 个套件原各自复制 `scrollWidth<=innerWidth` 一行。
   集中一处，附带可读的失败信息（哪个元素溢出、溢出多少）。 */
const assert = require("node:assert/strict");
async function assertNoHorizontalOverflow(page, { label = "page", tolerance = 0 } = {}) {
  const result = await page.evaluate(() => {
    const doc = document.documentElement;
    const overflow = doc.scrollWidth - innerWidth;
    if (overflow <= 0) return { overflow, culprits: [] };
    /* 找出真正溢出的元素，失败信息才可行动。只取最右的几个，避免刷屏。 */
    const culprits = [];
    for (const element of document.querySelectorAll("body *")) {
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.right > innerWidth + 1) {
        culprits.push({
          tag: element.tagName.toLowerCase(),
          id: element.id || null,
          cls: (element.className || "").toString().slice(0, 40),
          right: Math.round(rect.right),
        });
      }
    }
    culprits.sort((a, b) => b.right - a.right);
    return { overflow, culprits: culprits.slice(0, 5) };
  });
  assert.ok(result.overflow <= tolerance,
    `${label} 出现横向溢出 ${result.overflow}px：` + JSON.stringify(result.culprits));
  return result;
}

/* freePort 也对外暴露：套件自建的 mock 服务（embedding/LLM/代理）不该再各写一遍
   net.createServer().listen(0) 探测，否则每处都在复制同一段端口竞态代码。 */
module.exports = { setup, create, fixtureDir, tempDir, materialize, startBridge, apiClient, openPage, launchBrowser, assertNoHorizontalOverflow, freePort, waitForBridge, KINDS, ROOT };
