// Durable, owner-scoped message delivery. Model requests must flush before reading history.
import {apiFetch,bridgeToken} from './bridge.js';
import {showToast} from './dom.js';
const prefix='alongside.message-outbox.v1.';
const volatile=new Map(),delivered=new Map();let chain=Promise.resolve(),identity=null,lastTime=0,retry=null;
async function owner(){
  const token=bridgeToken();
  if(identity?.token===token)return identity;
  const r=await apiFetch('/api/messages/identity',{quietAuth:true});if(!r.ok)throw Object.assign(Error('无法确认对话记录归属，请检查连接。'),{retryable:r.status>=500||r.status===429});
  const data=await r.json();if(token!==bridgeToken())throw Error('访问身份已变化，请重试。');
  return identity={token,user:data.user};
}
function notice(error){
  let b=document.getElementById('messageSyncStatus');
  if(!b){b=document.createElement('button');b.id='messageSyncStatus';b.type='button';b.setAttribute('role','status');b.onclick=()=>flushMessages().catch(()=>{});document.getElementById('bubble')?.append(b);}
  b.hidden=!error;b.textContent=error?'对话尚未同步，已暂停后续模型请求。点击重试。':'';
  if(error){showToast(error.message);clearTimeout(retry);if(error.retryable!==false)retry=setTimeout(()=>flushMessages().catch(()=>{}),10000);}
}
function storedEntries(){
  const all=new Map(volatile);
  for(const key of Object.keys(localStorage)){
    if(!key.startsWith(prefix))continue;
    try{
      const item=JSON.parse(localStorage.getItem(key));
      if(!item || typeof item!=='object' || Array.isArray(item) ||
        !item.body || typeof item.body!=='object' || Array.isArray(item.body) ||
        typeof item.body.session!=='string' || typeof item.body.client_id!=='string' ||
        !Number.isFinite(item.time) || !(item.user==null || typeof item.user==='string'))continue;
      all.set(key,item);
    }catch{/* Leave corrupt records intact for recovery; they must not block valid messages. */}
  }
  return [...all];
}
function entries(user,session){
  return storedEntries().filter(([,e])=>(user==null?e.user==null:e.user===user)&&(!session||e.body.session===session)).sort((a,b)=>a[1].time-b[1].time);
}
function serialize(fn){const next=chain.then(fn,fn);chain=next.catch(()=>{});return next;}
async function deliver(who,session){
  const results=new Map();
  /* 身份占位项（P2-5 先入队后确认）：此刻身份已确认，补全 user 再投递。
     令牌已变的老占位项不投不删，等新身份 flush 时自然接管（user 过滤按新身份）。
     OCR：接管必须同时扫 localStorage——身份确认持续失败后用户关页，重开时
     volatile 已空，仅存于 localStorage 的 user:null 条目若不接管将永久搁浅
     （entries 过滤 user===who.user 投不到、pendingOwner 只扫 volatile 也补不到），
     且 entries(user) 为空会让 notice(null) 清掉错误横幅，用户无从得知。 */
  const pendingOwner=[...entries(null)].filter(([,e])=>e.user==null);
  for(const [k,e] of pendingOwner){e.user=who.user;try{localStorage.setItem(k,JSON.stringify(e));}catch{}}
  for(const [key,item] of entries(who.user,session)){
    if(bridgeToken()!==who.token)throw Error('访问身份已变化，未发送待同步对话。');
    let r=await apiFetch('/api/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(item.body),quietAuth:true});
    if(r.status===409){
      const switched=await r.json().catch(()=>({}));
      if(switched.session&&switched.session!==item.body.session){
        item.body.session=switched.session;
        try{localStorage.setItem(key,JSON.stringify(item));}catch{}
        window.dispatchEvent(new CustomEvent('alongside:session-switched',{detail:{session:switched.session}}));
        r=await apiFetch('/api/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(item.body),quietAuth:true});
      }
    }
    if(!r.ok)throw Object.assign(Error('对话记录未保存（HTTP '+r.status+'），保留待同步记录，连接恢复后重试。'),{retryable:r.status>=500||r.status===429});
    const result=await r.json();results.set(item.body.client_id,result);delivered.set(item.body.client_id,result);if(delivered.size>200)delivered.delete(delivered.keys().next().value);localStorage.removeItem(key);volatile.delete(key);
  }
  if(!entries(who.user).length){clearTimeout(retry);notice(null);}return results;
}
export function queueMessage(body){
  // Reasoning is optional display metadata, not dialogue memory. Keep the answer
  // intact when long reasoning would exceed the bridge's 64 KiB metadata limit.
  if(typeof body.meta?.reasoning==='string'&&new TextEncoder().encode(JSON.stringify(body.meta)).length>65536){
    const text=body.meta.reasoning;body.meta={...body.meta,reasoning_truncated:true};let lo=0,hi=text.length;
    while(lo<hi){const mid=Math.ceil((lo+hi)/2);body.meta.reasoning=text.slice(0,mid)+'\n（思考展示已截取，回复正文完整保留。）';if(new TextEncoder().encode(JSON.stringify(body.meta)).length<=65536)lo=mid;else hi=mid-1;}
    body.meta.reasoning=text.slice(0,lo)+'\n（思考展示已截取，回复正文完整保留。）';
  }
  const capturedToken=bridgeToken();
  /* 交接单 P2-5：先入队后确认身份。owner()（identity 请求失败/令牌变化）曾发生在
     volatile/localStorage 写入之前——抛错即消息从未入队，.catch 只弹 notice，
     flushMessages 只投已入队条目，助手回复/旁路消息就这样静默丢失。
     现在先生成 client_id 并立刻写入持久层（身份占位，稍后确认时补全），
     再做身份确认与投递；确认失败消息仍在队列，重试/上线时照常投出。 */
  body.client_id='msg-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2);
  const key=prefix+body.client_id,item={user:null,time:lastTime=Math.max(Date.now(),lastTime+1),body};
  volatile.set(key,item);
  try{localStorage.setItem(key,JSON.stringify(item));}catch{showToast('浏览器无法保存待同步对话；请勿关闭页面，必要时复制回复备份。');}
  return serialize(async()=>{
    const who=await owner();if(capturedToken!==who.token){
      /* 身份已变：入队项仍留（user 占位），不投递也不删除——新身份 flush 会按
         entries(user) 过滤；此处拋错维持原有的“身份变化”提示语义。 */
      throw Error('访问身份已变化，消息保留待同步。');
    }
    item.user=who.user;
    /* OCR：已交付的条目可能被链上更早的 deliver() 连带投出并删除（entries 读到
       活的 volatile）。这里无条件回写会把已删的 key 复活成 localStorage 残影，
       下轮 flush 多一次冗余 POST——服务端按 client_id 幂等不会重复入库，
       但一旦这次冗余请求闪断，notice 就误报“对话尚未同步”并暂停模型请求。 */
    if(localStorage.getItem(key)!=null)try{localStorage.setItem(key,JSON.stringify(item));}catch{}
    const results=await deliver(who,body.session);const res=results.get(body.client_id)||delivered.get(body.client_id)||null;delivered.delete(body.client_id);return res;
  }).catch(e=>{notice(e);return null;});
}
export function flushMessages(session){return serialize(async()=>deliver(await owner(),session)).catch(e=>{notice(e);throw e;});}
export function hasPendingMessages(session){
  try{return storedEntries().some(([,e])=>(!session||e.body.session===session));}
  catch{return true;}
}
window.addEventListener('online',()=>flushMessages().catch(()=>{}));

if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get flushMessages(){ return flushMessages; },
  get queueMessage(){ return queueMessage; },
});
