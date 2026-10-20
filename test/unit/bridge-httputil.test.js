"use strict";
/* alongside-bridge-httputil 单测：这些是纯函数与可注入的流协议，不需要起桥接。
   覆盖目标（原覆盖率 28.6%，112 行里大部分分支从未执行）：
     - humanBytes 的三档换算（4KB/8KB 上限曾被显示成 "0MB 上限"）
     - literalLike 的 LIKE 转义（用户搜索词含 % 或 _ 时不能被当通配符）
     - clampLimit 的钳制与回退
     - json() 的错误码补齐与不覆盖既有 code
     - teardownAfterAbort 的 Content-Length 完整性 + Connection: close + flush 后销毁
     - readBody 的 413 超限、408 空闲/总超时、UTF-8 跨 chunk、json 模式、/api/logs 数组白名单
   这些路径原本只能靠起真实桥接跑 E2E，失败信息也远不如这里具体。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const createHttpUtil = require("../../alongside-bridge-httputil.js");

const { HttpError, CAS_MISS, humanBytes, literalLike, clampLimit, json, teardownAfterAbort, readBody } = createHttpUtil();

/* 伪造 IncomingMessage：可控地发数据、结束、报错。 */
function fakeRequest({ url = "/api/x" } = {}) {
  const req = new EventEmitter();
  req.url = url;
  req.pushed = [];
  req.abortedBody = false;
  req.push = chunk => req.emit("data", Buffer.from(chunk));
  req.finish = () => req.emit("end");
  return req;
}

/* 伪造 ServerResponse：记录 writeHead/end，并在 end 回调里真正调用回调。 */
function fakeResponse() {
  const res = new EventEmitter();
  res.headers = null;
  res.body = "";
  res.destroyed = false;
  res.req = { destroyed: false, destroy() { this.destroyed = true; } };
  res.socket = { destroyed: false, destroy() { this.destroyed = true; } };
  res.writeHead = (code, headers) => { res.status = code; res.headers = headers; };
  res.end = (body, callback) => { res.body = body || ""; if (callback) callback(); return res; };
  return res;
}

test("humanBytes 三档换算：小上限不能显示成 0MB", () => {
  assert.equal(humanBytes(4096), "4KB");
  assert.equal(humanBytes(8 * 1024), "8KB");
  assert.equal(humanBytes(1024 * 1024), "1MB");
  assert.equal(humanBytes(140 * 1024 * 1024), "140MB");
  assert.equal(humanBytes(512), "512B");
  assert.equal(humanBytes(100), "100B");
  /* 回归：4KB 曾被写成 "0MB 上限"，对着报错排查的人看不出是哪个上限。 */
  assert.doesNotMatch(humanBytes(4096), /0MB/);
});

test("literalLike 转义 % 和 _，防止用户搜索词被当通配符", () => {
  assert.equal(literalLike("笔记"), "%笔记%");
  assert.equal(literalLike("50%"), "%50\\%%");
  assert.equal(literalLike("a_b"), "%a\\_b%");
  assert.equal(literalLike("100%_off"), "%100\\%\\_off%");
  /* 反斜杠本身也要转义，否则 \_ 会被 SQLite 当成字面反斜杠。 */
  assert.equal(literalLike("a\\b"), "%a\\\\b%");
});

test("clampLimit 钳制到 [1, max]，非法值回退", () => {
  assert.equal(clampLimit("10", 20, 100), 10);
  assert.equal(clampLimit("0", 20, 100), 1);
  assert.equal(clampLimit("-5", 20, 100), 1);
  assert.equal(clampLimit("999", 20, 100), 100);
  assert.equal(clampLimit(undefined, 20, 100), 20);
  assert.equal(clampLimit("abc", 20, 100), 20);
  assert.equal(clampLimit("3.9", 20, 100), 3);
});

test("json() 给错误响应补 code，但不覆盖调用方已有的 code", () => {
  const res = fakeResponse();
  json(res, 400, { error: "内容无效" });
  assert.equal(res.status, 400);
  assert.equal(res.headers["Content-Type"], "application/json; charset=utf-8");
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
  assert.deepEqual(JSON.parse(res.body), { error: "内容无效", code: "bad_request" });

  const keep = fakeResponse();
  json(keep, 409, { error: "冲突", code: "custom_conflict" });
  assert.equal(JSON.parse(keep.body).code, "custom_conflict", "调用方显式 code 优先");

  const ok = fakeResponse();
  json(ok, 200, { ok: true });
  assert.deepEqual(JSON.parse(ok.body), { ok: true }, "成功响应不补 code");
});

test("teardownAfterAbort 保证客户端能完整读到 413 再关连接", () => {
  const res = fakeResponse();
  teardownAfterAbort(res, 413, { error: "请求体超过 4KB 上限" });
  assert.equal(res.status, 413);
  assert.equal(res.headers.Connection, "close");
  /* Content-Length 必须与真实字节数一致：销毁 socket 前客户端要靠它读全 body。 */
  assert.equal(Number(res.headers["Content-Length"]), Buffer.byteLength(res.body));
  assert.match(JSON.parse(res.body).error, /4KB/);
  /* flush 之后才销毁：探针实测这是客户端仍能读到状态码的前提。 */
  assert.equal(res.socket.destroyed, true);
  assert.equal(res.req.destroyed, true);
});

test("teardownAfterAbort 对无 code 的错误对象补 code", () => {
  const res = fakeResponse();
  teardownAfterAbort(res, 408, { error: "超时" });
  assert.equal(JSON.parse(res.body).code, "timeout");   /* alongside-contracts 里 408 → timeout */
});

test("readBody：正常 JSON 对象返回原始字符串；json 模式返回已解析值", async () => {
  for (const jsonMode of [false, true]) {
    const req = fakeRequest();
    const pending = readBody(req, 4096, { json: jsonMode });
    req.push('{"a":1}');
    req.finish();
    const value = await pending;
    if (jsonMode) assert.deepEqual(value, { a: 1 });
    else assert.equal(value, '{"a":1}');
  }
});

test("readBody：空 body 返回空字符串 / null", async () => {
  for (const jsonMode of [false, true]) {
    const req = fakeRequest();
    const pending = readBody(req, 4096, { json: jsonMode });
    req.push("   ");
    req.finish();
    assert.equal(await pending, jsonMode ? null : "   ");
  }
});

test("readBody：多字节 UTF-8 跨 chunk 不被截坏", async () => {
  const req = fakeRequest();
  const pending = readBody(req, 4096);
  const full = Buffer.from(JSON.stringify({ text: "中文内容测试" }), "utf8");
  /* 逐字节切开：任何按 chunk 单独解码的实现都会在这里产生替换字符。 */
  for (const byte of full) req.push(Buffer.from([byte]));
  req.finish();
  assert.equal(JSON.parse(await pending).text, "中文内容测试");
});

test("readBody：超过上限抛 413 并标记 abortedBody", async () => {
  const req = fakeRequest();
  const pending = readBody(req, 4096);
  req.push("x".repeat(5000));
  await assert.rejects(pending, error => {
    assert.equal(error.status, 413);
    assert.match(error.message, /4KB/);
    assert.equal(req.abortedBody, true, "中央错误处理器靠这个标记发 413 + 关连接");
    return true;
  });
});

test("readBody：只接受 JSON 对象，数组仅 /api/logs 放行", async () => {
  const reject = async (payload, url) => {
    const req = fakeRequest({ url });
    const pending = readBody(req, 4096, { json: true });
    req.push(payload);
    req.finish();
    await assert.rejects(pending, error => { assert.equal(error.status, 400); return true; });
  };
  await reject("[1,2,3]");
  await reject('"just a string"');
  await reject("123");
  await reject("null");
  await reject("[null]", "/api/logs");
  await reject("[[1]]", "/api/logs");

  const req = fakeRequest({ url: "/api/logs" });
  const pending = readBody(req, 4096, { json: true });
  req.push('[{"level":"ERR"}]');
  req.finish();
  assert.deepEqual(await pending, [{ level: "ERR" }]);
});

test("readBody：非法 JSON 抛错而不是静默返回空", async () => {
  const req = fakeRequest();
  const pending = readBody(req, 4096);
  req.push("{not json");
  req.finish();
  await assert.rejects(pending, error => error instanceof SyntaxError);
});

test("readBody：流错误原样抛出", async () => {
  const req = fakeRequest();
  const pending = readBody(req, 4096);
  req.emit("error", new Error("socket hang up"));
  await assert.rejects(pending, /socket hang up/);
});

test("readBody：空闲超时抛 408 并标记 abortedBody", async () => {
  /* 用 1 秒下限（BODY_IDLE_MS 的下限是 1000ms）验证真实计时器路径。 */
  const previous = process.env.ALONGSIDE_BODY_IDLE_MS;
  process.env.ALONGSIDE_BODY_IDLE_MS = "1000";
  try {
    const fresh = createHttpUtil();
    const req = fakeRequest();
    const pending = fresh.readBody(req, 4096);
    req.push('{"partial":');           // 有数据但不再继续
    await assert.rejects(pending, error => {
      assert.equal(error.status, 408);
      assert.match(error.message, /读取超时/);
      assert.equal(req.abortedBody, true);
      return true;
    });
  } finally {
    if (previous === undefined) delete process.env.ALONGSIDE_BODY_IDLE_MS;
    else process.env.ALONGSIDE_BODY_IDLE_MS = previous;
  }
});

test("readBody：超限之后再来的数据不再进内存（监听器已摘除）", async () => {
  const req = fakeRequest();
  const pending = readBody(req, 1024);
  req.push("x".repeat(2048));
  await assert.rejects(pending, error => error.status === 413);
  assert.equal(req.listenerCount("data"), 0, "放弃后必须摘掉 data 监听，否则剩余上传流继续被吞进内存");
  /* 后续数据不应抛出未处理异常。 */
  req.push("y".repeat(4096));
  req.finish();
});

test("HttpError 自动补 code，CAS_MISS 是唯一的 symbol 标记", () => {
  const error = new HttpError(404, "没找到");
  assert.equal(error.status, 404);
  assert.equal(error.message, "没找到");
  assert.equal(error.code, "not_found");
  const explicit = new HttpError(400, "自定义", { code: "my_code", extra: 1 });
  assert.equal(explicit.code, "my_code");
  assert.equal(explicit.extra, 1);
  assert.equal(typeof CAS_MISS, "symbol");
  assert.equal(CAS_MISS.toString(), "Symbol(cas-miss)");
});
