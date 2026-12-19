'use strict';
// alongside-embed.js 纯函数单测：抽取/切片/余弦/配置解析（无网络）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { extractUnits, chunkUnits, chunkUnitsFromMd, cosine, resolveConfig, blockText } = require('../../alongside-embed.js');

const doc = blocks => JSON.stringify({ schema: 1, format: 'alongside-blocknote', blocks });

test('extractUnits 覆盖行内/表格/媒体/嵌套/代码串', () => {
  const d = [
    { id: 'h1', type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: '标题甲' }], children: [] },
    { id: 'p1', type: 'paragraph', content: [{ type: 'text', text: '前半，' }, { type: 'link', href: 'x', content: [{ type: 'text', text: '链接文字' }] }], children: [] },
    { id: 't1', type: 'table', content: { type: 'tableContent', rows: [['a', 'b'], [{ type: 'text', text: 'c' }, 'd']] }, children: [] },
    { id: 'img', type: 'image', props: { url: 'x.png', caption: '图注' }, children: [] },
    { id: 'div', type: 'divider', content: undefined, children: [] },
    { id: 'l1', type: 'bulletListItem', content: [{ type: 'text', text: '项甲' }], children: [{ id: 'l2', type: 'bulletListItem', content: [{ type: 'text', text: '子项乙' }], children: [] }] },
    { id: 'mm', type: 'mindmap', content: 'mindmap\n  根', children: [] },
  ];
  const units = extractUnits(doc(d));
  assert.deepEqual(units.map(u => u.id), ['h1', 'p1', 't1', 'img', 'l1', 'l2', 'mm']);
  assert.equal(units[1].text, '前半，链接文字');
  assert.equal(units[2].text, 'a b\nc d');
  assert.equal(units[3].text, '图注');
  assert.ok(!units.some(u => u.id === 'div'));
  assert.equal(units[6].text, 'mindmap\n  根');
  assert.equal(blockText(null), '');
  assert.deepEqual(extractUnits('不是JSON'), []);
});

test('chunkUnits 标题起新段、超长硬切、合并小段', () => {
  const long = '字'.repeat(2500);
  const units = [
    { id: 'h', text: '标题', heading: true },
    { id: 'a', text: '甲'.repeat(400) },
    { id: 'b', text: '乙'.repeat(700) },
    { id: 'h2', text: '第二章', heading: true },
    { id: 'c', text: long },
  ];
  const chunks = chunkUnits(units);
  assert.equal(chunks[0].anchorId, 'h');
  assert.ok(chunks[0].text.startsWith('标题'));
  assert.ok(chunks.every(c => c.text.length <= 4000 + 6));
  assert.ok(chunks.some(c => c.anchorId === 'h2'), '标题必须开启新片段');
  assert.ok(chunks.some(c => c.anchorId === 'c'), '超长块硬切后仍锚定自身');
  assert.ok(chunks.some(c => c.text.includes('…')), '续片带少量上文');
});

test('chunkUnitsFromMd 兜底切片', () => {
  const md = '第一段。\n\n第二段。\n\n' + '丙'.repeat(2000) + '\n\n第三段。';
  const chunks = chunkUnitsFromMd(md);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every(c => c.anchorId === ''));
  assert.ok(chunks.every(c => c.text.length <= 4000));
  assert.deepEqual(chunkUnitsFromMd(''), []);
});

test('cosine 相同=1、正交=0', () => {
  assert.ok(Math.abs(cosine([1, 2, 3], [2, 4, 6]) - 1) < 1e-9);
  assert.ok(Math.abs(cosine([1, 0], [0, 1])) < 1e-12);
  assert.equal(cosine([0, 0], [1, 1]), 0);
});

test('resolveConfig：env 优先、key_file 解析 KEY=VALUE、无密钥关闭', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-cfg-'));
  const envFile = path.join(dir, 'k.env');
  fs.writeFileSync(envFile, '# 注释\nQMD_OPENAI_API_KEY=sk-abcdef1234567890abcdef\nOTHER=x\n');
  const cfgFile = path.join(dir, 'embedding.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ base: 'http://x/v1/', model: 'm', key_file: envFile }));
  const cfg = resolveConfig(dir, {});
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.base, 'http://x/v1');
  assert.equal(cfg.model, 'm');
  assert.equal(cfg.key, 'sk-abcdef1234567890abcdef');
  const envCfg = resolveConfig(dir, { ALONGSIDE_EMBED_API_KEY: 'sk-zzz-1234567890abcdef', ALONGSIDE_EMBED_BASE: 'http://y/v1', ALONGSIDE_EMBED_MODEL: 'm2' });
  assert.equal(envCfg.key, 'sk-zzz-1234567890abcdef');
  assert.equal(envCfg.base, 'http://y/v1');
  assert.equal(envCfg.model, 'm2');
  fs.rmSync(cfgFile);
  const off = resolveConfig(dir, {});
  assert.equal(off.enabled, false, '无 embedding.json 且无 env 时必须整体关闭');
  assert.equal(off.model, 'Qwen/Qwen3-Embedding-0.6B', '默认模型');
  fs.rmSync(dir, { recursive: true, force: true });
});

test("删除笔记后自动清理首页向量与 note_embed_meta，不留孤儿索引", async () => {
  const { DatabaseSync } = require("node:sqlite");
  const { ensureSchema } = require("../../alongside-db-schema.js");
  const { installEmbed } = require("../../alongside-embed.js");
  const db = new DatabaseSync(":memory:");
  ensureSchema(db);
  const routes = new Map();
  const embed = installEmbed({
    db, route: (m, p, fn) => routes.set(m + " " + p, fn),
    readBody: async () => "{}", json: (_res, status, body) => ({ status, body }),
    root: os.tmpdir(), interval: 0,
    env: { ALONGSIDE_EMBED_API_KEY: "sk-test-12345678901234567890", ALONGSIDE_EMBED_BASE: "http://127.0.0.1/v1", ALONGSIDE_EMBED_MODEL: "m" },
    fetchImpl: async (_u, opts) => {
      const n = JSON.parse(opts.body).input.length;
      return { ok: true, json: async () => ({ data: Array.from({ length: n }, () => ({ embedding: [1, 0, 0] })) }) };
    },
  });
  try {
    db.prepare("INSERT INTO notes(user,note_uid,bookshelf_uid,session,title,content_md,words,version) VALUES('u','n-20261218-000000-00000001','bs-1','s-1','T','hello world',2,1)").run();
    await embed.reindex("u", "n-20261218-000000-00000001");
    assert.equal(db.prepare("SELECT count(*) n FROM note_embed_chunks").get().n, 1);
    db.prepare("DELETE FROM notes WHERE user='u' AND note_uid='n-20261218-000000-00000001'").run();
    assert.equal(db.prepare("SELECT count(*) n FROM note_embed_chunks").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM note_embed_meta").get().n, 0);
  } finally {
    embed.close();
    db.close();
  }
});

test('Markdown 长段落尾部可检索，切片保留完整字符', () => {
  const input = '甲'.repeat(1099) + '🙂' + '乙'.repeat(5000) + '结尾';
  const chunks = chunkUnitsFromMd(input);
  assert.ok(chunks.every(c => c.text.isWellFormed() && c.text.length <= 1100));
  assert.equal(chunks.map(c => c.text).join(''), input);
});

test('生成向量期间修改或删除笔记时，旧响应不能写回', async t => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  require('../../alongside-db-schema.js').ensureSchema(db);
  db.exec("INSERT INTO notes(user,note_uid,bookshelf_uid,session,title,content_md) VALUES('u','n','b','s','T','old')");
  let modify = () => db.exec("UPDATE notes SET content_md='new' WHERE user='u' AND note_uid='n'");
  const embed = require('../../alongside-embed.js').installEmbed({
    db, route() {}, interval: 0, root: os.tmpdir(),
    fetchImpl: async () => {
      modify();
      return { ok: true, json: async () => ({ data: [{ embedding: [1, 0] }] }) };
    },
  });
  t.after(() => embed.close());
  await assert.rejects(embed.reindex('u', 'n'), { status: 409 });
  assert.equal(db.prepare('SELECT count(*) n FROM note_embed_meta').get().n, 0);
  modify = () => db.exec("DELETE FROM notes WHERE user='u' AND note_uid='n'");
  await assert.rejects(embed.reindex('u', 'n'), { status: 404 });
  assert.equal(db.prepare('SELECT count(*) n FROM note_embed_chunks').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM note_embed_meta').get().n, 0);
});

test('相关段落只排除本篇同名块，修订序号可触发同秒重建，旧模型不参与召回', async t => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  require('../../alongside-db-schema.js').ensureSchema(db);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-related-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'embedding.json'), JSON.stringify({ key: 'x'.repeat(30) }));
  const routes = new Map();
  const embed = require('../../alongside-embed.js').installEmbed({
    db, root, interval: 0, route: (m, p, fn) => routes.set(p, fn),
    readBody: async req => JSON.stringify(req), json: (_, status, data) => ({ status, ...data }),
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ embedding: [1, 0] }] }) }),
  });
  t.after(() => embed.close());
  for (const uid of ['a', 'b']) {
    db.prepare("INSERT INTO notes(user,note_uid,bookshelf_uid,session,title,content_md,content_json) VALUES('u',?,'b',?,'T','hello',?)")
      .run(uid, uid, doc([{ id: 'same', type: 'paragraph', content: 'hello' }]));
  }
  const related = () => routes.get('/api/related')({
    USER: 'u', req: { note_uid: 'a', texts: [{ id: 'same', text: 'hello' }] }, res: { setHeader() {} },
  });
  assert.deepEqual((await related()).results.map(r => r.note_uid), ['b']);
  assert.equal((await embed.ensureFresh('u')).indexed, 0);
  db.exec("INSERT INTO note_revisions(user,note_uid,seq,origin,actor,content_md) VALUES('u','b',1,'save','user','hello')");
  assert.equal((await embed.ensureFresh('u')).indexed, 1);
  db.exec("UPDATE note_embed_chunks SET model='obsolete' WHERE note_uid='b'");
  assert.deepEqual((await related()).results, []);
});

test('extractUnits extracts BlockNote table rows with cells objects', () => {
  const { extractUnits } = require('../../alongside-embed.js');
  const tableDoc = doc([{
    id: 'tbl-1',
    type: 'table',
    content: {
      type: 'tableContent',
      rows: [
        { cells: [[{ type: 'text', text: 'ColA' }], [{ type: 'text', text: 'ColB' }]] },
        { cells: [{ type: 'tableCell', content: [{ type: 'text', text: 'AlphaCell' }] }, 'BetaCell'] },
      ],
    },
  }]);
  const units = extractUnits(tableDoc);
  assert.equal(units.length, 1);
  assert.match(units[0].text, /ColA ColB/);
  assert.match(units[0].text, /AlphaCell BetaCell/);
});
