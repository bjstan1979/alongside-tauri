'use strict';
/* popup：点击扩展图标 → 抓当前标签页 → 预览 → 直接上传到本地并肩的当前笔记资料库。
   桥地址探测 8787–8790（桌面版端口顺延）；令牌存 chrome.storage.local，粘一次即可。 */
const PORTS = [8787, 8788, 8789, 8790, 8791, 8792, 8793, 8794, 8795, 8796];
const $ = id => document.getElementById(id);

let bridgeBase = '';
let token = '';
let page = null;      // {title,url,blocks,truncated}
let note = null;      // {note_uid,title}
let busy = false;

async function findBridge(){
  for(const port of PORTS){
    const base = 'http://127.0.0.1:' + port;
    try{
      const r = await fetch(base + '/api/session', { cache:'no-store' });
      if(r.status === 200 || r.status === 401) return base; /* 服务在（401=令牌问题，不是没服务） */
    }catch(e){ /* 端口无人监听，试下一个 */ }
  }
  return null;
}
async function api(path, body){
  const r = await fetch(bridgeBase + path, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    headers: { 'X-Alongside-Token': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await r.json().catch(() => ({}));
  if(r.status === 401) throw Object.assign(new Error('令牌无效，请重新粘贴。'), { reauth: true });
  if(!r.ok) throw new Error(data.error || ('请求失败 ' + r.status));
  return data;
}

function setMsg(text, cls){ $('msg').textContent = text || ''; $('msg').className = cls || ''; }

async function loadFlow(){
  const stored = await chrome.storage.local.get('alongsideToken');
  token = stored.alongsideToken || '';
  bridgeBase = await findBridge();
  if(!bridgeBase){
    $('main').hidden = true; $('setup').hidden = false;
    $('setupMsg').innerHTML = '<span class="warn">未找到本地并肩服务。请先打开并肩桌面应用，再点本扩展。</span>';
    $('saveToken').disabled = true;
    return;
  }
  if(!token){ showSetup('粘贴令牌后即可保存。'); return; }

  /* 当前笔记 */
  let session;
  try{ session = await api('/api/session'); }
  catch(e){ if(e.reauth){ showSetup('原令牌已失效，请重新粘贴。'); return; } throw e; }
  if(!session.note_uid){ setMsg('并肩里还没有当前笔记：先在桌面应用里打开一篇笔记。', 'warn'); return; }
  const got = await api('/api/notes/get', { note_uid: session.note_uid });
  note = got.note;

  /* 抓当前标签页（走 background，复用提取器与标签页选择逻辑） */
  let reply;
  try{ reply = await chrome.runtime.sendMessage({ type:'capture-current-page' }); }
  catch(e){ reply = { ok:false, error: e?.message || '扩展后台没有回应，请在 chrome://extensions 重新加载扩展。' }; }
  if(!reply?.ok){ setMsg(reply?.error || '读取当前页失败。', 'err'); return; }
  page = reply.page;

  $('pageMeta').textContent = page.title + ' — ' + page.url;
  const excerpt = page.blocks.slice(0, 6).map(b => b.text).join(' ').slice(0, 400);
  $('excerpt').hidden = false;
  $('excerpt').textContent = excerpt + (page.blocks.length > 6 ? ' …' : '');
  const chars = page.blocks.reduce((n, b) => n + b.text.length, 0);
  $('noteLine').innerHTML = '将存入 <b class="inst"></b> · 当前笔记 <b></b> 的资料库' +
    (page.truncated ? '<span class="warn">（页面过长，已截取）</span>' : '');
  $('noteLine').querySelectorAll('b')[0].textContent = '〔' + (session.instance || 'WSL 版') + '〕';
  $('noteLine').querySelectorAll('b')[1].textContent = '《' + note.title + '》';
  $('save').disabled = false;
  setMsg(page.blocks.length + ' 段 / 约 ' + chars + ' 字', '');
}

function showSetup(msg){
  $('main').hidden = true; $('setup').hidden = false;
  $('saveToken').disabled = false;
  if(msg){
    $('setupMsg').innerHTML = '<span class="warn"></span>';
    $('setupMsg').querySelector('span').textContent = msg;
  }
}

$('saveToken').addEventListener('click', async () => {
  const value = $('tokenInput').value.trim();
  if(!value) return;
  token = value;
  try{
    await api('/api/session');
    await chrome.storage.local.set({ alongsideToken: token });
    location.reload(); /* 重新走主流程并刷新 UI */
  }catch(e){
    $('setupMsg').innerHTML = '<span class="err"></span>';
    $('setupMsg').querySelector('span').textContent = e.reauth ? '令牌无效，请核对后重试。' : (e.message || '连接失败。');
  }
});

$('save').addEventListener('click', async () => {
  if(busy || !page || !note) return;
  busy = true; $('save').disabled = true; setMsg('正在保存…', '');
  try{
    const blocks = page.blocks
      .filter(b => ['p','h1','h2','h3','h4','h5','h6','blockquote','li','pre'].includes(b.type))
      .map(b => ({ type: b.type, text: String(b.text).slice(0, 12000) }));
    const title = (page.title || '未命名网页').trim().slice(0, 240);
    const markdown = blocksToMarkdown(blocks);
    await api('/api/references/upload', {
      note_uid: note.note_uid, name: title, kind: 'webpage', mime: 'text/markdown',
      data: utf8Base64(markdown),
      document: { title, chapters: [{ title, blocks }] },
      source_url: page.url,
    });
    setMsg('✓ 已存入《' + note.title + '》的资料库', 'done');
  }catch(e){
    setMsg(e.message || '保存失败。', 'err');
    $('save').disabled = false;
  }finally{ busy = false; }
});

loadFlow().catch(e => setMsg(e?.message || '初始化失败。', 'err'));
