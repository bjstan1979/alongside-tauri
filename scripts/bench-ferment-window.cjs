'use strict';
// Repeatable in-memory comparison of the former full-note join and a single-page SQL window.
// Run with: node --expose-gc scripts/bench-ferment-window.cjs
const { DatabaseSync } = require('node:sqlite');
const { performance } = require('node:perf_hooks');

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE notes(user TEXT,note_uid TEXT,content_md TEXT); CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,content_md TEXT,PRIMARY KEY(user,note_uid,page_id));');
const pages = 300, charsPerPage = 32768, iterations = 100;
const content = '甲'.repeat(charsPerPage);
db.prepare('INSERT INTO notes VALUES(?,?,?)').run('u', 'n', content);
const insert = db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?)');
for (let i = 1; i < pages; i++) insert.run('u', 'n', 'p' + i, i + 1, content);

function formerWindow(i) {
  const first = db.prepare('SELECT content_md FROM notes WHERE user=? AND note_uid=?').get('u', 'n').content_md;
  const extras = db.prepare('SELECT content_md FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all('u', 'n');
  const body = [first, ...extras.map(p => p.content_md)].join('\n\n');
  return body.slice(i * 1200 % body.length, i * 1200 % body.length + 1200);
}
function pageWindow(i) {
  const extras = db.prepare('SELECT count(*) AS n FROM note_pages WHERE user=? AND note_uid=?').get('u', 'n').n;
  const ordinal = i % (extras + 1), round = Math.floor(i / (extras + 1));
  if (ordinal === 0) {
    const length = db.prepare('SELECT length(content_md) AS n FROM notes WHERE user=? AND note_uid=?').get('u', 'n').n;
    return db.prepare('SELECT substr(content_md,?,1200) AS part FROM notes WHERE user=? AND note_uid=?').get(round * 1200 % length + 1, 'u', 'n').part;
  }
  const page = db.prepare('SELECT page_id FROM note_pages WHERE user=? AND note_uid=? ORDER BY position LIMIT 1 OFFSET ?').get('u', 'n', ordinal - 1);
  const length = db.prepare('SELECT length(content_md) AS n FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get('u', 'n', page.page_id).n;
  return db.prepare('SELECT substr(content_md,?,1200) AS part FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get(round * 1200 % length + 1, 'u', 'n', page.page_id).part;
}
function measure(name, fn) {
  if (global.gc) global.gc();
  const before = process.memoryUsage();
  let peakHeap = before.heapUsed;
  const started = performance.now();
  for (let i = 0; i < iterations; i++) {
    fn(i);
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  }
  const elapsed = performance.now() - started;
  const after = process.memoryUsage();
  console.log(JSON.stringify({ name, pages, totalChars: pages * charsPerPage, iterations,
    meanMs: +(elapsed / iterations).toFixed(3),
    heapPeakIncreaseMiB: +((peakHeap - before.heapUsed) / 1048576).toFixed(1),
    rssIncreaseMiB: +((after.rss - before.rss) / 1048576).toFixed(1) }));
}
measure('former-full-join', formerWindow);
measure('single-page-window', pageWindow);
db.close();
