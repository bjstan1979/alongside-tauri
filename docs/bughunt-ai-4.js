// bughunt-ai-4.js — 启动 pageerror 定位 + T8 往返（window 作用域）+ T3 锚点/长文档
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: '/home/stan/.agent-browser/browsers/chrome-153.0.8010.47/chrome', args: ['--no-sandbox'] });
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push({ msg: String(e).slice(0, 200), stack: String(e.stack || '').split('\n').slice(0, 4).join(' | ').slice(0, 300) }));
  await p.goto('http://localhost:8787/alongside-notes.html');
  await p.waitForTimeout(2500);
  console.log('=== 启动 pageerror ===');
  errs.forEach((e, i) => console.log(i, e.msg, '\n   at:', e.stack));

  // ===== T8 往返（页面作用域函数） =====
  console.log('\n=== T8 md → htmlToDoc → docToMarkdown 往返 ===');
  const t8 = await p.evaluate(() => {
    const PM = window.__alongsidePM;
    const md2html = window.mdToNoteHTMLSafe || window.mdToNoteHTML;
    const rt = (md) => {
      try {
        const doc = PM.htmlToDoc(md2html(md));
        return PM.docToMarkdown(doc);
      } catch (e) { return 'THROW: ' + e.message.slice(0, 120); }
    };
    return [
      ['普通段落', '一段正文'],
      ['空标题', '   \n\n正文'],
      ['blockquote嵌套', '> 外层\n> > 内层'],
      ['blockquote单行', '> 引用'],
      ['art表格', '> [!ALONGSIDE] 表\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |'],
      ['art图片', '> [!ALONGSIDE] 图\n> ![](/images/x.png)\n> <!-- alongside-img-alt: alt文字 -->'],
      ['标题正文', '# 标题\n\n正文段落'],
      ['空串', ''],
      ['纯换行', '\n\n\n'],
      ['字面量\\n', 'a\\nb'],
      ['todo组件', '> [!ALONGSIDE] 待办\n> ☐ 事项一\n> ☑ 事项二'],
    ].map(([k, md]) => [k, md, rt(md)]);
  });
  for (const [k, md, out] of t8) {
    console.log('IN :', JSON.stringify(md).slice(0, 70));
    console.log('  OUT:', JSON.stringify(out).slice(0, 200));
  }

  // ===== T3: 长文档 100 段 + 锚点 pos 判断 =====
  console.log('\n=== T3 长文档快照 & 锚点 ===');
  const t3 = await p.evaluate(() => {
    const PM = window.__alongsidePM;
    // 塞 100 段
    const paras = Array.from({ length: 100 }, (_, i) => `<p data-block-id="">第${i + 1}段内容用于bughunt长文档测试</p>`).join('');
    window.setEditorHTML('<p class="h">bughunt长文档</p>' + paras);
    PM.ensurePMBlockIds(window.pmView);
    // 设置锚点：指向第 50 块内部
    const doc = window.pmView.state.doc;
    let targetPos = null, targetId = null, idx = 0;
    doc.forEach((n, off) => { if (n.type.name !== 'title') { idx++; if (idx === 51) { targetPos = off + 1; targetId = n.attrs.blockId; } } });
    window.pmView.dispatch(window.pmView.state.tr.setMeta(PM.anchorKey, { a: targetPos }));
    const sys = window.buildSystemPrompt();
    const anchorLine = sys.split('\n').find(l => l.includes('anchor1'));
    // 检查 anchor1 只出现在一个 block
    const anchorCount = sys.split('\n').filter(l => l.includes('anchor1')).length;
    // 恢复锚点 & 文档
    window.pmView.dispatch(window.pmView.state.tr.setMeta(PM.anchorKey, { a: null }));
    return {
      sysLen: sys.length,
      blockCount: (sys.match(/\[block id=/g) || []).length,
      anchorCount,
      anchorLineHasTarget: anchorLine && anchorLine.includes(targetId),
      anchorLine: anchorLine ? anchorLine.slice(0, 80) : null,
    };
  });
  console.log(JSON.stringify(t3, null, 1));

  // ===== T2 离线协议测试：截断边界 =====
  console.log('\n=== T2 fetchHistory 截断边界（直接构造 DB 行 + 页面 fetchHistory） ===');
  // 在 DB 中插入一个 turn，其 tool_calls 是该 turn 最后几条之一，让 turns 截断切在中间
  const t2 = await p.evaluate(async () => {
    const s = 'bughunt-trunc-test';
    const post = (role, extra) => fetch('/api/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session: s, role, ...extra }) }).then(r => r.json());
    // turn A: user → assistant(tool_calls) → tool
    await post('user', { text: 'bughunt第一轮', meta: { kind: 'request' }, turn_id: 'tA', request_id: 'rA1' });
    await post('assistant', { text: '', tool_calls: [{ id: 'call_x', type: 'function', function: { name: 'edit_workspace', arguments: '{}' } }], meta: { kind: 'tool_calls' }, turn_id: 'tA', request_id: 'rA1' });
    await post('tool', { text: '{"ok":true}', tool_call_id: 'call_x', tool_name: 'edit_workspace', turn_id: 'tA', request_id: 'rA1' });
    await post('assistant', { text: 'bughunt第一轮完成', meta: { kind: 'response_after_tool' }, turn_id: 'tA', request_id: 'rA1' });
    // turn B: user → assistant(tool_calls) —— 故意留成未完成的 tool_calls 尾巴
    await post('user', { text: 'bughunt第二轮', meta: { kind: 'request' }, turn_id: 'tB', request_id: 'rB1' });
    await post('assistant', { text: '', tool_calls: [{ id: 'call_y', type: 'function', function: { name: 'set_title', arguments: '{"title":"x"}' } }], meta: { kind: 'tool_calls' }, turn_id: 'tB', request_id: 'rB1' });
    return s;
  });
  const t2b = await p.evaluate(async (s) => {
    // turns=1: 只应包含最后一个 turn（tB）——尾巴 tool_calls 无 tool 消息跟随
    const r1 = await fetch('/api/messages?limit=500&turns=1&session=' + s).then(r => r.json());
    const h1 = window.fetchHistory ? await window.fetchHistory(1, s) : null;
    return { raw: (r1.messages || []).map(m => m.role + (m.tool_calls_json ? '(tc)' : '')), history1: h1 };
  }, t2);
  console.log('turns=1 raw rows:', JSON.stringify(t2b.raw));
  console.log('fetchHistory(1):', JSON.stringify(t2b.history1));
  await b.close();
})().catch(e => { console.error('ERR', e); process.exit(1); });
