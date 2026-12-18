// Account preferences. Only the authenticated database is authoritative.
import {apiFetch,bridgeAvailable,bridgeToken} from './bridge.js';
import {showToast} from './dom.js';
const defaults={theme:'auto',fontsize:15.5,focus:false,review:true,epubMode:'original',materialsOpen:false,materialsWidth:380,bubblePos:{},locale:'zh-CN',voiceReadout:false,pageTail:false,readerFont:1,readerWide:false};   /* 资料阅读器：字号档/沉浸大窗/纸色（src/host/references.js bindReferences） */
const legacyKeys={theme:'alongside.theme',fontsize:'alongside.fontsize',focus:'alongside.focus',review:'alongside.review',epubMode:'alongside.epub.mode',materialsOpen:'alongside.materials.open',materialsWidth:'alongside.materials.width',bubblePos:'alongside.bubblePos'};
let values={...defaults},committed={...defaults},owner=null,pending=null,queue=Promise.resolve();
const latest=new Map();let sequence=0;
export function preference(key){return structuredClone(owner===bridgeToken()?values[key]:defaults[key]);}
function announce(keys=null){window.dispatchEvent(new CustomEvent('alongside:preferences',{detail:{keys}}));}
async function request(body){
  if(!bridgeAvailable())throw Error('请连接工作区服务后保存偏好。');
  const res=await apiFetch('/api/preferences',body===undefined?{}:{method:'POST',body:JSON.stringify(body)});
  if(!res.ok)throw Error('界面偏好'+(body?'保存':'读取')+'失败，请重试。');
  return res.json();
}
export async function loadPreferences(){
  const token=bridgeToken();
  if(owner===token)return;
  if(pending?.token===token)return pending.promise;
  const promise=(async()=>{
    let data=await request();
    if(token!==bridgeToken())throw Error('登录身份已变化');
    if(!data.exists&&data.legacy_allowed){
      const patch={};
      for(const [key,storageKey]of Object.entries(legacyKeys)){
        let raw;try{raw=localStorage.getItem(storageKey);}catch{}if(raw==null)continue;
        if(['focus','materialsOpen','review'].includes(key))patch[key]=key==='review'?raw!=='0':raw==='1';
        else if(['fontsize','materialsWidth'].includes(key)){const n=Number(raw);if(Number.isFinite(n)&&n>0)patch[key]=key==='fontsize'?Math.max(13,Math.min(26,n)):Math.max(260,Math.min(960,n));}
        else if(key==='bubblePos'){try{const p=JSON.parse(raw);if(p&&typeof p==='object'&&!Array.isArray(p))patch[key]=p;}catch{}}
        else if(key==='theme'){if(['auto','paper','stone','sepia','bamboo','night'].includes(raw))patch[key]=raw;}
        else if(['text','original'].includes(raw))patch[key]=raw;
      }
      if(Object.keys(patch).length)data=await request({patch,initialize:true});
    }
    if(token!==bridgeToken())throw Error('登录身份已变化');
    values={...defaults,...data.preferences};committed={...values};owner=token;
    if(data.exists&&data.legacy_allowed)for(const key of Object.values(legacyKeys)){try{localStorage.removeItem(key);}catch{}}
    announce();
  })();
  pending={token,promise};try{await promise;}finally{if(pending?.promise===promise)pending=null;}
}
// Serialize patches; changing a different field in another tab does not erase it.
// 乐观生效：调用即同步置本地新值并广播——紧随其后的读取（如关审阅后立即发起的修改）不必等网络往返；
// 队列内的 loadPreferences 会以服务端旧值覆盖 values，故加载后重放本键新值；持久化失败时回滚本地值
//（若已有更新的同键保存则让位，不覆盖新值），原有 toast 提示与 rethrow 契约不变。
export function savePreference(key,value){
  const token=bridgeToken(),ticket=++sequence;latest.set(key,ticket);
  values={...values,[key]:value};
  if(latest.get(key)===ticket)announce([key]);
  const operation=queue.catch(()=>{}).then(async()=>{
    if(token!==bridgeToken())throw Error('登录身份已变化');
    await loadPreferences();
    values={...values,[key]:value};
    if(token!==bridgeToken())throw Error('登录身份已变化');
    const data=await request({patch:{[key]:value}});
    if(token!==bridgeToken())throw Error('登录身份已变化');
    values={...defaults,...data.preferences};committed={...values};
    if(latest.get(key)===ticket)announce([key]);
    if(data.legacy_allowed)for(const old of Object.values(legacyKeys)){try{localStorage.removeItem(old);}catch{}}
  });
  queue=operation;
  return operation.catch(e=>{
    if(token===bridgeToken()){
      if(latest.get(key)===ticket){values={...values,[key]:structuredClone(committed[key])};announce([key]);}
      showToast(e.message);
    }
    throw e;
  });
}
// UI event handlers report failures without producing unhandled rejections.
export function persistPreference(key,value){savePreference(key,value).catch(()=>{});}

if(typeof window.__ALONGSIDE_TEST_HOOK__==='function')window.__ALONGSIDE_TEST_HOOK__({
  get preference(){return preference;},get savePreference(){return savePreference;},
});
