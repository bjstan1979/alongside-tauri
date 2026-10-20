'use strict';
/* 资料原件外置：BLOB → references/<id>、旧库迁移、读取兼容与删除清理。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { installReferences } = require('../../alongside-references.js');
const { PNG } = require('../reference-fixtures.cjs');

function setup(root, legacy) {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE notes(note_uid TEXT,user TEXT,bookshelf_uid TEXT);INSERT INTO notes VALUES('n1','owner','s1');");
  if (legacy) {
    db.exec('CREATE TABLE reference_assets (id TEXT PRIMARY KEY,user TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,original BLOB NOT NULL,document TEXT,created_at TEXT DEFAULT (datetime(\'now\',\'localtime\')));');
    db.prepare('INSERT INTO reference_assets(id,user,name,kind,mime,size,original) VALUES(?,?,?,?,?,?,?)').run(legacy.id, 'owner', '旧资料.md', 'md', 'text/markdown', legacy.bytes.length, legacy.bytes);
  }
  const routes = new Map();
  installReferences({ db, root, route: (m, p, h) => routes.set(m + ' ' + p, h), readBody: async req => JSON.stringify(req), json: (res, status, data) => ({ status, data }) });
  const api = (method, suffix, body = {}) => {
    const u = new URL('http://test/api/references' + suffix);
    const res = { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(bytes) { return { status: this.status, headers: this.headers, bytes }; } };
    return routes.get(method + ' ' + u.pathname)({ USER: 'owner', u, req: body, res });
  };
  return { db, api };
}

test('新资料原件写入文件、数据库只留路径，读取/删除走文件', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-ref-files-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { db, api } = setup(root);
  t.after(() => db.close());
  const up = await api('POST', '/upload', { note_uid: 'n1', name: '图.png', kind: 'image', mime: 'image/png', data: PNG });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const id = up.data.reference.id;
  const row = db.prepare('SELECT length(original) len,original_path FROM reference_assets WHERE id=?').get(id);
  assert.equal(row.len, 0, 'BLOB 列必须清空');
  assert.equal(row.original_path, id);
  const file = path.join(root, 'references', id);
  assert.ok(fs.existsSync(file), '原件文件应存在');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const image = await api('GET', '/image?id=' + id);
  assert.match(image.data.dataUrl, /^data:image\/png;base64,/);
  assert.ok(image.data.dataUrl.includes(PNG.toString('base64').slice(0, 40)));
  const deleted = await api('DELETE', '', { note_uid: 'n1', id });
  assert.equal(deleted.status, 200);
  assert.equal(fs.existsSync(file), false, '删除资料应清理原件文件');
});

test('旧库 BLOB 迁移到文件，读取仍兼容未迁移行', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-ref-migrate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'ref-11111111-1111-1111-1111-111111111111';
  const { db, api } = setup(root, { id, bytes: Buffer.from('legacy-original-bytes') });
  t.after(() => db.close());
  const row = db.prepare('SELECT length(original) len,original_path FROM reference_assets WHERE id=?').get(id);
  assert.equal(row.len, 0, '启动迁移必须清空旧 BLOB');
  assert.equal(row.original_path, id);
  assert.equal(fs.readFileSync(path.join(root, 'references', id), 'utf8'), 'legacy-original-bytes');
  const read = await api('GET', '/document?id=' + id);
  assert.equal(read.status, 200);
});
