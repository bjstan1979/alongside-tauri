'use strict';
/* 编号迁移账本：替代散落在启动路径里的 state 标记与重复回填。
   约束：
   - 每个迁移有稳定 id 与显式 version，已应用后不可原地改语义（版本变化直接报错）；
   - 迁移函数自行管理事务；本模块只负责“成功后才记账”，失败不落账、下次重试；
   - 账本表本身是 schema 的一部分，随 alongside-db-schema.js 一起创建。 */
const crypto = require('node:crypto');

function createMigrationLedger(db, { log = () => {} } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);

  function applied(id) {
    return db.prepare('SELECT id,version,checksum,applied_at FROM schema_migrations WHERE id=?').get(id) || null;
  }

  function run(id, version, fn) {
    const row = applied(id);
    if (row) {
      if (Number(row.version) !== Number(version)) {
        throw new Error(`迁移 ${id} 已是 v${row.version}，代码要求 v${version}；请新增迁移而不是修改已应用迁移。`);
      }
      return false;
    }
    const result = fn();
    const checksum = crypto.createHash('sha256').update(String(version) + ':' + String(fn)).digest('hex').slice(0, 16);
    db.prepare('INSERT INTO schema_migrations(id,version,checksum) VALUES(?,?,?)').run(id, version, checksum);
    log(`[migrate] ${id} v${version} 完成`);
    return result === undefined ? true : result;
  }

  return { run, applied, list: () => db.prepare('SELECT * FROM schema_migrations ORDER BY id').all() };
}

module.exports = { createMigrationLedger };
