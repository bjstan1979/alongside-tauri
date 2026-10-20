"use strict";
/* 端口分配：避免「listen(0) → close() → 子进程绑定」的 TOCTOU 竞态。
   旧写法在拿到端口和子进程真正 listen 之间有一个空窗；并行跑批时另一个套件的
   bridge 可能刚好占用同一端口，于是本套件要么 bind 失败（"bridge startup failed"），
   要么更糟——连到了别人的 bridge，拿到 401 而报出与真实原因无关的断言失败
   （2026-10-19 实测：test:unit 偶发「超限必须回 413，实际 HTTP/1.1 401」）。
   本 helper 每次分配前先用 bind 探测，再交给调用方；同时避开本进程已发出的租约，
   把冲突窗口从「任意时刻」压缩到「探测到绑定之间」，且同一进程内不重复发号。
   真正的跨进程竞态无法在纯用户态彻底消除，因此调用方仍应：
     1) 用 waitForBridge() 等到自己的 token 生效（而不是只要拿到 200 就算好）；
     2) 端口冲突时重试。 */
const net = require("node:net");

const leases = new Set();
const DEFAULT_ATTEMPTS = 20;

function probe(port, host) {
  return new Promise(resolve => {
    const server = net.createServer();
    const done = ok => {
      server.removeAllListeners();
      try { server.close(() => resolve(ok)); } catch { resolve(ok); }
    };
    server.once("error", () => resolve(false));
    server.once("listening", () => done(true));
    try { server.listen(port, host); } catch { resolve(false); }
  });
}

/* 拿一个当前空闲、且本进程尚未发出的端口。 */
async function freePort({ host = "127.0.0.1", attempts = DEFAULT_ATTEMPTS } = {}) {
  for (let i = 0; i < attempts; i++) {
    const candidate = await new Promise(resolve => {
      const server = net.createServer();
      server.once("error", () => resolve(null));
      server.listen(0, host, () => {
        const port = server.address().port;
        server.close(() => resolve(port));
      });
    });
    if (candidate == null || leases.has(candidate)) continue;
    if (await probe(candidate, host)) {
      leases.add(candidate);
      return candidate;
    }
  }
  throw new Error("无法分配空闲端口（连续 " + attempts + " 次都被占用）");
}

/* 轮询直到 bridge 用自己的 token 应答。只要拿到任意 HTTP 状态就算就绪的写法
   会让「连到别人的 bridge」静默通过，随后在别处以 401 形式炸开。 */
/* kind='json'（默认）用 /api/session 校验 token 真的属于这个实例；
   kind='html' 用于「只要页面能下发就好」的套件（没有鉴权接口的 fixture）。 */
async function waitForBridge({ base, token, timeoutMs = 20000, path: probePath = "/api/session", kind = "json" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      const response = await fetch(base + probePath, { signal, headers: token ? { "X-Alongside-Token": token } : {} });
      if (response.ok) {
        const body = await response.text();
        if (kind === "html") { if (/<html/i.test(body)) return true; last = "unexpected body: " + body.slice(0, 120); }
        else if (!token || body.includes('"session"') || body.includes('"instance"')) return true;
        else last = "unexpected body: " + body.slice(0, 120);
      } else last = "HTTP " + response.status;
    } catch (error) { last = error?.message || String(error); }
    const remaining = deadline - Date.now();
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(50, remaining)));
  }
  throw new Error("bridge 未在 " + timeoutMs + "ms 内就绪于 " + base + "（最后结果：" + last + "）");
}

/* 释放租约（子进程退出后调用），让后续套件可以复用该端口。 */
function release(port) { leases.delete(port); }

module.exports = { freePort, waitForBridge, release, _leases: leases };
