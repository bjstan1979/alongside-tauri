'use strict';
/* 持久索引队列：把「笔记/资料需要重新嵌入」从查询请求里解耦成可重试的工作项。
   设计约束：
   - 表结构仍由 alongside-db-schema.js 统一创建；本模块只负责队列语义。
   - claim 用条件 UPDATE 抢占租约，多进程/多 worker 不会重复索引同一条。
   - 失败按指数退避重试；成功后保留 done 行，便于审计最近一次索引时间。
   - 查询方可用 claim + complete/fail 同步处理；后台 tick 也走同一套接口。 */
const DEFAULT_LEASE_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 8;

function createIndexQueue({ db, now = Date.now, owner = 'index-' + process.pid + '-' + Math.random().toString(16).slice(2, 8) } = {}) {
  if (!db) throw new Error('index queue requires db');
  const table = () => {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='index_jobs'").get();
    if (!row) throw new Error('index_jobs 表未安装');
    return true;
  };

  function enqueue({ kind, user, key, reason = 'stale' } = {}) {
    table();
    if (!['note', 'ref'].includes(kind)) throw new Error('未知索引类型：' + kind);
    if (!user || !key) throw new Error('索引任务需要 user 与 key');
    const at = now();
    /* 同一目标只保留一行；内容再次变化时把已完成/失败的任务重新排队。
       正在执行的任务不改状态，避免同一索引被两个 worker 同时做。 */
    db.prepare(`INSERT INTO index_jobs(kind,user,key,reason,state,attempts,next_at,lease_owner,lease_until,error,created_at,updated_at)
      VALUES(?,?,?,?,'pending',0,0,NULL,NULL,'',?,?)
      ON CONFLICT(kind,user,key) DO UPDATE SET
        reason=excluded.reason,
        state=CASE WHEN index_jobs.state='running' THEN 'running' ELSE 'pending' END,
        next_at=CASE WHEN index_jobs.state='running' THEN index_jobs.next_at ELSE 0 END,
        attempts=CASE WHEN index_jobs.state='running' THEN index_jobs.attempts ELSE 0 END,
        error=CASE WHEN index_jobs.state='running' THEN index_jobs.error ELSE '' END,
        updated_at=excluded.updated_at`)
      .run(kind, String(user), String(key), String(reason).slice(0, 120), at, at);
  }

  function claim({ user = '', kind = '', limit = 3, leaseMs = DEFAULT_LEASE_MS } = {}) {
    table();
    const at = now();
    const n = Math.max(1, Math.min(50, Number(limit) || 1));
    const leaseUntil = at + Math.max(1000, Number(leaseMs) || DEFAULT_LEASE_MS);
    const userClause = user ? ' AND user=?' : '';
    const kindClause = kind ? ' AND kind=?' : '';
    db.prepare(`UPDATE /* tenant:system */ index_jobs
      SET state='running',lease_owner=?,lease_until=?,attempts=attempts+1,updated_at=?
      WHERE id IN (
        SELECT id FROM index_jobs
        WHERE (state IN ('pending','failed') OR (state='running' AND lease_until<?))
          AND next_at<=? AND attempts<?
          ${userClause ? userClause.slice(1) : ''}${kindClause ? kindClause : ''}
        ORDER BY next_at ASC,id ASC LIMIT ?
      )`).run(owner, leaseUntil, at, at, at, MAX_ATTEMPTS, ...(user ? [String(user)] : []), ...(kind ? [String(kind)] : []), n);
    return db.prepare(`SELECT id,kind,user,key,reason,attempts FROM index_jobs
      WHERE state='running' AND lease_owner=? AND lease_until>=?${user ? ' AND user=?' : ''}${kind ? ' AND kind=?' : ''}
      ORDER BY id ASC`).all(owner, at, ...(user ? [String(user)] : []), ...(kind ? [String(kind)] : []));
  }

  function complete(id) {
    table();
    db.prepare(`UPDATE /* tenant:system */ index_jobs
      SET state='done',lease_owner=NULL,lease_until=NULL,error='',next_at=0,updated_at=?
      WHERE id=? AND lease_owner=?`).run(now(), id, owner);
  }

  function fail(id, error, { retryMs } = {}) {
    table();
    const row = db.prepare('SELECT attempts FROM index_jobs WHERE id=? AND lease_owner=?').get(id, owner);
    if (!row) return false;
    const attempts = Number(row.attempts) || 1;
    const exhausted = attempts >= MAX_ATTEMPTS;
    const delay = retryMs != null ? Math.max(0, Number(retryMs) || 0)
      : Math.min(60 * 60 * 1000, 5000 * Math.pow(2, Math.max(0, attempts - 1)));
    db.prepare(`UPDATE /* tenant:system */ index_jobs
      SET state=?,lease_owner=NULL,lease_until=NULL,error=?,next_at=?,updated_at=?
      WHERE id=?`).run(exhausted ? 'failed' : 'failed', String(error || 'index failed').slice(0, 300),
      exhausted ? now() + 24 * 60 * 60 * 1000 : now() + delay, now(), id);
    return true;
  }

  /* 关闭时释放本进程持有的租约，下一次启动可立即重试而不是等租约过期。 */
  function releaseOwned() {
    table();
    db.prepare(`UPDATE /* tenant:system */ index_jobs
      SET state='pending',lease_owner=NULL,lease_until=NULL,next_at=0,updated_at=?
      WHERE lease_owner=?`).run(now(), owner);
  }

  function stats(user = '') {
    table();
    const rows = user
      ? db.prepare('SELECT state,count(*) n FROM index_jobs WHERE user=? GROUP BY state').all(String(user))
      : db.prepare('SELECT state,count(*) n FROM index_jobs GROUP BY state').all();
    const out = { pending: 0, running: 0, done: 0, failed: 0, total: 0 };
    for (const r of rows) { if (r.state in out) out[r.state] = r.n; out.total += r.n; }
    return out;
  }

  return { owner, enqueue, claim, complete, fail, releaseOwned, stats };
}

module.exports = { createIndexQueue, DEFAULT_LEASE_MS, MAX_ATTEMPTS };
