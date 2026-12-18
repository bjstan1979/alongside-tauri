// One bookshelf, one companion. Topic-page changes share the cached memory.
import {apiFetch,bridgeToken} from './bridge.js';
import {state} from './state.js';
let snapshot=null;
const owner=()=>bridgeToken()+'@'+state.bookshelfUid;
export function invalidateCompanionMemory(){snapshot=null;}
export function currentMemory(){return snapshot?.owner===owner()?snapshot:{content:'',version:0};}
export async function readCompanionMemory(){
  const key=owner(),uid=state.noteUid;
  if(snapshot?.owner!==key){snapshot=null;}
  if(!uid)return {content:'',version:0};
  const res=await apiFetch('/api/companion-memory?note_uid='+encodeURIComponent(uid));
  const data=await res.json();
  if(key!==owner())throw new Error('陪伴者已切换，请重新读取记忆');
  if(!res.ok&&res.status!==404)throw new Error(data.error||'记忆读取失败');
  // A GET started before a save may return late. Never roll back a newer version.
  if(res.ok&&snapshot?.owner===key&&snapshot.version>data.version)return snapshot;
  snapshot={...(res.status===404?{content:'',version:0}:data),owner:key};
  return snapshot;
}
export async function saveCompanionMemory(content,expected=currentMemory(),meta={}){
  const key=owner(),uid=state.noteUid;
  if(!expected.owner||expected.owner!==key)throw new Error('请先读取当前陪伴者的记忆');
  const res=await apiFetch('/api/companion-memory',{method:'POST',body:JSON.stringify({
    note_uid:uid,content,expected_version:expected.version,
    origin:meta.origin||'user',summary:meta.summary||'手动编辑长期记忆',
    tool_name:meta.tool_name||'',turn_id:meta.turn_id||'',request_id:meta.request_id||''
  })});
  const data=await res.json();
  if(key!==owner())throw new Error('陪伴者已切换，保存结果属于原陪伴者');
  if(!res.ok)throw Object.assign(new Error(data.error||'记忆保存失败'),{status:res.status,details:data});
  snapshot={...data,owner:key};return snapshot;
}
export async function listCompanionMemoryRevisions(limit=20){
  const key=owner(),uid=state.noteUid;
  if(!uid)return {revisions:[],current_version:0};
  const res=await apiFetch('/api/companion-memory/revisions?note_uid='+encodeURIComponent(uid)+'&limit='+limit);
  const data=await res.json();
  if(key!==owner())throw new Error('陪伴者已切换，请重新读取记忆历史');
  if(!res.ok)throw new Error(data.error||'记忆历史读取失败');
  return data;
}
export async function restoreCompanionMemory(version,expected=currentMemory()){
  const key=owner(),uid=state.noteUid;
  if(!expected.owner||expected.owner!==key)throw new Error('请先读取当前陪伴者的记忆');
  const res=await apiFetch('/api/companion-memory/restore',{method:'POST',body:JSON.stringify({note_uid:uid,version,expected_version:expected.version})});
  const data=await res.json();
  if(key!==owner())throw new Error('陪伴者已切换，恢复结果属于原陪伴者');
  if(!res.ok)throw Object.assign(new Error(data.error||'记忆恢复失败'),{status:res.status,details:data});
  snapshot={...data,owner:key};return snapshot;
}
export async function semanticRecallCompanion(args={}){
  const key=owner();
  const res=await apiFetch('/api/companion-history/semantic',{method:'POST',body:JSON.stringify({note_uid:state.noteUid||'',q:args.query||'',limit:6})});
  const data=await res.json();
  if(key!==owner())throw new Error('陪伴者已切换，请重新查阅来路');
  if(!res.ok)throw new Error(data.error||'语义来路读取失败');
  return data;
}
export async function recallCompanion(args={}){
  const key=owner(),params=new URLSearchParams({note_uid:state.noteUid||''});
  for(const k of ['q','id','before','offset','limit'])if(args[k]!=null)params.set(k,String(args[k]));
  if(args.q && !args.id)params.set('nearby','1');
  const res=await apiFetch('/api/companion-history?'+params);
  const data=await res.json();
  if(key!==owner())throw new Error('陪伴者已切换，请重新查阅来路');
  if(!res.ok)throw new Error(data.error||'相处记录读取失败');
  return data;
}
