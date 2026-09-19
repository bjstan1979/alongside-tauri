// bughunt2-ai-3.js — T8b 409 回归干净复测 + 测试数据清理，只读不改产品代码
const { firefox } = require('playwright');
const __tb = require("./_tb");
const fs = require('fs');
const { DatabaseSync } = (() => { try { return require('node:sqlite'); } catch (e) { return {}; } })();
const PAGE = 'http://localhost:8787/alongside-notes.html';
const CFG = __tb.modelCfg();
if(!CFG){ console.error("未找到模型配置：见 docs/_tb.js 头注释（env 或 ~/.config/alongside/test.env）"); process.exit(1); }
const ORIG_MEM = fs.readFileSync('memory.md', 'utf8');

(async () => {
  const browser = await firefox.launch();
  const page = await (await browser.newContext()).newPage();
  await page.goto(PAGE);
  await page.evaluate(c => {
    localStorage.setItem('alongside.cfg', JSON.stringify(c));
  }, CFG);
  await page.reload();
  await page.waitForFunction(() => window.pmView, null, { timeout: 15000 });

  // ===== T8b 干净复测：构造 state.memory 与磁盘不一致 → update_memory 必须 409 且错误内嵌磁盘最新全文 =====
  fs.writeFileSync('memory.md', '# T8b 磁盘版本\n- 这是磁盘上的最新记忆全文标记 XYZDISK');
  const r409 = await page.evaluate(async () => {
    state.memory = '# 浏览器里的过期版本';   // 与磁盘不一致
    const r = await executeToolCall({ function: { name: 'update_memory', arguments: JSON.stringify({ content: '# 浏览器里的过期版本\n- 无意义写入', summary: 'x' }) } });
    return { ok: r.ok, error: r.error || '' };
  });
  console.log('### T8b 409 回归');
  console.log('  ok=' + r409.ok + '（预期 false）');
  console.log('  错误含"已被外部修改": ' + r409.error.includes('已被外部修改'));
  console.log('  错误内嵌磁盘最新全文(XYZDISK): ' + r409.error.includes('XYZDISK'));
  console.log('  409 后 state.memory 已重同步: ' + (await page.evaluate(() => state.memory.includes('XYZDISK'))));

  // 恢复 memory
  fs.writeFileSync('memory.md', ORIG_MEM);
  await page.evaluate(async (orig) => {
    await fetch(BRIDGE_URL + '/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: orig, expected_content: '' }) }).catch(() => {});
    state.memory = orig;
  }, ORIG_MEM);
  await browser.close();

  // ===== 清理：bughunt2 笔记 / 测试会话消息 / 测试图片 =====
  const db = new DatabaseSync('alongside.db');
  const delNotes = db.prepare("DELETE FROM notes WHERE title LIKE 'bughunt2%' OR session LIKE 'bughunt2%'").run();
  const delMsgs = db.prepare("DELETE FROM messages WHERE session LIKE 'bughunt2%' OR session='s-1789747394414'").run();
  console.log('\n### 清理');
  console.log('  删除 notes: ' + delNotes.changes + '，删除 messages: ' + delMsgs.changes);
  db.close();
  const before = fs.readdirSync('images').length;
  for (const f of fs.readdirSync('images')) if (f === 'img-1789747532068-760741.png') fs.unlinkSync('images/' + f);
  console.log('  删除测试图片 1 张（images ' + before + ' -> ' + fs.readdirSync('images').length + '）');
  console.log('  memory.md 恢复: ' + (fs.readFileSync('memory.md', 'utf8') === ORIG_MEM ? '是' : '否'));
})().catch(e => { console.error('FATAL', e); process.exit(1); });
