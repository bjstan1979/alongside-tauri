"use strict";
/* 回归脚本公共底座：token 鉴权时代的桥接令牌注入。
   用法：const __tb = require("./_tb"); 在 newPage() 之后、goto 之前 await __tb(page);
   令牌来源：环境变量 ALONGSIDE_TOKEN > 仓库根目录 .alongside-token（alongside-bridge.js 首启自动生成）。
   注入两件事：
   1. localStorage 预置令牌 → 页面内 apiFetch 自动携带（登录框不会弹出）
   2. 补丁 window.fetch：所有页内直接 fetch 桥接的调用（脚本清理逻辑等）自动带 X-Alongside-Token 头 */
const fs = require("fs");
const path = require("path");
const os = require("os");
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
  const modelHost=(()=>{try{return new URL(module.exports.modelCfg().base).host;}catch(e){return '';}})();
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
/* 真实模型配置（需要模型的测试用）：只读环境变量，不依赖任何临时文件。
   - ALONGSIDE_TEST_MODEL：JSON 字符串 {"base":"…","key":"…","model":"…"}（优先）
   - 或分变量：ALONGSIDE_API_BASE / ALONGSIDE_API_KEY / ALONGSIDE_MODEL
   持久化：~/.config/alongside/test.env（0600，本文件若存在且环境变量未设时自动加载）。
   格式：export ALONGSIDE_API_BASE=… / export ALONGSIDE_API_KEY=… / export ALONGSIDE_MODEL=… */
function loadEnvFile(){
  try{
    const p = path.join(os.homedir(), ".config", "alongside", "test.env");
    for(const line of fs.readFileSync(p, "utf8").split(/\r?\n/)){
      const m = /^\s*export\s+([A-Z_]+)\s*=\s*(.*)\s*$/.exec(line);
      if(m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
    }
  }catch(e){}
}
function modelCfg(){
  loadEnvFile();
  if(process.env.ALONGSIDE_TEST_MODEL){
    try{ return JSON.parse(process.env.ALONGSIDE_TEST_MODEL); }catch(e){}
  }
  const { ALONGSIDE_API_BASE: base, ALONGSIDE_API_KEY: key, ALONGSIDE_MODEL: model } = process.env;
  return (base && key && model) ? { base, key, model } : null;
}
/* 页面预置真实模型配置（alongside.cfg），使 useRealAPI() 生效 */
module.exports.applyCfg = async function(page){
  const cfg = modelCfg();
  if(!cfg) throw new Error("未找到模型配置：设置 ALONGSIDE_TEST_MODEL（JSON）或 ALONGSIDE_API_BASE/ALONGSIDE_API_KEY/ALONGSIDE_MODEL，\n  或写 ~/.config/alongside/test.env（export ALONGSIDE_API_BASE=… 等三行）");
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
module.exports.launchBrowser = async function(opts = {}){
  const { chromium } = require("playwright");
  const merged = { headless: true, ...opts };
  for(const p of [process.env.ALONGSIDE_CHROME, "/usr/bin/google-chrome"].filter(Boolean)){
    if(!probeChrome(p)) continue;
    try{ return await chromium.launch({ ...merged, executablePath: p }); }catch(e){ /* 探测通过但启动失败（版本/沙箱问题）→ 落到下一级 */ }
  }
  return chromium.launch(merged);
};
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
