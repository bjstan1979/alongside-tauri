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
/* 空白/装饰区抓取滚动：手形+拖动翻看。判据：点位命中的元素是否“直接持有
   文本节点”——是则交还原生文本选择，否则（气泡 padding、行间隙、图片周围）
   均为手形拖拽。按钮/链接/引文/附件卡等交互元素直接豁免。 */
function interactive(e){
  return e.target.closest('button,a,input,textarea,select,[contenteditable],dialog,summary,.m-acts,.ask-confirm-dialog,.b-quote,.b-source,.proposal,.task-card');
}
function textHit(e){
  let n=e.target;
  while(n && n!==bThread){
    if(n.nodeType===1){
      for(const c of n.childNodes)if(c.nodeType===3&&c.textContent.trim())return true;
    }
    n=n.parentElement;
  }
  return false;
}
/* 悬停光标与拖拽同一判据。交互元素不动 inline 光标，交给各自 CSS（pointer）。 */
let lastCX=-99,lastCY=-99;
function updateCursor(e){
  if(e.buttons)return; // 按住中不闪
  if(Math.abs(e.clientX-lastCX)<3&&Math.abs(e.clientY-lastCY)<3)return;
  lastCX=e.clientX;lastCY=e.clientY;
  if(interactive(e)){bThread.style.cursor="";return;}
  bThread.style.cursor=textHit(e)?"text":"grab";
}
bThread.addEventListener('pointermove',updateCursor,{passive:true});
bThread.addEventListener('pointerleave',()=>{bThread.style.cursor="";},{passive:true});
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
