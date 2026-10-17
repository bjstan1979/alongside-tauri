'use strict';
// Real Chrome, isolated SQLite, synthetic credentials, no model requests.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),net=require('node:net');
const assert=require('node:assert/strict'),{chromium}=require('playwright'),tb=require('./_tb');
const {DatabaseSync}=require('node:sqlite');
(async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-model-config-'));
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const base='http://127.0.0.1:'+port,token='model-config-owner-fixture';let child,browser;
  const api=(method='GET',body,auth=token)=>fetch(base+'/api/model-config',{method,headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const start=async()=>{
    child=spawn(process.execPath,[path.resolve(__dirname,'../alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_DATA_DIR:dir,ALONGSIDE_TOKEN:token,ALONGSIDE_HOST:'127.0.0.1'},stdio:'ignore'});
    for(let i=0;i<100;i++){if(await api().then(r=>r.ok).catch(()=>false))return;await new Promise(r=>setTimeout(r,50));}throw Error('bridge startup failed');
  };
  const stop=()=>new Promise(resolve=>{child.once('exit',resolve);child.kill();});
  const legacy={provider:'openai',base:'https://model.invalid/v1',key:'synthetic-main-key',model:'main-fixture',reasoning_effort:'high',tavilyKey:'synthetic-tavily-key',anysearchKey:'synthetic-anysearch-key',compression:{enabled:true,provider:'openai',base:'https://summary.invalid/v1',key:'synthetic-summary-key',model:'summary-fixture',reasoning_effort:'low'}};
  try{
    await start();
    if(process.platform!=='win32')for(const file of ['alongside.db','alongside.db-wal','alongside.db-shm'])assert.equal(fs.statSync(path.join(dir,file)).mode&0o777,0o600);
    assert.equal((await api('GET',undefined,'wrong')).status,401);
    assert.equal((await api('POST',{config:[],expected_version:0})).status,400);
    browser=await tb.launchBrowser();
    const errors=[];
    async function pageFor(auth,seed,viewport){
      const context=await browser.newContext(viewport?{viewport}:{});const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
      await page.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
      await page.route('**/api/guide',async r=>{const response=await r.fetch();await r.fulfill({response,json:{...await response.json(),welcomed:1}});});
      await page.goto(base,{waitUntil:'domcontentloaded'});
      await page.evaluate(async ({auth,seed})=>{localStorage.clear();localStorage.setItem('alongside.mode','quiet');if(auth)localStorage.setItem('alongside_bridge_token',auth);if(seed){localStorage.setItem('alongside.cfg',JSON.stringify(seed));localStorage.setItem('alongside.theme','sepia');localStorage.setItem('alongside.fontsize','15.5');}},{auth,seed});
      await page.reload({waitUntil:'domcontentloaded'});
      return page;
    }
    const ready=p=>p.waitForFunction(()=>window.__alongsideBN?.ready());
    const form=async p=>{await ready(p);await p.locator('#settingsBtn').click();await p.locator('[data-settings-view="model"]').click();await p.locator('#cfgProvider').waitFor({state:'visible'});await p.locator('#cfgProvider').waitFor({state:'visible'});};
    const page=await pageFor(token,legacy);await form(page);
    assert.equal(await page.locator('#cfgModel').inputValue(),legacy.model);
    assert.equal(await page.locator('body').getAttribute('data-theme'),'sepia');
    assert.equal(await page.evaluate(()=>localStorage.getItem('alongside.theme')),null);
    assert.deepEqual((await (await api()).json()).config,legacy);
    assert.equal(await page.evaluate(()=>localStorage.getItem('alongside.cfg')),null);
    console.log('PASS legacy config migrated once, including compression credentials');
    await page.locator('#cfgModel').fill('saved-model');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    await page.waitForFunction(()=>document.querySelector('#settingsHome').classList.contains('open'));
    const saved=await (await api()).json();assert.equal(saved.config.model,'saved-model');
    const db=new DatabaseSync(path.join(dir,'alongside.db'));assert.equal(JSON.parse(db.prepare('SELECT config FROM model_configs WHERE user=?').get('owner').config).model,'saved-model');db.close();
    assert.equal((await api('POST',{config:{model:'stale'},expected_version:1})).status,409);
    await page.evaluate(()=>localStorage.clear());await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#tokInput').fill(token);await page.locator('#tokSave').click();await page.waitForFunction(()=>!document.querySelector('#tokModal'));await form(page);
    assert.equal(await page.locator('#cfgModel').inputValue(),'saved-model');assert.equal(await page.locator('#cfgKey').inputValue(),legacy.key);assert.equal(await page.locator('#cfgSummaryKey').inputValue(),legacy.compression.key);
    assert.equal(await page.locator('#cfgTavilyKey').inputValue(),legacy.tavilyKey);assert.equal(await page.locator('#cfgAnysearchKey').inputValue(),legacy.anysearchKey);
    await page.locator('#cfgAnysearchKey').fill('updated-anysearch-key');await page.locator('#cfgSaveSearch').click();await page.waitForFunction(()=>!document.querySelector('#cfgSaveSearch').disabled);assert.equal((await(await api()).json()).config.anysearchKey,'updated-anysearch-key');
    await page.locator('#cfgCheckEnvironment').click();await page.waitForFunction(()=>!document.querySelector('#cfgCheckEnvironment').disabled);assert.match(await page.locator('#cfgEnvironmentStatus').innerText(),/AnySearch/);
    console.log('PASS clear browser storage restores model and both search keys; independent search key save and environment check');
    await page.route('**/api/model-config',r=>r.request().method()==='POST'?r.fulfill({status:503,json:{error:'unavailable'}}):r.continue());
    await page.locator('#cfgModel').fill('failed-draft');await page.locator('#cfgSave').click();await page.waitForFunction(()=>!document.querySelector('#cfgSave').disabled);
    assert.equal(await page.locator('#cfgModel').inputValue(),'failed-draft');assert.equal(await page.locator('#settingsModel').evaluate(e=>e.classList.contains('open')),true);assert.equal((await (await api()).json()).config.model,'saved-model');
    await page.unroute('**/api/model-config');
    const member=await fetch(base+'/api/users',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({name:'model_member'})}).then(r=>r.json());
    assert.equal((await (await api('GET',undefined,member.token)).json()).version,0);
    const other=await pageFor(member.token,legacy);await form(other);assert.equal(await other.locator('#cfgKey').inputValue(),'');
    assert.equal(await other.locator('body').getAttribute('data-theme'),null);
    assert.equal((await api('POST',{config:{model:'member-model',key:'member-key'},expected_version:0},member.token)).status,200);
    assert.equal((await (await api()).json()).config.model,'saved-model');
    const rotated=await fetch(base+'/api/users/manage',{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json'},body:JSON.stringify({member_id:member.member_id,version:1,action:'rotate'})}).then(r=>r.json());
    assert.equal((await api('GET',undefined,member.token)).status,401);assert.equal((await (await api('GET',undefined,rotated.token)).json()).config.model,'member-model');
    console.log('PASS failed saves retain drafts; accounts isolated; token rotation preserves settings');
    const prefs=(body,auth=token)=>fetch(base+'/api/preferences',{method:body?'POST':'GET',headers:{'X-Alongside-Token':auth,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    const waitPref=async(key,value,auth=token)=>{for(let i=0;i<100;i++){const data=await(await prefs(undefined,auth)).json();if(JSON.stringify(data.preferences[key])===JSON.stringify(value))return;await new Promise(r=>setTimeout(r,30));}throw Error('preference not saved: '+key);};
    assert.equal((await prefs(undefined,'wrong')).status,401);
    for(const patch of [{theme:'invalid'},{fontsize:999},{focus:'yes'},{unknown:true},{bubblePos:{x:'oops'}}])assert.equal((await prefs({patch})).status,400);
    // Settings are changed through the normal UI, without test instrumentation.
    await page.locator('#settingsBtn').click();await page.locator('#settingsBtn').click();
    await page.locator('[data-settings-view="theme"]').click();
    await page.locator('[data-theme-set="night"]').click();await waitPref('theme','night');
    await page.locator('#settingsBtn').click();
    await page.locator('#fontPlus').click();await page.locator('#fontPlus').click();await waitPref('fontsize',16.5);
    await page.locator('.document-actions > summary').click();   /* 专注开关收在「笔记与写作」菜单里 */
    await page.locator('#focusBtn').click();await waitPref('focus',true);
    await page.locator('#settingsBtn').click();await page.locator('#reviewToggle').click();await waitPref('review',false);
    await page.locator('#settingsBtn').click();await tb.openMaterials(page);await waitPref('materialsOpen',true);
    /* 双栏里资料栏宽度来自分栏：用中缝的键盘入口，宽度偏好不再单独落库。 */
    const panelBefore=await page.locator('#materialsPanel').evaluate(e=>e.offsetWidth);
    await page.locator('#workspaceDivider').press('ArrowRight');
    assert.ok((await page.locator('#materialsPanel').evaluate(e=>e.offsetWidth))<panelBefore,'中缝调宽应同时收窄资料栏');
    await prefs({patch:{epubMode:'text',bubblePos:{x:90,y:140,w:350,h:410,collapsed:true}}});
    const ownerPrefs=(await(await prefs()).json()).preferences;
    await prefs({patch:{bubblePos:{...ownerPrefs.bubblePos,collapsed:false}}});
    const mobilePrefs=await pageFor(token,undefined,{width:390,height:844});await ready(mobilePrefs);
    assert.equal(await mobilePrefs.locator('#materialsPanel').isVisible(),true);
    assert.equal(await mobilePrefs.locator('#bubble').isVisible(),false);
    assert.equal((await(await prefs()).json()).preferences.bubblePos.collapsed,false,'responsive restoration must not rewrite the account preference');
    await mobilePrefs.context().close();await prefs({patch:{bubblePos:ownerPrefs.bubblePos}});

    const prefKeys=['alongside.theme','alongside.fontsize','alongside.focus','alongside.review','alongside.materials.open','alongside.materials.width','alongside.epub.mode','alongside.bubblePos'];
    assert.deepEqual(await page.evaluate(keys=>keys.map(k=>localStorage.getItem(k)),prefKeys),prefKeys.map(()=>null));
    await page.evaluate(()=>localStorage.clear());await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#tokInput').fill(token);await page.locator('#tokSave').click();await page.waitForFunction(()=>!document.querySelector('#tokModal'));await ready(page);
    assert.equal(await page.locator('body').getAttribute('data-theme'),'night');assert.equal(await page.locator('#fontVal').textContent(),'16.5');assert.equal(await page.locator('#focusBtn').evaluate(e=>e.classList.contains('on')),true);
    assert.equal(await page.locator('#materialsPanel').isVisible(),true);assert.equal(await page.locator('#orb').isVisible(),false,'双栏里对话常驻右栏，浮动球隐藏');
    await page.locator('#settingsBtn').click();assert.equal(await page.locator('#reviewToggle').getAttribute('aria-pressed'),'false');
    await page.locator('[data-settings-view="theme"]').click();
    await page.route('**/api/preferences',r=>r.request().method()==='POST'?r.fulfill({status:503,json:{error:'unavailable'}}):r.continue());
    await page.locator('[data-theme-set="paper"]').click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('偏好保存失败'));
    assert.equal(await page.locator('body').getAttribute('data-theme'),'night');assert.equal((await(await prefs()).json()).preferences.theme,'night');await page.unroute('**/api/preferences');
    console.log('PASS account preferences saved by UI; cleared storage login restores appearance/layout; failed save rolls back');
    await prefs({patch:{theme:'bamboo',fontsize:19,focus:false,review:true}},rotated.token);
    // Switch accounts in the SAME browser, with misleading legacy local values.
    await page.evaluate(auth=>{localStorage.setItem('alongside_bridge_token',auth);localStorage.setItem('alongside.theme','sepia');localStorage.setItem('alongside.focus','1');},rotated.token);
    await page.reload({waitUntil:'domcontentloaded'});await ready(page);
    assert.equal(await page.locator('body').getAttribute('data-theme'),'bamboo');assert.equal(await page.locator('#fontVal').textContent(),'19');assert.equal(await page.locator('#focusBtn').evaluate(e=>e.classList.contains('on')),false);
    assert.deepEqual((await(await prefs()).json()).preferences,ownerPrefs);
    await prefs({patch:{theme:'sepia'},initialize:true});assert.equal((await(await prefs()).json()).preferences.theme,'night');
    await Promise.all([prefs({patch:{theme:'night'}}),prefs({patch:{fontsize:16.5}})]);assert.equal((await(await prefs()).json()).preferences.fontsize,16.5);
    console.log('PASS same-browser accounts do not share preferences; migration and independent field updates preserve existing settings');
    await stop();await start();
    assert.deepEqual((await (await api()).json()).config,{...saved.config,anysearchKey:'updated-anysearch-key'});
    assert.deepEqual((await(await prefs()).json()).preferences,ownerPrefs);
    const fresh=await pageFor(token,{...legacy,model:'obsolete-local'});await form(fresh);assert.equal(await fresh.locator('#cfgModel').inputValue(),'saved-model');
    assert.equal(await fresh.locator('body').getAttribute('data-theme'),'night');
    assert.equal(await fresh.evaluate(()=>localStorage.getItem('alongside.cfg')),null);
    assert.deepEqual(errors,[]);console.log('PASS server restart and fresh browser restore DB config; obsolete local config cannot overwrite it');
  }finally{await browser?.close();if(child?.exitCode===null)await stop();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
