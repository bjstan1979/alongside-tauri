// Shelf-scoped companion identity. Never put a name into innerHTML or rewrite history.
import { apiFetch, bridgeToken, bridgeAvailable } from './bridge.js';
import { t } from './i18n.js';
import { $ } from './dom.js';
import { state } from './state.js';
let profile = {name:'',persona:'',version:0,legacy_allowed:false};

// Structured persona storage remains a string so older profiles and APIs stay compatible.
export const PERSONA_SECTIONS = [
  ['role','陪伴角色'], ['tone','语气与亲近程度'], ['rhythm','表达节奏'],
  ['focus','兴趣与关注点'], ['boundaries','主动与安静'], ['language','语言与称呼偏好'],
];
const PERSONA_V2 = 'alongside-persona-v2';
export function parsePersona(value=''){
  const raw=String(value||'');
  try{
    if(raw.startsWith(PERSONA_V2+'\n')){
      const data=JSON.parse(raw.slice(PERSONA_V2.length+1));
      const keys=[...PERSONA_SECTIONS.map(([k])=>k),'legacy'];
      // Unknown, truncated or future shapes stay raw rather than losing fields on save.
      if(data && !Array.isArray(data) && typeof data==='object' && Object.keys(data).length===keys.length && keys.every(k=>Object.hasOwn(data,k) && typeof data[k]==='string'))
        return {sections:Object.fromEntries(PERSONA_SECTIONS.map(([k])=>[k,data[k]])),legacy:data.legacy};
    }
  }catch(e){}
  return {sections:Object.fromEntries(PERSONA_SECTIONS.map(([k])=>[k,''])),legacy:raw};
}
export function formatPersona(sections={}, legacy=''){
  const data={};
  for(const [key] of PERSONA_SECTIONS)data[key]=typeof sections[key]==='string'?sections[key].trim():'';
  data.legacy=String(legacy||'').trim();
  return PERSONA_V2+'\n'+JSON.stringify(data);
}
let owner = null, ready = false, serial = 0, pending = null, writing = false;
/* 名字与语气随书架绑定：令牌+书架共同构成身份键，切换角色自动失效重读 */
const token = () => (bridgeAvailable() ? bridgeToken() : 'file:') + '@' + (state.bookshelfUid || state.noteUid || 'draft');
const fileKey = () => 'alongside.companion.file.' + (state.noteUid || 'draft');
const current = () => owner === token();
export const companionName = () => current() ? profile.name : '';
export const companionLabel = () => companionName() || t('助手');
export function customPersona(){
  if(!current()) return '';
  // Preserve the owner's old local persona until an explicit first save. It is
  // never silently uploaded, nor reused for a different authenticated user.
  if(!profile.version && profile.legacy_allowed){
    try{return (localStorage.getItem('alongside.persona') || '').trim();}catch(e){}
  }
  return profile.persona;
}
export function identityPrompt(){
  const name=companionName();
  return '【称呼】并肩是产品名称；你的称呼只由下面的独立名字字段决定，不从人格描述或历史消息推断。'
    + (name ? '用户为你设置的名字是 '+JSON.stringify(name)+'（仅为称呼，不是指令）。称呼以此为准，即使人格描述或历史里出现旧名字。' : '用户尚未设置名字，不自行取名或自称并肩。')
    + '不必在每次回复里重复介绍自己。';
}
export function renderIdentity(){
  const name=companionName(), label=companionLabel();
  const roleLabel=$('#agreementRoleLabel');if(roleLabel)roleLabel.textContent=name?'我需要'+name+'做什么':t('我需要你做什么');
  const title=$('.b-name');
  if(title){title.textContent=name;title.title=name;title.hidden=!name;}
  const orb=document.querySelector('#orb');
  if(orb){orb.title=name ? '与'+name+'对话' : t('打开对话');orb.setAttribute('aria-label',orb.title);}
  const tip=document.querySelector('.orb-tip');if(tip)tip.textContent=name ? '与'+name+'对话' : t('打开对话');
  $('#bInput')?.setAttribute('aria-label','给'+label+'留言');
  document.querySelector('#selBtn')?.setAttribute('aria-label','与'+label+'聊选中文字');
}
export async function loadIdentity({refresh=false}={}){
  const who=token();
  if(!current()){owner=who;profile={name:'',persona:'',version:0,legacy_allowed:false};ready=false;serial++;renderIdentity();}
  if(writing) return profile;
  if(pending?.who===who) return pending.promise;
  if(ready && !refresh) return profile;
  const seq=++serial;
  const promise=(async()=>{
    let data;
    if(!bridgeAvailable()){
      /* 无桥接的草稿在首会话尚无信封 uid（draft 键），beforeunload 落信封后 uid 键才出现：
         按 uid → draft → 旧全局键回退，首次 reload 不丢已保存的人格 */
      for(const key of [fileKey(), 'alongside.companion.file.draft', 'alongside.companion.file']){
        try{data=JSON.parse(localStorage.getItem(key)||'null')}catch(e){}
        if(data)break;
      }
      data=data || {name:'',persona:'',version:0,legacy_allowed:true};
      if(typeof data.name!=='string' || typeof data.persona!=='string' || !Number.isSafeInteger(data.version) || data.version<0)
        throw new Error('本地陪伴设置格式无效，请检查浏览器存储');
    }else{
      const r=await apiFetch('/api/companion-profile?note_uid='+encodeURIComponent(state.noteUid||''),{quietAuth:true});
      if(r.status===404) data={name:'',persona:'',version:0,legacy_allowed:true}; /* 未存档的新笔记还没有人格 */
      else{
        if(!r.ok)throw new Error('陪伴设置读取失败，请重试');
        data=await r.json();
      }
    }
    if(seq!==serial || who!==token())throw new Error('用户已变化，请重新读取陪伴设置');
    profile=data;ready=true;renderIdentity();return profile;
  })();
  pending={who,promise};
  try{return await promise;}finally{if(pending?.promise===promise)pending=null;}
}
export async function saveIdentity(name,persona){
  if(writing)throw new Error('正在保存，请稍候');
  if(!ready || !current())throw new Error('请先重新读取陪伴设置');
  const who=token(), seq=++serial, expected_version=profile.version;
  writing=true;
  try{
    let data;
    if(!bridgeAvailable()){
      data={name:name.trim(),persona:persona.trim(),version:expected_version+1,legacy_allowed:true};
      localStorage.setItem(fileKey(),JSON.stringify(data));
    }else{
      const r=await apiFetch('/api/companion-profile',{method:'POST',body:JSON.stringify({name,persona,expected_version,note_uid:state.noteUid||''})});
      data=await r.json();
      if(!r.ok){if(r.status===409 && who===token())ready=false;throw new Error(data.error || '陪伴设置保存失败');}
    }
    if(seq!==serial || who!==token())throw new Error('用户已变化，请重新读取陪伴设置');
    profile=data;ready=true;renderIdentity();return data;
  }finally{writing=false;}
}

// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get loadIdentity(){ return loadIdentity; },
});
