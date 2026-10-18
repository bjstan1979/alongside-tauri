'use strict';
/* 后台任务走用户配置的 OpenAI 兼容接口（1.5.1 审计项）：
   不连 Google、不读浏览器密钥，任务调度→模型请求→报告落库全链路。
   本地 mock /chat/completions，不触真实供应商。 */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawn } = require('node:child_process'), net = require('node:net'), http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const check = s => console.log('PASS: ' + s);
const until = (fn, ms = 60000) => new Promise((resolve, reject) => { const end = Date.now() + ms; const t = setInterval(async () => { try { if (await fn()) { clearInterval(t); resolve(); } } catch {} if (Date.now() > end) { clearInterval(t); reject(new Error('fixture timeout')); } }, 100); });
async function freePort() { return new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); }); }

(async () => {
  const seen = [];
  const modelPort = await freePort();
  const modelServer = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      try { seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) }); } catch { seen.push({ url: req.url }); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '兼容接口报告：已完成。' } }] }) + '\n\n');
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  await new Promise(r => modelServer.listen(modelPort, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-bg-openai-'));
  for (const f of require('./_server-files.js').ALL) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  const port = await freePort(), base = 'http://127.0.0.1:' + port, token = 'bg-openai-fixture-owner';
  const child = spawn(process.execPath, [path.join(tmp, 'alongside-bridge.js'), String(port)], { cwd: tmp, env: { ...process.env, ALONGSIDE_HOST: '127.0.0.1', ALONGSIDE_TOKEN: token, ALONGSIDE_TLS_KEY: '', ALONGSIDE_TLS_CERT: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = fs.createWriteStream(path.join(tmp, 'bridge.log')); child.stdout.pipe(log); child.stderr.pipe(log);
  const api = (route, data) => fetch(base + route, { method: data === undefined ? 'GET' : 'POST', headers: { 'X-Alongside-Token': token, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  try {
    await until(async () => { try { return (await fetch(base + '/api/session')).status === 401; } catch { return false; } });
    const saved = await api('/api/model-config', { expected_version: 0, config: { provider: 'openai', base: 'http://127.0.0.1:' + modelPort + '/v1', key: 'sk-bg-test', model: 'gpt-4o-mini' } });
    assert.equal(saved.status, 200, '模型配置应保存：' + await saved.text());
    const storedDb = new DatabaseSync(path.join(tmp, 'alongside.db'), { readOnly: true });
    const stored = storedDb.prepare("SELECT config FROM model_configs WHERE user='owner'").get().config;
    storedDb.close();
    assert.equal(stored.includes('sk-bg-test'), false, '数据库不得保存明文 Key');
    assert.match(stored, /enc:v1:/, 'API Key 必须加密落库');
    const maskedConfig=(await (await api('/api/model-config')).json()).config;
    assert.equal(maskedConfig.key, '', '读取配置不得把明文 Key 返回浏览器');
    assert.equal(maskedConfig.key_set, true, '读取配置应说明 Key 已保存');
    const noteRes = await api('/api/notes', { title: '后台兼容接口', content_md: '等待后台结论。', content_json: { schema: 1, format: 'alongside-blocknote', blocks: [{ id: 'b1', type: 'paragraph', props: {}, content: [{ type: 'text', text: '等待后台结论。', styles: {} }], children: [] }] } });
    const noteText = await noteRes.text();
    assert.equal(noteRes.status, 200, '笔记创建失败：' + noteText);
    const note = JSON.parse(noteText);
    const created = await (await api('/api/tasks', {
      note_uid: note.note_uid, title: '兼容接口任务', instruction: '写一段结论', model: 'gemini-3-pro-high', effort: '', web: false, reference_ids: [],
      schedule: { kind: 'once' }, due_at: Date.now(), budget_ms: 60000, max_rounds: 1, max_tools: 1, max_output_tokens: 1024,
      execution_mode: 'background', notify: false,
    })).json();
    assert.ok(created.run_id, '任务应入队：' + JSON.stringify(created));
    let run = null;
    await until(async () => {
      const list = await (await api('/api/tasks?note_uid=' + encodeURIComponent(note.note_uid))).json();
      run = (list.runs || []).find(r => r.id === created.run_id);
      return run && ['completed', 'failed', 'interrupted'].includes(run.status);
    });
    assert.equal(run.status, 'completed', '任务应完成：' + JSON.stringify(run));
    const detail = await (await api('/api/tasks/run?id=' + encodeURIComponent(created.run_id))).json();
    assert.match(detail.report || '', /兼容接口报告/, '报告应落库：' + String(detail.report).slice(0, 200));
    assert.ok(seen.length >= 1, '兼容接口应收到请求');
    assert.equal(seen[0].auth, 'Bearer sk-bg-test', '应使用用户配置的 Key');
    assert.equal(seen[0].body.model, 'gpt-4o-mini', '老任务的 Gemini 模型 id 应回落到当前配置模型');
    assert.equal(seen[0].body.stream, true, '任务应走流式');
    check('后台任务走兼容接口：Key/模型回落/流式/报告落库');
  } finally {
    try { child.kill('SIGKILL'); } catch {}
    modelServer.close();
  }
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
