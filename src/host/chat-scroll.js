import { bThread } from './dom.js';

let following=true,lastTop=0,lastMax=0;
function track(beforeUpdate=false){
  const top=bThread.scrollTop;
  const max=bThread.scrollHeight-bThread.clientHeight;
  if(top<lastTop-1)following=false;
  else if(top>lastTop&&(beforeUpdate?lastMax:max)-top<=8)following=true;
  lastTop=top;
  lastMax=max;
}
bThread.addEventListener('scroll',()=>track(),{passive:true});
// Pause before the next network chunk, even before the browser's scroll event.
bThread.addEventListener('wheel',e=>{if(e.deltaY<0)following=false;},{passive:true});

/* 空白区抓取滚动：光标悬在对话空白处（行间、气泡两侧、容器 padding）变“手形”，
   按住拖动即可上下翻看历史。气泡内文本选择不受影响：只有拖动起点不在
   可交互/可选中元素内才进入抓取态。 */
function grabbable(e){
  if(e.pointerType&&e.pointerType!=='mouse')return false; // 触控/笔保留原生滚动
  if(e.button!==undefined&&e.button!==0)return false;
  if(e.target.closest('button,a,input,textarea,select,[contenteditable],dialog,summary,.m-acts,.ask-confirm-dialog'))return false;
  // 气泡与附件卡本身可选中/可交互，交给浏览器原生行为。
  if(e.target.closest('.b-msg,.b-empty,.revision-message,.b-source,.proposal,.task-card'))return false;
  return true;
}
let grabbing=false,startY=0,startTop=0,moved=false,pointerId=-1;
bThread.addEventListener('pointerdown',e=>{
  if(!grabbable(e))return;
  grabbing=true;moved=false;pointerId=e.pointerId;
  startY=e.clientY;startTop=bThread.scrollTop;
  // 立即捕获：拖出容器边界后事件仍送达；preventDefault 掐断拖选默认行为
  // （空白区无文本可选中，不会误伤气泡内选择）。
  e.preventDefault();
  try{bThread.setPointerCapture(pointerId);}catch{}
});
bThread.addEventListener('pointermove',e=>{
  if(!grabbing)return;
  if(e.pointerId!==pointerId)return;
  const dy=e.clientY-startY;
  if(!moved&&Math.abs(dy)<4)return; // 未过死区前不抢占，保留原生点击
  if(!moved)bThread.classList.add('is-grabbing');
  moved=true;
  bThread.scrollTop=startTop-dy; // 内容跟手：向下拖=看历史（scrollTop 减小）
});
function endGrab(e){
  if(!grabbing)return;
  grabbing=false;
  bThread.classList.remove('is-grabbing');
  if(moved&&e.pointerId===pointerId)e.preventDefault();
  try{bThread.releasePointerCapture(pointerId);}catch{}
}
bThread.addEventListener('pointerup',endGrab,{passive:false});
bThread.addEventListener('pointercancel',endGrab);
export function followChat(){
  track(true);
  if(!following)return;
  bThread.scrollTop=bThread.scrollHeight;
  lastTop=bThread.scrollTop;
}
export function resetChatScroll(){following=true;lastTop=bThread.scrollTop;lastMax=bThread.scrollHeight-bThread.clientHeight;}
