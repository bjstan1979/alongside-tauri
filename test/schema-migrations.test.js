'use strict';
const {test, beforeEach} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const {FILES} = require('./_server-files.js');
const ROOT = path.resolve(__dirname, '..');

function fixture(name){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `alongside-schema-${name}-`));
  for(const file of FILES) fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  fs.mkdirSync(path.join(dir, 'images'));
  return dir;
}
async function bridge(dir, port){
  const child = spawn(process.execPath, [path.join(dir, 'alongside-bridge.js'), String(port)], {
    cwd: dir, env:{...process.env, ALONGSIDE_DATA_DIR:dir, ALONGSIDE_HOST:'127.0.0.1', ALONGSIDE_TOKEN:'schema-test'}, stdio:['ignore','ignore','pipe']
  });
  let stderr=''; child.stderr.on('data', chunk => { stderr += String(chunk); });
  for(let i=0;i<120;i++){
    try{ const r=await fetch(`http://127.0.0.1:${port}/api/session`); if(r.status===200 || r.status===401) return child; }catch{}
    if(child.exitCode !== null) throw new Error(`bridge exited ${child.exitCode}: ${stderr}`);
    await new Promise(r=>setTimeout(r,50));
  }
  child.kill('SIGTERM'); throw new Error(`bridge startup timeout: ${stderr}`);
}
async function stop(child){
  if(child.exitCode !== null) return;
  await new Promise(resolve=>{ child.once('exit',resolve); child.kill('SIGTERM'); });
}

test('legacy note schema upgrades UIDs, ownership and remains idempotent after restart', async t=>{
  const dir=fixture('legacy');
  const dbPath=path.join(dir,'alongside.db');
  const db=new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE notes(id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, title TEXT NOT NULL, content_md TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now'))); INSERT INTO notes(session,title,content_md) VALUES('legacy-session','旧笔记','# 旧笔记');`);
  db.close();
  const child=await bridge(dir, 24000 + Math.floor(Math.random()*500));
  t.after(()=>stop(child));
  const check=new DatabaseSync(dbPath);
  const note=check.prepare('SELECT note_uid,user,version FROM notes').get();
  assert.match(note.note_uid,/^n-/); assert.equal(note.user,'owner'); assert.equal(note.version,1);
  assert.equal(check.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND name='notes_note_uid_immutable'").get().n,1);
  assert.ok(check.prepare("SELECT 1 FROM schema_migrations WHERE id='core-identity'").get(),'身份迁移应记账');
  check.close();
  await stop(child);
  const again=await bridge(dir, 24500 + Math.floor(Math.random()*500));
  t.after(()=>stop(again));
  const reopened=new DatabaseSync(dbPath);
  assert.equal(reopened.prepare('SELECT count(*) n FROM notes').get().n,1);
  assert.equal(reopened.prepare('SELECT count(DISTINCT note_uid) n FROM notes').get().n,1);
  reopened.close();
});

test('duplicate legacy note UIDs are split without deleting dependent revisions', async t=>{
  const dir=fixture('duplicate'); const dbPath=path.join(dir,'alongside.db');
  const db=new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE notes(id INTEGER PRIMARY KEY AUTOINCREMENT, note_uid TEXT, session TEXT NOT NULL, title TEXT NOT NULL, content_md TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE note_revisions(id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, note_uid TEXT NOT NULL, seq INTEGER NOT NULL, origin TEXT NOT NULL, actor TEXT NOT NULL, content_md TEXT NOT NULL);
    INSERT INTO notes(note_uid,session,title,content_md) VALUES('dup','s1','一','# 一'),('dup','s2','二','# 二');
    INSERT INTO note_revisions(user,note_uid,seq,origin,actor,content_md) VALUES('owner','dup',1,'user','user','# 一');`);
  db.close();
  const child=await bridge(dir, 25000 + Math.floor(Math.random()*500)); t.after(()=>stop(child));
  const check=new DatabaseSync(dbPath);
  assert.equal(check.prepare('SELECT count(*) n FROM notes').get().n,2);
  assert.equal(check.prepare("SELECT count(DISTINCT note_uid) n FROM notes").get().n,2);
  assert.equal(check.prepare('SELECT count(*) n FROM note_revisions').get().n,2);
  check.close();
});
