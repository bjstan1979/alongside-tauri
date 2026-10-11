import { bThread } from './dom.js';

let following=true,lastTop=0,lastMax=0,settleFrame=0;
function writeBottom(){
  if(!following)return;
  const max=Math.max(0,bThread.scrollHeight-bThread.clientHeight);
  bThread.scrollTop=max;
  lastTop=bThread.scrollTop;
  lastMax=Math.max(0,bThread.scrollHeight-bThread.clientHeight);
}
function scheduleSettle(){
  if(settleFrame)cancelAnimationFrame(settleFrame);
  settleFrame=requestAnimationFrame(()=>{
    settleFrame=requestAnimationFrame(()=>{settleFrame=0;writeBottom();});
  });
}
function track(beforeUpdate=false){
  const top=bThread.scrollTop;
  const max=bThread.scrollHeight-bThread.clientHeight;
  /* A real scroll event at the bottom is an explicit request to resume follow.
     Before a content update, compare with the previous max: a user who was
     already at the bottom should keep following even though the new content
     has just increased max. */
  if(max-top<=8 || (beforeUpdate && lastMax-top<=8))following=true;
  else if(top<lastTop-1)following=false;
  lastTop=top;
  lastMax=max;
}
bThread.addEventListener('scroll',()=>track(),{passive:true});
// Pause before the next network chunk, even before the browser's scroll event.
bThread.addEventListener('wheel',e=>{if(e.deltaY<0)following=false;},{passive:true});

/* 只有实际文字范围交还原生选择；段落行尾、行高留白和 padding 均可抓取。
   caretRangeFromPoint 会吸附到最近插入点，因此还须核对相邻字符的实际矩形。 */
function interactive(e){
  return e.target.closest('button,a,input,textarea,select,[contenteditable],dialog,summary,.m-acts,.ask-confirm-dialog,.b-quote,.b-source,.proposal,.task-card');
}
function textHit(e){
  const position=document.caretPositionFromPoint?.(e.clientX,e.clientY);
  const caret=position?null:document.caretRangeFromPoint?.(e.clientX,e.clientY);
  const n=position?.offsetNode||caret?.startContainer;
  const offset=position?.offset??caret?.startOffset;
  if(!n)return false;
  if(n.nodeType!==Node.TEXT_NODE||!bThread.contains(n))return false;
  const range=document.createRange();
  for(const i of [offset-1,offset]){
    if(i<0||i>=n.length||/\s/u.test(n.data[i]))continue;
    range.setStart(n,i);range.setEnd(n,i+1);
    for(const r of range.getClientRects()){
      if(r.width>0&&e.clientX>=r.left&&e.clientX<r.right&&e.clientY>=r.top&&e.clientY<r.bottom)return true;
    }
  }
  return false;
}
/* 悬停光标与拖拽同一判据。交互元素不动 inline 光标，交给各自 CSS（pointer）。 */
let hover=null;
function updateCursor(e){
  hover={clientX:e.clientX,clientY:e.clientY};
  if(e.buttons)return; // 按住中不闪
  if(interactive(e)){bThread.style.cursor="";return;}
  bThread.style.cursor=textHit(e)?"text":"grab";
}
bThread.addEventListener('pointermove',updateCursor,{passive:true});
bThread.addEventListener('pointerleave',()=>{hover=null;bThread.style.cursor="";},{passive:true});
function refreshCursor(){
  if(!hover||grabbing)return;
  const target=document.elementFromPoint(hover.clientX,hover.clientY);
  if(target&&bThread.contains(target))updateCursor({...hover,target});
  else bThread.style.cursor="";
}
bThread.addEventListener('scroll',refreshCursor,{passive:true});
let grabbing=false,startY=0,startTop=0,moved=false,pointerId=-1;
bThread.addEventListener('pointerdown',e=>{
  if(e.pointerType&&e.pointerType!=='mouse')return; // 触控/笔保留原生滚动
  if(e.button!==undefined&&e.button!==0)return;
  if(interactive(e))return;
  // 点位直接落在文本上时交还浏览器原生选择（与悬停光标同一判据）
  if(textHit(e))return;
  grabbing=true;moved=false;pointerId=e.pointerId;
  startY=e.clientY;startTop=bThread.scrollTop;
  // 立即捕获：拖出容器边界后事件仍送达；preventDefault 掐断拖选默认行为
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
  refreshCursor();
}
bThread.addEventListener('pointerup',endGrab,{passive:false});
bThread.addEventListener('pointercancel',endGrab);
export function followChat(){
  /* Do not infer user intent from a layout update. During the thinking phase the
     status text changes every 400ms; calling track() here can mistake the
     resulting scroll geometry for a deliberate return to the bottom and undo a
     manual upward scroll. User scroll events, or an already-bottom position,
     are the only ways to re-enable following. */
  const max=bThread.scrollHeight-bThread.clientHeight;
  if(max-bThread.scrollTop<=8 || lastMax-bThread.scrollTop<=8)following=true;
  if(!following)return;
  writeBottom();
  // Markdown, turn folding, timestamps and action buttons can change height in
  // the same task. Re-apply after two layout frames, not just at append time.
  scheduleSettle();
}
export function resumeChatFollow(){
  following=true;
  writeBottom();
  scheduleSettle();
}
export function resetChatScroll(){following=true;writeBottom();}
const resizeObserver=new ResizeObserver(()=>{if(following)scheduleSettle();});
resizeObserver.observe(bThread);
