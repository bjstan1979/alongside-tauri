'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { ensureSchema } = require('../../alongside-db-schema.js');
const { installDebate, runDebate, normalizeVerdict, collectBlockIds, faithfulCrux, normalizeSeatCitations, evidenceLocation, MAX_OUTPUT_TOKENS } = require('../../alongside-debate.js');

const PAGE = '这是需要思辨的原句：远程办公一定提高效率。\n\n补充上下文：团队分布在三个时区。';

function fixture() {
  const db = new DatabaseSync(':memory:');
  ensureSchema(db);
  db.prepare('INSERT INTO bookshelves(user,bookshelf_uid,title,session) VALUES(?,?,?,?)').run('owner', 'bs-1', '研究', 's1');
  db.prepare('INSERT INTO notes(user,note_uid,session,title,content_md,content_json,version,bookshelf_uid) VALUES(?,?,?,?,?,?,?,?)')
    .run('owner', 'n-20261018-120000-abcdef12', 's1', '效率笔记', PAGE, JSON.stringify({ blocks: [{ id: 'block-1', type: 'paragraph', content: [{ text: PAGE.split('\n')[0] }] }] }), 3, 'bs-1');
  db.prepare('INSERT INTO bookshelf_profiles(user,bookshelf_uid,name,persona,version) VALUES(?,?,?,?,?)')
    .run('owner', 'bs-1', '小岚', '谨慎、重视证据', 1);
  db.prepare('INSERT INTO messages(user,session,role,text,turn_id,created_at) VALUES(?,?,?,?,?,?)')
    .run('owner', 's1', 'user', '我们上次聊过远程办公的同步成本。', 'turn-old', '2026-10-17 10:00:00');
  db.prepare("INSERT INTO note_debates(id,user,note_uid,page_id,selection_text,selection_ids_json,page_version,page_hash,status,rounds,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?, 'running', ?,?,?)")
    .run('d1', 'owner', 'n-20261018-120000-abcdef12', 'page-1', '远程办公一定提高效率。', JSON.stringify(['block-1']), 3, 'hash', 1, 1, 1);
  const debate = db.prepare('SELECT * FROM note_debates WHERE id=?').get('d1');
  return { db, debate };
}

function fakeLLM(calls, { citations = ['E1'], evidence = 5 } = {}) {
  return {
    config: () => ({ model: 'gpt-test', provider: 'openai' }),
    generate: async (user, body, options = {}) => {
      calls.push(body);
      const system = body.messages[0].content;
      const prompt = body.messages[1].content;
      const say = content => ({ choices: [{ message: { role: 'assistant', content } }] });
      if (body.stream && options.onChunk) {
        await options.onChunk({ choices: [{ delta: { content: '片段' } }] });
      }
      if (system.includes('主审裁判')) {
        if (prompt.includes('【开庭任务】')) return say('远程办公在跨时区团队中是否仍能提高效率？');
        if (prompt.includes('【控场任务】')) return say('反方回避了跨时区协作成本。下一轮请回答：同步成本由谁承担？');
        if (prompt.includes('【终局任务】')) return say(JSON.stringify({
          crux_answer: '在通勤成本高的岗位可能有条件成立，但跨时区协作会抵消部分收益。',
          scores: {
            pro: { evidence, logic: 4, resilience: 3 },
            con: { evidence: 3, logic: 4, resilience: 4 },
          },
          strongest_pro: '减少通勤',
          strongest_con: '时区同步成本被忽略',
          unresolved: '缺少跨时区团队的对照数据',
          stable_revision: '远程办公在通勤成本高的岗位可能提高效率，但跨时区协作需要额外同步成本。',
          sharp_revision: '远程办公并不必然提高效率；当同步成本超过通勤节省时，它反而降低产出。',
          citations: Array.isArray(citations) ? { pro: citations, con: citations } : citations,
        }));
      }
      if (system.includes('正方')) return say('远程办公减少通勤，释放深度工作时间。');
      return say('跨时区同步会侵蚀效率，原文忽略了协作成本。');
    },
  };
}

async function run(db, debate, llm, options = {}) {
  const events = [];
  const out = await runDebate({
    db, llm, user: 'owner', debate,
    searchReferences: async () => ({ matches: [{ id: 'ref-1', title: '分布式团队研究', chapterTitle: '第一章', chapter: 2, block: 7, text: '跨时区同步成本会抵消部分效率收益。' }] }),
    webSearch: async () => JSON.stringify({ results: [{ title: '远程办公研究', url: 'https://example.test/remote', content: '跨时区团队需要额外同步。' }] }),
    noteSearch: { search: () => [{ note_uid: 'n-old', title: '旧笔记', snippet: '旧笔记里的同步成本记录' }] },
    semanticNotes: async () => [{ note_uid: 'n-semantic', note_title: '语义旧笔记', snippet: '另一种旧观点' }],
    emit: async (event, data) => events.push({ event, data }),
    now: () => 1000,
    ...options,
  });
  return { out, events };
}

test('一场最小思辨：开庭→正方→反方→中场→终局，5 次调用且逐轮落库', async () => {
  const { db, debate } = fixture();
  try {
    const calls = [];
    const { out, events } = await run(db, debate, fakeLLM(calls));
    assert.equal(calls.length, 5);
    assert.ok(calls.every(call => call.model === 'gpt-test'), '每次请求都必须带当前配置模型');
    assert.ok(calls.every(call => call.max_tokens === MAX_OUTPUT_TOKENS && call.max_tokens >= 4096), '思考 token 与正文共享预算，不能给小上限');
    assert.match(calls[0].messages[1].content, /开庭任务/);
    assert.match(calls[0].messages[1].content, /【对话历史/);
    assert.match(calls[0].messages[1].content, /我们上次聊过远程办公/);
    assert.match(calls[0].messages[1].content, /【同书架笔记检索/);
    assert.match(calls[0].messages[1].content, /【网络搜索/);
    assert.match(calls[0].messages[1].content, /远程办公研究/);
    const meta = events.find(e => e.event === 'meta');
    assert.equal(meta.data.evidence[0].label, 'E1');
    assert.equal(meta.data.evidence[0].id, 'ref-1');
    assert.equal(meta.data.evidence[0].chapter, 2);
    assert.equal(meta.data.evidence[0].block, 7);
    assert.equal(calls[1].stream, true);
    assert.equal(calls[2].stream, true);
    assert.match(calls[3].messages[1].content, /控场任务/);
    assert.match(calls[4].messages[1].content, /终局任务/);
    assert.deepEqual(events.filter(e => e.event === 'seat_start').map(e => e.data.seat), ['judge', 'pro', 'con', 'judge', 'judge']);
    assert.equal(out.turns.length, 5);
    assert.equal(out.verdict.scores.pro.evidence, 5);
    assert.equal(out.verdict.scores.con.evidence, 3);
    assert.deepEqual(out.verdict.citations.pro, ['ref-1']);
    assert.deepEqual(out.verdict.citations.con, ['ref-1']);
    assert.equal(out.verdict.crux, '远程办公在跨时区团队中是否仍能提高效率？');
    assert.match(out.verdict.crux_answer, /有条件成立/);
    const rows = db.prepare('SELECT seat,round,phase FROM note_debate_turns WHERE debate_id=? ORDER BY seq').all('d1');
    assert.deepEqual(rows.map(r => [r.seat, r.round, r.phase]), [
      ['judge', 0, 'framing'], ['pro', 1, 'argument'], ['con', 1, 'argument'],
      ['judge', 1, 'mid'], ['judge', 0, 'verdict'],
    ]);
    assert.equal(db.prepare('SELECT status FROM note_debates WHERE id=?').get('d1').status, 'completed');
  } finally { db.close(); }
});

test('历史记录：列表、详情与应用标记都按用户/笔记返回完整过程', async () => {
  const { db, debate } = fixture();
  try {
    const calls = [];
    await run(db, debate, fakeLLM(calls));
    const routes = new Map(), responses = [];
    installDebate({
      db,
      route: (method, path, handler) => routes.set(method + ' ' + path, handler),
      readBody: async () => ({ id: 'd1', kind: 'sharp_revision', proposal_id: 'p1' }),
      json: (res, status, body) => responses.push({ status, body }),
      llm: { connected: () => true, config: () => ({ model: 'gpt-test' }) },
      searchReferences: null,
    });
    const ctx = extra => ({ USER: 'owner', res: {}, ...extra });
    await routes.get('GET /api/debates/list')(ctx({ u: new URL('http://x/api/debates/list?note_uid=' + debate.note_uid) }));
    const list = responses.pop();
    assert.equal(list.status, 200);
    assert.equal(list.body.debates.length, 1);
    assert.equal(list.body.debates[0].turn_count, 5);
    await routes.get('GET /api/debates/detail')(ctx({ u: new URL('http://x/api/debates/detail?id=d1') }));
    const detail = responses.pop();
    assert.equal(detail.body.debate.id, 'd1');
    assert.equal(detail.body.turns.length, 5);
    assert.equal(detail.body.debate.verdict.crux_answer.includes('有条件成立'), true);
    assert.equal(detail.body.debate.evidence[0].label, 'E1');
    assert.match(detail.body.debate.evidence[0].snippet, /跨时区同步成本/);
    await routes.get('POST /api/debates/applied')(ctx({ req: {} }));
    assert.equal(responses.pop().status, 200);
    assert.equal(db.prepare('SELECT applied_kind,proposal_id FROM note_debates WHERE id=?').get('d1').applied_kind, 'sharp_revision');
    assert.equal(db.prepare('SELECT proposal_id FROM note_debates WHERE id=?').get('d1').proposal_id, 'p1');
    await routes.get('POST /api/debates/delete')(ctx({ req: {} }));
    assert.equal(responses.pop().status, 200);
    assert.equal(db.prepare('SELECT count(*) n FROM note_debates').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM note_debate_turns').get().n, 0);
  } finally { db.close(); }
});

test('上游首次提前断流且尚未输出增量时，自动重试一次', async () => {
  const { db, debate } = fixture();
  try {
    const calls = [];
    const base = fakeLLM(calls);
    let first = true;
    const flaky = {
      config: base.config,
      generate: async (...args) => {
        if (first) { first = false; throw new Error('OpenAI 响应提前结束，请重试。'); }
        return base.generate(...args);
      },
    };
    const { out } = await run(db, debate, flaky);
    assert.equal(out.verdict.scores.pro.logic, 4);
    assert.equal(db.prepare('SELECT status FROM note_debates WHERE id=?').get('d1').status, 'completed');
  } finally { db.close(); }
});

test('引用无法落到资料时，证据分强制封顶为 2；未知引用被丢弃', async () => {
  const { db, debate } = fixture();
  try {
    const calls = [];
    const { out } = await run(db, debate, fakeLLM(calls, { citations: { pro: ['E1'], con: ['NOPE'] }, evidence: 5 }));
    assert.deepEqual(out.verdict.citations.pro, ['ref-1']);
    assert.deepEqual(out.verdict.citations.con, []);
    assert.equal(out.verdict.scores.pro.evidence, 5);
    assert.equal(out.verdict.scores.con.evidence, 2);
  } finally { db.close(); }
});

test('三轮：11 次调用，轮次与终局仍按顺序落库', async () => {
  const { db } = fixture();
  try {
    db.prepare('UPDATE note_debates SET rounds=3 WHERE id=?').run('d1');
    const calls = [];
    const { out, events } = await run(db, db.prepare('SELECT * FROM note_debates WHERE id=?').get('d1'), fakeLLM(calls));
    assert.equal(calls.length, 11);
    assert.equal(out.turns.filter(t => t.phase === 'argument').length, 6);
    assert.equal(out.turns.filter(t => t.phase === 'mid').length, 3);
    assert.equal(events.filter(e => e.event === 'seat_start').length, 11);
    assert.match(calls.at(-1).messages[1].content, /完整交锋/);
    assert.match(calls[9].messages[1].content, /不要向任何一方提问/);
    assert.doesNotMatch(calls[9].messages[1].content, /给下一轮/);
  } finally { db.close(); }
});

test('证据位置使用人类可读章节/段落编号', () => {
  assert.equal(evidenceLocation({ chapterTitle: '第一章', chapter: 2, block: 7 }), '第一章 · 第8段');
  assert.equal(evidenceLocation({ chapter: 0, block: 0 }), '第1章 · 第1段');
  assert.equal(evidenceLocation({}), '');
});

test('席位内联引用只保留真实存在的证据编号，未知编号显式标出', () => {
  assert.equal(normalizeSeatCitations('先看 [E1]，再看 [E3]。', [{ id: 'a' }, { id: 'b' }]), '先看 [E1]，再看 [未匹配证据]。');
  assert.equal(normalizeSeatCitations('没有证据编号。', []), '没有证据编号。');
});

test('开庭兜底：反方理论框架被写进争点时，退回原句的等价问句', () => {
  assert.equal(faithfulCrux('潘金莲是爱西门庆的', '潘金莲对西门庆的痴缠是否属于男权依附下的欲望投射？'), '“潘金莲是爱西门庆的”这一判断是否成立？');
  assert.equal(faithfulCrux('潘金莲是爱西门庆的', '潘金莲是否爱西门庆？'), '潘金莲是否爱西门庆？');
  assert.equal(faithfulCrux('男权结构下的婚姻是否还有爱', '这种婚姻是否还有爱？'), '这种婚姻是否还有爱？');
});

test('JSON 兜底：裁决格式损坏时保留原文，不伪造评分', () => {
  const verdict = normalizeVerdict('这不是 JSON', [], '原争点');
  assert.equal(verdict.scores.overall.evidence, null);
  assert.equal(verdict.crux, '原争点');
  assert.match(verdict.stable_revision, /这不是 JSON/);
});

test('旧扁平评分记录兼容为“整体”，不会被误读成正方分', () => {
  const verdict = normalizeVerdict(JSON.stringify({ scores: { evidence: 4, logic: 3, resilience: 2 } }), [], '旧争点');
  assert.equal(verdict.scores.overall.evidence, 2);
  assert.equal(verdict.scores.overall.logic, 3);
  assert.equal(verdict.scores.pro, undefined);
});

test('块 ID 校验只接受结构化正文里真实存在的 id', () => {
  const ids = collectBlockIds({ blocks: [{ id: 'a', children: [{ id: 'b' }] }, { id: 3 }] });
  assert.deepEqual([...ids].sort(), ['a', 'b']);
});
