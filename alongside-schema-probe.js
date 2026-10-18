'use strict';
/* 进程内 schema 探测缓存：表/列在启动迁移后不再变化，搜索结果与后台循环不必
   每次请求都查 sqlite_master / PRAGMA table_info。外部进程改 schema 不受支持。 */
function createSchemaProbe(db) {
  const tables = new Map(), columns = new Map();
  /* 只缓存命中：启动后表/列虽不再变化，但测试与迁移流程可能在 install 之后建表；
     缓存 false 会让后续真实存在的表被永久当成缺失。 */
  const hasTable = name => {
    if (tables.get(name)) return true;
    const found = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (found) tables.set(name, true);
    return found;
  };
  const columnsOf = table => {
    const found = new Set(db.prepare('PRAGMA table_info(' + JSON.stringify(table) + ')').all().map(c => c.name));
    if (found.size) columns.set(table, found);
    return found;
  };
  const hasColumn = (table, column) => {
    if (columns.get(table)?.has(column)) return true;
    const found = columnsOf(table).has(column);
    return found;
  };
  return { hasTable, columnsOf, hasColumn };
}
module.exports = { createSchemaProbe };
