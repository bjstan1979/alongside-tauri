'use strict';
const path = require('node:path');
const { Worker } = require('node:worker_threads');
/* 笔记全文索引（FTS5 trigram）：把 notes 第 1 页与 note_pages 后续页统一进一张索引表，
   搜索不再对大正文做 LIKE 全表扫描。trigram 分词支持中文子串匹配（SQLite ≥ 3.34）；
   不可用时调用方回落到原有 LIKE 路径，启动不失败。 */
function createNoteSearch({ db, log = () => {}, workerPath = path.join(__dirname, 'alongside-search-backfill-worker.js') }) {
  let ready = false;
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS note_search USING fts5(user UNINDEXED,note_uid UNINDEXED,page_id UNINDEXED,title,content,tokenize='trigram');");
    ready = true;
  } catch (error) {
    log('[search] FTS5 trigram 不可用，笔记搜索继续使用 LIKE：' + (error?.message || error));
  }
  if (!ready) return { search: () => null, ready: false };

  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  const hasPage1Title = db.prepare("PRAGMA table_info(notes)").all().some(col => col.name === 'page1_title');
  const noteTitleExpr = prefix => hasPage1Title ? `coalesce(${prefix}title,'') || ' ' || coalesce(${prefix}page1_title,'')` : `${prefix}title`;
  const noteUpdateCols = hasPage1Title ? 'title,page1_title,content_md' : 'title,content_md';
  try {
    db.exec('DROP TRIGGER IF EXISTS note_search_notes_ai; DROP TRIGGER IF EXISTS note_search_notes_au;');
  } catch {}
  const triggers = [
    `CREATE TRIGGER IF NOT EXISTS note_search_notes_ai AFTER INSERT ON notes BEGIN
       DELETE FROM note_search WHERE user=NEW.user AND note_uid=NEW.note_uid;
       INSERT INTO note_search(user,note_uid,page_id,title,content) VALUES(NEW.user,NEW.note_uid,'page-1',${noteTitleExpr('NEW.')},NEW.content_md);
     END;`,
    `CREATE TRIGGER IF NOT EXISTS note_search_notes_au AFTER UPDATE OF ${noteUpdateCols} ON notes BEGIN
       DELETE FROM note_search WHERE user=OLD.user AND note_uid=OLD.note_uid AND page_id='page-1';
       INSERT INTO note_search(user,note_uid,page_id,title,content) VALUES(NEW.user,NEW.note_uid,'page-1',${noteTitleExpr('NEW.')},NEW.content_md);
     END;`,
    `CREATE TRIGGER IF NOT EXISTS note_search_notes_ad AFTER DELETE ON notes BEGIN
       DELETE FROM note_search WHERE user=OLD.user AND note_uid=OLD.note_uid;
     END;`,
  ];
  if (tables.has('note_pages')) triggers.push(
    `CREATE TRIGGER IF NOT EXISTS note_search_pages_ai AFTER INSERT ON note_pages BEGIN
       DELETE FROM note_search WHERE user=NEW.user AND note_uid=NEW.note_uid AND page_id=NEW.page_id;
       INSERT INTO note_search(user,note_uid,page_id,title,content) VALUES(NEW.user,NEW.note_uid,NEW.page_id,NEW.title,NEW.content_md);
     END;`,
    `CREATE TRIGGER IF NOT EXISTS note_search_pages_au AFTER UPDATE OF title,content_md ON note_pages BEGIN
       DELETE FROM note_search WHERE user=OLD.user AND note_uid=OLD.note_uid AND page_id=OLD.page_id;
       INSERT INTO note_search(user,note_uid,page_id,title,content) VALUES(NEW.user,NEW.note_uid,NEW.page_id,NEW.title,NEW.content_md);
     END;`,
    `CREATE TRIGGER IF NOT EXISTS note_search_pages_ad AFTER DELETE ON note_pages BEGIN
       DELETE FROM note_search WHERE user=OLD.user AND note_uid=OLD.note_uid AND page_id=OLD.page_id;
     END;`,
  );
  for (const sql of triggers) {
    try { db.exec(sql); }
    catch (error) { log('[search] 索引触发器创建失败：' + (error?.message || error)); }
  }

  /* 一次性回填 + 启动对账：触发器只覆盖后续写入；旧库、异常退出或手工改库造成的
     行数漂移在这里修复。只比对行数，不解析正文。真实文件库把回填放到 worker，
     主线程在回填期间让 search 返回 null（路由自动回落 LIKE），不阻塞 HTTP/SSE。 */
  let backfilling = false, backfillFailed = false, worker = null, settleBackfill = null;
  let whenReady = Promise.resolve(true);
  const dbPath = (() => {
    try { return db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file || ''; } catch { return ''; }
  })();
  const rows = () => db.prepare('SELECT count(*) n FROM note_search').get().n;
  const expected = () => (db.prepare('SELECT count(*) n FROM notes').get().n) + (tables.has('note_pages') ? db.prepare('SELECT count(*) n FROM note_pages').get().n : 0);
  const setMarker = () => db.prepare("INSERT OR REPLACE INTO state(key,value) VALUES('note_search_v2','1')").run();
  const syncBackfill = () => {
    const started = Date.now();
    db.exec('DELETE FROM note_search;');
    db.exec(`INSERT INTO note_search(user,note_uid,page_id,title,content) SELECT user,note_uid,'page-1',${noteTitleExpr('')},content_md FROM notes;`);
    if (tables.has('note_pages')) db.exec('INSERT INTO note_search(user,note_uid,page_id,title,content) SELECT user,note_uid,page_id,title,content_md FROM note_pages;');
    setMarker();
    log('[search] 笔记索引回填完成：' + rows() + ' 行，' + (Date.now() - started) + 'ms');
  };
  try {
    const marker = db.prepare("SELECT value FROM state WHERE key='note_search_v2'").get();
    if (!marker || rows() !== expected()) {
      if (!dbPath) {
        syncBackfill();
      } else if (!marker && expected() === 0) {
        setMarker();
      } else {
        backfilling = true;
        whenReady = new Promise(resolve => { settleBackfill = resolve; });
        try {
          worker = new Worker(workerPath, { workerData: { dbPath } });
          let settled = false;
          const finish = (ok, error) => {
            if (settled) return;
            settled = true;
            backfilling = false;
            backfillFailed = !ok;
            if (!ok) log('[search] 笔记索引后台回填失败（搜索回落 LIKE）：' + error);
            settleBackfill?.(ok);
            settleBackfill = null;
            try { worker?.terminate(); } catch {}
          };
          worker.once('message', message => {
            if (message?.ok) {
              log('[search] 笔记索引后台回填完成：' + message.rows + ' 行，' + message.ms + 'ms');
              finish(true);
            } else finish(false, message?.error || 'unknown error');
          });
          worker.once('error', error => finish(false, error?.message || error));
          worker.once('exit', code => { if (backfilling) finish(false, 'worker exit ' + code); });
        } catch (error) {
          backfilling = false;
          backfillFailed = true;
          log('[search] 无法启动索引回填 worker（搜索回落 LIKE）：' + (error?.message || error));
          whenReady = Promise.resolve(false);
        }
      }
    }
  } catch (error) {
    backfillFailed = true;
    log('[search] 笔记索引回填失败（搜索会回落 LIKE）：' + (error?.message || error));
  }

  function search(user, query, limit = 20) {
    if (backfilling || backfillFailed) return null;
    const term = String(query || '').trim();
    if (!term || term.length < 3) return null;   /* trigram 至少 3 个字符 */
    try {
      return db.prepare(
        "SELECT note_uid,page_id,title,CASE WHEN instr(lower(content),lower(?))>0 THEN substr(content,max(1,instr(lower(content),lower(?))-100),400) ELSE title END AS snippet FROM note_search WHERE note_search MATCH ? AND user=? ORDER BY rank LIMIT ?",
      ).all(term, term, '"' + term.replace(/"/g, '""') + '"', user, limit);
    } catch (error) {
      log('[search] FTS 查询失败，回落 LIKE：' + (error?.message || error));
      return null;
    }
  }

  return { search, ready: true, whenReady: () => whenReady,
    close() { try { worker?.terminate(); } catch {} } };
}

/* Reciprocal Rank Fusion：把 FTS 片段与语义片段按名次合并，避免两套分数尺度不可比。
   同一 note/page 只保留一条；semantic-only 命中带上 ref/snippet，便于调用方直接展示。 */
function rrfMerge(literal = [], semantic = [], { k = 60, limit = 40 } = {}) {
  const rows = new Map();
  const add = (item, rank, source) => {
    if (!item || !item.note_uid) return;
    const pageId = item.page_id || 'page-1';
    const key = item.note_uid + '|' + pageId;
    let row = rows.get(key);
    if (!row) {
      row = {
        kind: 'note', note_uid: item.note_uid, page_id: pageId,
        bookshelf_uid: item.bookshelf_uid || '', id: item.id,
        ref: item.ref || item.note_title || '', words: item.words || 0,
        page: item.page || (pageId === 'page-1' ? 1 : 0),
        snippet: item.snippet || '', at: item.at || item.updated_at || '',
        score: rowScore(item), semantic: !!item.semantic,
      };
      rows.set(key, row);
    } else {
      if (item.snippet && item.snippet.length > String(row.snippet || '').length) row.snippet = item.snippet;
      if (item.semantic) row.semantic = true;
    }
    row.rrf = (row.rrf || 0) + 1 / (k + rank + 1);
    row.sources = row.sources || [];
    if (!row.sources.includes(source)) row.sources.push(source);
  };
  literal.forEach((item, i) => add(item, i, 'fts'));
  semantic.forEach((item, i) => add({ ...item, semantic: true }, i, 'semantic'));
  return [...rows.values()].sort((a, b) => b.rrf - a.rrf).slice(0, limit)
    .map(row => ({ ...row, rrf: Number(row.rrf.toFixed(6)) }));
}
const rowScore = item => Number(item.score || 0);

module.exports = { createNoteSearch, rrfMerge };
