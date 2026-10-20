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

test("GET /api/companion-cares：无效/不存在 note_uid 的分支", async () => {
  const { call } = createEnv();
  const noUid = await call("GET", "/api/companion-cares", { query: "" });
  assert.equal(noUid.status, 400);
  assert.match(noUid.data.error, /有效 note_uid 必填/);
  const bad = await call("GET", "/api/companion-cares", { query: "?note_uid=garbage" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /有效 note_uid 必填/);
  const missing = await call("GET", "/api/companion-cares", { query: "?note_uid=n-20260101-000000-00000000" });
  assert.equal(missing.status, 404);
  assert.equal(missing.data.error, "笔记不存在");
});

test("POST /api/companion-cares：请求形状校验矩阵", async () => {
  const { call } = createEnv();
  const uid = "n-20260101-000000-00000000";
  const cases = [
    [null, /无效的关心事项请求/],
    [{}, /无效的关心事项请求/],
    [{ note_uid: uid, action: "nuke" }, /无效的关心事项请求/],
    [{ note_uid: uid, action: "upsert", unknown_field: 1 }, /无效的关心事项请求/],
    [{ note_uid: "bad", action: "upsert", confirmed: true }, /无效的关心事项请求/],
    [{ note_uid: uid, action: "upsert", expected_version: -1 }, /无效的关心事项请求/],
    [{ note_uid: uid, action: "delete" }, /无效的关心事项请求/, "delete 需要 care_uid"],
  ];
  for (const [body, pattern, why] of cases) {
    const r = await call("POST", "/api/companion-cares", { body });
    assert.equal(r.status, 400, why || JSON.stringify(body));
    assert.match(r.data.error, pattern);
  }
});

test("POST /api/companion-cares：upsert 的字段级校验与确认门槛", async () => {
  const { call } = createEnv();
  const uid = "n-20260101-000000-00000000";
  const base = { note_uid: uid, action: "upsert", expected_version: 0 };
  /* confirmed !== true 直接拒。 */
  assert.match((await call("POST", "/api/companion-cares", { body: { ...base, confirmed: false, title: "t" } })).data.error, /用户明确确认/);
  /* 标题必填、限长。 */
  assert.match((await call("POST", "/api/companion-cares", { body: { ...base, confirmed: true, title: "" } })).data.error, /无效的关心事项字段/);
  assert.match((await call("POST", "/api/companion-cares", { body: { ...base, confirmed: true, title: "x".repeat(201) } })).data.error, /无效的关心事项字段/);
  /* description/next_step 限长、status 白名单。 */
  assert.match((await call("POST", "/api/companion-cares", { body: { ...base, confirmed: true, title: "t", description: "x".repeat(2001) } })).data.error, /无效的关心事项字段/);
  assert.match((await call("POST", "/api/companion-cares", { body: { ...base, confirmed: true, title: "t", next_step: "x".repeat(1001) } })).data.error, /无效的关心事项字段/);
  assert.match((await call("POST", "/api/companion-cares", { body: { ...base, confirmed: true, title: "t", status: "weird" } })).data.error, /无效的关心事项字段/);
  /* source_message_id / last_mentioned_at 形状。 */
  assert.match((await call("POST", "/api/companion-cares", { body: { ...base, confirmed: true, title: "t", source_message_id: 0 } })).data.error, /无效的关心事项字段/);
  assert.match((await call("POST", "/api/companion-cares", { body: { ...base, confirmed: true, title: "t", last_mentioned_at: "2026-01-01" } })).data.error, /无效的关心事项字段/);
});

test("POST /api/companion-cares：404/409/成功 upsert 与版本递增", async () => {
  const { db, call } = createEnv();
  const shelf = createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,'books','1','1',1)").run(USER, shelf, "架");
  const note = "n-20260101-000000-00000000";
  db.prepare("INSERT INTO notes(user,note_uid,title,session,bookshelf_uid,content_md,words,created_at,updated_at,version) VALUES(?,?,?,?,?,?,0,'1','1',1)")
    .run(USER, note, "t", "s-1", shelf, "");

  /* 笔记不存在。 */
  assert.equal((await call("POST", "/api/companion-cares", { body: { note_uid: "n-20260101-000000-00000001", action: "upsert", confirmed: true, title: "t", expected_version: 0 } })).status, 404);
  /* 版本不匹配。 */
  const stale = await call("POST", "/api/companion-cares", { body: { note_uid: note, action: "upsert", confirmed: true, title: "t", expected_version: 9 } });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /重新读取/);
  /* 成功 upsert。 */
  const ok = await call("POST", "/api/companion-cares", { body: { note_uid: note, action: "upsert", confirmed: true, title: "打坐", description: "每天 10 分钟", status: "active", expected_version: 0 } });
  assert.equal(ok.status, 200);
  assert.match(ok.data.care_uid, /^care-[a-f0-9]{32}$/);
  assert.equal(ok.data.version, 1);
  /* 同 care_uid 二次保存，版本递增。 */
  const second = await call("POST", "/api/companion-cares", { body: { note_uid: note, action: "upsert", confirmed: true, title: "打坐+呼吸", care_uid: ok.data.care_uid, expected_version: 1 } });
  assert.equal(second.status, 200);
  assert.equal(second.data.version, 2);
  /* delete。 */
  const gone = await call("POST", "/api/companion-cares", { body: { note_uid: note, action: "delete", care_uid: ok.data.care_uid, expected_version: 2 } });
  assert.equal(gone.status, 200);
  assert.equal(gone.data.version, 3);
  /* 删除不存在的 care。 */
  const missing = await call("POST", "/api/companion-cares", { body: { note_uid: note, action: "delete", care_uid: "care-" + "0".repeat(32), expected_version: 3 } });
  assert.equal(missing.status, 404);
});

test("POST /api/companion-cares：care_uid 格式校验与 30 条上限", async () => {
  const { db, call } = createEnv();
  const shelf = createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,'books','1','1',1)").run(USER, shelf, "架");
  const note = "n-20260101-000000-00000000";
  db.prepare("INSERT INTO notes(user,note_uid,title,session,bookshelf_uid,content_md,words,created_at,updated_at,version) VALUES(?,?,?,?,?,?,0,'1','1',1)")
    .run(USER, note, "t", "s-1", shelf, "");

  /* 非法 care_uid。 */
  const badUid = await call("POST", "/api/companion-cares", { body: { note_uid: note, action: "upsert", confirmed: true, title: "t", care_uid: "care-xyz", expected_version: 0 } });
  assert.equal(badUid.status, 400);

  /* 塞满 30 条：直接 INSERT，避免 30 次 CAS 链。 */
  const ins = db.prepare("INSERT INTO bookshelf_cares(user,bookshelf_uid,care_uid,title,description,next_step,status,source_message_id,last_mentioned_at) VALUES(?,?,?,?,?,'','active',NULL,NULL)");
  for (let i = 0; i < 30; i++) ins.run(USER, shelf, "care-" + String(i).padStart(32, "0"), "t" + i, "");
  db.prepare("INSERT INTO bookshelf_care_versions(user,bookshelf_uid,version) VALUES(?,?,30) ON CONFLICT(user,bookshelf_uid) DO UPDATE SET version=30").run(USER, shelf);
  const full = await call("POST", "/api/companion-cares", { body: { note_uid: note, action: "upsert", confirmed: true, title: "第 31 条", expected_version: 30 } });
  assert.equal(full.status, 400);
  assert.match(full.data.error, /最多 30 条/);
});

test("POST /api/companion-cares：source_message_id 必须属于当前书架", async () => {
  const { db, call } = createEnv();
  const shelf = createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,'books','1','1',1)").run(USER, shelf, "架");
  const note = "n-20260101-000000-00000000";
  db.prepare("INSERT INTO notes(user,note_uid,title,session,bookshelf_uid,content_md,words,created_at,updated_at,version) VALUES(?,?,?,?,?,?,0,'1','1',1)")
    .run(USER, note, "t", "s-1", shelf, "");
  /* 消息属于别的会话（不属于这个书架）。 */
  db.prepare("INSERT INTO messages(user,session,role,text,created_at) VALUES(?,?,?,?,1)").run(USER, "s-foreign", "user", "外来消息");

  const r = await call("POST", "/api/companion-cares", { body: { note_uid: note, action: "upsert", confirmed: true, title: "t", source_message_id: 1, expected_version: 0 } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /不属于当前书架或已被排除/);
});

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
