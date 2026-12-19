"use strict";
/* alongside-bookshelves.js 的直接单元测试（原行覆盖率 17.6%）。
   该模块的所有导出函数都显式接受 db 参数，因此用 node:sqlite 内存库即可覆盖
   catalog / listShelfSessions / deleteShelfSession 的会话归属、版本 CAS、
   级联清理路径，而不必为每个用例起一次真实桥接进程（原 test:bookshelves
   每次拷贝全部 host 模块 + 起桥接，是 92.6s 套件里最贵的一段）。

   需要的 schema 分组：core（notes/messages/bookshelves 基表）+ bookshelves（列迁移）
   + pages（note_pages，catalog 聚合页数/字数用）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");

const { ensureSchema } = require("../../alongside-db-schema.js");
const bk = require("../../alongside-bookshelves.js");

function freshDb() {
  const db = new DatabaseSync(":memory:");
  ensureSchema(db, ["core", "bookshelves", "pages", "context"]);
  bk.ensureBookshelves(db);
  bk.ensureBookshelfSessions(db);
  return db;
}

const USER = "owner";

/* 把会话挂到书架的合法来源之一：context_scope_bindings（单用户下的会话作用域绑定）。 */
function bindScope(db, bookshelfUid, session) {
  db.prepare("INSERT INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)").run(USER, session, bookshelfUid);
}

function insertNote(db, { title = "笔记", session = "s-default", bookshelfUid = null, words = 0 }) {
  /* notes.session 是 NOT NULL：没有显式会话时用一个一次性占位会话，避免测试数据
     互相串台（session 是 listShelfSessions 的候选来源之一）。 */
  const uid = "n-" + Date.now().toString().padStart(8, "0") + "-000000-" + Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  db.prepare("INSERT INTO notes(user,note_uid,title,session,bookshelf_uid,words,content_md,created_at,updated_at,version) VALUES(?,?,?,?,?,?,?,'1','1',1)")
    .run(USER, uid, title, session, bookshelfUid, words, "");
  return uid;
}

test("createBookshelfUid / createSessionId 格式与无效日期回退", () => {
  const uid = bk.createBookshelfUid();
  assert.match(uid, /^bs-\d{8}-\d{6}-[a-f0-9]{8}$/);
  /* 空格分隔的日期串会被转成 T 再解析。 */
  const stamped = bk.createBookshelfUid("2026-10-18 12:34:56");
  assert.match(stamped, /^bs-20261018-123456-[a-f0-9]{8}$/);
  /* 无效日期不能让 uid 生成抛错或产生 NaN。 */
  for (const bad of ["not-a-date", "9999-99-99"]) {
    const fallback = bk.createBookshelfUid(bad);
    assert.match(fallback, /^bs-\d{8}-\d{6}-[a-f0-9]{8}$/, "无效日期 " + bad + " 必须回退到当前时间");
  }
  const sid = bk.createSessionId();
  assert.match(sid, /^s-\d+-[a-f0-9]{6}$/);
  assert.equal(bk.BOOKSHELF_UID.test("bs-00000000-000000-zzzzzzzz"), false, "非 hex 尾缀必须被拒绝");
});

test("catalog：书架按 updated_at 倒序，笔记聚合页数/字数且不泄漏 persona", () => {
  const db = freshDb();
  const old = bk.createBookshelfUid(), recent = bk.createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,?,'1','10',1)").run(USER, old, "旧架", "books");
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,?,'1','99',1)").run(USER, recent, "新架", "brain");
  insertNote(db, { title: "旧笔记", bookshelfUid: old, words: 100 });
  const note = insertNote(db, { title: "多页笔记", bookshelfUid: recent, words: 50 });
  /* note_pages 聚合：额外两页，共 3 页。真实列为 position/title/content_md/words。 */
  db.prepare("INSERT INTO note_pages(user,note_uid,page_id,position,title,content_md,words) VALUES(?,?,?,0,'p','',30)").run(USER, note, "page-1");
  db.prepare("INSERT INTO note_pages(user,note_uid,page_id,position,title,content_md,words) VALUES(?,?,?,1,'p2','',70)").run(USER, note, "page-2");

  const shelves = bk.catalog(db, USER);
  assert.equal(shelves.length, 2);
  assert.equal(shelves[0].bookshelf_uid, recent, "updated_at 倒序");
  assert.equal(shelves[1].bookshelf_uid, old);
  const multi = shelves[0].notes.find(n => n.note_uid === note);
  assert.equal(multi.page_count, 3, "1 主页 + 2 note_pages");
  assert.equal(multi.total_words, 50 + 30 + 70, "正文字数 + 页字数聚合");
  assert.equal(shelves[0].notes.length, 1);
  assert.equal(shelves[1].notes.length, 1);
  /* persona/profile_version 不在列表里（每架 6000 字，前端只用 agent_name）。 */
  for (const shelf of shelves) {
    assert.equal("persona" in shelf, false);
    assert.equal("profile_version" in shelf, false);
  }
});

test("catalog：LEFT JOIN 时无书架的笔记被归入 null 组不崩溃", () => {
  const db = freshDb();
  insertNote(db, { title: "孤儿笔记", bookshelfUid: null });
  const shelves = bk.catalog(db, USER);
  assert.equal(shelves.length, 0, "没有书架时目录为空，孤儿笔记不进任何组");
});

test("listShelfSessions：会话来源合并，current 排最前，上限 100", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  const session = "s-current";
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session,created_at,updated_at,version) VALUES(?,?,?,'books',?,'1','1',1)").run(USER, shelfUid, "架", session);
  const noteSession = "s-from-note";
  insertNote(db, { bookshelfUid: shelfUid, session: noteSession });
  db.prepare("INSERT INTO messages(user,session,role,text,created_at) VALUES(?,?,?,?,1)").run(USER, noteSession, "user", "笔记会话第一条");
  db.prepare("INSERT INTO messages(user,session,role,text,created_at) VALUES(?,?,?,?,2)").run(USER, session, "assistant", "当前会话预览文本");
  /* tool_calls 消息不算可见消息。 */
  db.prepare("INSERT INTO messages(user,session,role,text,tool_calls_json,created_at) VALUES(?,?,?,?,'[]',3)").run(USER, session, "assistant", "");

  const result = bk.listShelfSessions(db, USER, shelfUid);
  assert.equal(result.sessions.length, 2);
  assert.equal(result.sessions[0].session, session, "current 会话排最前");
  assert.equal(result.sessions[0].current, true);
  assert.equal(result.sessions[0].message_count, 1, "tool_calls 消息不计入可见消息");
  assert.equal(result.sessions[0].preview, "当前会话预览文本");
  assert.equal(result.sessions[1].session, noteSession);
  assert.equal(result.sessions[1].current, false);

  assert.equal(bk.listShelfSessions(db, USER, "bs-00000000-000000-00000000"), null, "不存在的书架返回 null");
});

test("listShelfSessions：多来源同一会话去重", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  const shared = "s-shared";
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session,created_at,updated_at,version) VALUES(?,?,?,'books',?,'1','1',1)").run(USER, shelfUid, "架", shared);
  insertNote(db, { bookshelfUid: shelfUid, session: shared });
  const result = bk.listShelfSessions(db, USER, shelfUid);
  assert.equal(result.sessions.length, 1, "current 来源与 note 来源指向同一会话时必须去重");
});

test("deleteShelfSession：不属于书架的会话拒绝删除（409）", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,'books','1','1',1)").run(USER, shelfUid, "架");
  assert.throws(() => bk.deleteShelfSession(db, USER, shelfUid, "s-foreign", 1), err => {
    assert.equal(err.status, 409);
    assert.match(err.message, /不属于这个书架/);
    return true;
  });
});

test("deleteShelfSession：当前会话与版本 CAS 保护", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  const current = "s-current", other = "s-other";
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session,created_at,updated_at,version) VALUES(?,?,?,'books',?,'1','1',1)").run(USER, shelfUid, "架", current);
  bindScope(db, shelfUid, other);
  db.prepare("INSERT INTO messages(user,session,role,text,created_at) VALUES(?,?,?,?,1)").run(USER, current, "user", "hi");
  db.prepare("INSERT INTO messages(user,session,role,text,created_at) VALUES(?,?,?,?,1)").run(USER, other, "user", "yo");

  /* 当前会话不能删。 */
  assert.throws(() => bk.deleteShelfSession(db, USER, shelfUid, current, 1), err => {
    assert.equal(err.status, 409);
    assert.match(err.message, /当前会话不能删除/);
    return true;
  });
  /* 版本不匹配不能删。 */
  assert.throws(() => bk.deleteShelfSession(db, USER, shelfUid, other, 99), err => {
    assert.equal(err.status, 409);
    assert.match(err.message, /其他窗口更新/);
    return true;
  });
});

test("deleteShelfSession：可删会话删除后返回剩余会话列表", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  const current = "s-stay", victim = "s-die";
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session,created_at,updated_at,version) VALUES(?,?,?,'books',?,'1','1',1)").run(USER, shelfUid, "架", current);
  bindScope(db, shelfUid, victim);
  db.prepare("INSERT INTO messages(user,session,role,text,created_at) VALUES(?,?,?,?,1)").run(USER, victim, "user", "将被删除");
  db.prepare("INSERT INTO messages(user,session,role,text,created_at) VALUES(?,?,?,?,2)").run(USER, victim, "assistant", "第二条");

  const result = bk.deleteShelfSession(db, USER, shelfUid, victim, 1);
  assert.equal(result.deleted, 2, "删除的消息数");
  assert.equal(result.sessions.some(s => s.session === victim), false, "返回的会话列表不再包含被删会话");
  /* 会话的消息确实没了。 */
  assert.equal(db.prepare("SELECT count(*) c FROM messages WHERE session=?").get(victim).c, 0);
  /* 事务回滚路径：删除后书架行还在（COMMIT 过了）。 */
  assert.equal(db.prepare("SELECT session FROM bookshelves WHERE bookshelf_uid=?").get(shelfUid).session, current);
});

test("deleteShelfSession：被笔记使用的会话先切换再删", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  const current = "s-stay", inUse = "s-in-use";
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session,created_at,updated_at,version) VALUES(?,?,?,'books',?,'1','1',1)").run(USER, shelfUid, "架", current);
  insertNote(db, { bookshelfUid: shelfUid, session: inUse });
  assert.throws(() => bk.deleteShelfSession(db, USER, shelfUid, inUse, 1), err => {
    assert.equal(err.status, 409);
    assert.match(err.message, /仍被笔记使用/);
    return true;
  });
});

test("recordShelfSession / markBookshelfTitle / shelfSession：读写闭环", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,'books','1','1',1)").run(USER, shelfUid, "架");
  /* shelfSession 返回的是会话字符串：书架不存在返回 null。 */
  assert.equal(bk.shelfSession(db, USER, "bs-00000000-000000-00000000"), null, "书架不存在返回 null");
  /* 有则返回、无则生成并落库（写路径）。 */
  const generated = bk.shelfSession(db, USER, shelfUid);
  assert.match(generated, /^s-\d+-[a-f0-9]{6}$/, "无会话时生成并落库");
  assert.equal(bk.shelfSession(db, USER, shelfUid), generated, "第二次调用返回同一会话（重启不能静默换会话）");
  /* recordShelfSession 落 canonical_session；bookshelves.session 才是 shelfSession 的读源。 */
  bk.recordShelfSession(db, USER, shelfUid, "s-manual");
  assert.equal(bk.shelfSession(db, USER, shelfUid), generated, "shelfSession 读 bookshelves.session 而非 owners 表");
});

test("ICONS 白名单被冻结，未知图标在路由层被拒", () => {
  assert.ok(bk.ICONS.includes("books"));
  assert.ok(bk.ICONS.includes("images"));
  assert.equal(bk.ICONS.includes("evil-icon"), false);
  assert.throws(() => { bk.ICONS.push("x"); }, TypeError, "白名单不可在运行时被扩");
});

test("ensureBookshelves 幂等：重复调用不报错不重复迁移", () => {
  const db = freshDb();
  bk.ensureBookshelves(db);
  bk.ensureBookshelfSessions(db);
  bk.normalizeBookshelfTitles(db);
  assert.equal(bk.catalog(db, USER).length, 0);
});

test("normalizeBookshelfTitles：多笔记同名书架改名跟随角色名", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,created_at,updated_at,version) VALUES(?,?,?,'books','1','1',1)").run(USER, shelfUid, "旧标题");
  /* 前提条件：架内 >1 篇笔记、有笔记与书架同名、有非空角色名、无 marker。 */
  insertNote(db, { title: "旧标题", bookshelfUid: shelfUid, session: "s-a" });
  insertNote(db, { title: "另一篇", bookshelfUid: shelfUid, session: "s-b" });
  db.prepare("INSERT INTO bookshelf_profiles(user,bookshelf_uid,name,persona,version) VALUES(?,?,?,'p',1)").run(USER, shelfUid, "角色名");
  bk.normalizeBookshelfTitles(db);
  const title = db.prepare("SELECT title FROM bookshelves WHERE bookshelf_uid=?").get(shelfUid).title;
  assert.equal(title, "角色名", "迁移场景：书架标题从笔记名改为角色名");
  /* marker 已落：第二次调用不会重复改名。 */
  db.prepare("UPDATE bookshelves SET title='手动改名' WHERE bookshelf_uid=?").run(shelfUid);
  bk.normalizeBookshelfTitles(db);
  assert.equal(db.prepare("SELECT title FROM bookshelves WHERE bookshelf_uid=?").get(shelfUid).title, "手动改名", "marker 防止重启后覆盖手动改名");
});

test("ensureBookshelfSessions 在覆写 notes.session 前先迁移旧书架次会话消息", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session,created_at,updated_at,version) VALUES(?,?,?,'books','','1','1',1)").run(USER, shelfUid, "Shelf");
  insertNote(db, { title: "A", bookshelfUid: shelfUid, session: "s-primary" });
  insertNote(db, { title: "B", bookshelfUid: shelfUid, session: "s-secondary" });
  db.prepare("INSERT INTO messages(user,session,role,text) VALUES(?,'s-primary','user','m1'),(?,'s-primary','user','m2')").run(USER, USER);
  db.prepare("INSERT INTO messages(user,session,role,text) VALUES(?,'s-secondary','user','orphan')").run(USER);
  bk.ensureBookshelfSessions(db);
  const rows = db.prepare("SELECT session, count(*) AS n FROM messages WHERE user=? GROUP BY session").all(USER);
  assert.deepEqual(rows.map(r => ({ session: r.session, n: r.n })), [{ session: "s-primary", n: 3 }]);
});

test("listShelfSessions 按最新消息 id 降序排列历史会话", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session,created_at,updated_at,version) VALUES(?,?,?,'books','s-cur','1','1',1)").run(USER, shelfUid, "Shelf");
  for (const s of ["s-old", "s-mid", "s-new"]) {
    db.prepare("INSERT INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)").run(USER, s, shelfUid);
  }
  db.prepare("INSERT INTO messages(user,session,role,text) VALUES(?,'s-old','user','old'),(?,'s-mid','user','mid'),(?,'s-new','user','newest')").run(USER, USER, USER);
  const res = bk.listShelfSessions(db, USER, shelfUid);
  assert.deepEqual(res.sessions.map(s => s.session), ["s-cur", "s-new", "s-mid", "s-old"]);
});

test("deleteShelfSession 允许删除超出前 100 条 UI 列表的旧书架会话", () => {
  const db = freshDb();
  const shelfUid = bk.createBookshelfUid();
  db.prepare("INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session,created_at,updated_at,version) VALUES(?,?,?,'books','s-cur','1','1',1)").run(USER, shelfUid, "Shelf");
  for (let i = 0; i < 105; i++) {
    const sid = `s-${String(i).padStart(3, "0")}`;
    db.prepare("INSERT INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)").run(USER, sid, shelfUid);
    db.prepare("INSERT INTO messages(user,session,role,text) VALUES(?,?,'user',?)").run(USER, sid, `msg-${i}`);
  }
  const listed = bk.listShelfSessions(db, USER, shelfUid);
  assert.equal(listed.sessions.length, 100);
  assert.equal(listed.sessions.some(s => s.session === "s-000"), false);
  const res = bk.deleteShelfSession(db, USER, shelfUid, "s-000", 1);
  assert.ok(res.bookshelf);
  assert.equal(db.prepare("SELECT 1 FROM context_scope_bindings WHERE user=? AND bookshelf_uid=? AND session=?").get(USER, shelfUid, "s-000"), undefined);
});
