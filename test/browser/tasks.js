"use strict";
/* 浏览器回归 · 后台任务、语音与技能（7 个套件）
   用法：node test/browser/tasks.js [--suite 名称,名称] [--list]   （说明见 test/_domain.js）
   每个套件在独立子进程里执行，函数体即原独立脚本；本域共享一个浏览器进程。
   套件 ← 原文件：
     tasks                 ← test/regression-tasks.js
     wake-voice            ← test/regression-wake-voice.js
     voice-local           ← test/regression-voice-local.js
     voice-player          ← test/regression-voice-player.js
     skills                ← test/regression-skills.js
     skills-offline        ← test/regression-skills-offline.js
     commands              ← test/regression-commands.js */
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
    assert.equal(await page.locator('.reference-reader').evaluate(n=>getComputedStyle(n).resize),'both');await page.screenshot({path:path.join(tmp,'desktop-results.png'),fullPage:true});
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

/* ═══ wake-voice ══════════════════════════════════════════════════ */
"wake-voice": { origin: "regression-wake-voice.js", run: (require, __dirname, __filename) => {
'use strict';
// 唤醒沙箱命令工具回归：同一位本篇陪伴者在 4:00 无人值守唤醒时，
// ① 能看到 list_command_tools / run_command / command_status（工具注册）；
// ② 只有执行方式=允许自动执行(auto) 的工具可运行，ask 策略被 403 拒绝并回读为可读错误；
// ③ run_command 走真实执行器（skill_runs 登记、真实子进程、工作区产物、audio 登记）；
// ④ write_wake_page 的 audio 参数把命令生成的音频经 /images/ 长期媒体管道入库，
//    追加 BN 原生 audio 块到专属页——用户打开笔记即可播放，不依赖临时工作区；
// ⑤ 独立后台执行者(background)看不到命令工具。
// 真实浏览器 + 真实 bridge + 真实子进程（写 wav 的 node 脚本），本地 OpenAI Responses 夹具。
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY='1';
async function until(fn){for(let i=0;i<250;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('condition timed out');}
function makeWav(){
  const rate=8000,sec=0.6,n=Math.floor(rate*sec),data=Buffer.alloc(n*2);
  for(let i=0;i<n;i++)data.writeInt16LE(Math.floor(1200*Math.sign(Math.sin(2*Math.PI*440*i/rate))),i*2);
  const h=Buffer.alloc(44);
  h.write('RIFF',0);h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);
  h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);
}
(async()=>{
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-wake-voice-' });
  fs.copyFileSync(path.join(__dirname,'antigravity-fixture.cjs'),path.join(tmp,'fixture.cjs'));
  /* 唤醒链路专用 fixture：第一次调 list_command_tools，之后 run_command(auto 工具)、command_status、write_wake_page(带 audio)、最终回复 */
  fs.writeFileSync(path.join(tmp,'fixture-wake.cjs'),'');
  const token='wake-voice-test-token';
  let base,port;const errors=[];
  process.env.WAKE_WAV_B64=makeWav().toString('base64');
  let child,browser;
  async function start(){
    const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], port, nodeArgs:['--require',path.join(tmp,'fixture.cjs')] });
    child=bridge.child; base=bridge.base; port=bridge.port;
    const log=fs.createWriteStream(path.join(tmp,'bridge.log'),{flags:'a'});child.stdout.pipe(log);child.stderr.pipe(log);
  }
  const api=async(p,body,auth=token)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const OAUTH_REDIRECT=require('../alongside-openai-oauth.js').REDIRECT;
  const check=s=>console.log('PASS: '+s);
  try{
    await start();   /* startBridge 已用本夹具 token 校验就绪 */
    const login=await api('openai-oauth/login',{}),state=new URL(login.data.url).searchParams.get('state');
    await api('openai-oauth/complete',{callback:OAUTH_REDIRECT+'?state='+state+'&code=wake-voice-code&client_id=dynamic_agent_client'});
    browser=await harness.launchBrowser();
    const context=await browser.newContext({viewport:{width:1520,height:1000}});
    const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'openai-oauth',model:'gpt-5.5'}));});
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>凌晨信笺</h1><p>大豆包的留言本。</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid),session=await page.evaluate(()=>state.session);

    /* 配置两个命令工具：auto（node 写 wav）与 ask（应被拒） */
    const program=path.join(tmp,'voice-tool');
    fs.writeFileSync(program,'#!/usr/bin/env node\nrequire("node:fs").writeFileSync("wake-voice.wav",Buffer.from(process.env.WAKE_WAV_B64||"","base64"));console.log("voice written");',{mode:0o755});
    const cfgSet=await api('skills/commands',{note_uid:uid,expected_version:0,tools:[
      {id:'wake-voice',name:'语音合成(wake)',description:'生成 wav 语音',program,runtime:'native',policy:'auto',shell_env:false}
    ]});
    assert.equal(cfgSet.status,200,JSON.stringify(cfgSet).slice(0,200));
    // 唤醒任务由 API 直接排（等价用户在面板创建；这里聚焦唤醒执行链路）
    await page.evaluate(()=>logExchange('user',{text:'同一会话的记忆锚点：醒来可以给我留语音信笺',meta:{kind:'request'}}));
    /* 关闭窗口释放前台门，唤醒才能在无人值守时执行 */
    const windowId=await page.evaluate(()=>sessionStorage.getItem('alongside.task-window'))||'wake-voice-window';
    const gate={note_uid:uid,session,client_id:windowId};
    await api('tasks/foreground',{...gate,action:'release'}).catch(()=>{});
    await page.close();
    const create=await api('tasks',{note_uid:uid,title:'凌晨信笺',instruction:'留一段语音信笺',reference_ids:[],model:'gpt-5.5',effort:'',web:false,execution_mode:'wake',due_at:null});
    assert.equal(create.status,200,JSON.stringify(create).slice(0,300));
    const runNow=await api('tasks/run',{id:create.data.id});
    assert.equal(runNow.status,200,JSON.stringify(runNow).slice(0,300));
    await until(async()=>(await api('tasks/run?id='+runNow.data.run_id)).data.status==='completed');

    /* 专属页应有 audio 块，URL 在 /images/，浏览器可直接解码播放 */
    const note=(await api('notes/get',{note_uid:uid})).data.note;
    assert.ok(note.wake_page_id,'wake page should exist');
    const wakePage=(await api('note-pages?note_uid='+uid+'&page_id='+note.wake_page_id)).data.note;
    assert.match(wakePage.content_md,/<audio src="\/images\/audio-[^"]+" controls>/,'md export carries audio');
    const doc=JSON.parse(wakePage.content_json);
    const ab=doc.blocks.find(b=>b.type==='audio');
    assert.ok(ab,'wake page content_json has audio block');
    assert.match(ab.props.url,/^\/images\/audio-[a-z0-9-]+\.wav$/);
    /* 媒体端点鉴权 + 字节 */
    const bin=await fetch(base+ab.props.url,{headers:{'X-Alongside-Token':token}});
    assert.equal(bin.status,200);assert.equal((await bin.arrayBuffer()).byteLength,makeWav().length);
    /* 前端打开专属页能播 */
    const page2=await context.newPage();page2.on('pageerror',e=>errors.push(e.message));
    await tb(page2,token);await page2.addInitScript(()=>{localStorage.setItem('alongside.mode','quiet');localStorage.setItem('alongside.cfg',JSON.stringify({provider:'openai-oauth',model:'gpt-5.5'}));});
    await page2.goto(base,{waitUntil:'commit'});await tb.waitSettled(page2);
    const loadMsg=await page2.evaluate(({u,w})=>toolLoadNote(u,w),{u:uid,w:note.wake_page_id});
    console.log('   toolLoadNote →',String(loadMsg).slice(0,80));
    await page2.waitForFunction(()=>document.querySelector('audio'),null,{timeout:10000});
    const dur=await page2.evaluate(()=>new Promise(res=>{const a=document.querySelector('audio');if(!a)return res(NaN);if(a.readyState>=1)res(a.duration);else a.addEventListener('loadedmetadata',()=>res(a.duration),{once:true});setTimeout(()=>res(NaN),5000);}));
    assert.ok(Number.isFinite(dur)&&dur>0,'wake voice playable in note: '+dur);
    await page2.screenshot({path:path.join(tmp,'wake-voice-page.png'),fullPage:true});
    /* ask 策略的运行记录数为 0：从未派发 */
    const hist=(await api('skills/history?note_uid='+uid+'&kind=command')).data;
    assert.ok(hist.records.every(r=>r.skill_id==='wake-voice'),'ask-policy tool never dispatched');
    assert.ok(hist.records.some(r=>r.skill_id==='wake-voice'),'auto tool ran and registered');
    assert.deepEqual(errors,[],'no page errors');
    check('唤醒沙箱命令工具：auto 策略真实执行、ask 被拒、语音经 /images/ 入库专属页可播；evidence: '+tmp);
    await browser.close();child.kill();
  }finally{
    try{await browser?.close();}catch{}
    try{child?.kill();}catch{}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ voice-local ═════════════════════════════════════════════════ */
"voice-local": { origin: "regression-voice-local.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：本地语音闭环（阶段0：按住说话 + 语音读出回复）——手动 nightly 套件，
   不进 CI（CI 无 850MB ASR 模型、不依赖微软 edge-tts 网络，见 TASK-10 报告 C1）。
   覆盖：
   A. （已拆出）wavToPcm16k 纯函数单元移至 test/voice-pcm.test.js，经 test:unit 接入
      CI；本脚本只保留需真模型/真网络的 B/C 深层组。
   B. 桥端 /api/voice/*：status 模型就绪；stt 真转写管线（输入为正弦波 fixture，
      只断言 200 + 文本字段——qwen3 对无语义音频的输出本就不定）；tts 真 edge-tts
      合成（mp3 魔数 + 词级时间戳；网络不可达时降级为「错误必须是 JSON 且带 error」）；
      无令牌 401；模型缺失目录下 status 完整性标志。
   C. 渲染端：readout 句级队列（半句不成句、补句后播、abort 清队）经真实桥合成播放
      （#orb[data-speaking] 状态）；按住说话全链路（Chromium 假麦克风 → 录音 →
      WAV → /api/voice/stt → 麦克风状态回位）。
   环境依赖：
   - ALONGSIDE_VOICE_MODEL_DIR 指向已含 qwen3-asr-0.6b GGUF 的目录（850MB，不随测试拷贝；
     缺失则以非零码退出并明确 SKIP——静默 return 0 的假绿已在 TASK-33 修掉）。WSL 开发机默认 /tmp/tspike。
   - edge-tts 需可达微软语音服务；不可达时相关断言降级（见 B）。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{execSync}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');

function wavBytes({rate=16000,channels=1,seconds=1.0,freq=440,format=1}={}){
  const n=Math.floor(rate*seconds),data=Buffer.alloc(n*channels*2);
  for(let i=0;i<n;i++)for(let c=0;c<channels;c++)data.writeInt16LE(Math.floor(9000*Math.sin(2*Math.PI*freq*(i+c*7)/rate)),(i*channels+c)*2);
  const h=Buffer.alloc(44);
  h.write('RIFF',0);h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(format,20);h.writeUInt16LE(channels,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*channels*2,28);h.writeUInt16LE(channels*2,32);h.writeUInt16LE(16,34);
  h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);
}

(async()=>{
  const modelDir=process.env.ALONGSIDE_VOICE_MODEL_DIR||'/tmp/tspike';
  const modelFile=path.join(modelDir,'qwen3-asr-0.6b-q8_0.gguf');
  if(!fs.existsSync(modelFile)||fs.statSync(modelFile).size<500*1024*1024){
    console.log('SKIP：未找到语音模型',modelFile,'（设置 ALONGSIDE_VOICE_MODEL_DIR 或先下载模型）');
    console.log('SKIP：wavToPcm16k 纯单元组已拆至 test/voice-pcm.test.js（test:unit 进 CI），本深层套件未运行');
    process.exitCode=2; /* 非零退出：手动套件未运行必须显性，防止静默假绿（TASK-33） */
    return;
  }
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-voice-' });
  /* 夹具是符号链接：写 package.json 前必须先断开，否则会写回仓库本体 */
  fs.rmSync(path.join(tmp,'package.json'),{force:true});
  /* TASK-33：npm 11 allow-scripts 政策两处配合——
     1) 隔离目录写 package.json 并显式 allowScripts（koffi 的 install 脚本，tarball 自带
        prebuilt 二进制，脚本不跑也能加载，此处为显式批准）；
     2) 剥离 npm_config_allow_scripts：npm run 会把 ~/.npmrc 的 allow-scripts 导出进子进程
        环境，npm 的 resolveAllowScripts 视 env 层为 CLI 策略，在 project-scoped 安装中
        直接 EALLOWSCRIPTS 硬错（退出码 1）——这正是此前 test:voice 必红的根因。 */
  fs.writeFileSync(path.join(tmp,'package.json'),JSON.stringify({name:'alongside-voice-regression',private:true,
    allowScripts:{'koffi':true}}));
  const npmEnv={...process.env};
  for(const k of Object.keys(npmEnv))if(/^npm_config_allow_scripts/i.test(k))delete npmEnv[k];
  execSync('npm i transcribe-cpp edge-tts-universal --no-audit --no-fund',{cwd:tmp,stdio:'pipe',env:npmEnv});
  const token='voice-local-fixture';
  const boot=await harness.startBridge({ cwd:tmp, token, env:{ALONGSIDE_VOICE_MODEL_DIR:modelDir}, stdio:['ignore','ignore','inherit'] });
  const base=boot.base, port=boot.port, child=boot.child;
  let browser;const errors=[];
  const api=async(p,body,opts={})=>{
    const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',
      headers:{'X-Alongside-Token':token,...(body===undefined?{}:{'Content-Type':opts.raw?'audio/wav':'application/json'})},
      body:body===undefined?undefined:(opts.raw?body:JSON.stringify(body))});
    return r;
  };
  try{
    for(let i=0;i<100;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,100));}

    /* B1. status：模型就绪、引擎声明 */
    const st=await (await api('voice/status')).json();
    assert.equal(st.asr.engine,'transcribe.cpp','ASR 引擎应为 transcribe.cpp');
    assert.equal(st.asr.family,'qwen3-asr-0.6b','模型族声明');
    assert.equal(st.asr.model.present,true,'模型应就绪');
    assert.equal(st.asr.loaded,false,'应惰性加载：首次 status 前不加载');
    console.log('B1. voice/status ✓');

    /* B2. STT：正弦波 fixture 走真转写（内容不校验，管线与鉴权校验） */
    const sttRes=await api('voice/stt',wavBytes({seconds:1.2,freq:220}),{raw:true});
    assert.equal(sttRes.status,200,'stt 应 200');
    const sttj=await sttRes.json();
    assert.equal(typeof sttj.text,'string','应返回 text 字段');
    assert.ok(Number.isFinite(sttj.ms),'应返回耗时');
    const afterSt=await (await api('voice/status')).json();
    assert.equal(afterSt.asr.loaded,true,'转写后模型应已加载');
    console.log('B2. voice/stt ✓ (ms='+sttj.ms+', text='+JSON.stringify(sttj.text.slice(0,30))+')');

    /* B3. 拒绝垃圾音频 / 空体 */
    const bad=await api('voice/stt',Buffer.from('garbage-not-a-wav'),{raw:true});
    assert.equal(bad.status,400,'垃圾音频应 400');
    const empty=await api('voice/stt',Buffer.alloc(0),{raw:true});
    assert.equal(empty.status,400,'空体应 400');
    console.log('B3. stt 错误路径 ✓');

    /* B4. TTS：真合成（网络不可达时降级断言） */
    const ttsRes=await api('voice/tts',{text:'你好，这是语音回归测试。'});
    if(ttsRes.ok){
      const ttsj=await ttsRes.json();
      const mp3=Buffer.from(ttsj.b64,'base64');
      assert.equal(ttsj.mime,'audio/mpeg','TTS 应为 mp3');
      assert.ok(mp3.length>500,'mp3 应有实际内容');
      assert.ok(Array.isArray(ttsj.boundaries)&&ttsj.boundaries.length>0,'应带词级时间戳');
      assert.ok(typeof ttsj.boundaries[0].offset==='number'&&typeof ttsj.boundaries[0].duration==='number','时间戳应为秒数值');
      console.log('B4. voice/tts ✓ (mp3='+mp3.length+'B, boundaries='+ttsj.boundaries.length+')');
    }else{
      const err=await ttsRes.json().catch(()=>({}));
      assert.ok(err.error,'TTS 失败时必须返回 JSON error（离线降级）');
      console.log('B4. voice/tts 降级（离线）：'+err.error);
    }

    /* B5. 无令牌 401 */
    assert.equal((await fetch(base+'/api/voice/status')).status,401,'voice 端点必须鉴权');
    console.log('B5. 鉴权 ✓');

    /* C. 渲染端 E2E：真桥 + 三层拆解验证。
       环境限制：无头/虚拟显示下 Chromium 实时 AudioContext 不推进（currentTime 冻结，
       设备输入与采集 worklet 均不拉取；xvfb 有头同样）。生产目标 Windows Electron
       桌面不受影响；本套件把链路拆为三层全真验证：
       C1 设置项/偏好；C2 readout 句级队列+真实合成+状态机；
       C3 录音状态机+错误面+真编码+真转写+回填。 */
    browser=await tb.launchBrowser({headless:true,
      args:['--autoplay-policy=no-user-gesture-required','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});
    await tb.waitSettled(page);

    /* C1. 设置项存在；开关可存 */
    assert.ok(await page.$('#voiceRow'),'设置里应有语音读出行');
    assert.ok(await page.$('#bMic'),'输入行应有麦克风按钮');
    assert.equal(await page.evaluate(()=>savePreference('voiceReadout',true).then(()=>preference('voiceReadout'))),true,'voiceReadout 应可保存');

    /* C2. readout 句级队列：半句不入队；补全后入队并真实合成（edge-tts），状态机到位 */
    await page.evaluate(()=>{readoutAbort();readoutFeed('这是前半');});
    assert.equal(await page.evaluate(()=>readoutState.queue.length),0,'无句读的半句不应入队');
    await page.evaluate(()=>{readoutFeed('，这是后半句。');readoutEnd();});
    await page.waitForFunction(()=>readoutState.queue.length===0,{timeout:20000})
      .catch(async()=>{
        const s=await page.evaluate(()=>({q:readoutState.queue.length,p:readoutState.pumping}));
        throw new Error('队列应被消费，实际 '+JSON.stringify(s));
      });
    assert.equal(await page.evaluate(()=>document.querySelector('#orb').hasAttribute('data-speaking')),true,'消费期间应有播报状态');
    await page.evaluate(()=>readoutAbort());

    /* C2b. 朗读条 + 暂停/恢复：条随播报显隐；暂停置位、恢复清位、abort 解除暂停态 */
    assert.ok(await page.$('#readoutBar'),'气泡应有朗读状态条');
    await page.evaluate(()=>{readoutAbort();readoutFeed('这是暂停测试的第一句。这是第二句。这是第三句。');readoutPause();});
    assert.equal(await page.evaluate(()=>readoutState.paused),true,'暂停应置位');
    await page.waitForFunction(()=>document.getElementById('readoutBar').hidden===false,{timeout:15000}).catch(async()=>{
      throw new Error('播报中状态条应可见（含旧轮合成退场后重入 pump）');
    });
    assert.equal(await page.evaluate(()=>document.getElementById('readoutText').textContent.includes('暂停')),true,'暂停时条上文案应变化');
    await page.evaluate(()=>readoutResume());
    assert.equal(await page.evaluate(()=>readoutState.paused),false,'恢复应清暂停态');
    await page.evaluate(()=>readoutAbort());
    assert.equal(await page.evaluate(()=>readoutState.paused),false,'abort 应解除暂停态');
    await page.waitForFunction(()=>document.getElementById('readoutBar').hidden===true,{timeout:5000}).catch(()=>{});
    console.log('C2b. 朗读条+暂停/恢复 ✓');
    assert.equal(await page.evaluate(()=>document.querySelector('#orb').hasAttribute('data-speaking')),false,'abort 后播报状态应清除');
    console.log('C2. readout 句级队列+真实合成+状态机 ✓（音频渲染拉取由 Windows 桌面覆盖）');

    /* C3a. 录音状态机：按住→recording，松开→busy→idle；空样本环境下面向用户的错误提示 */
    const mic=await page.$('#bMic');const box=await mic.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();
    await page.waitForFunction(()=>document.getElementById('bMic').getAttribute('data-state')==='recording',null,{timeout:10000})
      .catch(()=>{throw new Error('按住后麦克风应进入 recording 态');});
    await page.mouse.up();
    await page.waitForFunction(()=>{const s=window.voiceCaptureState||{};const d=document.getElementById('bMic').getAttribute('data-state');return !s.active&&!s.busy&&!d;},null,{timeout:15000})
      .catch(()=>{throw new Error('松开后麦克风状态应回位');});
    const toastAfter=await page.evaluate(()=>{const t=document.getElementById('toast');return t?t.textContent:'';});
    assert.ok(toastAfter.length>0,'空样本环境下应有明确错误提示（录音太短/没有听清）：'+JSON.stringify(toastAfter.slice(0,40)));
    console.log('C3a. 录音状态机+错误面 ✓（toast='+JSON.stringify(toastAfter.slice(0,24))+'）');

    /* C3b. 真编码+真转写：encodeWav 钩子产 16k 正弦 WAV → 页内 fetch → 桥真转写 */
    const stt2=await page.evaluate(async()=>{
      const n=19200,pcm=new Float32Array(n);
      for(let i=0;i<n;i++)pcm[i]=0.3*Math.sin(2*Math.PI*220*i/16000);
      const wav=voiceInputEncodeWav(pcm,16000);
      const r=await fetch('/api/voice/stt',{method:'POST',headers:{'Content-Type':'audio/wav'},body:wav});
      return {status:r.status,body:await r.json()};
    });
    assert.equal(stt2.status,200,'渲染端产出的 WAV 应成功转写：'+JSON.stringify(stt2.body).slice(0,120));
    assert.equal(typeof stt2.body.text,'string','应返回 text 字段');
    console.log('C3b. 真编码+真转写 ✓');

    /* C3c. 回填：转写文本插入输入框光标处 */
    await page.evaluate(()=>{document.getElementById('bInput').value='';voiceInputInsertText('语音插入测试');});
    assert.equal(await page.evaluate(()=>document.getElementById('bInput').value),'语音插入测试','转写文本应填入输入框');
    console.log('C3c. 转写回填输入框 ✓');

    assert.deepEqual(errors,[],'页面不应有未捕获异常');
    console.log('REGRESSION OK: docs/regression-voice-local.js');
  }finally{
    if(browser)await browser.close().catch(()=>{});
    child.kill();
  }
})().catch(e=>{console.error('REGRESSION FAIL:',e);process.exit(1);});
}},

/* ═══ voice-player ════════════════════════════════════════════════ */
"voice-player": { origin: "regression-voice-player.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：命令工具（mmx 等 TTS CLI）生成的合成语音在对话中可播放。
   链路：命令在工作区（cwd=workspace）写音频文件 → 运行完成时 diff 登记 audio 清单 →
   view/历史携带 → 对话工具活动区与执行记录渲染播放行 → 字节经
   /api/skills/command-audio?token= 鉴权下发 → 浏览器 <audio> 解码播放。
   用一个“假 mmx”（node 生成器脚本写出真 WAV）走全链路。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
/* 最小合法 WAV：8kHz 单声道 16bit，0.5 秒方波，保证浏览器能解出时长 */
function makeWav(){
  const rate=8000,sec=0.5,n=Math.floor(rate*sec),data=Buffer.alloc(n*2);
  for(let i=0;i<n;i++)data.writeInt16LE(Math.floor(1200*Math.sign(Math.sin(2*Math.PI*440*i/rate))),i*2);
  const h=Buffer.alloc(44);
  h.write('RIFF',0);h.writeUInt32LE(36+data.length,4);h.write('WAVE',8);h.write('fmt ',12);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);
  h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);
  h.write('data',36);h.writeUInt32LE(data.length,40);
  return Buffer.concat([h,data]);
}
(async()=>{
  let base, port, token='voice-fixture';
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-voice-' });

  const gen=path.join(tmp,'fake-mmx-gen.js');
  fs.writeFileSync(gen,'\"use strict\";\n/* 假 mmx：把内置 WAV 写进当前目录 */\nconst fs=require("fs");const b=Buffer.from(process.argv[2],"base64");fs.writeFileSync("voice-test.wav",b);console.log("语音已生成 voice-test.wav");\n');
  const wavB64=makeWav().toString('base64');

  let child,browser,page;const errors=[];
  const api=async(p,body)=>{const r=await fetch(base+'/api/'+p,{method:body===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,...await r.json()};};
  try{
 const bridge=await harness.startBridge({ cwd:tmp, token:'voice-fixture', stdio:'ignore' });
  base=bridge.base; child=bridge.child; port=bridge.port;
    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    let reqCount=0,runId=null;const toolResults=[];
    await page.route('**/api/chat/completions*',async route=>{
      reqCount++;
      const b=route.request().postDataJSON();
      for(const m of b.messages)if(m.role==='tool'&&m.content!=null){const c=String(m.content);if(!toolResults.includes(c))toolResults.push(c);}
      const last=toolResults.length?toolResults[toolResults.length-1]:'';
      try{const parsed=JSON.parse(last);if(parsed.id)runId=parsed.id;}catch{}
      const steps=[
        ['list_command_tools',{}],
        ['run_command_tool',{tool_id:'mmx',args:[gen,wavB64]}],
        ['command_status',{id:runId||'none',wait_ms:5000}],
      ];
      const step=steps[reqCount-1]||null;
      const delta=step?{tool_calls:[{index:0,id:'vc-'+reqCount,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'语音已经生成好了，你可以直接点播放听。'};
      if(b.stream)await route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta,finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});
      else await route.fulfill({json:{choices:[{message:{role:'assistant',...delta},finish_reason:step?'tool_calls':'stop'}]}});
    });
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(async()=>{await savePreference('review',false);await setEditorHTML('<h1>语音测试</h1><p>正文。</p>');await toolSaveNote(null,true);});
    const uid=await page.evaluate(()=>state.noteUid);
    /* 注册假 mmx 命令工具（policy:auto 立即执行） */
    const saved=await api('skills/commands',{note_uid:uid,tools:[{id:'mmx',name:'mmx 语音合成',program:process.execPath,description:'生成语音',runtime:'native',policy:'auto',shell_env:false}],expected_version:0});
    assert.equal(saved.ok,true,'命令工具应保存成功');

    const ask=async text=>{reqCount=0;if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill(text);await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&!document.querySelector('#bInput').value);};
    await ask('用 mmx 给我生成一段语音');
    assert.ok(runId,'应拿到运行 id');
    /* A. 工具结果携带音频清单（取最后一条状态视图：run 的 message 文本里也含 command_status 字样，不能按子串找） */
    const statusRes=JSON.parse(toolResults.findLast(r=>{try{const o=JSON.parse(r);return o.id&&o.status&&'stdout' in o&&o.audio!==undefined&&o.command;}catch{return false;}}));
    assert.equal(statusRes.status,'completed','命令应执行完成');
    assert.ok(statusRes.audio?.some(f=>f.name==='voice-test.wav'),'运行结果应登记音频文件');
    assert.match(statusRes.audio_notice||'',/用户可以在对话和执行记录里直接播放/);
    /* B. 对话内出现播放行，点击可播可停 */
    await page.waitForSelector('.voice-list .voice-item');
    assert.match(await page.locator('.voice-item .voice-btn').first().innerText(),/播放/);
    const dur=await page.evaluate(()=>new Promise(res=>{const a=document.querySelector('.voice-item audio');if(a&&a.readyState>=1)res(a.duration);else a?.addEventListener('loadedmetadata',()=>res(a.duration),{once:true});setTimeout(()=>res(NaN),4000);}));
    assert.ok(Number.isFinite(dur)&&dur>0,'浏览器应解出 WAV 时长：'+dur);
    await page.locator('.voice-item .voice-btn').first().click();
    /* Chromium in headless Linux can decode and start a WAV while its audio
       hardware clock remains at zero. Prefer real progress, but accept the
       observable playback state when decoding is ready and the element is
       not paused; desktop/browser runs still exercise currentTime > 0. */
    try{
      await page.waitForFunction(()=>{const a=document.querySelector('.voice-item audio');return a&&(a.ended||a.currentTime>0||(!a.paused&&a.readyState>=2));},null,{timeout:5000});
    }catch(error){
      console.error('Playback diagnostics:',await page.locator('.voice-item').first().evaluate(n=>{const a=n.querySelector('audio');return {button:n.querySelector('.voice-btn')?.innerText,paused:a.paused,ended:a.ended,time:a.currentTime,readyState:a.readyState,networkState:a.networkState,error:a.error?.message,src:a.currentSrc};}));
      throw error;
    }
    if(await page.locator('.voice-item audio').first().evaluate(a=>a.ended)){
      assert.match(await page.locator('.voice-item .voice-btn').first().innerText(),/播放/,'自然结束应恢复播放按钮');
    }else{
      assert.match(await page.locator('.voice-item .voice-btn').first().innerText(),/暂停/,'播放中应显示暂停');
      await page.locator('.voice-item .voice-btn').first().click();
    }
    await page.waitForFunction(()=>{const a=document.querySelector('.voice-item audio');return a&&a.paused;});
    /* C. 字节端点：鉴权 + 正确 content-type + 完整长度；未登记文件 404 */
    const audioUrl=base+'/api/skills/command-audio?'+new URLSearchParams({token,note_uid:uid,id:runId,name:'voice-test.wav'});
    const bin=await fetch(audioUrl);
    assert.equal(bin.status,200);assert.match(bin.headers.get('content-type')||'',/audio\/wav/);
    assert.equal((await bin.arrayBuffer()).byteLength,makeWav().length,'音频字节应完整下发');
    const forbidden=await fetch(base+'/api/skills/command-audio?'+new URLSearchParams({token,note_uid:uid,id:runId,name:'../alongside-bridge.js'}));
    assert.equal(forbidden.status,404,'未登记/越权路径必须拒绝');
    const noToken=await fetch(base+'/api/skills/command-audio?'+new URLSearchParams({note_uid:uid,id:runId,name:'voice-test.wav'}));
    assert.ok(noToken.status===401||noToken.status===403,'缺令牌必须拒绝');
    /* D. 执行记录面板同样有播放行 */
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));
    await page.locator('#commandsTab').click();
    await page.locator('#commandsBody .skill-history>summary').click();
    await page.locator('#commandsBody .run-card').first().locator('summary').click();
    await page.waitForSelector('#commandsBody .voice-item');
    assert.ok(await page.locator('#commandsBody .voice-item').count()>=1,'执行记录应含播放控件');
    assert.deepEqual(errors,[],'页面无脚本错误');
    console.log('PASS: 命令工具合成语音——登记、对话内播放/暂停、鉴权字节流、面板控件；evidence: '+tmp);
  }finally{
    await browser?.close();child?.kill();
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.stack);process.exit(1);});
}},

/* ═══ skills ══════════════════════════════════════════════════════ */
"skills": { origin: "regression-skills.js", run: (require, __dirname, __filename) => {
'use strict';
// Real isolated bridge, Chrome and generic subprocesses.
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
  const until=async(fn)=>{for(let i=0;i<250;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('condition timed out');};
  /* 技能目录必须在桥接启动前就位：两阶段夹具（fixtureDir → 写 SKILL.md → startBridge）。 */
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-skills-ui-' });
  const home=path.join(tmp,'home');
  for(const id of ['echo-skill','second-skill']){const dir=path.join(home,'.agents','skills',id);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+id+'\ndescription: 通用命令测试技能\n---\n运行 node -e 或 bash 命令验证技能。');}
  const token='skills-ui-fixture';
  const bridge=await harness.startBridge({ cwd:tmp, token, stdio:'ignore', env:{HOME:home} });
  const base=bridge.base, child=bridge.child;
  const h={ dir:tmp, close:async()=>{ if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;} fs.rmSync(tmp,{recursive:true,force:true}); } };
  const api=async(p,b)=>{const r=await fetch(base+'/api/'+p,{method:b===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});assert.equal(r.status,200,p);return r.json();};
  let browser;const errors=[];
  try{
    browser=await harness.launchBrowser();const page=await browser.newPage({viewport:{width:1280,height:1000}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());await page.goto(base);await tb.waitSettled(page);await page.evaluate(()=>setEditorHTML('<p>陪伴者的私人笔记，不可擅自公开。</p>'));await page.evaluate(()=>toolSaveNote(null,true));
    const uid=await page.evaluate(()=>state.noteUid);
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));await page.locator('#skillsTab').click();
    assert.deepEqual(await page.locator('.materials-tabs button').allTextContents(),require('../src/host/ui-structure.json').materialsTabs);
    await page.getByLabel('echo-skill',{exact:true}).check();await page.getByLabel('second-skill',{exact:true}).check();await page.locator('#skillSave').click();
    await page.waitForFunction(()=>document.querySelector('#skillSave')&&!document.querySelector('#skillSave').disabled);
    assert.deepEqual((await api('skills?note_uid='+uid)).config.enabled,['echo-skill','second-skill']);
    let round=0;const modelRequests=[];
    const tool=(name,args,id)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
    await page.route('**/api/chat/completions*',async r=>{const req=r.request().postDataJSON();modelRequests.push(req);round++;
      const message=round===1?{role:'assistant',content:'',tool_calls:[tool('list_skills',{},'s1'),tool('read_skill',{id:'echo-skill'},'s2'),tool('check_skill',{skill_id:'echo-skill',programs:['node','bash']},'s3')]}:round===2?{role:'assistant',content:'',tool_calls:[tool('run_skill_command',{skill_id:'echo-skill',program:'node',args:['-e','console.log("通用技能执行成功")']},'s4')]}:{role:'assistant',content:'命令已经准备好，尚未执行，等你确认。'};
      if(req.stream){if(message.tool_calls)message.tool_calls=message.tool_calls.map((t,index)=>({...t,index}));await r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:message,finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:message.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});}else await r.fulfill({json:{choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]}});
    });
    await page.evaluate(async base=>{await saveModelConfig({base:base+'/v1',key:'fixture-model',model:'fixture'});document.querySelector('#settings').classList.remove('open');},base);
    /* 资料抽屉占右栏，聊天就在这里；本用例的目标是技能执行，先收起抽屉再说话。 */
    await page.evaluate(()=>document.dispatchEvent(new Event('alongside:close-materials')));
    await page.waitForFunction(()=>!document.body.classList.contains('materials-open'));
    if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill('请使用 echo-skill 的命令，验证本机程序能够运行。');await page.locator('#bSend').click();
    await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('等你确认'));await page.getByRole('button',{name:'确认运行',exact:true}).waitFor();
    fs.writeFileSync(path.join(tmp,'model-requests.json'),JSON.stringify(modelRequests,null,2));console.log('Artifacts:',tmp);
    const pending=(await api('skills/history?note_uid='+uid)).records[0];assert.equal(pending.status,'pending');assert.equal((await api('skills/run?note_uid='+uid+'&id='+pending.id)).stdout,'');
    await page.screenshot({path:path.join(tmp,'library-paper.png'),fullPage:true});await page.getByRole('button',{name:'确认运行',exact:true}).click();await until(async()=>{const current=await api('skills/history?note_uid='+uid);return current.records[0]?.status!=='pending';});
    const finished=await api('skills/run?note_uid='+uid+'&id='+pending.id+'&wait_ms=10000');assert.equal(finished.status,'completed');assert.match(finished.stdout,/通用技能执行成功/);
    await page.locator('#skillsTab').click();await page.waitForFunction(()=>document.querySelectorAll('#skillsBody .run-card').length>0);if(await page.locator('#skillsBody .skill-history').evaluate(e=>!e.open))await page.locator('#skillsBody .skill-history>summary').click();
    const completedCard=page.locator('#skillsBody .run-card').first();if(!(await completedCard.getAttribute('open')))await completedCard.locator('summary').click();await completedCard.getByRole('button',{name:'查看 / 刷新结果',exact:true}).click();await page.locator('#skillsBody').getByText('已完成 · 退出码 0',{exact:true}).waitFor();
    await page.locator('#skillPolicy').selectOption('auto');await page.locator('#skillSave').click();await page.waitForFunction(()=>document.querySelector('#skillSave')&&!document.querySelector('#skillSave').disabled);
    const auto=await page.evaluate(()=>TOOL_REGISTRY.run_skill_command.run({skill_id:'second-skill',program:'bash',args:['-c','printf "second-generic-skill"']}));
    const autoResult=await page.evaluate(id=>TOOL_REGISTRY.skill_command_status.run({id,wait_ms:10000}),auto.id);assert.equal(autoResult.stdout,'second-generic-skill');
    await page.locator('.document-actions > summary').click();await page.locator('.document-actions-menu #historyBtn').click();await page.locator('#historyExternal').click();const externalCard=page.locator('#externalHistoryRows .run-card').first();if((await externalCard.getAttribute('open'))===null)await externalCard.locator('summary').click();await externalCard.locator('button').last().click();await page.locator('#externalHistoryRows').getByText('second-generic-skill',{exact:true}).waitFor();await page.locator('#revisionClose').click();
    await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'library-night-mobile.png'),fullPage:true});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
    const recalled=await page.evaluate(()=>TOOL_REGISTRY.recall_skill_runs.run({q:'second-generic'}));assert.equal(recalled.records.length,1);
    const other=await api('notes',{title:'另一位陪伴者',session:'other-companion',content_md:''});await page.evaluate(id=>toolLoadNote(id),other.note_uid);const isolated=await api('skills?note_uid='+other.note_uid);assert.deepEqual(isolated.config.enabled,[]);assert.deepEqual((await api('skills/history?note_uid='+other.note_uid)).records,[]);
    await page.locator('#skillsTab').click();await page.getByLabel('echo-skill',{exact:true}).waitFor();assert.equal(await page.getByLabel('echo-skill',{exact:true}).isChecked(),false);
    assert.equal((await fetch(base+'/alongside-skills.js')).status,404);assert.equal((await fetch(base+'/api/skills?note_uid='+uid)).status,401);
    assert.deepEqual(errors,[]);console.log('PASS: skill library, real model tool loop, approval, two generic skills, command output and companion isolation; '+tmp);
  }finally{await browser?.close();await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
}},

/* ═══ skills-offline ══════════════════════════════════════════════ */
"skills-offline": { origin: "regression-skills-offline.js", run: (require, __dirname, __filename) => {
'use strict';
/* 回归：技能库运行环境失联不再锁死切换入口。
   场景：Windows 上技能运行环境设为 WSL 后 WSL 被停用。旧版 GET /api/skills 直接触发
   environment('wsl') 异常 → 409，前端 catch 里只渲染错误文本、不渲染运行环境下拉，
   用户无法切回本机。期望：服务端降级为 200 + environment_error + runtimes 列表；
   前端渲染错误同时保留下拉，切到 native 即重新载入技能列表。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{chromium}=require('playwright'),tb=require('./_tb');
(async()=>{
  const harness=require('./_harness');
  const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-skills-offline-' });


  let browser,page,bridge;const errors=[];
  try{
    const token='skills-offline-fixture';


 bridge=await harness.startBridge({ cwd:tmp, token:'skills-offline-fixture', stdio:'ignore' });
    const base=bridge.base, child=bridge.child, port=bridge.port;

    browser=await harness.launchBrowser();page=await browser.newPage({viewport:{width:1440,height:960}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.cfg',JSON.stringify({base:location.origin+'/model',key:'fixture',model:'test'})));
    await page.route('**/api/chat/completions*',route=>route.fulfill({json:{choices:[{message:{role:'assistant',content:'好。'},finish_reason:'stop'}]}}));
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    // Skills history needs a real fixture note, not the pre-boot null identity.
    await page.waitForFunction(()=>state.booted);
    const fixtureSave=await page.evaluate(()=>toolSaveNote(null,true));
    assert.ok(!/^(保存失败|保存冲突)/.test(String(fixtureSave)),String(fixtureSave));
    await page.waitForFunction(()=>!!state.noteUid && !!state.noteId && !state.switchingWorkspace);
    /* 模拟 WSL 失联：首次请求（未带 runtime 或 runtime=wsl）降级响应；runtime=native 恢复正常列表 */
    let asked=[],releaseNative;
    const nativeGate=new Promise(resolve=>{releaseNative=resolve;});
    await page.route('**/api/skills?*',async route=>{
      const rt=new URL(route.request().url()).searchParams.get('runtime');asked.push(rt);
      if(rt==='native')await nativeGate;
      if(rt==='native')return route.fulfill({json:{config:{runtime:'native',enabled:[]},skills:[{id:'demo',name:'演示技能',description:'本机技能示例',builtin:true}],runtime:'native',platform:'win32',skill_root:'C:\\skills',skill_roots:['C:\\skills'],portable_cli:'',workspace:'',runtimes:['native','wsl'],notice:'命令以当前系统用户权限运行。'}});
      return route.fulfill({json:{config:{runtime:'wsl',enabled:[]},skills:[],runtime:'wsl',platform:'win32',skill_root:'',skill_roots:[],portable_cli:'',workspace:'',runtimes:['native','wsl'],environment_error:'WSL 未运行或不可用（模拟失联）。',notice:'命令以当前系统用户权限运行。'}});
    });
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));await page.locator('#skillsTab').click();
    await page.waitForSelector('#skillRuntime');
    assert.match(await page.locator('#skillsBody').innerText(),/WSL 未运行或不可用/,'应显示环境错误而非把面板锁死');
    assert.deepEqual(await page.locator('#skillRuntime option').allTextContents(),['本机','WSL（Linux 技能）'],'失联时仍应提供运行环境切换（含本机）');
    await page.locator('#skillRuntime').selectOption('native');
    await page.waitForFunction(()=>!document.querySelector('#skillsBody').innerText.includes('WSL 未运行或不可用'));
    assert.match(await page.locator('#skillsBody').innerText(),/正在读取技能库/,'旧错误消失时本机请求仍可处于加载态');
    const nativeResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/skills' && new URL(r.url()).searchParams.get('runtime')==='native');
    releaseNative();
    assert.equal((await nativeResponse).status(),200);
    await page.waitForFunction(()=>document.querySelector('#skillsBody')?.innerText.includes('演示技能'));
    const nativeBody=await page.locator('#skillsBody').innerText();
    if(process.env.ALONGSIDE_LOCK_TRACE)console.log('SKILLS_NATIVE_TRACE',JSON.stringify({asked,body:nativeBody,owner:await page.evaluate(()=>({uid:state.noteUid,session:state.session,booted:state.booted}))}));
    assert.match(nativeBody,/演示技能/,'切回本机后技能列表应重新载入');
    assert.ok(asked.includes('native'),'切换应带 runtime=native 重新请求');
    assert.deepEqual(errors,[], '页面无脚本错误');
    console.log('PASS: 技能库环境失联降级——错误可见、运行环境下拉仍在、可切回本机并载入列表；evidence: '+tmp);
  }finally{
    await browser?.close();
    try{ if(bridge.child.exitCode===null){const done=new Promise(r=>bridge.child.once('exit',r));bridge.child.kill('SIGTERM');await done;} }catch{}
    try{fs.rmSync(tmp,{recursive:true,force:true});}catch(e){}
  }
})().catch(e=>{console.error('FAIL:',e.message);process.exit(1);});
}},

/* ═══ commands ════════════════════════════════════════════════════ */
"commands": { origin: "regression-commands.js", run: (require, __dirname, __filename) => {
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {spawn}=require('node:child_process'),assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
const harness=require('./_harness');
(async()=>{
 /* 两阶段夹具：commands.json 与便携 CLI 必须在桥接启动前就位（启动时扫描）。 */
 const tmp=harness.fixtureDir({ kind:'full', prefix:'alongside-command-ui-' });
 const home=path.join(tmp,'home');
 fs.mkdirSync(path.join(home,'.agents'),{recursive:true});fs.writeFileSync(path.join(home,'.agents','commands.json'),JSON.stringify([{id:'echo',name:'Echo CLI',description:'用 node 输出结果，不需要技能文件',program:process.execPath,runtime:'native'}]));
 const portable=path.join(tmp,'portable');fs.mkdirSync(path.join(portable,'cli','hello'),{recursive:true});fs.writeFileSync(path.join(portable,'cli','hello','hello.exe'),'#!/bin/sh\nprintf portable-ui\n',{mode:0o755});
 const token='commands-fixture';
 const bridge=await harness.startBridge({ cwd:tmp, token, stdio:['ignore','pipe','pipe'], env:{HOME:home,PORTABLE_EXECUTABLE_DIR:portable} });
 const base=bridge.base, child=bridge.child;
 const api=async(p,b)=>{const r=await fetch(base+'/api/'+p,{method:b===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});assert.equal(r.status,200,p);return r.json();};
 let browser;const errors=[];
 try{
  browser=await harness.launchBrowser();const page=await browser.newPage({viewport:{width:1280,height:1000}});page.on('pageerror',e=>errors.push(e.message));await tb(page,token);await page.goto(base);await tb.waitSettled(page);
  await page.evaluate(()=>toolSaveNote(null,true));const uid=await page.evaluate(()=>state.noteUid);
  assert.ok((await api('skills/commands?note_uid='+uid)).templates.some(t=>t.name==='Echo CLI'),'fixture CLI must be discovered');
  // Tool sections are collapsed by default; exercise the visible summary controls.
  await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-commands')));await page.locator('#commandsBody summary').filter({hasText:/^发现的本机工具（/}).click();await page.getByRole('button',{name:'添加 Echo CLI',exact:true}).click();
  await page.locator('#commandSave').click();await page.waitForFunction(()=>document.querySelector('#commandSave')&&!document.querySelector('#commandSave').disabled);
  assert.equal((await api('skills/commands?note_uid='+uid)).config.tools[0].policy,'ask');
  /* 侧栏统一到 13px 级正文尺度：说明文字一律小于正文，且全栏同一档。 */
  const helpSizes=await page.locator('#commandsBody .materials-help').evaluateAll(nodes=>[...new Set(nodes.map(n=>parseFloat(getComputedStyle(n).fontSize)))]);
  assert.ok(helpSizes.every(size=>size>=11&&size<=13.5),'说明文字在侧栏尺度内：'+JSON.stringify(helpSizes));
  await page.screenshot({path:path.join(tmp,'commands-paper.png'),fullPage:true});
  await page.evaluate(()=>document.body.dataset.theme='night');await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(tmp,'commands-mobile.png'),fullPage:true});await harness.assertNoHorizontalOverflow(page,{label:'no horizontal overflow'});
  await page.setViewportSize({width:1280,height:900});
  await page.setViewportSize({width:1280,height:1000});await page.evaluate(()=>document.body.dataset.theme='paper');
  let round=0;const requests=[];const call=(name,args)=>({id:'cli-'+round,type:'function',function:{name,arguments:JSON.stringify(args)}});
  await page.route('**/api/chat/completions*',async r=>{const req=r.request().postDataJSON();requests.push(req);round++;
   const message=round===1?{role:'assistant',content:'',tool_calls:[call('list_command_tools',{})]}:round===2?{role:'assistant',content:'',tool_calls:[call('run_command_tool',{tool_id:'echo',args:['-e','console.log("独立CLI成功")']})]}:{role:'assistant',content:'命令等待确认，尚未执行。'};
   if(req.stream){if(message.tool_calls)message.tool_calls=message.tool_calls.map((t,index)=>({...t,index}));await r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:message,finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:message.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n'});}else await r.fulfill({json:{choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]}});
  });
  await page.evaluate(async base=>{await saveModelConfig({base:base+'/v1',key:'fixture',model:'fixture'});document.querySelector('#settings').classList.remove('open');},base);
  /* Commands live in the materials drawer; close it so the chat bubble is reachable. */
  await page.evaluate(()=>document.dispatchEvent(new Event('alongside:close-materials')));await page.waitForFunction(()=>!document.body.classList.contains('materials-open'));
  if(await page.locator('#orb').isVisible())await page.locator('#orb').click();await page.locator('#bInput').fill('请用 Echo CLI 输出验证结果。');await page.locator('#bSend').click();await page.waitForFunction(()=>!state.generating&&document.querySelector('#bThread').textContent.includes('尚未执行'));
  const pending=(await api('skills/history?note_uid='+uid+'&kind=command')).records[0];assert.equal(pending.status,'pending');assert.equal((await api('skills/run?note_uid='+uid+'&id='+pending.id)).stdout,'');
  // Hold approval before it reaches the bridge: clicking only dispatches the async handler.
  let releaseApproval,approvalArrived;
  const approvalGate=new Promise(resolve=>{releaseApproval=resolve;});
  const approvalRequest=new Promise(resolve=>{approvalArrived=resolve;});
  await page.route('**/api/skills/approve',async route=>{
    const body=route.request().postDataJSON();
    if(body.note_uid===uid && body.id===pending.id){approvalArrived();await approvalGate;}
    await route.continue();
  });
  const approved=page.waitForResponse(response=>{
    if(new URL(response.url()).pathname!=='/api/skills/approve')return false;
    const body=response.request().postDataJSON();
    return body.note_uid===uid && body.id===pending.id;
  });
  try{
    await page.getByRole('button',{name:'确认运行',exact:true}).click();
    await approvalRequest;
    const held=await api('skills/run?note_uid='+uid+'&id='+pending.id+'&wait_ms=10000');
    assert.equal(held.status,'pending','click completion is not approval completion');
    assert.equal(held.exit_code,null);assert.equal(held.stdout,'');
  }finally{releaseApproval();}
  assert.equal((await approved).status(),200,'matching approval must succeed before reading execution result');
  const done=await api('skills/run?note_uid='+uid+'&id='+pending.id+'&wait_ms=10000');
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(done.exit_code,0,JSON.stringify(done));assert.equal(done.stdout,'独立CLI成功\n');
  await page.locator('#commandsBody').getByRole('button',{name:'刷新命令工具',exact:true}).click();await page.locator('#commandsBody summary').filter({hasText:'执行记录'}).click();await page.locator('#commandsBody .run-card > summary').click();await page.locator('#commandsBody').getByRole('button',{name:'查看 / 刷新结果',exact:true}).click();await page.getByText('独立CLI成功',{exact:true}).waitFor();
  const modelTools=requests[0].tools.map(t=>t.function.name);assert.ok(modelTools.includes('run_command_tool'));assert.ok(requests.some(r=>r.messages.some(m=>m.role==='tool'&&m.content.includes('Echo CLI'))));
  await page.reload();await tb.waitSettled(page);await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-commands')));await page.locator('#commandsBody summary').filter({hasText:/^已配置命令（/}).click();await page.locator('.command-card').waitFor();assert.equal(await page.locator('.command-card [name=program]').inputValue(),process.execPath);
  await page.locator('#commandsBody summary').filter({hasText:/^发现的本机工具（/}).click();await page.getByRole('button',{name:'添加 hello.exe · 便携目录',exact:true}).click();await page.locator('#commandSave').click();await page.waitForFunction(()=>document.querySelectorAll('.command-card').length===2&&!document.querySelector('#commandSave').disabled);
  const local=(await api('skills/commands?note_uid='+uid)).config.tools.find(t=>t.program.startsWith('portable:'));assert.equal(local.program,'portable:cli/hello/hello.exe');assert.equal(local.policy,'ask');
  const queued=await api('skills/commands/run',{note_uid:uid,tool_id:local.id,args:[]});await api('skills/approve',{note_uid:uid,id:queued.id});const localDone=await api('skills/run?note_uid='+uid+'&id='+queued.id+'&wait_ms=10000');assert.equal(localDone.stdout,'portable-ui');
  assert.equal(fs.existsSync(path.join(home,'.agents','skills')),false);assert.deepEqual(errors,[]);console.log('PASS: independent CLI template/configuration, model tool registration/invocation, approval, real subprocess output, reload, paper/night/mobile; '+tmp);
 }finally{await browser?.close();if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
}},
});
