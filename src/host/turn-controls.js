// Withdrawal changes context membership, never the notebook or its side effects.
import {apiFetch,bridgeToken} from './bridge.js';
import {askConfirm,bThread,el,showToast} from './dom.js';
import {state,workspaceScope} from './state.js';
import {flushMessages} from './message-outbox.js';
import {restoreHistory} from './sessions.js';
import {activeProposal} from './proposals.js';

let refreshBusy=false;
let displayedScope=null,displayedEpoch=null;
export function rememberTurnEpoch(session,epoch){
  displayedScope=JSON.stringify([bridgeToken(),state.noteUid,session]);displayedEpoch=epoch;
}
async function changeTurn(turnId,version,withdrawn){
  if(state.generating||state.toolExecuting||state.contextActionBusy||activeProposal){showToast('请等回复结束，并先处理正文修改提案。');return;}
  const scope=workspaceScope.capture({document:false}),who=bridgeToken();
  if(withdrawn&&!await askConfirm('撤回本轮用户消息、助手回复和工具调用？它们将不再进入后续上下文，可随时恢复。已经修改的笔记、创建的任务和写入的长期记忆不会撤销。','撤回本轮'))return;
  if(!scope.current()||who!==bridgeToken()||state.generating||state.toolExecuting||activeProposal)return;
  state.contextActionBusy=true;
  try{
    await flushMessages(scope.session);
    if(!scope.current()||who!==bridgeToken())throw Error('对话已切换，请在原笔记操作。');
    const r=await apiFetch('/api/context/turn',{method:'POST',body:JSON.stringify({note_uid:scope.noteUid,session:scope.session,turn_id:turnId,expected_version:version,withdrawn})});
    const result=await r.json().catch(()=>null);if(!r.ok||!result)throw Error(result&&result.error||`操作未完成（HTTP ${r.status}）`);
    if(!scope.current()||who!==bridgeToken())return;
    await restoreHistory({replace:true});
    bThread.querySelector('[data-turn-id="'+CSS.escape(turnId)+'"]')?.scrollIntoView({block:'nearest'});
    if(withdrawn)showToast('本轮已撤回，后续上下文将重新整理。');
    else if(result.blocked)showToast('本轮已恢复显示，但仍被模型服务拦截隔离。');
    else showToast('本轮已恢复到上下文。');
  }catch(e){showToast(e.message);if(scope.current()&&who===bridgeToken()){try{await restoreHistory({replace:true});}catch{showToast('对话刷新失败，请稍后手动重试。');}}}
  finally{state.contextActionBusy=false;}
}
export function addTurnControl(message,turnId,version=0,withdrawn=false){
  if(!turnId)return;
  const actions=el('div','m-acts turn-actions');
  const button=el('button','',withdrawn?'恢复本轮':'撤回本轮');button.type='button';
  button.title=withdrawn?'恢复本轮对话到上下文':'移出本轮消息、回复和工具调用；不撤销已完成的修改';
  button.addEventListener('click',()=>changeTurn(turnId,version,!withdrawn));actions.append(button);message.append(actions);
}
export function addWithdrawnTurn(message){
  if(!message.turn_id)return; // 无 turn_id 挂不上恢复按钮：宁缺一行，不留永远无法恢复的死卡
  document.getElementById('bEmpty')?.remove();
  const row=el('div','b-row withdrawn-turn');row.dataset.turnId=message.turn_id;
  const card=el('div','b-msg withdrawn-message');card.append(el('div','','本轮已撤回'));
  card.append(el('small','','已移出后续上下文；已完成的笔记修改、任务和长期记忆保留。'));
  addTurnControl(card,message.turn_id,message.turn_version,true);row.append(card);bThread.append(row);
}
export function bindTurnControls(){
  const refresh=async()=>{
    if(refreshBusy||!state.booted||state.generating||state.toolExecuting||state.contextActionBusy||state.switchingWorkspace||!state.noteUid||!state.session||!bridgeToken())return;
    const scope=workspaceScope.capture({document:false}),who=bridgeToken(),key=JSON.stringify([who,scope.noteUid,scope.session]);
    refreshBusy=true;
    try{
      const r=await apiFetch('/api/context/epoch?'+new URLSearchParams({note_uid:scope.noteUid,session:scope.session}),{quietAuth:true});
      if(!r.ok)return;const data=await r.json();
      if(scope.current()&&who===bridgeToken()&&!state.generating&&!state.toolExecuting&&!state.switchingWorkspace){
        if(displayedScope!==key&&data.epoch===0)rememberTurnEpoch(scope.session,0);
        else if(displayedScope!==key||displayedEpoch!==data.epoch)await restoreHistory({replace:true});
      }
    }catch{}finally{refreshBusy=false;}
  };
  window.addEventListener('focus',refresh);window.addEventListener('online',refresh);
  setInterval(refresh,5000);
}
