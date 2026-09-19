// bughunt-ai-7.js — T5 memory 409 恢复（修正等待）+ T7 set_title 数字参数（真实模型）
const { chromium } = require('playwright');
const __tb = require("./_tb");
const CFG = __tb.modelCfg();
if(!CFG){ console.error("未找到模型配置：见 docs/_tb.js 头注释（env 或 ~/.config/alongside/test.env）"); process.exit(1); }
const EXE = '/home/stan/.agent-browser/browsers/chrome-153.0.8010.47/chrome';
(async () => {
  const b = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  const p = await b.newPage();
  await __tb(p);   // 令牌注入
  const errs = [];
  p.on('pageerror', e => errs.push(String(e).slice(0, 100)));
  await p.goto('http://localhost:8787/alongside-notes.html');
  await p.waitForTimeout(1200);
  await p.evaluate(c => localStorage.setItem('alongside.cfg', JSON.stringify(c)), CFG);
  await p.reload(); await p.waitForTimeout(1500);

  const converse = async (text, timeout = 150000) => {
    const before = await p.evaluate(() => [...document.querySelectorAll('#bThread .b-msg')].length);
    await p.fill('#bInput', text);
    await p.click('#bSend');
    // 等 generating 变 true（轮询直到出现）
    await p.waitForFunction(() => state.generating === true, { timeout: 10000 }).catch(() => {});
    // 再等 generating 变回 false 且气泡数增加
    return p.waitForFunction((n) => state.generating === false &&
      [...document.querySelectorAll('#bThread .b-msg')].length > n, before, { timeout }).then(() => true).catch(() => false);
  };
  const lastMsgs = () => p.evaluate(() => [...document.querySelectorAll('#bThread .b-msg:not(.user)')].slice(-2).map(m => m.textContent.replace(/\d{2}:\d{2}(:\d{2})?$/, '').slice(0, 200)));

  // ===== T7: set_title 数字参数 =====
  console.log('=== T7 set_title(title=42 数字) 真实模型 ===');
  const titleBefore = await p.evaluate(() => __alongsidePM.getTitleText(pmView));
  let ok = await converse('bughunt：请调用 set_title 工具，参数 title 直接传数字 42（JSON 里不要引号），看看系统返回什么，然后原样告诉我工具返回的内容。');
  console.log('done:', ok, '| pageerrors:', errs.length);
  console.log('回复:', JSON.stringify(await lastMsgs()));
  const titleAfter = await p.evaluate(() => __alongsidePM.getTitleText(pmView));
  console.log('标题变化:', titleBefore, '→', titleAfter);

  // ===== T5: memory 409 =====
  console.log('\n=== T5 update_memory 409 恢复 ===');
  const fs = require('fs');
  const memOrig = fs.readFileSync('memory.md', 'utf8');
  // 先正常记忆状态，然后外部篡改（浏览器 state.memory 是旧的）
  fs.writeFileSync('memory.md', memOrig + '\nbughunt-外部新增行-请保留', 'utf8');
  // 此时页面 state.memory 还是旧值（启动时读的），模拟竞态：另一端改了记忆
  const staleMem = await p.evaluate(() => state.memory);
  console.log('页面缓存过期(stale):', !staleMem.includes('bughunt-外部新增行'));
  ok = await converse('bughunt：请用 update_memory 工具在长期记忆的末尾追加一行「bughunt-409测试条目」。注意：另一端可能修改过记忆，如果遇到冲突请读取最新内容后在最新内容基础上追加，再重试提交。');
  console.log('done:', ok, '| pageerrors:', errs.length);
  console.log('回复:', JSON.stringify(await lastMsgs()));
  const memAfter = await p.evaluate(() => state.memory);
  console.log('memory 含测试条目:', memAfter.includes('bughunt-409测试条目'), '| 外部行保留:', memAfter.includes('bughunt-外部新增行'));

  // 恢复 memory.md
  fs.writeFileSync('memory.md', memOrig, 'utf8');
  console.log('memory.md 已还原');

  // 清理本测试创建的笔记（title 含 bughunt）
  const del = await p.evaluate(async () => {
    const r = await fetch('/api/notes?q=bughunt').then(x => x.json());
    const out = [];
    for (const n of (r.notes || [])) {
      if (n.title.includes('bughunt')) {
        await fetch('/api/notes', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: n.id }) });
        out.push(n.title);
      }
    }
    return out;
  });
  console.log('清理笔记:', JSON.stringify(del));
  await b.close();
})().catch(e => { console.error('ERR', e); process.exit(1); });
