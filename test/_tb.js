"use strict";
/* 回归脚本公共底座：token 鉴权时代的桥接令牌注入。
   用法：const __tb = require("./_tb"); 在 newPage() 之后、goto 之前 await __tb(page);
   令牌来源：环境变量 ALONGSIDE_TOKEN > 仓库根目录 .alongside-token（alongside-bridge.js 首启自动生成）。
   注入两件事：
   1. localStorage 预置令牌 → 页面内 apiFetch 自动携带（登录框不会弹出）
   2. 补丁 window.fetch：所有页内直接 fetch 桥接的调用（脚本清理逻辑等）自动带 X-Alongside-Token 头 */
const fs = require("fs");
const path = require("path");
const { modelCfg } = require("./_real-model-config");
function readToken(){
  if(process.env.ALONGSIDE_TOKEN) return process.env.ALONGSIDE_TOKEN;
  try{ return fs.readFileSync(path.join(__dirname, "..", ".alongside-token"), "utf8").trim(); }catch(e){ return ""; }
}
module.exports = async function __tb(page, token){
  await module.exports.hostHarness(page);
  if(!token) token = readToken();
  if(!token) throw new Error("未找到桥接令牌：先启动 alongside-bridge.js（自动生成 .alongside-token），或设置 ALONGSIDE_TOKEN 环境变量，或传入 token 参数");
  await page.addInitScript((t) => {
    try{ localStorage.setItem("alongside_bridge_token", t); }catch(e){}
    const orig = window.fetch;
    window.fetch = (u, o) => {
      o = o || {};
      // 仅同源（桥接）请求补令牌头；外部模型 API 带自定义头会触发 CORS 预检被拒
      const sameOrigin = typeof u === "string" ? (u.startsWith("/") || u.startsWith(location.origin)) : true;
      if(sameOrigin) o.headers = Object.assign({}, o.headers, { "X-Alongside-Token": t });
      return orig(u, o);
    };
  }, token);
};
/* The modular host has no ambient globals. Legacy regression assertions opt in
   to live getters and a small set of existing fault-injection setters only. */
module.exports.hostHarness = async function(page){
  /* 隔离性：默认掐断所有外部请求（CDN 字体/图标等），保证 document.fonts.ready
     在无外网环境（如虚拟机）也能结束、截图不悬挂。必须最先注册（playwright
     LIFO：后注册者优先），让下面的 guide 强制路由仍能命中；套件自己的 mock
     更晚注册，同样优先于本条。真实模型 API 主机豁免（T8/T9 直连模型套件）。 */
  // Host routing is a mock-suite concern, not the real-provider policy gate.
  // applyCfg/modelCfg at real entry points remains strict; ambient stale config must
  // not make deterministic mock suites fail before they can install their routes.
  let realCfg = null;
  try{ realCfg = module.exports.modelCfg(); }catch(e){ realCfg = null; }
  const modelHost = realCfg?.base ? new URL(realCfg.base).host : '';
  await page.route(/^https?:\/\//,route=>{
    const host=route.request().url().split('/')[2]||'';
    if(/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))return route.continue();
    if(modelHost&&host===modelHost)return route.continue();
    return route.abort();
  });
  // Legacy suites exercise existing users. Onboarding has its own fresh-browser
  // suite without this override; do not add test-only switches to shipped code.
  await page.route('**/api/guide',async route=>{
    if(!/^https?:/.test(route.request().url()))return route.continue();
    if(route.request().method()!=='GET')return route.continue();
    const response=await route.fetch();
    if(!response.ok())return route.fulfill({response});
    await route.fulfill({response,json:{...await response.json(),welcomed:1}});
  });
  await page.addInitScript(() => {
    window.__ALONGSIDE_TEST_HOOK__ = bindings => {
      Object.defineProperties(window, Object.getOwnPropertyDescriptors(bindings));
    };
  });
};
/* Real-test configuration only; product model choices are unaffected.
   JSON ALONGSIDE_TEST_MODEL takes precedence over the three ALONGSIDE_* vars.
   Missing variables fall back to ~/.config/alongside/test.env (0600).
   With base/key present, omitted model defaults to gpt-6.1-sol.
   glm-5.3-flash is prohibited; other explicit models remain portable.
   See docs/real-model-testing.md for schema, precedence and secret handling. */
/* 页面预置真实模型配置（alongside.cfg），使 useRealAPI() 生效 */
module.exports.applyCfg = async function(page){
  const cfg = modelCfg();
  if(!cfg) throw new Error("未找到模型配置：设置 ALONGSIDE_TEST_MODEL（JSON）或 ALONGSIDE_API_BASE/ALONGSIDE_API_KEY（模型默认 gpt-6.1-sol），\n  或写 ~/.config/alongside/test.env（0600）");
  await page.addInitScript((c) => { localStorage.setItem("alongside.cfg", JSON.stringify(c)); }, cfg);
  return cfg;
};
/* 浏览器启动统一入口：三级回退 ALONGSIDE_CHROME → /usr/bin/google-chrome → Playwright 自带 Chromium。
   修复单点硬编码 /usr/bin/google-chrome（机器间可移植性），悬挂由 Playwright launch 自身 timeout（默认 30s）
   + test-report 逐套件硬超时兜底。opts 透传 launch options（headless/args…），默认 headless:true。 */
const CHILD = require("node:child_process");
function probeChrome(p){
  try{ CHILD.execFileSync(p, ["--version"], { timeout: 8000, stdio: "ignore" }); return true; }catch(e){ return false; }
}
async function launchWith(method, opts){
  const { chromium } = require("playwright");
  const merged = { headless: true, ...opts };
  for(const p of [process.env.ALONGSIDE_CHROME, "/usr/bin/google-chrome"].filter(Boolean)){
    if(!probeChrome(p)) continue;
    try{ return await chromium[method]({ ...merged, executablePath: p }); }catch(e){ /* 探测通过但启动失败（版本/沙箱问题）→ 落到下一级 */ }
  }
  return chromium[method](merged);
}
/* 共享浏览器：test/_domain.js 的域运行器起一个浏览器服务，把 ws 端点放进 ALONGSIDE_BROWSER_WS。
   只有「默认启动参数」的请求才接入共享浏览器——带 args/headless:false 等自定义参数的套件
   需要的是另一种浏览器进程，照旧自起。接入失败（服务已退出等）同样回落到自起。
   connect() 得到的 browser.close() 只断开并回收本进程建的上下文，不会关掉共享浏览器。 */
module.exports.launchBrowser = async function(opts = {}){
  const ws = process.env.ALONGSIDE_BROWSER_WS;
  const custom = Object.keys(opts).some(k => !(k === "headless" && opts[k] !== false));
  if(ws && !custom){
    try{ return await require("playwright").chromium.connect(ws, { timeout: 30000 }); }
    catch(e){ /* 共享浏览器不可用 → 自起 */ }
  }
  return launchWith("launch", opts);
};
module.exports.launchBrowserServer = function(opts = {}){ return launchWith("launchServer", opts); };
module.exports.waitSettled = async function(page){
  await page.waitForFunction(() => window.pmView && !document.getElementById("tokModal"), null, { timeout: 20000 });
  let last = null;
  for(let i = 0; i < 30; i++){
    const cur = await page.evaluate(() => workspaceHTML());
    if(cur === last && i > 2) return true;
    last = cur;
    await page.waitForTimeout(300);
  }
  return true;
};
module.exports.modelCfg = modelCfg;
module.exports.realBridgeArgs = require("./_real-model-config").realBridgeArgs;
/* 资料抽屉的工具栏按钮是开关（再点收起）：测试里要"确保打开"而不是"点一下"，
   否则抽屉因偏好持久化已展开时，这一下会把它关掉。 */
module.exports.openMaterials = async function(page){
  if(await page.locator('#materialsPanel').isHidden()) await page.locator('#referencesBtn').click();
  await page.locator('#materialsPanel').waitFor({ state: 'visible' });
};
/* 尾部面板开关（双向链接）收在三点菜单里：测试要先展开「更多文档操作」再点。 */
module.exports.toggleTail = async function(page){
  if(!(await page.locator('.document-actions').evaluate(d=>d.open))) await page.locator('.document-actions > summary').click();
  await page.locator('#tailBtn').click();
};
