'use strict';
/* Off-main-thread FTS backfill. The bridge keeps serving (LIKE fallback) while
   this worker copies notes/pages into note_search under its own SQLite handle. */
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');

let db;
try {
  db = new DatabaseSync(workerData.dbPath);
  db.exec('PRAGMA busy_timeout=10000');
  const started = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM note_search;');
    const hasPage1Title = db.prepare('PRAGMA table_info(notes)').all().some(c => c.name === 'page1_title');
    const titleExpr = hasPage1Title ? "coalesce(title,'') || ' ' || coalesce(page1_title,'')" : 'title';
    db.exec(`INSERT INTO note_search(user,note_uid,page_id,title,content) SELECT user,note_uid,'page-1',${titleExpr},content_md FROM notes;`);
    const hasPages = !!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='note_pages'").get();
    if (hasPages) db.exec('INSERT INTO note_search(user,note_uid,page_id,title,content) SELECT user,note_uid,page_id,title,content_md FROM note_pages;');
    db.prepare("INSERT OR REPLACE INTO state(key,value) VALUES('note_search_v2','1')").run();
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  const rows = db.prepare('SELECT count(*) n FROM note_search').get().n;
  parentPort.postMessage({ ok: true, rows, ms: Date.now() - started });
} catch (error) {
  parentPort.postMessage({ ok: false, error: String(error?.message || error).slice(0, 500) });
} finally {
  try { db?.close(); } catch {}
}
