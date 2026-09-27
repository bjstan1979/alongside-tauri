import {apiFetch,bridgeAvailable,bridgeToken} from './bridge.js';
import {state,workspaceScope,createClientId} from './state.js';
import {activeProposal} from './proposals.js';
import {bInput,bThread} from './dom.js';
import {addAIMsg} from './messages.js';
import {cfg} from './model-config.js';
import {toolSaveNote} from './workspace.js';
import {flushMessages,hasPendingMessages} from './message-outbox.js';

const client_id=(()=>{try{let id=sessionStorage.getItem('alongside.task-window');if(!id){id=createClientId();sessionStorage.setItem('alongside.task-window',id);}return id;}catch{return createClientId();}})();
let held=null,acquiring=null,lastInput=0,polling=false;
let leaseChain=Promise.resolve();
const knownLeases=new Map();
function lease(value,signal){const who=bridgeToken();const next=leaseChain.then(async()=>{if(who!==bridgeToken())throw new Error('访问身份已变化');const result=await post('/foreground',value,signal);if(value.action==='release')knownLeases.delete(value.note_uid);else knownLeases.set(value.note_uid,{...value,who});return result;});leaseChain=next.catch(()=>{});return next;}
const body=()=>({client_id,note_uid:state.noteUid,session:state.session,page_id:state.pageId});
const busy=()=>state.generating||state.switchingWorkspace||state.turningPage||!!activeProposal||!!bInput.value.trim()||hasPendingMessages(state.session)||Date.now()-lastInput<15000;
async function post(path,value,signal){
  const r=await apiFetch('/api/tasks'+path,{method:'POST',body:JSON.stringify(value),signal});
  if(r.status===404&&path==='/foreground')return {ok:true,legacy:true}; // Old running bridge has no wake scheduler.
  const d=await r.json();
  if(!r.ok)throw new Error(d.error||'任务操作未完成');return d;
}
async function syncReplies(scope,who,idle=true){
  const after=Math.max(0,...[...bThread.querySelectorAll('[data-source-message]')].map(n=>Number(n.dataset.sourceMessage)||0));
  const r=await apiFetch('/api/tasks/replies?'+new URLSearchParams({note_uid:scope.noteUid,session:scope.session,after}));
  if(!r.ok)return;const d=await r.json();if(!scope.current()||who!==bridgeToken()||idle&&busy())return;
  for(const m of d.messages)if(!bThread.querySelector('[data-source-message="'+m.id+'"]'))addAIMsg({body:m.text,meta:JSON.parse(m.meta),time:m.created_at,sourceId:m.id,skipLog:true,silent:true});
  // Refresh navigation only: never replace the editor, selection or CAS token.
  const pages=await apiFetch('/api/note-pages?'+new URLSearchParams({note_uid:scope.noteUid}));
  if(!pages.ok)return;const index=await pages.json();
  if(scope.current()&&who===bridgeToken()&&JSON.stringify(state.pageList)!==JSON.stringify(index.pages)){
    state.pageList=index.pages;document.dispatchEvent(new Event('alongside:page'));
  }
}
export async function acquireTaskForeground(){
  if(!bridgeAvailable())return;
  const scope=workspaceScope.capture({document:false}),who=bridgeToken(),b=body();
  if(held?.session===b.session&&held.who===who)return;
  if(acquiring)return acquiring;
  acquiring=(async()=>{
    const result=await lease({...b,action:'acquire'},state.generationAbort?.signal);
    if(!scope.current()||who!==bridgeToken()){if(who===bridgeToken())await lease({...b,action:'release'});throw new Error('笔记已变化，请重新发送。');}
    held={...b,who};
    // Insert completed scheduled replies before the new user message, not below it.
    if(!result.legacy&&state.noteId!=null)await syncReplies(scope,who,false);
  })();
  try{await acquiring;}finally{acquiring=null;}
}
export function releaseTaskForeground(){
  const old=held;held=null;
  if(old&&old.who===bridgeToken()){
    const next=leaseChain.then(async()=>{
      await flushMessages(old.session); // Never let a wake miss an unsaved final reply.
      if(!held&&old.who===bridgeToken())await post('/foreground',{...old,action:'release'});
    });leaseChain=next.catch(()=>{});
  }
}
export async function taskAgentTool(args,readonly=false){
  if(readonly&&!['list','get'].includes(args.action))throw new Error('只读讨论不能修改任务');
  const scope=workspaceScope.capture({document:false}),who=bridgeToken();
  const saved=await toolSaveNote(null,true);if(/^(保存失败|保存冲突)/.test(saved))throw new Error(saved);
  if(!scope.current()||who!==bridgeToken())throw new Error('笔记已变化');
  const options={...(args.options||{})};
  if(args.action==='create'&&!options.model){const c=cfg();if(c.provider!=='antigravity')throw new Error('任务需要指定Google OAuth模型');options.model=c.model;options.effort??=c.reasoning_effort||'';}
  const d=await post('/agent',{note_uid:scope.noteUid,session:scope.session,action:args.action,options},state.generationAbort?.signal);
  document.dispatchEvent(new Event('alongside:tasks-changed'));return {ok:true,...d};
}
export function bindTaskSession(){
  let inputTimer;
  const heartbeat=async()=>{
    if(!state.booted||!bridgeAvailable()||state.switchingWorkspace)return;
    try{
      for(const old of knownLeases.values())if(old.who===bridgeToken()&&old.note_uid!==state.noteUid&&!hasPendingMessages(old.session))await lease({...old,action:'release'});
      await lease({...body(),action:'heartbeat',busy:!!busy(),generating:state.generating&&!!held});
    }
    catch(e){if(held&&state.generating){held=null;state.generationAbort?.abort(e);}}
  };
  document.addEventListener('input',()=>{lastInput=Date.now();clearTimeout(inputTimer);inputTimer=setTimeout(heartbeat,100);},true);
  document.addEventListener('alongside:page',()=>{lastInput=Date.now();setTimeout(heartbeat,0);});
  window.addEventListener('pagehide',()=>{
    if(state.generating)return;
    for(const old of knownLeases.values())if(old.who===bridgeToken()&&!hasPendingMessages(old.session))fetch('/api/tasks/foreground',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json','X-Alongside-Token':bridgeToken()},body:JSON.stringify({...old,action:'release'})}).catch(()=>{});
  });
  setInterval(heartbeat,15000);
  setInterval(async()=>{
    if(polling||!state.booted||state.noteId==null||busy()||document.visibilityState==='hidden')return;
    const scope=workspaceScope.capture({document:false}),who=bridgeToken();polling=true;
    try{
      await syncReplies(scope,who);
    }catch{}finally{polling=false;}
  },5000);
}
