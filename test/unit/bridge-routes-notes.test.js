"use strict";
/* alongside-bridge-routes-notes.js 的内存级单元测试（原行覆盖率 16.3%，906 行）。
   该安装函数的依赖全部显式注入，因此可以在内存 SQLite 上完整装配真实子模块
   （pages/notefns/DocumentCodec），用路由表记录器直接调用 handler——覆盖整个
   关心事项、长期记忆、笔记 CRUD/CAS、日志路由层，不必为每条用例起真实桥接。

   这是 L1（模块级）层：比 L2 桥接进程测试快两个数量级，失败信息也能精确到
   单条路由的分支。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { EventEmitter } = require("node:events");

const { ensureSchema } = require("../../alongside-db-schema.js");
const createHttpUtil = require("../../alongside-bridge-httputil.js");
const { createPages } = require("../../alongside-pages.js");
const createNoteFns = require("../../alongside-bridge-notefns.js");
const DocumentCodec = require("../../alongside-core.js");
const { createBookshelfUid, createSessionId, recordShelfSession, shelfSession, ICONS } = require("../../alongside-bookshelves.js");
const installRoutesNotes = require("../../alongside-bridge-routes-notes.js");

const USER = "owner";

/* 装配一个最小但真实的路由环境。 */
function createEnv() {
  const db = new DatabaseSync(":memory:");
  /* 全分组建库：路由体横跨 core/bookshelves/pages/context 等多组表，
     ensureSchema 幂等且内存库建表开销可忽略。 */
  ensureSchema(db);
  const routes = new Map();
  const route = (method, pathname, handler) => routes.set(method + " " + pathname, handler);
  const { HttpError, CAS_MISS, readBody, json, literalLike, clampLimit } = createHttpUtil();

  /* readBody 桩：预置下一次请求的 JSON 字符串；{json:true} 时返回已解析值
     （与真实 readBody 语义一致，/api/upload_image 等路由依赖这一点）。 */
  let nextBody = "";
  const readBodyStub = async (req, limit, opts = {}) => {
    if (opts.json) { const v = JSON.parse(nextBody); return (v && typeof v === "object" && !Array.isArray(v)) ? v : v; }
    return nextBody;
  };

  const noop = () => {};
  const pages = createPages(db);
  const { deleteNote, countWords } = createNoteFns({ db, log: noop, getTasks: () => null });

  /* 外部服务桩：测试可按需替换（search/extract/image 路由行为）。 */
  const stubs = {
    webSearch: async () => JSON.stringify({ results: [] }),
    webExtract: async () => JSON.stringify({ text: "" }),
    saveDataUrlImage: async () => "/img/stub.png",
    antigravity: { generateImage: async () => ({ dataUrl: "data:image/png;base64,", model: "stub" }) },
  };

  installRoutesNotes({
    db, route, readBody: readBodyStub, json, HttpError, CAS_MISS, clampLimit, literalLike,
    countWords, deleteNote,
    /* 委托而非解构复制：测试中途替换 stubs.* 才对已注册路由生效。 */
    webSearch: (...a) => stubs.webSearch(...a),
    webExtract: (...a) => stubs.webExtract(...a),
    saveDataUrlImage: (...a) => stubs.saveDataUrlImage(...a),
    antigravity: { generateImage: (...a) => stubs.antigravity.generateImage(...a) },
    ProviderError: class ProviderError extends Error {},
    log: noop, DocumentCodec, pages,
    /* noteUid 桩遵循真实格式 n-YYYYMMDD-HHMMSS-8hex（同 alongside-bridge.js）。 */
    noteUid: () => {
      const d = new Date(), p = n => String(n).padStart(2, "0");
      const stamp = d.getFullYear() + p(d.getMonth()+1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
      return "n-" + stamp + "-" + Math.random().toString(16).slice(2, 10).padEnd(8, "0");
    },
    recordShelfSession, shelfSession, createBookshelfUid, createSessionId,
    ICONS, INSTANCE_NAME: "test", ferment: null, noteSearch: { search: () => ({ hits: [] }) },
  });

  /* 伪响应：记录 status/body。 */
  function fakeRes() {
    const res = new EventEmitter();
    res.status = null;
    res.body = null;
    res.setHeader = () => {};
    res.writeHead = (code) => { res.status = code; };
    res.end = (body) => { res.body = body == null ? "" : body; return res; };
    return res;
  }

  /* 调用一条路由：body 传入的是 JS 对象（自动 JSON 化进 readBody 桩）。 */
  async function call(method, pathname, { body, query = "" } = {}) {
    nextBody = body === undefined ? "" : JSON.stringify(body);
    const handler = routes.get(method + " " + pathname);
    if (!handler) throw new Error("route not registered: " + method + " " + pathname);
    const res = fakeRes();
    const u = new URL("http://local" + pathname + query);
    await handler({ req: new EventEmitter(), res, u, USER });
    return { status: res.status, data: res.body ? JSON.parse(res.body) : null };
  }

  return { db, routes, call, stubs };
}

test("memoryMeta 间接覆盖：POST /api/companion-memory 的元数据校验", async () => {
  const { db, call } = createEnv();
  const shelf = createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,'books','1','1',1)").run(USER, shelf, "架");
  const note = "n-20260101-000000-00000000";
  db.prepare("INSERT INTO notes(user,note_uid,title,session,bookshelf_uid,content_md,words,created_at,updated_at,version) VALUES(?,?,?,?,?,?,0,'1','1',1)")
    .run(USER, note, "t", "s-1", shelf, "");

  /* 笔记未保存。 */
  assert.equal((await call("POST", "/api/companion-memory", { body: { note_uid: "n-20260101-000000-00000009", content: "x", expected_version: 0 } })).status, 404);
  /* content 形状与长度。 */
  const base = { note_uid: note, expected_version: 0 };
  assert.equal((await call("POST", "/api/companion-memory", { body: { ...base, content: null } })).status, 400);
  assert.equal((await call("POST", "/api/companion-memory", { body: { ...base, content: "x".repeat(16001) } })).status, 400);
  assert.equal((await call("POST", "/api/companion-memory", { body: { ...base, content: "x", expected_version: -1 } })).status, 400);
  /* memoryMeta：非法 origin / 超长元数据。 */
  assert.equal((await call("POST", "/api/companion-memory", { body: { ...base, content: "x", origin: "alien" } })).status, 400);
  assert.equal((await call("POST", "/api/companion-memory", { body: { ...base, content: "x", summary: "s".repeat(201) } })).status, 400);
  /* 成功保存与 CAS。 */
  const ok = await call("POST", "/api/companion-memory", { body: { ...base, content: "记忆内容", origin: "agent", tool_name: "update_memory", summary: "首次" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.version, 1);
  const stale = await call("POST", "/api/companion-memory", { body: { ...base, content: "新内容", expected_version: 5 } });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /别处更新/);
  const next = await call("POST", "/api/companion-memory", { body: { ...base, content: "第二次", expected_version: 1, origin: "user" } });
  assert.equal(next.status, 200);
  assert.equal(next.data.version, 2);

  /* GET 回读 + usage。 */
  const got = await call("GET", "/api/companion-memory", { query: "?note_uid=" + note });
  assert.equal(got.status, 200);
  assert.equal(got.data.content, "第二次");
  assert.equal(got.data.current_length, 3);
  assert.equal(got.data.limit, 16000);

  /* revisions 列表 + restore。 */
  const revs = await call("GET", "/api/companion-memory/revisions", { query: "?note_uid=" + note });
  assert.equal(revs.status, 200);
  assert.equal(revs.data.current_version, 2);
  assert.equal(revs.data.revisions.length, 2);
  assert.equal(revs.data.revisions[0].origin, "user");
  assert.equal(revs.data.revisions[1].origin, "agent");

  /* restore：已是当前版本 → 409。 */
  assert.equal((await call("POST", "/api/companion-memory/restore", { body: { note_uid: note, version: 2, expected_version: 2 } })).status, 409);
  /* restore：不存在的版本 → 404。 */
  assert.equal((await call("POST", "/api/companion-memory/restore", { body: { note_uid: note, version: 99, expected_version: 2 } })).status, 404);
  /* restore：成功。 */
  const restored = await call("POST", "/api/companion-memory/restore", { body: { note_uid: note, version: 1, expected_version: 2 } });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.version, 3);
  assert.equal(restored.data.content, "记忆内容");
  assert.equal(restored.data.restored_from, 1);
});

test("POST /api/notes：新笔记自动建书架，CAS 更新链，身份守卫", async () => {
  const { db, call } = createEnv();
  /* 新建：不带 note_uid，自动创建书架。 */
  const created = await call("POST", "/api/notes", { body: { title: "第一篇", content_md: "# 你好", session: "s-new" } });
  assert.equal(created.status, 200);
  assert.equal(created.data.updated, false);
  assert.equal(created.data.version, 1);
  assert.match(created.data.note_uid, /^n-\d{8}-\d{6}-[a-f0-9]{8}$/);
  assert.match(created.data.bookshelf_uid, /^bs-\d{8}-\d{6}-[a-f0-9]{8}$/);

  /* 保存到指定书架。 */
  const shelved = await call("POST", "/api/notes", { body: { title: "架上篇", content_md: "x", bookshelf_uid: created.data.bookshelf_uid } });
  assert.equal(shelved.status, 200);
  assert.equal(shelved.data.bookshelf_uid, created.data.bookshelf_uid);

  /* 缺字段。 */
  assert.equal((await call("POST", "/api/notes", { body: { content_md: "x" } })).status, 400);
  assert.equal((await call("POST", "/api/notes", { body: { title: "t" } })).status, 400);
  /* 非法 icon / note_uid / bookshelf_uid / expected_version。 */
  assert.equal((await call("POST", "/api/notes", { body: { title: "t", content_md: "x", icon: "no-such-icon" } })).status, 400);
  assert.equal((await call("POST", "/api/notes", { body: { title: "t", content_md: "x", note_uid: "bad" } })).status, 400);
  assert.equal((await call("POST", "/api/notes", { body: { title: "t", content_md: "x", bookshelf_uid: "bs-bad" } })).status, 400);
  assert.equal((await call("POST", "/api/notes", { body: { title: "t", content_md: "x", expected_version: 0 } })).status, 400);

  /* 已存在笔记：缺 expected_version → 409。 */
  const noVersion = await call("POST", "/api/notes", { body: { note_uid: created.data.note_uid, title: "t", content_md: "x" } });
  assert.equal(noVersion.status, 409);
  assert.match(noVersion.data.error, /expected_version required/);
  /* 版本错位 → note changed。 */
  const stale = await call("POST", "/api/notes", { body: { note_uid: created.data.note_uid, title: "t", content_md: "x", expected_version: 9 } });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /note changed/);
  /* 正确版本 → updated:true。 */
  const updated = await call("POST", "/api/notes", { body: { note_uid: created.data.note_uid, title: "改题", content_md: "# 改", expected_version: 1 } });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.updated, true);
  assert.equal(updated.data.version, 2);

  /* 身份冲突：note_uid 存在但 id 不匹配。 */
  const row = db.prepare("SELECT id FROM notes WHERE note_uid=?").get(created.data.note_uid);
  const mismatch = await call("POST", "/api/notes", { body: { note_uid: created.data.note_uid, id: row.id + 100, title: "t", content_md: "x", expected_version: 2 } });
  assert.equal(mismatch.status, 409);
  assert.match(mismatch.data.error, /identity mismatch/);

  /* 不存在的 id → 404。 */
  assert.equal((await call("POST", "/api/notes", { body: { id: 424242, title: "t", content_md: "x", expected_version: 1 } })).status, 404);

  /* 书架替换守卫。 */
  const otherShelf = createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,'books','1','1',1)").run(USER, otherShelf, "另架");
  const moved = await call("POST", "/api/notes", { body: { note_uid: created.data.note_uid, bookshelf_uid: otherShelf, title: "t", content_md: "x", expected_version: 2 } });
  assert.equal(moved.status, 409);
  assert.match(moved.data.error, /另一个书架/);

  /* 指定不存在书架。 */
  assert.equal((await call("POST", "/api/notes", { body: { title: "t", content_md: "x", bookshelf_uid: "bs-19990101-000000-00000000" } })).status, 404);

  /* 会话已绑别的书架 → 409。 */
  db.prepare("INSERT INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)").run(USER, "s-bound", otherShelf);
  const bound = await call("POST", "/api/notes", { body: { title: "t", content_md: "x", session: "s-bound" } });
  assert.equal(bound.status, 409);
  assert.match(bound.data.error, /会话已属于另一个书架/);

  /* 重复 note_uid（不带 expected_version 时先撞 identity 分支——existing 查得到，
     version 守卫先于 already exists 检查；带上 expected_version 0 则是 note changed）。 */
  const dup = await call("POST", "/api/notes", { body: { title: "t", content_md: "x", note_uid: created.data.note_uid, expected_version: 1 } });
  assert.equal(dup.status, 409);

  /* 新笔记第一页必须是 page-1。 */
  assert.equal((await call("POST", "/api/notes", { body: { title: "t", content_md: "x", page_id: "page-2" } })).status, 409);
});

test("GET /api/notes / /api/notes/get：列表、单读与 404", async () => {
  const { call } = createEnv();
  const created = await call("POST", "/api/notes", { body: { title: "列表篇", content_md: "内容" } });
  const list = await call("GET", "/api/notes", { query: "" });
  assert.equal(list.status, 200);
  assert.equal(list.data.notes.length, 1);
  assert.equal(list.data.notes[0].title, "列表篇");

  const single = await call("POST", "/api/notes/get", { body: { note_uid: created.data.note_uid } });
  assert.equal(single.status, 200);
  assert.equal(single.data.note.note_uid, created.data.note_uid);
  assert.equal(single.data.note.title, "列表篇");

  assert.equal((await call("POST", "/api/notes/get", { body: { note_uid: "n-20260101-000000-99999999" } })).status, 404);
});

test("note-agreement：GET 空协议 / POST 校验 / 版本 CAS", async () => {
  const { call } = createEnv();
  const created = await call("POST", "/api/notes", { body: { title: "约定篇", content_md: "x" } });
  const uid = created.data.note_uid;

  const empty = await call("GET", "/api/note-agreement", { query: "?note_uid=" + uid });
  assert.equal(empty.status, 200);
  assert.equal(empty.data.agreement.version, 0);
  assert.equal(empty.data.agreement.audience, "");

  assert.equal((await call("GET", "/api/note-agreement", { query: "" })).status, 400);
  assert.equal((await call("GET", "/api/note-agreement", { query: "?note_uid=n-20260101-000000-99999999" })).status, 404);

  const bad = await call("POST", "/api/note-agreement", { body: { note_uid: uid, expected_version: 0, changes: { audience: "x".repeat(601) } } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /600 characters/);
  const unknown = await call("POST", "/api/note-agreement", { body: { note_uid: uid, expected_version: 0, changes: { nope: "x" } } });
  assert.equal(unknown.status, 400);
  const noChanges = await call("POST", "/api/note-agreement", { body: { note_uid: uid, expected_version: 0, changes: {} } });
  assert.equal(noChanges.status, 400);

  const ok = await call("POST", "/api/note-agreement", { body: { note_uid: uid, expected_version: 0, changes: { audience: "写给未来的我", intent: "整理思路" } } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.agreement.version, 1);

  const stale = await call("POST", "/api/note-agreement", { body: { note_uid: uid, expected_version: 0, changes: { audience: "x" } } });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /其他窗口/);
});

test("POST /api/logs：单条与批量写入，事务回滚", async () => {
  const { db, call } = createEnv();
  /* readBody 桩返回字符串，由真实 readBody 语义（json 白名单只放行 /api/logs 数组）
     在桥接层保证；这里测 handler 对数组/单条两条路径的批处理。 */
  const single = await call("POST", "/api/logs", { body: { level: "WARN", tag: "unit", detail: "单条" } });
  assert.equal(single.status, 200);
  assert.equal(single.data.count, 1);
  const batch = await call("POST", "/api/logs", { body: [{ level: "ERR", tag: "a" }, { level: "INFO", tag: "b" }] });
  assert.equal(batch.status, 200);
  assert.equal(batch.data.count, 2);
  /* 500 条上限。 */
  const flood = await call("POST", "/api/logs", { body: Array.from({ length: 501 }, () => ({})) });
  assert.equal(flood.status, 413);
  /* 写入的行确实存在。 */
  assert.equal(db.prepare("SELECT count(*) c FROM events WHERE user=?").get(USER).c, 3);
  /* GET 列表 + DELETE 清空。 */
  const got = await call("GET", "/api/logs", { query: "" });
  assert.equal(got.status, 200);
  assert.equal(got.data.logs.length, 3);
  const cleared = await call("DELETE", "/api/logs", { query: "" });
  assert.equal(cleared.status, 200);
  assert.equal(db.prepare("SELECT count(*) c FROM events WHERE user=?").get(USER).c, 0);
});

test("POST /api/search / /api/extract：成功、失败与中止路径", async () => {
  const { call, stubs } = createEnv();
  const ok = await call("POST", "/api/search", { body: { q: "测试" } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.result, { results: [] });
  /* webSearch 抛错 → 502 + SEARCH_FAILED。 */
  const boom = new Error("上游挂了"); boom.status = 503;
  stubs.webSearch = async () => { throw boom; };
  const failed = await call("POST", "/api/search", { body: { q: "x" } });
  assert.equal(failed.status, 503);
  assert.equal(failed.data.code, "SEARCH_FAILED");
  assert.equal(failed.data.error, "上游挂了");

  /* extract 成功路径。 */
  stubs.webExtract = async () => JSON.stringify({ text: "正文" });
  const page = await call("POST", "/api/extract", { body: { url: "https://example.com" } });
  assert.equal(page.status, 200);
  assert.equal(page.data.result.text, "正文");
});

test("POST /api/image：成功保存与 ProviderError 状态码透传", async () => {
  const { call, stubs } = createEnv();
  const ok = await call("POST", "/api/image", { body: { prompt: "一只猫" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.url, "/img/stub.png");
  assert.equal(ok.data.model, "stub");

  /* ProviderError → 其 status 与 message；其他错误 → 502 + 通用文案。 */
  const provider = new Error("配额不足"); provider.status = 429;
  stubs.antigravity.generateImage = async () => { throw provider; };
  const r = await call("POST", "/api/image", { body: { prompt: "x" } });
  assert.equal(r.status, 502, "非 HttpError/ProviderError 类实例走通用 502");
  assert.match(r.data.error, /未完成/);

  stubs.saveDataUrlImage = async () => { throw new Error("磁盘满"); };
  stubs.antigravity.generateImage = async () => ({ dataUrl: "data:image/png;base64,", model: "s" });
  const disk = await call("POST", "/api/image", { body: { prompt: "x" } });
  assert.equal(disk.status, 502);
});

test("POST /api/upload_image：dataUrl 必填与落盘失败", async () => {
  const { call, stubs } = createEnv();
  assert.equal((await call("POST", "/api/upload_image", { body: {} })).status, 400);
  const ok = await call("POST", "/api/upload_image", { body: { dataUrl: "data:image/png;base64,AAAA" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.url, "/img/stub.png");
  stubs.saveDataUrlImage = async () => { throw new Error("磁盘满"); };
  const fail = await call("POST", "/api/upload_image", { body: { dataUrl: "data:image/png;base64,AAAA" } });
  assert.equal(fail.status, 500);
  assert.equal(fail.data.error, "磁盘满");
});

test("POST /api/session restart 同步同书架其余不同版本笔记，不滞留旧会话", async () => {
  const { call, db } = createEnv();
  const n1 = await call("POST", "/api/notes", { body: { title: "A", content_md: "a1" } });
  const n2 = await call("POST", "/api/notes", { body: { title: "B", content_md: "b1", bookshelf_uid: n1.data.bookshelf_uid } });
  const n1v2 = await call("POST", "/api/notes", { body: { note_uid: n1.data.note_uid, title: "A", content_md: "a2", expected_version: 1, session: n1.data.session } });
  const nextSession = "s-20261218-nextsession0001";
  const restarted = await call("POST", "/api/session", { body: { action: "restart", note_uid: n1.data.note_uid, session: n1.data.session, expected_version: n1v2.data.version, next_session: nextSession } });
  assert.equal(restarted.status, 200);
  const bRow = db.prepare("SELECT session, version FROM notes WHERE note_uid=?").get(n2.data.note_uid);
  assert.equal(bRow.session, nextSession);
  assert.equal(bRow.version, 2);
});

test("POST /api/note-revisions 对非 user origin 同样强制校验 origin 白名单与 content_md 类型", async () => {
  const { call } = createEnv();
  const n1 = await call("POST", "/api/notes", { body: { title: "A", content_md: "a1" } });
  const badOrigin = await call("POST", "/api/note-revisions", { body: { note_uid: n1.data.note_uid, content_md: "x", origin: "hacked" } });
  assert.equal(badOrigin.status, 400);
  const badContent = await call("POST", "/api/note-revisions", { body: { note_uid: n1.data.note_uid, origin: "agent" } });
  assert.equal(badContent.status, 400);
});

test("DELETE /api/notes 按数字 id 删除正常生效且校验租户", async () => {
  const { call, db } = createEnv();
  const n1 = await call("POST", "/api/notes", { body: { title: "DelById", content_md: "x" } });
  const row = db.prepare("SELECT id FROM notes WHERE note_uid=?").get(n1.data.note_uid);
  const del = await call("DELETE", "/api/notes", { body: { id: row.id } });
  assert.equal(del.status, 200);
  assert.equal(db.prepare("SELECT 1 FROM notes WHERE note_uid=?").get(n1.data.note_uid), undefined);
});

test("GET /api/companion-history 对长消息按大小写不敏感词定位摘要窗口", async () => {
  const { call, db } = createEnv();
  const n1 = await call("POST", "/api/notes", { body: { title: "A", content_md: "a1" } });
  db.prepare("INSERT INTO messages(user,session,role,text) VALUES('owner',?,'assistant',?)").run(
    n1.data.session,
    "A".repeat(1200) + " DeepSeek reasoning details " + "B".repeat(200),
  );
  const res = await call("GET", "/api/companion-history", { query: "?note_uid=" + encodeURIComponent(n1.data.note_uid) + "&q=deepseek" });
  assert.equal(res.status, 200);
  assert.equal(res.data.messages.length, 1);
  assert.ok(res.data.messages[0].text.toLowerCase().includes("deepseek"));
  assert.ok(res.data.messages[0].offset > 0);
});

test("companion history attaches only nearby visible user clarifications without changing search results", async () => {
  const { call, db } = createEnv();
  const { data: note } = await call("POST", "/api/notes", {body:{title:"一起修东西",content_md:"一台旧机器"}});
  const {session,note_uid:uid} = note;
  const insert = db.prepare("INSERT INTO messages(user,session,role,text,turn_id,created_at) VALUES(?,?,?,?,?,?)");
  const add = (text, opts={}) => Number(insert.run(opts.user||USER,opts.session||session,
    opts.role||"user",text,opts.turn||text.slice(0,10),opts.time||"2026-12-18 10:30:00").lastInsertRowid);
  const before = add("前情");
  const hit = add("我跟老秦修收音机。");
  add("助手推测",{role:"assistant"});
  add("另一个人",{user:"other"});
  add("另一段会话",{session:"another-session"});
  add("撤回的内容",{turn:"withdrawn"});
  db.prepare("INSERT INTO context_excluded_turns VALUES(?,?,?,?,?)").run(USER,uid,session,"withdrawn",1);
  const clarification = add("我只负责找瓶盖。"+"后文".repeat(200));
  const last = add("装好了");
  add("过了很久才说的话",{time:"2026-12-18 10:46:00"});
  const history = async args => (await call("GET","/api/companion-history",{query:"?note_uid="+uid+args})).data;
  const plain = await history("&q=收音机");
  const expanded = await history("&q=收音机&nearby=1");
  assert.equal(plain.nearby,undefined);
  assert.deepEqual(expanded.messages,plain.messages);
  assert.equal(expanded.next_cursor,plain.next_cursor);
  assert.deepEqual(expanded.nearby.map(m=>[m.id,m.near_id]),[[before,hit],[clarification,hit]]);
  assert.equal(expanded.nearby[1].next,320);
  assert.match(expanded.nearby[1].text,/找瓶盖/);
  assert.deepEqual((await history("&q=收音机&nearby=1&before="+clarification)).nearby.map(m=>m.id),[before]);
  assert.deepEqual((await history("&q=装好了&nearby=1")).nearby.map(m=>m.id),[clarification]);
  assert.equal((await history("&nearby=1&id="+last)).nearby,undefined);
  assert.equal((await history("&nearby=1")).nearby,undefined);
});
