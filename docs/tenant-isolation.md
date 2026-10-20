# 租户 SQL 审计与隔离基线

Alongside 的数据表以 `user` 作为租户键，但 SQLite 没有行级安全（RLS），隔离依赖每条查询自己带 `WHERE user=?`。本仓库用两层约束防止继续扩散：

1. **静态审计**：`node scripts/tenant-audit.cjs` 扫描所有 `alongside-*.js` 的 `db.prepare()`，凡触及租户表却没有 `user` 条件的语句都记为债务。`test/unit/tenant-isolation.test.js` 在单测中执行同一审计，**新增债务会让测试失败**。
2. **基线只减不增**：存量条目在 `scripts/tenant-audit-baseline.json`。修好一条后运行 `node scripts/tenant-audit.cjs --update` 收缩基线；基线中已不存在的条目也会让测试失败，防止“假清零”。

两类语句可以显式豁免：

- 全局唯一性/迁移/调度恢复等系统查询，在 SQL 注释中写 `/* tenant:system */`；
- 已先按 `user` 取出父记录、再用不可猜测的 `id` 更新子记录（如任务运行状态机），属于已授权路径，但仍应优先改成 `WHERE user=? AND id=?`。

这个机制不是“已经隔离完成”的证明，而是把 500+ 条手写 user 条件变成可审计、可逐条偿还的债务清单。新增功能默认从第一天起就必须带 `user` 条件。
