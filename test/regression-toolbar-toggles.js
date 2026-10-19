'use strict';
// 工具栏按钮必须是开关：同一颗按钮点开，再点收起。回归 1.5.1 之前
// 「书架笔记」「资料与任务」只能打开、只能靠返回键/关闭键退出的问题。
const assert=require('node:assert/strict');
const harness=require('./_harness');
(async()=>{
  /* 共享夹具：符号链接静态资源 + bind 探测端口 + token 校验就绪 + 自动清理。 */
  const h=await harness.create({token:'toolbar-toggles-fixture'});
  /* guide 由夹具预置为 welcomed；本套件只需要页面自身就绪。 */
  let page;
  try{
    page=await h.openPage();
    const errors=page.errors;
    await page.evaluate(async()=>{await setEditorHTML('<h1>开关审计</h1><p>正文</p>');await toolSaveNote(null,true);});

    /* 书架笔记：点一次开，再点一次收。 */
    const shelfOpen=()=>page.evaluate(()=>!document.querySelector('#bookshelfView').hidden&&document.body.classList.contains('bookshelf-open'));
    assert.equal(await shelfOpen(),false,'书架初始收起');
    await page.locator('#bookshelfBtn').click();await page.waitForFunction(()=>!document.querySelector('#bookshelfView').hidden);
    assert.equal(await shelfOpen(),true,'第一次点书架笔记应打开');
    await page.locator('#bookshelfBtn').click();await page.waitForFunction(()=>document.querySelector('#bookshelfView').hidden);
    assert.equal(await shelfOpen(),false,'再点同一颗按钮应收起书架');
    assert.ok(!(await page.evaluate(()=>location.hash))||!(await page.evaluate(()=>location.hash)).includes('bookshelf'),'收起后不应停留在 #bookshelf');

    /* 资料与任务：同一颗按钮开与收；在任务视图里则应先切回资料视图。 */
    const panelOpen=()=>page.evaluate(()=>!document.querySelector('#materialsPanel').hidden&&document.body.classList.contains('materials-open'));
    assert.equal(await panelOpen(),false,'资料面板初始收起');
    await page.locator('#referencesBtn').click();await page.waitForFunction(()=>document.body.classList.contains('materials-open'));
    assert.equal(await panelOpen(),true,'第一次点资料与任务应打开');
    assert.equal(await page.locator('#materialsTab').getAttribute('aria-pressed'),'true');
    await page.locator('#referencesBtn').click();await page.waitForFunction(()=>document.querySelector('#materialsPanel').hidden);
    assert.equal(await panelOpen(),false,'再点同一颗按钮应收起资料面板');
    assert.equal(await page.evaluate(()=>window.preference('materialsOpen')),false,'收起后偏好应落库为关闭');

    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('alongside:open-materials')));await page.waitForFunction(()=>document.body.classList.contains('materials-open'));
    await page.locator('#tasksTab').click();
    await page.locator('#referencesBtn').click();
    assert.equal(await panelOpen(),true,'在任务视图点资料与任务应保持打开');
    assert.equal(await page.locator('#materialsTab').getAttribute('aria-pressed'),'true','应切回资料视图而不是收起');
    await page.locator('#referencesBtn').click();await page.waitForFunction(()=>document.querySelector('#materialsPanel').hidden);
    assert.equal(await panelOpen(),false,'资料视图下再点应收起');

    /* 其余入口抽查：设置、对话搜索、专注都必须是开关。 */
    assert.equal(await page.locator('#settings').evaluate(n=>n.classList.contains('open')),false);
    await page.locator('#settingsBtn').click();await page.waitForFunction(()=>document.querySelector('#settings').classList.contains('open'));
    await page.locator('#settingsBtn').click();await page.waitForFunction(()=>!document.querySelector('#settings').classList.contains('open'));
    assert.equal(await page.locator('#settings').evaluate(n=>n.classList.contains('open')),false,'设置再点应收起');

    await page.locator('#chatSearchToggle').click();await page.waitForFunction(()=>document.querySelector('#chatSearchToggle').getAttribute('aria-expanded')==='true');
    await page.locator('#chatSearchToggle').click();await page.waitForFunction(()=>document.querySelector('#chatSearchToggle').getAttribute('aria-expanded')==='false');

    const focused=()=>page.evaluate(()=>document.querySelector('#focusBtn').classList.contains('on'));
    assert.equal(await focused(),false);
    /* 专注按钮收在「更多文档操作」菜单里，用真实 click 事件触发同一处理器。 */
    await page.evaluate(()=>document.querySelector('#focusBtn').click());assert.equal(await focused(),true,'专注第一次点应开启');
    await page.evaluate(()=>document.querySelector('#focusBtn').click());assert.equal(await focused(),false,'专注再点应关闭');

    /* 三点菜单里不允许只有图标的条目：「双向链接」也要有文字。 */
    const labels=await page.evaluate(()=>[...document.querySelectorAll('.document-actions-menu .document-action-group button')].map(b=>({id:b.id,text:b.textContent.trim()})));
    assert.ok(labels.length>=6,JSON.stringify(labels));
    assert.deepEqual(labels.filter(x=>!x.text),[],'三点菜单按钮必须有文字标签');
    assert.ok(labels.some(x=>x.id==='tailBtn'&&x.text==='双向链接'),JSON.stringify(labels));

    assert.deepEqual(errors,[]);
    console.log('PASS: 书架笔记/资料与任务/设置/对话搜索/专注 均为同一颗按钮开与收');
  }finally{
    await h.close();
  }
})().catch(e=>{console.error(e);process.exit(1);});
