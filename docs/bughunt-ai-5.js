// bughunt-ai-5.js — 真实模型链路：T1 多工具+中途失败恢复 / T5 memory 409 恢复 / T2 四轮 200 验证
const { chromium } = require('playwright');
const __tb = require("./_tb");
const CFG = __tb.modelCfg();
if(!CFG){ console.error("未找到模型配置：见 docs/_tb.js 头注释（env 或 ~/.config/alongside/test.env）"); process.exit(1); }
(async () => {
  const b = await chromium.launch({ executablePath: '/home/stan/.agent-browser/browsers/chrome-153.0.8010.47/chrome', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await __tb(p);   // 令牌注入
  const errs = [];
  p.on('pageerror', e => errs.push(String(e).slice(0, 120)));
  await p.goto('http://localhost:8787/alongside-notes.html');
  await p.waitForTimeout(1500);

  // 配置真实 API
  await p.evaluate((c) => {
    localStorage.setItem('alongside.cfg', JSON.stringify(c));
  }, CFG);
  await p.reload();
  await p.waitForTimeout(1500);

  const send = async (text, timeoutMs = 180000) => {
    await p.evaluate(() => { document.querySelector('#bInput').value = ''; });
    await p.fill('#bInput', text);
    await p.click('#bSend');
    // 等待 generating 结束（按钮态/气泡）
    return p.waitForFunction(() => !document.querySelector('.b-status') &&
      [...document.querySelectorAll('#bThread .b-msg:not(.user)')].length > 0 &&
      state && !state.generating, { timeout: timeoutMs }).then(() => true).catch(() => false);
  };
  const lastAI = () => p.evaluate(() => {
    const ms = [...document.querySelectorAll('#bThread .b-msg:not(.user)')];
    return ms.length ? ms[ms.length - 1].textContent.slice(0, 300) : null;
  });

  // ===== T1: 多工具连发 =====
  console.log('=== T1 多工具链（new_note+set_title+edit_workspace 连发） ===');
  const session0 = await p.evaluate(() => state.session);
  const ok1 = await send('请用工具完成：新开一篇笔记标题叫 bughunt-多工具测试，然后在正文里加三段内容（每段一句话），不用问我，直接执行。');
  console.log('done:', ok1, '| pageerrors:', errs.length);
  console.log('AI最终回复:', await lastAI());
  const s1 = await p.evaluate(() => ({ session: state.session, title: __alongsidePM.getTitleText(pmView), blocks: pmView.state.doc.childCount, tools: [...document.querySelectorAll('#bThread .b-msg')].length }));
  console.log('状态:', JSON.stringify(s1));

  // ===== T1b: 中途工具失败恢复 =====
  console.log('\n=== T1b 工具失败恢复（delete 不存在块） ===');
  const ok2 = await send('请用 edit_workspace 工具执行一个 delete 操作，target_id 用 "bughunt-不存在-xyz"，然后告诉我结果。');
  console.log('done:', ok2, '| pageerrors:', errs.length);
  console.log('AI最终回复:', await lastAI());

  // ===== T2: 连续第4轮是否 200 =====
  console.log('\n=== T2 连续多轮后下一请求 ===');
  const ok3 = await send('bughunt：请只回复两个字：收到');
  console.log('done:', ok3, '| pageerrors:', errs.length);
  console.log('AI最终回复:', await lastAI());

  // ===== T5: memory 409 恢复 =====
  console.log('\n=== T5 update_memory 409 恢复 ===');
  // 外部篡改 memory.md
  const memNow = await p.evaluate(() => state.memory);
  require('fs');
  await b.close();

  // 在外部写 memory.md
  const fs = require('fs');
  fs.writeFileSync('memory.md', (memNow || '') + '\n<!-- bughunt external edit -->外部修改标记 bughunt-external', 'utf8');
  console.log('memory.md 已外部篡改');

  const b2 = await chromium.launch({ executablePath: '/home/stan/.agent-browser/browsers/chrome-153.0.8010.47/chrome', args: ['--no-sandbox'] });
  const p2 = await b2.newPage();
  await __tb(p2);   // 令牌注入
  await p2.goto('http://localhost:8787/alongside-notes.html');
  await p2.waitForTimeout(1500);
  await p2.evaluate((c) => {
    localStorage.setItem('alongside.cfg', JSON.stringify(c));
  }, CFG);
  await p2.reload(); await p2.waitForTimeout(1500);
  // state.memory 仍是旧的（loadMemory 只在启动跑一次；这里刷新后 loadMemory 会读到新内容，所以需要模拟过期缓存）
  const memNew = await p2.evaluate(() => state.memory);
  console.log('刷新后 state.memory 含外部标记:', memNew.includes('bughunt-external'));
  // 人为把 state.memory 置回旧值，模拟过期缓存
  await p2.evaluate((old) => { state.memory = old; }, memNow);
  const ok5 = await p2.fill('#bInput', 'bughunt：请用 update_memory 工具在长期记忆里追加一条「bughunt-409测试条目」，用工具完成，不要问我。')
    .then(() => p2.click('#bSend'))
    .then(() => p2.waitForFunction(() => state && !state.generating, { timeout: 180000 }).then(() => true).catch(() => false));
  console.log('done:', ok5);
  const memAfter = await p2.evaluate(() => state.memory);
  console.log('AI回复:', await p2.evaluate(() => {
    const ms = [...document.querySelectorAll('#bThread .b-msg:not(.user)')];
    return ms.length ? ms[ms.length - 1].textContent.slice(0, 250) : null;
  }));
  console.log('memory 含测试条目:', memAfter.includes('bughunt-409测试条目'), '| memory 含外部标记(未丢):', memAfter.includes('bughunt-external'));

  // ===== 清理 =====
  console.log('\n=== 清理测试笔记 ===');
  const del = await p2.evaluate(async () => {
    const r = await fetch('/api/notes/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'bughunt' }) }).then(x => x.json());
    const titles = (r.results || []).map(n => n.title).filter(t => t.includes('bughunt'));
    let deleted = [];
    for (const t of [...new Set(titles)]) {
      const d = await fetch('/api/notes', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: t }) }).then(x => x.json());
      deleted.push(t + ':' + JSON.stringify(d).slice(0, 40));
    }
    return deleted;
  });
  console.log('删除:', JSON.stringify(del));
  // 恢复 memory.md（去掉 bughunt 标记和测试条目）
  const memClean = fs.readFileSync('memory.md', 'utf8')
    .replace(/\n?<!-- bughunt external edit -->外部修改标记 bughunt-external/g, '')
    .replace(/^.*bughunt-409测试条目.*\n?/gm, '');
  fs.writeFileSync('memory.md', memClean, 'utf8');
  console.log('memory.md 已清理');
  await b2.close();
})().catch(e => { console.error('ERR', e); process.exit(1); });
