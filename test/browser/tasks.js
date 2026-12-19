"use strict";
/* 浏览器回归 · 后台任务与本地语音（2 个套件）
   用法：node test/browser/tasks.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     tasks                 ← test/regression-tasks.js
     voice-local           ← test/regression-voice-local.js */
const { defineDomain } = require("../_domain");

defineDomain(module, { browser: true }, {

/* ═══ tasks ═══════════════════════════════════════════════════════ */
"tasks": { origin: "regression-tasks.js", run: (require, __dirname, __filename) => {
'use strict';
// Isolated database and deterministic OpenAI Responses double; real browser, adapter and worker.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<250;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('Task condition timed out');}
(async()=>{
  /* 夹具/桥接走 harness。本套件要重启桥接（worker 持久化验证），start/stop
     直接换绑 harness 返回的 child/base；fixture 经 nodeArgs 预载，host bundle
     用仓库预构建版（harness 符号链接），省掉每次的 esbuild。 */
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-tasks-' });
  fs.copyFileSync(path.join(__dirname,'antigravity-fixture.cjs'),path.join(tmp,'fixture.cjs'));
  const token='tasks-test-only-token',errors=[];
  let child=null,browser,page;
  let base=null;
  async function start(){
    const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], nodeArgs:['--require',path.join(tmp,'fixture.cjs')] });
    child=bridge.child; base=bridge.base;
  }
  async function stop(){if(child&&child.exitCode===null){const exit=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await exit;}}
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const OAUTH_REDIRECT=require('../alongside-openai-oauth.js').REDIRECT;
  const check=s=>console.log('PASS: '+s);
  /* 238b7c6 把「执行与资料权限」收进折叠区：触碰其中字段前按用户路径展开一次。 */
  const openTaskOptions=async()=>{
    const details=page.locator('#taskForm details.task-options').first(),summary=page.locator('#taskForm details.task-options > summary').first();
    if(await details.getAttribute('open')===null)await summary.click();
    await page.waitForFunction(()=>document.querySelector('#taskForm details.task-options')?.open===true);
  };
  try{
    await start();
    const login=await api('openai-oauth/login',{}),state=new URL(login.data.url).searchParams.get('state');
    assert.equal((await api('openai-oauth/complete',{callback:OAUTH_REDIRECT+'?state='+state+'&code=task-code&client_id=dynamic_agent_client'})).status,200);
    browser=await harness.launchBrowser();const context=await browser.newContext({viewport:{width:1520,height:1000}});
    const openPage=async()=>{const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));await tb(p,token);await p.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'openai-oauth',model:'gpt-5.5'}));});await p.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());await p.goto(base,{waitUntil:'commit'});await tb.waitSettled(p);return p;};
    page=await openPage();await page.evaluate(()=>setEditorHTML('<h1>共读研究</h1><p>我继续写我的笔记。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),before=await page.evaluate(()=>noteToMarkdown()),session=await page.evaluate(()=>state.session);
    const originalMessages=(await api('messages?session='+encodeURIComponent(session))).data.messages;
    await page.locator('#referenceFile').setInputFiles({name:'共读材料.md',mimeType:'text/markdown',buffer:Buffer.from('# 共读材料\n\n阅读使我们获得新的理解。')});await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'));
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();
    await page.locator('#agreementBtn').click();await page.locator('#agreementTasks').click();if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();await page.locator('#taskNew').click();
    await page.locator('#taskForm [name=model]').selectOption('gpt-5.5');await page.locator('#taskForm [name=title]').fill('读书调研');await page.locator('#taskForm [name=instruction]').fill('task-wait 阅读材料，整理一份报告');
    await openTaskOptions();assert.match(await page.locator('#taskForm details.task-options > summary').first().innerText(),/执行与资料权限/);
    /* Regression (2026-11-06): the form is a flex column, so collapsed <details>
       were squashed to ~30px. The number inputs stayed "visible" but were clipped by
       overflow, so users could not change any execution-budget field. */
    {
      const budget=page.locator('#taskForm details.task-history').first();
      await budget.locator('summary').click();
      await page.waitForFunction(()=>document.querySelector('#taskForm details.task-history')?.open===true);
      assert.ok(await budget.evaluate(e=>e.getBoundingClientRect().height)>200,'budget block keeps its expanded height');
      for(const [name,value] of [['minutes','7'],['rounds','5'],['tools','9'],['tokens','4096']]){
        const input=page.locator('#taskForm [name='+name+']');
        await input.scrollIntoViewIfNeeded();await input.click();await input.fill(value);
        assert.equal(await input.inputValue(),value,name+' budget field is editable');
      }
      await budget.locator('summary').click();
    }
    assert.equal(await page.locator('#taskReferences input:checked').count(),0);
    assert.equal(await page.locator('#taskReferences input').first().isVisible(),false,'资料选择默认收起');
    await page.locator('#taskReferences summary').click();await page.locator('#taskReferences input').first().check();
    assert.match(await page.locator('#taskReferences summary').innerText(),/1\/8/);
    await page.locator('#taskReferences input').first().press('Escape');
    assert.equal(await page.locator('#taskReferences input').first().isVisible(),false,'Escape收起资料下拉');await page.locator('#taskForm [name=web]').uncheck();
    await page.locator('#taskSave').click();await page.waitForSelector('.task-item');assert.equal((await api('tasks?note_uid='+uid)).data.runs.length,0);
    const row=page.locator('.task-item').filter({hasText:'读书调研'});
    assert.equal(await row.locator('.task-description').isVisible(),false,'任务内容默认隐藏');
    assert.equal(await row.locator('.task-actions').isVisible(),false,'任务动作默认隐藏');
    await row.locator('summary').click();
    assert.equal(await row.locator('.task-description').isVisible(),true,'点击任务显示内容');
    const textBox=await row.locator('.task-description').evaluate(n=>({resize:getComputedStyle(n).resize,max:getComputedStyle(n).maxHeight}));
    assert.equal(textBox.resize,'vertical');assert.equal(textBox.max,'none');
    const description=await row.locator('.task-description').boundingBox();
    await page.mouse.move(description.x+description.width-3,description.y+description.height-3);await page.mouse.down();await page.mouse.move(description.x+description.width-3,description.y+description.height+95,{steps:8});await page.mouse.up();
    assert.ok((await row.locator('.task-description').boundingBox()).height>description.height+50,'拖拽实际增高文本框');await row.getByRole('button',{name:'定时执行',exact:true}).click();await row.locator('input').fill('2099-01-01T12:00');
    // A real polling response must not erase the inline scheduling form.
    await page.waitForResponse(r=>r.url().includes('/api/tasks?'));assert.equal(await row.locator('input').inputValue(),'2099-01-01T12:00');await row.getByRole('button',{name:'取消',exact:true}).click();
    await row.getByRole('button',{name:'立即执行',exact:true}).click();await until(async()=>(await api('tasks?note_uid='+uid)).data.runs[0]?.status==='running');
    await page.close();await until(async()=>(await api('tasks?note_uid='+uid)).data.runs[0]?.status==='completed');
    let run=(await api('tasks?note_uid='+uid)).data.runs[0];assert.equal((await api('messages?session='+encodeURIComponent(session))).data.messages.length,originalMessages.length);
    page=await openPage();assert.equal(await page.evaluate(()=>noteToMarkdown()),before);await tb.openMaterials(page);await page.waitForSelector('.material-item');
    /* 238b7c6 起成果按时间线保留，“未读义务”与任务未读计数已被有意移除（materials.js）。 */
    assert.equal(await page.locator('.material-unread').count(),0,'成果不再有未读标记');
    assert.equal((await page.locator('#taskUnread').innerText()).trim(),'','任务页不再显示未读计数');
    await page.locator('.material-item').filter({hasText:'读书调研'}).click();
    await page.waitForResponse(r=>r.url().includes('/api/tasks?'));await page.waitForTimeout(200);
    assert.equal(await page.locator('.material-unread').count(),0,'轮询后仍无未读标记');
    check('task results stay on the timeline without unread obligations');
    await page.waitForSelector('#readerTaskActions .reply-append button');await page.waitForSelector('#readerContent strong');assert.equal(await page.evaluate(()=>window.taskXSS),undefined);
    assert.equal(await page.locator('#readerTaskActions .reply-append svg').count(),1,'collection icon works without CDN fonts');
    assert.equal(await page.locator('#readerContent').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(255, 255, 255)');
    assert.equal(await page.locator('.reference-reader').evaluate(n=>n.classList.contains('docked-right')),true,'桌面端阅读器默认停靠右侧分屏');
    await page.locator('#readerDockBtn').click();
    assert.equal(await page.locator('.reference-reader').evaluate(n=>getComputedStyle(n).resize),'both','切回浮窗模式后可自由缩放');
    await page.locator('#readerDockBtn').click();await page.screenshot({path:path.join(tmp,'desktop-results.png'),fullPage:true});
    const bounds=await page.evaluate(()=>({note:document.querySelector('#pmHost').getBoundingClientRect().right,panel:document.querySelector('#materialsPanel').getBoundingClientRect().left,overflow:document.documentElement.scrollWidth>innerWidth}));assert.ok(bounds.note<=bounds.panel);assert.equal(bounds.overflow,false);
    await page.locator('#readerTaskActions .reply-append button').click();await page.waitForFunction(()=>noteToMarkdown().includes('独立调研成果'));assert.match(await page.evaluate(()=>noteToMarkdown()),new RegExp(run.reference_id));
    await page.evaluate(()=>window.pmView.focus());await page.keyboard.press('Control+z');await page.waitForFunction(text=>noteToMarkdown()===text,before);
    check('saved tasks, stable scheduling form, browser-closed execution, rich report, explicit append and undo without chat pollution');
    assert.equal(await page.locator('#readerQuote').count(),0);
    await page.locator('#readerBack').click();
    /* 分组折叠状态必须在轮询重渲染后保留（77554d3 曾被强制重新展开） */
    const groupSel='#materialsList details.material-group[data-task-group]';
    const groups=page.locator(groupSel);
    await groups.first().waitFor();
    const gid=await groups.first().getAttribute('data-task-group');
    assert.equal(await groups.first().getAttribute('open')!==null,true,'最新任务组默认展开');
    await groups.first().locator('summary').click();
    assert.equal(await page.locator(groupSel+'[data-task-group="'+gid+'"]').first().getAttribute('open'),null,'点击后收起');
    await page.waitForResponse(r=>r.url().includes('/api/tasks?'));
    await page.waitForTimeout(3600);
    assert.equal(await page.locator(groupSel+'[data-task-group="'+gid+'"]').first().getAttribute('open'),null,'轮询重渲染后仍保持收起');
    await page.locator(groupSel+'[data-task-group="'+gid+'"]').first().locator('summary').click();
    await page.locator('.material-row').filter({hasText:'读书调研'}).getByRole('button',{name:'在下一条消息引用'}).click();
    assert.equal(await page.locator('.reference-chip').filter({hasText:'读书调研'}).count(),1);
    assert.equal(await page.evaluate(()=>state.referenceQuote??null),null);
    await page.locator('.material-item').filter({hasText:'读书调研'}).click();await page.waitForSelector('#readerContent strong');
    if(await page.locator('#minBtn').isVisible())await page.locator('#minBtn').click();
    /* 双栏里抽屉的宽度由分栏决定：拖动/键盘调它的左缘就是调中缝，两侧互补。 */
    const splitBefore=await page.evaluate(()=>({panel:$('#materialsPanel').offsetWidth,note:$('.workspace-note-column').getBoundingClientRect().width}));
    /* 双栏里抽屉的左缘就是中缝：调宽走分隔线，抽屉自己的旧拖杆在桌面收起。 */
    assert.equal(await page.locator('#materialsResize').isVisible(),false,'双栏里不再显示抽屉自己的拖杆');
    await page.locator('#workspaceDivider').focus();await page.keyboard.press('ArrowRight');
    const splitAfter=await page.evaluate(()=>({panel:$('#materialsPanel').offsetWidth,note:$('.workspace-note-column').getBoundingClientRect().width}));
    const grew=splitAfter.note>splitBefore.note;   /* 到边界会被夹住：只校验方向与两侧互补 */
    assert.ok(grew&&splitAfter.panel<splitBefore.panel&&Math.abs((splitBefore.note+splitBefore.panel)-(splitAfter.note+splitAfter.panel))<=1,JSON.stringify({splitBefore,splitAfter}));const width=splitAfter.panel;
    await page.evaluate(()=>document.body.dataset.theme='night');
    assert.equal(await page.locator('#readerContent').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(48, 52, 58)');
    await page.screenshot({path:path.join(tmp,'night-results.png'),fullPage:true});await page.reload({waitUntil:'commit'});await tb.waitSettled(page);    await page.locator('#materialsPanel').waitFor({state:'visible'});
    await page.locator('#materialsClose').click();
    await page.waitForFunction(()=>document.querySelector('#materialsPanel').hidden);
    const chat=await page.locator('#bubble').evaluate(n=>({visible:!!n.offsetParent,width:n.getBoundingClientRect().width}));
    assert.ok(chat.visible&&chat.width>300,'收起抽屉后对话栏回到右栏，不被挤成窄条：'+JSON.stringify(chat));
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.ok(await page.locator('#materialsPanel').isHidden());
    /* 双栏里对话栏不再浮动：头部只留「陪你写」署名与字数。 */
    assert.match(await page.locator('#bWatch').innerText(),/陪你写/);
    await tb.openMaterials(page);
    await page.setViewportSize({width:390,height:844});await tb.openMaterials(page);await page.locator('.material-item').filter({hasText:'读书调研'}).click();await page.waitForSelector('#readerContent strong');await page.screenshot({path:path.join(tmp,'mobile-results.png'),fullPage:true});assert.equal(await page.locator('.page').evaluate(n=>getComputedStyle(n).visibility),'visible');await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    /* 阅读器浮窗化（58d0ee5）后移动端浮窗 z-47 盖住面板关闭键：先收阅读器浮窗再关面板（旧断言只点 materialsClose 会被浮窗拦截 pointer） */
    if(await page.locator('#readerClose').isVisible())await page.locator('#readerClose').click();if(await page.locator('#materialsClose').isVisible())await page.locator('#materialsClose').click();
    /* 手机上正文与对话是分页而非浮层：切回「笔记正文」才看得到纸。 */
    await page.locator('[data-workspace-view="note"]').click();assert.ok(await page.locator('.page').isVisible());
    check('result library reference, coordinated desktop layout, remembered collapse/width, day/night and narrow screens');
    await page.setViewportSize({width:1520,height:1000});await tb.openMaterials(page);await page.locator('.material-item').filter({hasText:'读书调研'}).click();await page.locator('#readerTaskActions').getByRole('button',{name:'继续研究',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('#taskForm').hidden&&!document.querySelector('#taskSave').disabled);assert.equal(await page.locator('#taskReferences input:checked').count(),2);assert.match(await page.locator('#taskParent').innerText(),/原成果保留/);
    await page.locator('#taskForm [name=title]').fill('继续研究读书问题');await page.locator('#taskForm [name=instruction]').fill('请核实原报告的结论');await page.locator('#taskSave').click();await page.waitForSelector('.task-item');
    let data=(await api('tasks?note_uid='+uid)).data,follow=data.tasks.find(t=>t.title==='继续研究读书问题');assert.equal(follow.parent_run_id,run.id);assert.ok(follow.reference_ids.includes(run.reference_id));
    const followRow=page.locator('.task-item').filter({hasText:'继续研究读书问题'});await followRow.locator('summary').click();await followRow.getByRole('button',{name:'立即执行',exact:true}).click();await until(async()=>(await api('tasks?note_uid='+uid)).data.runs.some(r=>r.task_id===follow.id&&r.status==='completed'));
    await page.waitForResponse(r=>r.url().includes('/api/tasks?'));await followRow.getByRole('button',{name:'查看记录'}).click();await page.waitForSelector('.task-lineage button');assert.match(await page.locator('.task-lineage').innerText(),/研究起点.*读书调研/);
    await page.locator('.task-lineage button').click();await page.waitForFunction(()=>document.querySelector('.task-run-title')?.textContent==='读书调研');assert.match(await page.locator('.task-lineage').innerText(),/后续研究/);
    await page.locator('#tasksTab').click();await page.locator('#taskNew').click();await page.waitForFunction(()=>!document.querySelector('#taskForm').hidden&&!document.querySelector('#taskSave').disabled);
    await openTaskOptions();await page.locator('#taskForm [name=title]').fill('周期研究');await page.locator('#taskForm [name=instruction]').fill('关注新增和变化');await page.locator('#taskForm [name=when]').selectOption('daily');await page.locator('#taskForm [name=timezone]').fill('Asia/Shanghai');await page.locator('#taskForm [name=time]').fill('09:30');await page.locator('#taskForm [name=missed]').selectOption('ask');await page.locator('#taskForm [name=web]').uncheck();await page.locator('#taskSave').click();await page.waitForSelector('.task-item');
    let cycleRow=page.locator('.task-item').filter({hasText:'周期研究'});await cycleRow.locator('summary').click();await cycleRow.getByRole('button',{name:'编辑',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('#taskForm').hidden&&!document.querySelector('#taskSave').disabled);assert.equal(await page.locator('#taskForm [name=time]').inputValue(),'09:30');await page.locator('#taskForm [name=when]').selectOption('weekly');await page.locator('#taskForm [name=weekday]').selectOption('5');await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'schedule-night.png'),fullPage:true});await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'schedule-mobile.png'),fullPage:true});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});await page.setViewportSize({width:1520,height:1000});await page.locator('#taskSave').click();await page.waitForSelector('.task-item');
    data=(await api('tasks?note_uid='+uid)).data;const cycle=data.tasks.find(t=>t.title==='周期研究');assert.equal(cycle.schedule.kind,'weekly');assert.equal(cycle.schedule.weekday,5);assert.equal(cycle.version,2);assert.equal(data.runs.filter(r=>r.task_id===cycle.id).length,0);
    if((await cycleRow.getAttribute('open'))===null)await cycleRow.locator('summary').click();await cycleRow.getByRole('button',{name:'暂停任务',exact:true}).click();await cycleRow.getByRole('button',{name:'恢复任务',exact:true}).click();await cycleRow.getByRole('button',{name:'立即执行',exact:true}).waitFor();
    for(let i=0;i<2;i++){const next=(await api('tasks/run',{id:cycle.id})).data;await until(async()=>(await api('tasks/run?id='+next.run_id)).data.status==='completed');}
    await page.waitForResponse(r=>r.url().includes('/api/tasks?'));cycleRow=page.locator('.task-item').filter({hasText:'周期研究'});if((await cycleRow.getAttribute('open'))===null)await cycleRow.locator('summary').click();await cycleRow.getByRole('button',{name:'查看记录'}).click();await page.getByText('与上次成果对照',{exact:true}).click();await page.waitForSelector('.task-diff ins');assert.ok(await page.locator('.task-diff ins').count());assert.match(await page.locator('#taskRunView').innerText(),/模型请求 2\/9/);await page.evaluate(()=>document.body.dataset.theme='night');await page.screenshot({path:path.join(tmp,'cycle-diff-night.png'),fullPage:true});await page.evaluate(()=>document.body.dataset.theme='paper');await page.screenshot({path:path.join(tmp,'cycle-diff-day.png'),fullPage:true});
    assert.equal(await page.evaluate(()=>noteToMarkdown()),before);assert.equal((await api('messages?session='+encodeURIComponent(session))).data.messages.length,originalMessages.length);
    check('editable zoned daily/weekly schedules, pause/resume, explicit inherited follow-up, immutable lineage and safe periodic diff');
    await page.close();
    const create=async(extra={})=>(await api('tasks',{note_uid:uid,title:'后台验证',instruction:'报告',reference_ids:[],model:'gpt-5.5',effort:'',web:false,...extra})).data;
    const scheduled=await create({due_at:Date.now()+5000});await stop();await start();await until(async()=>(await api('tasks/run?id='+scheduled.run_id)).data.status==='completed');
    const stopped=await create({instruction:'task-stop'});await until(async()=>(await api('tasks/run?id='+stopped.run_id)).data.report.includes('整理'));await api('tasks/cancel',{id:stopped.run_id});await until(async()=>(await api('tasks/run?id='+stopped.run_id)).data.status==='cancelled');assert.equal((await api('tasks/run?id='+stopped.run_id)).data.reference_id,null);
    const interrupted=await create({instruction:'task-stop'});await until(async()=>(await api('tasks/run?id='+interrupted.run_id)).data.report.includes('整理'));
    await stop();await start();const interruptedRun=(await api('tasks/run?id='+interrupted.run_id)).data;assert.equal(interruptedRun.status,'awaiting_confirmation');assert.equal(interruptedRun.recoverable,true);assert.equal(interruptedRun.tool_count,1);assert.equal((await api('tasks/resume',{id:interrupted.run_id})).status,409);
    page=await openPage();if(await page.locator('#materialsPanel').isHidden())await tb.openMaterials(page);await page.locator('#tasksTab').click();await page.waitForSelector('.task-item');const interruptedRow=page.locator('.task-item').filter({hasText:'等待确认'});await interruptedRow.locator('summary').click();await interruptedRow.getByRole('button',{name:'查看记录'}).click();await page.waitForSelector('#taskRunView .task-error');
    /* askConfirm 应用内对话框：取消=不续跑，确认=续跑 */
    await page.getByRole('button',{name:'继续执行',exact:true}).click();await page.locator('.ask-confirm-dialog').getByRole('button',{name:'取消'}).click();assert.equal((await api('tasks/run?id='+interrupted.run_id)).data.status,'awaiting_confirmation');
    fs.writeFileSync(path.join(tmp,'resume-task'),'fixture only');await page.getByRole('button',{name:'继续执行',exact:true}).click();await page.locator('.ask-confirm-dialog').getByRole('button',{name:'确认'}).click();await until(async()=>(await api('tasks/run?id='+interrupted.run_id)).data.status==='completed');const resumed=(await api('tasks/run?id='+interrupted.run_id)).data;assert.equal(resumed.tool_count,1);assert.equal(resumed.round_count,3);
    assert.equal((await api('tasks?note_uid='+uid,undefined,'wrong')).status,401);assert.equal((await fetch(base+'/alongside-tasks.js')).status,404);assert.equal((await fetch(base+'/alongside-task-schedule.js')).status,404);
    assert.equal((await api('tasks/run?id='+run.id,undefined,'not-a-valid-token')).status,401);
    assert.deepEqual(errors,[]);check('scheduled run survives restart, stop aborts stream, interrupted requests never auto-replay, private routes and tenant boundaries');
    await page.evaluate(()=>logExchange('user',{text:'同一会话的记忆锚点：我们关注理解而非效率',meta:{kind:'request'}}));
    const delegated=await page.evaluate(()=>executeToolCall({id:'delegate-check',function:{name:'task_manage',arguments:JSON.stringify({action:'create',options:{title:'AI委派验证',instruction:'按背景调查',due_at:null,web:false}})}}));
    assert.ok(delegated.ok,JSON.stringify(delegated));let delegatedTask=(await api('tasks?note_uid='+uid)).data.tasks.find(t=>t.id===delegated.id);assert.equal(delegatedTask.created_by,'agent');assert.equal(delegatedTask.notify,1,'陪伴者派单默认完成回报，不需要本篇授权');
    const denied=await page.evaluate(()=>executeToolCall({id:'denied-wake',function:{name:'task_manage',arguments:JSON.stringify({action:'create',options:{title:'未授权唤醒',instruction:'继续思考',execution_mode:'wake',due_at:null}})}}));assert.equal(denied.ok,false);
    await page.locator('#tasksTab').click();await page.locator('#taskAllowAIWake').check();await until(async()=>(await api('tasks/preferences?note_uid='+uid)).data.allow_ai_wake);
    await page.locator('#taskNew').click();await page.waitForFunction(()=>!document.querySelector('#taskSave').disabled);await openTaskOptions();await page.locator('#taskForm [name=execution_mode]').selectOption('wake');assert.ok(await page.locator('#taskNotifyLabel').isHidden());
    await page.screenshot({path:path.join(tmp,'wake-form.png'),fullPage:true});await page.locator('#taskFormBack').click();
    const gate={note_uid:uid,session,client_id:'test-foreground'};await api('tasks/foreground',{...gate,action:'acquire'});
    const waking=await page.evaluate(()=>executeToolCall({id:'wake-check',function:{name:'task_manage',arguments:JSON.stringify({action:'create',options:{title:'原会话唤醒',instruction:'延续同一会话，看看任务状态',execution_mode:'wake',web:false}})}}));assert.ok(waking.ok,JSON.stringify(waking));
    assert.equal((await api('tasks/run?id='+waking.run_id)).data.status,'queued');
    await page.evaluate(()=>toolNewNote('另一本笔记'));await page.evaluate(()=>toolSaveNote(null,true));const otherUid=await page.evaluate(()=>state.noteUid);
    const wakeNote=(await api('notes/get',{note_uid:uid})).data.note;
    const renewed='s-archived-wake-session-0001';
    assert.equal((await api('session',{action:'restart',note_uid:uid,session,expected_version:wakeNote.version,next_session:renewed})).status,200);
    await api('tasks/foreground',{...gate,session:renewed,action:'release'});await page.close();
    await until(async()=>(await api('tasks/run?id='+waking.run_id)).data.status==='completed');
    const shelves=(await api('bookshelves')).data.bookshelves,wakeShelf=shelves.find(s=>s.notes.some(n=>n.note_uid===uid));
    assert.equal((await api('bookshelves/session',{bookshelf_uid:wakeShelf.bookshelf_uid,session,expected_version:wakeShelf.version})).status,200);
    page=await openPage();assert.equal(await page.evaluate(()=>state.noteUid),otherUid);assert.ok((await page.locator('#bThread').innerText()).includes('沿着同一会话'));
    await page.evaluate(uid=>toolLoadNote(uid),uid);assert.equal(await page.evaluate(()=>state.session),session);await page.waitForFunction(()=>document.querySelector('#bThread').textContent.includes('沿着同一会话'));
    const replies=(await api('tasks/replies?note_uid='+uid+'&session='+session)).data.messages;assert.equal(replies.length,1);assert.equal(await page.locator('[data-source-message="'+replies[0].id+'"]').count(),1);
    await page.reload({waitUntil:'commit'});await tb.waitSettled(page);assert.equal(await page.locator('[data-source-message="'+replies[0].id+'"]').count(),1);assert.equal(await page.evaluate(()=>noteToMarkdown()),before);
    const saved=(await api('notes/get',{note_uid:uid})).data.note;
    assert.ok(saved.wake_page_id);assert.equal(saved.current_page_id,'page-1');assert.equal(saved.session,session);
    assert.equal(await page.evaluate(()=>state.pageList.length),2);
    const oldVersion=await page.evaluate(()=>state.noteVersion);
    const windowId=await page.evaluate(()=>sessionStorage.getItem('alongside.task-window'));
    await api('tasks/foreground',{...gate,client_id:windowId,action:'release'});
    const again=await api('tasks/run',{id:waking.id});assert.equal(again.status,200);
    await until(async()=>(await api('tasks/run?id='+again.data.run_id)).data.status==='completed');
    assert.equal(await page.evaluate(()=>state.pageId),'page-1');assert.equal(await page.evaluate(()=>noteToMarkdown()),before);
    assert.equal(await page.evaluate(()=>state.noteVersion),oldVersion);
    const saveResult=await page.evaluate(()=>toolSaveNote(null,true));assert.match(saveResult,/^已更新/);
    assert.equal(await page.evaluate(()=>state.pageList.length),2);
    const companion=(await api('note-pages?note_uid='+uid+'&page_id='+saved.wake_page_id)).data.note;
    assert.equal((companion.content_md.match(/醒来后留下的精炼想法/g)||[]).length,2);
    assert.equal((await api('notes',{note_uid:uid,page_id:saved.wake_page_id,session,expected_version:oldVersion,title:companion.title,content_md:'不应覆盖',content_json:companion.content_json})).status,409);
    await page.evaluate(id=>turnNotePage('open',id),saved.wake_page_id);await page.waitForFunction(id=>state.pageId===id&&!state.turningPage,saved.wake_page_id);
    assert.match(await page.locator('#pmHost').innerText(),/醒来后留下的精炼想法/);assert.equal(await page.evaluate(()=>state.session),session);
    await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
    await page.screenshot({path:path.join(tmp,'wake-page.png'),fullPage:true});
    await page.evaluate(()=>turnNotePage('open','page-1'));await page.waitForFunction(()=>state.pageId==='page-1');assert.equal(await page.evaluate(()=>noteToMarkdown()),before);
    /* 完成回报不需要本篇授权（2026-10-16 误解修正）：先关掉「允许陪伴者为本篇安排定时唤醒」，
       再派一个后台任务。这是派单的自然回执，必须唤醒陪伴者并在原会话回应，且不占 6 次额度。 */
    assert.equal((await api('tasks/preferences',{note_uid:uid,allow_ai_wake:false})).status,200);
    assert.equal(await page.evaluate(()=>state.session),session,'完成回报仍落在原会话');
    const callback=await page.evaluate(()=>executeToolCall({id:'callback-check',function:{name:'task_manage',arguments:JSON.stringify({action:'create',options:{title:'回报验证单',instruction:'按背景调查',web:false}})}}));
    assert.ok(callback.ok,JSON.stringify(callback));
    assert.equal((await api('tasks?note_uid='+uid)).data.tasks.find(t=>t.id===callback.id).notify,1,'陪伴者派单默认完成回报');
    const callbackWindow=await page.evaluate(()=>sessionStorage.getItem('alongside.task-window'));
    assert.equal((await api('tasks/foreground',{...gate,client_id:callbackWindow,action:'release'})).status,200);
    await page.close();
    await until(async()=>(await api('tasks/run?id='+callback.run_id)).data.status==='completed');
    await until(async()=>(await api('tasks?note_uid='+uid)).data.runs.filter(r=>r.task_id===callback.id).length===2);
    const callbackWake=(await api('tasks?note_uid='+uid)).data.runs.find(r=>r.task_id===callback.id&&r.id!==callback.run_id);
    let callbackReplyId=null;
    await until(async()=>{const m=(await api('tasks/replies?note_uid='+uid+'&session='+session)).data.messages.find(x=>JSON.parse(x.meta).run_id===callbackWake.id);if(!m)return false;callbackReplyId=m.id;return true;});
    const callbackRun=(await api('tasks/run?id='+callbackWake.id)).data;
    assert.equal(callbackRun.status,'completed','未授权也不拦完成回报');
    assert.equal(callbackRun.task.callback,true,'回报运行带 callback 标记，不占定时唤醒额度');
    assert.equal((await api('tasks/preferences?note_uid='+uid)).data.allow_ai_wake,false,'完成回报不会自行开启授权');
    page=await openPage();await page.evaluate(uid=>toolLoadNote(uid),uid);
    await page.waitForFunction(id=>!!document.querySelector('[data-source-message="'+id+'"]'),callbackReplyId);
    check('delegated background task reports back to the original session without wake authorization');
    assert.equal((await fetch(base+'/alongside-task-session.js')).status,404);assert.deepEqual(errors,[]);
    check('real agent task tools, explicit wake opt-in, foreground deferral, browser-closed original-memory wake, cross-note isolation and reload deduplication');
    console.log('Task regression artifacts: '+tmp);
  }catch(e){try{if(page){const dump=await page.evaluate(()=>{const ask=document.querySelector('.ask-confirm-dialog');const info=a=>{if(!a)return null;const r=a.getBoundingClientRect(),cs=getComputedStyle(a);return {open:a.open,connected:a.isConnected,rect:{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)},display:cs.display,vis:cs.visibility,opacity:cs.opacity,backdrop:getComputedStyle(a,'::backdrop').display};};return {dialogs:[...document.querySelectorAll('dialog')].map(d=>({cls:d.className,open:d.open})),ask:info(ask),askBtns:ask?[...ask.querySelectorAll('button')].map(b=>({t:b.textContent,off:b.offsetWidth+'x'+b.offsetHeight})):[]};});console.error('DOM-DUMP:',JSON.stringify(dump));}}catch(e2){console.error('dump fail',e2.message);}
  console.error('Task regression artifacts: '+tmp);if(page&&!page.isClosed())await page.screenshot({path:path.join(tmp,'failure.png'),fullPage:true}).catch(()=>{});throw e;}
  finally{await browser?.close();await stop();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ voice-local ═════════════════════════════════════════════════ */
"voice-local": { origin: "regression-voice-local.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：本地语音播报闭环（TTS 读出回复）——手动 nightly 套件。
   覆盖：
   A. 桥端 /api/voice/*：status 仅声明 TTS（无 ASR）；tts 合成与错误路径；无令牌 401。
   B. 渲染端：#voiceRow 设置项；readout 句级队列、朗读条、暂停/恢复/abort。 */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execSync}=require('node:child_process'),tb=require('./_tb');

(async()=>{
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-voice-' });
  fs.rmSync(path.join(tmp,'package.json'),{force:true});
  fs.writeFileSync(path.join(tmp,'package.json'),JSON.stringify({name:'alongside-voice-regression',private:true}));
  const npmEnv={...process.env};
  for(const k of Object.keys(npmEnv))if(/^npm_config_allow_scripts/i.test(k))delete npmEnv[k];
  execSync('npm i edge-tts-universal ws --no-audit --no-fund',{cwd:tmp,stdio:'pipe',env:npmEnv});
  const token='voice-local-fixture';
  const boot=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','ignore','inherit'] });
  const base=boot.base, child=boot.child;
  let browser;const errors=[];
  const api=async(p,body)=>{
    return fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',
      headers:{'X-Alongside-Token':token,...(body===undefined?{}:{'Content-Type':'application/json'})},
      body:body===undefined?undefined:JSON.stringify(body)});
  };
  try{
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}

    const st=await (await api('voice/status')).json();
    assert.equal(st.asr,undefined,'ASR 已移除，不应出现在 voice/status');
    assert.equal(st.tts.engine,'edge-websocket','TTS 引擎应保留');

    const ttsRes=await api('voice/tts',{text:'你好，这是语音回归测试。'});
    if(ttsRes.ok){
      const ttsj=await ttsRes.json();
      const mp3=Buffer.from(ttsj.b64,'base64');
      assert.equal(ttsj.mime,'audio/mpeg','TTS 应为 mp3');
      assert.ok(mp3.length>500,'mp3 应有实际内容');
      assert.ok(Array.isArray(ttsj.boundaries)&&ttsj.boundaries.length>0,'应带词级时间戳');
    }else{
      const err=await ttsRes.json().catch(()=>({}));
      assert.ok(err.error,'TTS 失败时必须返回 JSON error（离线降级）');
    }
    assert.equal((await fetch(base+'/api/voice/status')).status,401,'voice 端点必须鉴权');

    browser=await tb.launchBrowser({headless:true,args:['--autoplay-policy=no-user-gesture-required']});
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});
    await tb.waitSettled(page);

    assert.ok(await page.$('#voiceRow'),'设置里应有语音读出行');
    assert.equal(await page.$('#bMic'),null,'ASR 麦克风按钮应已移除');
    assert.equal(await page.evaluate(()=>savePreference('voiceReadout',true).then(()=>preference('voiceReadout'))),true,'voiceReadout 应可保存');

    assert.ok(await page.$('#readoutBar'),'气泡应有朗读状态条');
    await page.evaluate(()=>{readoutAbort();readoutFeed('这是前半');});
    assert.equal(await page.evaluate(()=>readoutState.queue.length),0,'无句读的半句不应入队');
    await page.evaluate(()=>{readoutFeed('，这是后半句。');readoutEnd();});
    await page.waitForFunction(()=>readoutState.queue.length===0,{timeout:20000});
    assert.equal(await page.evaluate(()=>document.querySelector('#orb').hasAttribute('data-speaking')),true,'消费期间应有播报状态');
    await page.evaluate(()=>readoutAbort());
    assert.equal(await page.evaluate(()=>document.querySelector('#orb').hasAttribute('data-speaking')),false,'abort 后播报状态应清除');
    assert.deepEqual(errors,[],'页面不应有未捕获异常');
  }finally{
    if(browser)await browser.close().catch(()=>{});
    child.kill();
  }
})().catch(e=>{console.error('REGRESSION FAIL:',e);process.exit(1);});
}},
});
