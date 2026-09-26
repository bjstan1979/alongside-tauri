// layout: host-page module. 正文列智能宽度与让位。
// 屏幕空闲空间的利用不再靠固定 660px 居中列：资料栏开合/拖宽、参考阅读器开合、
// 聊天气泡拖动/缩放时，正文列在剩余空档内伸缩（460–920px）并居中。
// 全部由 CSS 变量驱动，本模块只做测量与写变量：
//   --paper-max       正文列宽度上限（.page 可用宽 - 让位 - 呼吸位，夹在 460–920）
//   --paper-inset-l/r 气泡遮挡侧的让位（正文中心移向较宽的空档）
// 触发点：窗口缩放、materials 宽度/开合、reader 开合、气泡拖动/缩放/开合；
// 小屏（<900px，资料栏全屏的断点）不启用，保持原有布局。
import { $ } from './dom.js';

const MIN_W=460,MAX_W=920,DEFAULT_W=660;

function setVars(max,insetL,insetR){
  const root=document.documentElement;
  root.style.setProperty('--paper-max',max+'px');
  root.style.setProperty('--paper-inset-l',insetL+'px');
  root.style.setProperty('--paper-inset-r',insetR+'px');
}

export function relayoutPaper(){
  const root=document.documentElement,page=$('.page');
  if(!page){setVars(DEFAULT_W,0,0);return;}
  if(innerWidth<900){   // 小屏：移除变量，回到样式表默认（不改变既有移动端布局）
    root.style.removeProperty('--paper-max');root.style.removeProperty('--paper-inset-l');root.style.removeProperty('--paper-inset-r');
    return;
  }
  const pr=page.getBoundingClientRect();
  let insetL=0,insetR=0;
  const bubble=$('#bubble');
  const visible=el=>el&&el.getClientRects().length&&!el.hidden&&getComputedStyle(el).display!=='none';
  if(visible(bubble)){
    const b=bubble.getBoundingClientRect();
    /* 气泡与页面纵向有实际重叠、且水平方向落在页面内才让位；收起态（圆球）不打扰排版 */
    const overlapY=Math.min(b.bottom,pr.bottom)-Math.max(b.top,pr.top);
    if(overlapY>Math.min(160,b.height*.4)&&b.right>pr.left+24&&b.left<pr.right-24){
      const leftGap=Math.max(0,b.left-pr.left),rightGap=Math.max(0,pr.right-b.right);
      if(leftGap>rightGap&&leftGap>=MIN_W)insetR=Math.round(pr.right-b.left+16);
      else if(rightGap>leftGap&&rightGap>=MIN_W)insetL=Math.round(b.right-pr.left+16);
    }
  }
  /* clientWidth 含 .page 自身 padding；再留 48px 呼吸位，取上限夹取 */
  const avail=page.clientWidth-insetL-insetR-48;
  setVars(Math.round(Math.max(MIN_W,Math.min(MAX_W,avail))),insetL,insetR);
}

export function bindLayout(){
  let frame=null;
  const schedule=()=>{if(frame!==null)return;frame=requestAnimationFrame(()=>{frame=null;relayoutPaper();});};
  window.addEventListener('resize',schedule);
  document.addEventListener('alongside:reader-open',schedule);
  document.addEventListener('alongside:reader-closed',schedule);
  /* 兔底：气泡 display 切换（0↔实际尺寸）与拖宽都会触发；拖动/点击路径由各调用点显式触发 */
  const bubble=$('#bubble');
  if(typeof ResizeObserver==='function'&&bubble)new ResizeObserver(schedule).observe(bubble);
  relayoutPaper();
}
