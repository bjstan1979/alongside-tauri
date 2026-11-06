#!/usr/bin/env node
'use strict';
/* 独立任务 worker：与 HTTP 桥接进程分离，只领取/执行后台任务，不监听端口。
   由 ALONGSIDE_TASK_WORKER=1 的桥接进程拉起；主进程通过
   ALONGSIDE_TASKS_IN_PROCESS=0 关闭自己的调度定时器。两者共享同一 SQLite（WAL）。 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const DATA = process.env.ALONGSIDE_DATA_DIR ? path.resolve(process.env.ALONGSIDE_DATA_DIR) : ROOT;
const DB_PATH = path.join(DATA, 'alongside.db');
const IMG_DIR = path.join(DATA, 'images');
const log = (...a) => console.log(new Date().toLocaleTimeString('zh-CN', { hour12: false }), ...a);
function noteUid(dateValue) {
  const d = dateValue ? new Date(String(dateValue).replace(' ', 'T')) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const p = n => String(n).padStart(2, '0');
  return 'n-' + safe.getFullYear() + p(safe.getMonth() + 1) + p(safe.getDate()) + '-' +
    p(safe.getHours()) + p(safe.getMinutes()) + p(safe.getSeconds()) + '-' + crypto.randomBytes(4).toString('hex');
}
const { ensureBookshelves, ensureBookshelfSessions, normalizeBookshelfTitles } = require('./alongside-bookshelves.js');
const { createPages } = require('./alongside-pages.js');
const { createSecrets } = require('./alongside-secrets.js');
const { createOpenAIOAuth } = require('./alongside-openai-oauth.js');
const { createLLM } = require('./alongside-llm.js');
const createWebSearch = require('./alongside-bridge-web.js');
const { installReferences } = require('./alongside-references.js');
const { installSkills } = require('./alongside-skills.js');
const createMedia = require('./alongside-bridge-media.js');
const { installTasks } = require('./alongside-tasks.js');
const { createWakeWriter } = require('./alongside-wake-writer.js');

fs.mkdirSync(DATA, { recursive: true });
const db = require('./alongside-bridge-schema.js')({
  DB_PATH, DATA, ROOT, IMG_DIR, noteUid, ensureBookshelves, ensureBookshelfSessions, normalizeBookshelfTitles, log,
});
const secrets = createSecrets({ root: DATA, log });
const antigravity = createOpenAIOAuth({ root: DATA });
const { webSearch } = createWebSearch({ db, ROOT, secrets });
const { saveDataUrlImage } = createMedia({ db, IMG_DIR });
const pages = createPages(db);
const references = installReferences({ db, route: () => {}, readBody: async () => '{}', json: () => {} });
const skills = installSkills({ db, route: () => {}, readBody: async () => '{}', json: () => {}, root: DATA, vault: secrets });
const llm = createLLM({ db, antigravity, secrets });
const noop = () => {};
const tasks = installTasks({
  db, route: noop, readBody: async () => '{}', json: noop, root: DATA,
  indexReference: references.indexReference,
  generate: (...args) => llm.generate(...args),
  connected: user => llm.connected(user),
  search: (q, signal, user) => webSearch(q, 5, signal, user),
  writeWake: createWakeWriter({ db, pages, skills, saveDataUrlImage }),
  wakeCommands: skills.wakeCommands,
  interval: 0,
});
let closed = false;
const tickMs = parseInt(process.env.ALONGSIDE_WORKER_TICK_MS, 10) || 1500;
const timer = setInterval(async () => {
  if (closed) return;
  try { await tasks.tick(); }
  catch (e) { if (!closed) log('[task-worker] tick 失败:', e && (e.stack || e.message || e)); }
}, tickMs);
log('[task-worker] 已启动，db=' + DB_PATH + '，tick=' + tickMs + 'ms');
const shutdown = () => { closed = true; clearInterval(timer); try { skills.close(); } catch {} try { tasks.close(); } catch {} db.close(); };
process.once('SIGTERM', () => { shutdown(); process.exit(0); });
process.once('SIGINT', () => { shutdown(); process.exit(0); });
process.on('unhandledRejection', e => log('[task-worker] unhandledRejection:', e && (e.stack || e.message || e)));
