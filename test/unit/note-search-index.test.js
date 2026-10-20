'use strict';
/* 笔记 FTS5 索引：回填、后续写入触发器、中文子串匹配、删除同步与短查询回落。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNoteSearch, rrfMerge } = require('../../alongside-search-index.js');

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE state(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE notes(user TEXT,note_uid TEXT,title TEXT,content_md TEXT);
    CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,title TEXT,content_md TEXT);`);
  db.prepare('INSERT INTO notes VALUES(?,?,?,?)').run('owner', 'n1', '红楼梦随笔', '贾宝玉初见林黛玉，说这个妹妹我曾见过的。');
  db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?,?)').run('owner', 'n1', 'p-2', 2, '第二页', '机器学习里的注意力机制与神经网络。');
  return { db, search: createNoteSearch({ db }) };
}

test('回填旧数据：第 1 页与后续页都可检索', () => {
  const { db, search } = fixture();
  try {
    assert.equal(search.ready, true);
    const hit = search.search('owner', '林黛玉', 10);
    assert.equal(hit.length, 1);
    assert.equal(hit[0].note_uid, 'n1');
    assert.equal(hit[0].page_id, 'page-1');
    assert.match(hit[0].snippet, /林黛玉/);
    const page = search.search('owner', '注意力机制', 10);
    assert.equal(page[0].page_id, 'p-2');
    assert.match(page[0].snippet, /注意力机制/);
  } finally { db.close(); }
});

test('后续写入/更新/删除由触发器同步', () => {
  const { db, search } = fixture();
  try {
    db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?,?)').run('owner', 'n1', 'p-3', 3, '第三页', '新增一段关于木石前盟的考据。');
    assert.equal(search.search('owner', '木石前盟', 10)[0].page_id, 'p-3');
    db.prepare("UPDATE notes SET content_md='改写成甄士隐与贾雨村。' WHERE note_uid='n1'").run();
    assert.equal(search.search('owner', '甄士隐', 10)[0].note_uid, 'n1');
    assert.equal(search.search('owner', '林黛玉', 10).length, 0, '更新后旧内容不应再命中');
    db.prepare("DELETE FROM note_pages WHERE page_id='p-3'").run();
    assert.equal(search.search('owner', '木石前盟', 10).length, 0);
    db.prepare("DELETE FROM notes WHERE note_uid='n1'").run();
    assert.equal(search.search('owner', '甄士隐', 10).length, 0);
  } finally { db.close(); }
});

test('短查询（<3 字）返回 null，交给 LIKE 回落', () => {
  const { db, search } = fixture();
  try {
    assert.equal(search.search('owner', '林', 10), null);
    assert.equal(search.search('owner', '   ', 10), null);
  } finally { db.close(); }
});


test('混合检索 RRF：同时命中字面与语义的笔记排在单路命中之前，且按页去重', () => {
  const literal = [
    { note_uid: 'n1', page_id: 'page-1', ref: '字面一', snippet: '甲' },
    { note_uid: 'n2', page_id: 'page-1', ref: '字面二', snippet: '乙' },
  ];
  const semantic = [
    { note_uid: 'n3', note_title: '语义三', snippet: '丙', score: 0.9 },
    { note_uid: 'n2', page_id: 'page-1', note_title: '字面二', snippet: '乙', score: 0.8 },
  ];
  const merged = rrfMerge(literal, semantic, { limit: 10 });
  assert.equal(merged.length, 3);
  assert.equal(merged[0].note_uid, 'n2');
  assert.deepEqual(merged[0].sources.sort(), ['fts', 'semantic']);
  assert.equal(merged[0].ref, '字面二');
  const semanticOnly = merged.find(row => row.note_uid === 'n3');
  assert.equal(semanticOnly.semantic, true);
  assert.deepEqual(semanticOnly.sources, ['semantic']);
  const pages = rrfMerge(
    [{ note_uid: 'n1', page_id: 'page-1', snippet: '一' }],
    [{ note_uid: 'n1', page_id: 'p-2', snippet: '二' }],
  );
  assert.equal(pages.length, 2, '不同页不能被合并成一条');
});

test('文件库回填走 worker：主线程先回落 LIKE，后台完成后 FTS 可用', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-fts-worker-'));
  const dbPath = path.join(dir, 'alongside.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE state(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE notes(user TEXT,note_uid TEXT,title TEXT,content_md TEXT);
    CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,title TEXT,content_md TEXT);`);
  db.prepare('INSERT INTO notes VALUES(?,?,?,?)').run('owner', 'n-worker', '后台回填', '这是一段后台回填的正文。');
  const search = createNoteSearch({ db });
  try {
    assert.equal(search.ready, true);
    assert.equal(search.search('owner', '后台回填', 10), null, '回填期间必须回落到 LIKE');
    assert.equal(await search.whenReady(), true);
    const hit = search.search('owner', '后台回填', 10);
    assert.equal(hit.length, 1);
    assert.equal(hit[0].note_uid, 'n-worker');
  } finally { search.close?.(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
