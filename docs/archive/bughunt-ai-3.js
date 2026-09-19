// bughunt-ai-3.js — 浏览器内逻辑测试：T7 容错 / T8 往返 / T3 锚点 / buildSystemPrompt
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ executablePath: '/home/stan/.agent-browser/browsers/chrome-153.0.8010.47/chrome', args: ['--no-sandbox'] });
  const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERROR:', String(e).slice(0,150)));
  await p.goto('http://localhost:8787/alongside-notes.html');
  await p.waitForTimeout(1200);

  // ===== T7: applyWorkspaceOps 参数容错 =====
  console.log('=== T7 applyWorkspaceOps 容错 ===');
  const t7 = await p.evaluate(() => {
    const out = [];
    const run = (ops) => {
      try {
        const err = window.__alongsidePM.applyWorkspaceOps(window.pmView, ops);
        // 恢复：撤销（history undo）
        window.pmView.dispatch(window.pmView.state.tr.setMeta('appendHistory', false));
        return String(err);
      } catch (e) { return 'UNCAUGHT THROW: ' + e.message; }
    };
    out.push(['ops=null', run(null)]);
    out.push(['ops=undefined', run(undefined)]);
    out.push(['ops="str"', run('str')]);
    out.push(['ops={}', run({})]);
    out.push(['ops=[null]', run([null])]);
    out.push(['ops=[{}]', run([{}])]);
    out.push(['ops=[{op:unknown}]', run([{ op: 'unknown_kind' }])]);
    out.push(['ops=[{op:delete,target_id:不存在}]', run([{ op: 'delete', target_id: 'nonexistent' }])]);
    out.push(['ops=[{op:replace,target_id:bad}]', run([{ op: 'replace', target_id: 'bad-id', markdown: 'x' }])]);
    // 恢复文档：撤销所有 remote 变更 —— 用 localStorage 保存再 setEditorHTML 复位
    return out;
  });
  for (const [k, v] of t7) console.log(k.padEnd(42), '→', v.slice(0, 90));

  // ===== T8: docToMarkdown 往返 =====
  console.log('\n=== T8 md → htmlToDoc → docToMarkdown 往返 ===');
  const t8 = await p.evaluate(() => {
    const PM = window.__alongsidePM;
    const rt = (md) => {
      try {
        const html = PM.mdToNoteHTML(md);
        const doc = PM.htmlToDoc(html);
        return PM.docToMarkdown(doc);
      } catch (e) { return 'THROW: ' + e.message.slice(0, 120); }
    };
    return [
      ['空标题+段落', '一段正文'],
      ['纯空格标题', '   \n\n正文'],
      ['blockquote嵌套', '> 外层\n> > 内层'],
      ['blockquote单行', '> 引用'],
      ['art表格', '> [!ALONGSIDE] 表\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |'],
      ['art图片', '> [!ALONGSIDE] 图\n> ![](/images/x.png)\n> <!-- alongside-img-alt: alt文字 -->'],
      ['标题+正文', '# 标题\n\n正文段落'],
      ['空串', ''],
      ['只有换行', '\n\n\n'],
      ['字面量反斜杠n', 'a\\nb'],
    ].map(([k, md]) => [k, md, rt(md)]);
  });
  for (const [k, md, out] of t8) {
    console.log('IN :', JSON.stringify(md).slice(0, 60));
    console.log('  OUT:', JSON.stringify(out).slice(0, 180));
  }

  await b.close();
})().catch(e => { console.error('ERR', e); process.exit(1); });
