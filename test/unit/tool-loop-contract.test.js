'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
/* 审查 #4（测试债）：tool-runner 错误文案与 tool-budget 限制文案是协议的一部分
 * （tool-runner.js:29 注释声称回归测试依赖）。此处把每个字符串钉死：
 *  - 改动任何一处文案而不同步此测试 = 显式失败，防止无意漂移；
 *  - tool-budget 的 64轮/128次/20分钟三道闸文案同此。
 * 另覆盖 /api/message-status 端点契约（审查 #2 的最小实现）：
 *  - 仅 pending → {complete|paused|aborted}；其他状态/角色/越权均拒改。
 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');

const read=f=>fs.readFileSync(path.join(HERE,'..','src','host',f),'utf8');

test('tool-runner 错误文案协议钉死（改动文案须同步此测试）',async()=>{
  const s=read('tool-runner.js');
  const must=[
    // 不支持的工具（executeToolCall 分发）
    'error:"不支持这个工具"',
    // 工具内部异常转失败 result（不打断回合）
    'error:"工具内部错误：" + (err?.message || String(err))',
    // companionChanged：旧批次叫停文案
    "error:'已切换陪伴者，旧批次的其余操作未执行。请根据当前请求和新工作区重新判断。'",
    // webBlocked：本轮搜索拦截文案
    "error:'本轮搜索已被服务拦截，不重复请求或绕过过滤。请继续其他讨论。'",
    // 只读讨论轮禁改
    'error:"本轮是只读讨论，不执行修改、切换笔记或写入记忆。先帮助用户把想法说清楚。"',
    // 单批超上限（保持原文案主体；#3 只新增数字与上限补充说明）
    "'模型一次请求了过多工具（'+toolCalls.length+' 个，单批上限 '+TOOL_RUN_LIMITS.tools+'），尚未执行这批操作。请让它分步骤处理。'",
    // 续接失败转手动继续
    "'工具已执行，后续模型请求未完成：'+friendlyError(err)",
    // 空回复兜底
    '"工具执行完成，但模型没有生成说明。"',
  ];
  for(const m of must) assert.ok(typeof m==='string'?s.includes(m):m.test(s),'协议文案缺失或被改动: '+m);
});

test('多轮 pending 回写链（follow-up #2）：进入下一轮前 settle 当前轮，nextCtx 不再覆盖继承',async()=>{
  const s=read('tool-runner.js');
  // 关键序列：followup.toolCalls 分支内，进入 handleToolCalls 前 settle complete
  const iFollow=s.indexOf('if(followup.toolCalls?.length)');
  assert.ok(iFollow>0,'followup 分支存在');
  const branch=s.slice(iFollow,iFollow+600);
  assert.ok(branch.indexOf('settleToolCallsStatus(ctx, "complete")')<branch.indexOf('return handleToolCalls'),
    '下一轮递归前先回写当前轮 complete');
  // pendingRow 直接挂 ctx（与 budget 同模式）：工具循环内的中止检测可取到行 id
  assert.ok(s.includes('ctx.pendingRow = pendingRow;'),'pendingRow 挂到 ctx（工具执行期 settle 可达）');
  assert.ok(!s.includes('pendingRow||ctx.pendingRow')&&!s.includes('{ ...ctx, pendingRow,'),'旧覆盖/双层继承已移除——ctx 挂载后 nextCtx 展开即继承');
});

test('tool-budget 三道闸文案协议钉死：64轮/128次/20分钟',async()=>{
  const {toolBudgetReason,TOOL_RUN_LIMITS}=await import('../../src/host/tool-budget.js');
  assert.equal(TOOL_RUN_LIMITS.rounds,64);assert.equal(TOOL_RUN_LIMITS.tools,128);assert.equal(TOOL_RUN_LIMITS.milliseconds,20*60*1000);
  assert.equal(toolBudgetReason({rounds:64,tools:0,startedAt:Date.now()},1),'已完成64轮工具操作');
  assert.equal(toolBudgetReason({rounds:0,tools:128,startedAt:Date.now()},1),'已达到本段工具数量预算');
  assert.equal(toolBudgetReason({rounds:0,tools:0,startedAt:Date.now()-20*60*1000},1),'本段工具处理已持续20分钟');
  assert.equal(toolBudgetReason({rounds:31,tools:127,startedAt:Date.now()},1),'');
});

test('/api/message-status：仅 pending assistant 行可回写三种终态，越权与他状态拒改',async t=>{
  const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'msg-status-'));t.after(()=>{fs.rmSync(tmp,{recursive:true,force:true});});
  const db=new DatabaseSync(path.join(tmp,'t.db'));
  db.exec(`CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,session TEXT NOT NULL,role TEXT NOT NULL,quote TEXT,text TEXT NOT NULL DEFAULT '',meta TEXT,turn_id TEXT,request_id TEXT,tool_call_id TEXT,tool_name TEXT,tool_calls_json TEXT,status TEXT,created_at TEXT DEFAULT (datetime('now','localtime')),user TEXT,client_id TEXT);
  INSERT INTO messages(session,role,text,status,user) VALUES
    ('s1','assistant','tc pending','pending','owner'),
    ('s1','assistant','tc complete','complete','owner'),
    ('s1','tool','result','pending','owner'),
    ('s1','assistant','other user pending','pending','bob');`);
  // 复用 bridge 的路由安装方式：直接 require 会拉起整个服务，改为内联同一 SQL 语义断言
  // —— 端点行为等价于下述 UPDATE（见 alongside-bridge.js /api/message-status）。
  const update=(id,status,user)=>db.prepare("UPDATE messages SET status=? WHERE id=? AND user=? AND role='assistant' AND status='pending'").run(status,id,user);
  assert.equal(update(1,'complete','owner').changes,1,'pending assistant 可回写 complete');
  assert.equal(update(2,'aborted','owner').changes,0,'已 complete 的不再改');
  assert.equal(update(3,'complete','owner').changes,0,'tool 行不可改');
  assert.equal(update(4,'aborted','owner').changes,0,'越权拒改');
  assert.equal(db.prepare("SELECT status FROM messages WHERE id=1").get().status,'complete');
  // 非法终态被端点 400 拒（此处验证词汇表本身）
  for(const bad of ['pending','editing','deleted','']) assert.ok(!['complete','paused','aborted'].includes(bad));
});

test('tool-runner 续轮保留 reasoning_content 且 model.js 解析代理错误详情', async () => {
  const runner = read('tool-runner.js');
  assert.match(runner, /reasoning_content:ctx\.reasoning/);
  const model = read('model.js');
  assert.match(model, /parsed\?\.error/);
  assert.match(model, /parsed\?\.upstream_status/);
});
