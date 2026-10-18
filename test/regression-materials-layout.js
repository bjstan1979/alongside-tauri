#!/usr/bin/env node
'use strict';
/* 资料与任务侧栏版式回归：真实 Chrome + 隔离桥接，逐一打开五个页签，
   检查导航常驻、尺度一致、无横向溢出、关键控件达到可点击尺寸。 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process');
const tb=require('./_tb');
const assert=require('node:assert/strict');

(async()=>{
  const root=path.resolve(__dirname,'..');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-materials-layout-'));
  const home=path.join(tmp,'home');
  for(const f of fs.readdirSync(root).filter(f=>/^alongside-.*\.(js|css|html)$/.test(f)).concat(['vendor','bn-assets']))
    fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  for(const id of ['layout-skill-a','layout-skill-b']){
    const dir=path.join(home,'.agents','skills',id);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+id+'\ndescription: 侧栏版式回归用的技能说明。\n---\n只读说明。');
  }
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port, token='materials-layout-fixture';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{
    cwd:tmp,env:{...process.env,HOME:home,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_DATA_DIR:tmp,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:''},stdio:'ignore'
  });
  const api=async(p,b)=>{const r=await fetch(base+'/api/'+p,{method:b===undefined?'GET':'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});const data=await r.json().catch(()=>null);assert.equal(r.status,200,p+' '+JSON.stringify(data));return data;};
  let browser;
  try{
    for(let i=0;i<200;i++){if(await fetch(base).then(r=>r.ok).catch(()=>false))break;await new Promise(r=>setTimeout(r,50));}
    await api('guide',{welcomed:true});
    browser=await tb.launchBrowser();
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await tb(page,token);
    await page.addInitScript(()=>localStorage.setItem('alongside.mode','quiet'));
    await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
    await page.goto(base,{waitUntil:'commit'}); await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>侧栏版式</h1><p>正文保持安静，右栏负责整理。</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));
    await page.locator('#referenceFile').setInputFiles({name:'版式素材.md',mimeType:'text/markdown',buffer:Buffer.from('# 版式素材\n\n一段可引用的资料。')});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'));
    await tb.openMaterials(page);

    const read=async()=>page.evaluate(()=>{
      const panel=document.querySelector('#materialsPanel');
      const tabs=[...panel.querySelectorAll('.materials-tabs>button')];
      const rect=n=>n.getBoundingClientRect();
      const visible=[...panel.querySelectorAll('section.materials-view,#taskForm')].filter(n=>!n.hidden);
      const isRowAction=n=>!!n.closest('.material-row-actions,#inboxBody .inbox-item .task-actions');
      const buttons=[...panel.querySelectorAll('.materials-view button,.task-form button')].filter(n=>n.offsetParent&&!isRowAction(n));
      const rowActions=[...panel.querySelectorAll('.material-row-actions button')].filter(n=>n.offsetParent);
      return {
        tabCount:tabs.length,
        tabLabels:tabs.map(n=>n.innerText.replace(/\s+/g,' ').trim()),
        tabVisible:tabs.every(n=>!!(n.offsetWidth||n.offsetHeight)),
        tabWidths:tabs.map(n=>Math.round(rect(n).width)),
        tabHeights:tabs.map(n=>Math.round(rect(n).height)),
        pressed:tabs.filter(n=>n.getAttribute('aria-pressed')==='true').map(n=>n.id),
        activeBorder:tabs.filter(n=>n.getAttribute('aria-pressed')==='true').map(n=>getComputedStyle(n).borderBottomWidth),
        title:panel.querySelector('#materialsTitle').textContent.trim(),
        viewPadding:visible.length?getComputedStyle(visible[0]).padding:'',
        panelOverflowX:panel.scrollWidth-panel.clientWidth,
        docOverflow:document.documentElement.scrollWidth-innerWidth,
        baseFont:parseFloat(getComputedStyle(panel).fontSize),
        buttonHeights:buttons.map(n=>Math.round(rect(n).height)),
        rowActionHeights:rowActions.map(n=>Math.round(rect(n).height)),
        chipFonts:[...new Set([...panel.querySelectorAll('.task-state')].map(n=>parseFloat(getComputedStyle(n).fontSize)))],
        scrollHeight:panel.scrollHeight,clientHeight:panel.clientHeight
      };
    });

    const report={views:{}};
    const open=async(id,label)=>{
      const nav=page.locator('#materialsPanel #'+id);
      assert.ok(await nav.isVisible(),'页签必须常驻可见：'+label);
      await nav.click();
      await page.waitForFunction(id=>{
        const map={materialsTab:'materialsListView',tasksTab:'tasksListView',skillsTab:'skillsListView',commandsTab:'commandsListView',inboxTab:'inboxListView'};
        return !document.querySelector('#'+map[id]).hidden;
      },id,{timeout:8000});
      await page.waitForTimeout(320);
    };

    await open('materialsTab','资料库');
    const materials=await read();
    report.views.materials=materials;
    assert.equal(materials.tabCount,5,'侧栏有 5 个常驻页签');
    assert.ok(materials.tabVisible,'五个页签全部可见');
    assert.deepEqual(materials.tabLabels,['资料库','任务','技能库','命令工具','收件箱']);
    assert.ok(materials.tabHeights.every(h=>h>=40),'页签高度不小于 40px: '+materials.tabHeights);
    assert.ok(Math.max(...materials.tabWidths)-Math.min(...materials.tabWidths)<=4,'页签等宽: '+materials.tabWidths);
    assert.equal(materials.pressed.join(','),'materialsTab');
    assert.equal(materials.title,'资料库');
    assert.ok(materials.panelOverflowX<=0,'面板无横向溢出: '+materials.panelOverflowX);
    assert.ok(materials.docOverflow<=0,'页面无横向溢出: '+materials.docOverflow);
    assert.ok(materials.baseFont<=13.5,'面板基础字号收紧到 13px 级: '+materials.baseFont);
    assert.ok(materials.buttonHeights.length&&Math.min(...materials.buttonHeights)>=28,'按钮最小高度 28px: '+Math.min(...materials.buttonHeights));
    await page.screenshot({path:path.join(tmp,'panel-materials.png'),fullPage:false});

    await open('tasksTab','任务');
    /* 任务表单依赖模型目录；本用例只验证版式，直接经 API 落一条任务再渲染。 */
    const uid=await page.evaluate(()=>state.noteUid);
    const savedCfg=await page.evaluate(async base=>{
      const out=await saveModelConfig({provider:'openai',base:base+'/v1',key:'fixture',model:'fixture'});
      document.querySelector('#settings').classList.remove('open');
      return out;
    },base);
    assert.equal(savedCfg.provider,'openai','模型配置应保存为兼容接口');
    assert.equal(savedCfg.key_set,true,'保存后应只有 key_set 标记');
    const backendCfg=await api('model-config');
    assert.equal(backendCfg.config.model,'fixture');
    assert.equal(backendCfg.config.key,'','接口不得回传明文 Key');
    await api('tasks',{note_uid:uid,title:'侧栏版式任务',instruction:'检查右栏的层级、行距和按钮尺度。',reference_ids:[],model:'fixture',effort:'',web:false});
    await page.evaluate(()=>document.dispatchEvent(new Event('alongside:tasks-changed')));
    await page.waitForSelector('.task-item',{timeout:15000});
    const tasks=await read();
    report.views.tasks=tasks;
    assert.equal(tasks.pressed.join(','),'tasksTab');
    assert.equal(tasks.title,'任务');
    assert.ok(tasks.panelOverflowX<=0,'任务视图无横向溢出');
    const chips=await page.evaluate(()=>[...document.querySelectorAll('#tasksList .task-state')].map(n=>({tone:n.dataset.tone||'',font:parseFloat(getComputedStyle(n).fontSize),height:Math.round(n.getBoundingClientRect().height)})));
    report.chips=chips;
    assert.ok(chips.length>=1,'任务行有状态胶囊');
    assert.ok(chips.every(c=>c.font<=12.5),'状态胶囊字号不超过 12.5px: '+JSON.stringify(chips));
    assert.ok(chips.every(c=>c.height>=16&&c.height<=30),'状态胶囊高度克制: '+JSON.stringify(chips));
    await page.screenshot({path:path.join(tmp,'panel-tasks.png'),fullPage:false});
    await page.locator('.task-item > summary').click();
    await page.waitForTimeout(220);
    await page.screenshot({path:path.join(tmp,'panel-tasks-open.png'),fullPage:false});

    for(const [id,label,marker] of [['skillsTab','技能库','#skillsBody .skill-toggle'],['commandsTab','命令工具','#commandsBody'],['inboxTab','收件箱','#inboxBody .inbox-input']]){
      await open(id,label);
      await page.waitForSelector(marker,{timeout:15000});
      await page.waitForTimeout(260);
      const view=await read();
      report.views[label]=view;
      assert.equal(view.pressed.join(','),id,label+' 页签按下');
      assert.equal(view.title,label,label+' 标题随页签变化');
      assert.ok(view.panelOverflowX<=0,label+' 无横向溢出: '+view.panelOverflowX);
      assert.ok(view.docOverflow<=0,label+' 页面无横向溢出: '+view.docOverflow);
      assert.ok(view.viewPadding.split(' ').length>=2,label+' 视图有内边距: '+view.viewPadding);
      await page.screenshot({path:path.join(tmp,'panel-'+id+'.png'),fullPage:false});
    }

    /* 窄屏：面板占满视口，页签仍全部可用且可横向滚动而不溢出页面。 */
    await page.setViewportSize({width:390,height:844});
    await open('skillsTab','窄屏技能库');
    const mobile=await read();
    report.mobile=mobile;
    assert.ok(mobile.docOverflow<=0,'窄屏无页面横向溢出: '+mobile.docOverflow);
    assert.ok(mobile.panelOverflowX<=2,'窄屏面板内页签可滚动但不撑破容器: '+mobile.panelOverflowX);
    await page.screenshot({path:path.join(tmp,'panel-mobile-skills.png'),fullPage:false});

    await page.setViewportSize({width:1440,height:1000});
    await page.evaluate(()=>document.body.dataset.theme='night');
    await open('tasksTab','夜间任务');
    await page.waitForTimeout(240);
    await page.screenshot({path:path.join(tmp,'panel-night-tasks.png'),fullPage:false});

    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(tmp,'metrics.json'),JSON.stringify(report,null,2));
    console.log('PASS 资料与任务侧栏：5 个常驻页签、统一尺度、无溢出、夜间与窄屏');
    console.log('Artifacts: '+tmp);
  }finally{
    await browser?.close();
    if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
