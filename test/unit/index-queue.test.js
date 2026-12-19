'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { ensureSchema } = require('../../alongside-db-schema.js');
const { createIndexQueue, MAX_ATTEMPTS } = require('../../alongside-index-queue.js');

function fixture(clock) {
  const db = new DatabaseSync(':memory:');
  ensureSchema(db, ['embed']);
  const queue = createIndexQueue({ db, owner: 'worker-a', now: () => clock.t });
  return { db, queue };
}

test('enqueue 幂等：同一目标只有一行，完成后再次入队会重新排队', () => {
  const clock = { t: 1000 };
  const { db, queue } = fixture(clock);
  try {
    queue.enqueue({ kind: 'note', user: 'owner', key: 'n1', reason: 'save' });
    queue.enqueue({ kind: 'note', user: 'owner', key: 'n1', reason: 'save-again' });
    assert.equal(queue.stats('owner').pending, 1);
    const [job] = queue.claim({ user: 'owner', limit: 1 });
    assert.equal(job.key, 'n1');
    assert.equal(job.attempts, 1);
    queue.complete(job.id);
    assert.equal(queue.stats('owner').done, 1);
    queue.enqueue({ kind: 'note', user: 'owner', key: 'n1', reason: 'changed' });
    assert.equal(queue.stats('owner').pending, 1);
    assert.equal(queue.stats('owner').done, 0);
  } finally { db.close(); }
});

test('claim 租约互斥：第二个 worker 在租约内拿不到同一任务', () => {
  const clock = { t: 5000 };
  const { db, queue } = fixture(clock);
  try {
    queue.enqueue({ kind: 'ref', user: 'owner', key: 'r1' });
    const first = queue.claim({ limit: 5, leaseMs: 1000 });
    assert.equal(first.length, 1);
    const other = createIndexQueue({ db, owner: 'worker-b', now: () => clock.t });
    assert.equal(other.claim({ limit: 5, leaseMs: 1000 }).length, 0);
    clock.t += 2000;
    assert.equal(other.claim({ limit: 5, leaseMs: 1000 }).length, 1, '租约过期后允许接管');
  } finally { db.close(); }
});

test('失败退避重试，达到上限后不再立即领取', () => {
  const clock = { t: 10000 };
  const { db, queue } = fixture(clock);
  try {
    queue.enqueue({ kind: 'note', user: 'owner', key: 'n2' });
    const [job] = queue.claim({ limit: 1, leaseMs: 1000 });
    queue.fail(job.id, 'boom');
    assert.equal(queue.claim({ limit: 1, leaseMs: 1000 }).length, 0, '退避期内不可领取');
    clock.t += 600000;
    const [second] = queue.claim({ limit: 1, leaseMs: 1000 });
    assert.ok(second, '退避结束后重试');
    queue.fail(second.id, 'still failing');
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
      clock.t += 25 * 60 * 60 * 1000;
      const [next] = queue.claim({ limit: 1, leaseMs: 1000 });
      if (!next) break;
      queue.fail(next.id, 'still failing');
    }
    clock.t += 25 * 60 * 60 * 1000;
    const row = db.prepare("SELECT attempts,error FROM index_jobs WHERE key='n2'").get();
    assert.equal(row.attempts, MAX_ATTEMPTS);
    assert.equal(queue.claim({ limit: 1, leaseMs: 1000 }).length, 0, '超过重试上限后不再领取');
  } finally { db.close(); }
});

test('releaseOwned 关闭时释放租约，重启即可接管', () => {
  const clock = { t: 20000 };
  const { db, queue } = fixture(clock);
  try {
    queue.enqueue({ kind: 'note', user: 'owner', key: 'n3' });
    queue.claim({ limit: 1, leaseMs: 60000 });
    queue.releaseOwned();
    const restarted = createIndexQueue({ db, owner: 'worker-c', now: () => clock.t });
    assert.equal(restarted.claim({ limit: 1 }).length, 1);
  } finally { db.close(); }
});

test('同一 worker 连续领取只返回本批任务，扫描不打断退避', t => {
  const clock = { t: 1000 };
  const { db, queue } = fixture(clock);
  t.after(() => db.close());
  const add = key => queue.enqueue({ kind: 'note', user: 'u', key, reason: 'stale' });
  add('a');
  add('b');
  const [first] = queue.claim({ limit: 1 });
  assert.deepEqual(queue.claim({ limit: 1 }).map(j => j.key), ['b']);
  queue.fail(first.id, 'busy');
  add('a');
  assert.deepEqual(queue.claim(), []);
  clock.t += 5000;
  add('a');
  assert.equal(queue.claim()[0].attempts, 2);
});

test('最后一次尝试中断后，租约过期或主动释放都能恢复', t => {
  const clock = { t: 1000 };
  const { db, queue } = fixture(clock);
  t.after(() => db.close());
  queue.enqueue({ kind: 'note', user: 'u', key: 'n' });
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    queue.fail(queue.claim()[0].id, 'busy', { retryMs: 0 });
  }
  assert.equal(queue.claim({ leaseMs: 1000 })[0].attempts, MAX_ATTEMPTS);
  clock.t += 1000;
  const other = createIndexQueue({ db, owner: 'worker-b', now: () => clock.t });
  const [job] = other.claim();
  assert.equal(job.attempts, MAX_ATTEMPTS);
  assert.equal(queue.fail(job.id, 'late'), false);
  other.releaseOwned();
  assert.equal(queue.claim()[0].attempts, MAX_ATTEMPTS);
});
