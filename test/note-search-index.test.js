'use strict';
/* 笔记 FTS5 索引：回填、后续写入触发器、中文子串匹配、删除同步与短查询回落。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createNoteSearch } = require('../alongside-search-index.js');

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
