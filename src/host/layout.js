// layout: host-page module. 正文列智能宽度与最小避让。
// 资料栏开合/拖宽、阅读器开合、聊天气泡拖动/缩放/开合时，正文列在剩余空档内伸缩（460px 起，上限随空闲空间放宽至内容盒 80%、最高 1360px）
// 并默认自然居中；仅当气泡与正文列实际重叠时，才向气泡两侧空档里离原位居中最近的一侧
// 最小幅平移/收窄（保持 16px 间隙），不再把整列推离气泡、留下大段空白。
// 变量（写入根元素，小屏 <900px 移除以保持移动端布局）：
//   --paper-max   正文列宽度上限（≥460；上限随空闲空间放宽，920–1360）
//   --paper-shift 自然居中位置上的水平平移（translateX，可正可负）
// 触发点：窗口缩放、materials 宽度/开合、reader 开合、气泡拖动/缩放/开合 + ResizeObserver 兜底。
import { $ } from './dom.js';

const MIN_W=460,DEFAULT_W=660,GAP=16;
/* 宽度上限随空闲空间放宽：内容盒 80%，夹在 920–1360（超宽屏不再无限拉长，保可读性） */
const capOf=content=>Math.max(920,Math.min(1360,content*0.8));

function setVars(max,shift){
  const root=document.documentElement;
  root.style.setProperty('--paper-max',Math.round(max)+'px');
  root.style.setProperty('--paper-shift',Math.round(shift)+'px');
}

export function relayoutPaper(){
  const root=document.documentElement,page=$('.page');
  if(!page){setVars(DEFAULT_W,0);return;}
  if(innerWidth<900){   // 小屏：移除变量，回到样式表默认（不改变既有移动端布局）
    root.style.removeProperty('--paper-max');root.style.removeProperty('--paper-shift');
    root.style.removeProperty('--dock-h');
    root.style.removeProperty('--dock-pad');
    return;
  }
  const docked=$('#bubble')?.classList.contains('dock-bottom');
  /* 页脚长条：与左右 dock 同构——压缩 .page 高度让出下方条带（styles.css 按
     --dock-h 计算），不再用 padding-bottom 垫滚动尾（那只在滚到底时有效，
     中段滚动时长条仍盖住视口下部正文）。--dock-pad 仅保留给小屏回退路径。 */
  if(docked){
    const visible=!$('#bubble').hidden&&getComputedStyle($('#bubble')).display!=='none';
    if(visible){
      const h=Math.round($('#bubble').getBoundingClientRect().height);
      root.style.setProperty('--dock-h',(h||300)+'px');
    }else{
      root.style.setProperty('--dock-h','0px');   // 收起：长条带归零，正文区恢复全高（防反链外露）
    }
  }else{
    root.style.removeProperty('--dock-h');
    root.style.removeProperty('--dock-pad');
  }
  const pr=page.getBoundingClientRect(),cs=getComputedStyle(page);
  /* 内容盒（padding 之内）；padding 过渡期读数偏差 ≤ 数 px 且逐帧收敛 */
  const cL=pr.left+parseFloat(cs.paddingLeft),cR=pr.right-parseFloat(cs.paddingRight);
  /* 翻页导航轨道：纸面右缘最多到 cR-RAIL（含气泡避让右移时），为 note-pages 的翻页箭头
     留出「纸面与滚动条之间」的真实空档——箭头既不压正文也不压滚动条。 */
  const nav=$('.note-page-nav'),rail=16+(nav?nav.offsetWidth:32)+8;
  const cR2=Math.max(cL+MIN_W,cR-rail);
  let w=Math.max(MIN_W,Math.min(capOf(cR2-cL),cR2-cL));   // 自然宽度：呼吸位由 .page 自身 padding 提供
  const natC=(cL+cR2)/2,natLeft=natC-w/2;   // 区域挑选用的自然中心（轨道内）
  let left=natLeft;
  const bubble=$('#bubble');
  const visible=el=>el&&el.getClientRects().length&&!el.hidden&&getComputedStyle(el).display!=='none';
  if(visible(bubble)&&!docked){
    /* 入场动画（bubbleIn 的 scale/translate）期间 rect 是中间态，且结束不触发事件：跳过本次，animationend 后重算 */
    if(bubble.getAnimations&&bubble.getAnimations().length)return;
    const b=bubble.getBoundingClientRect();
    /* 气泡与页面纵向有实际重叠、水平方向落在内容盒内才避让；收起态（圆球）不打扰排版 */
    const overlapY=Math.min(b.bottom,pr.bottom)-Math.max(b.top,pr.top);
    if(overlapY>Math.min(160,b.height*.4)&&b.right>cL&&b.left<cR&&b.left<left+w+GAP&&b.right>left-GAP){
      /* 冲突：在气泡两侧空档（宽 ≥ 最小正文宽者优先）里挑离自然居中最近的一侧，最小幅度让位 */
      const regs=[[cL,b.left-GAP],[b.right+GAP,cR2]]
        .map(r=>[r[0],Math.min(r[1],cR2)])   /* 左区右界（气泡左缘）同样不得越过导航轨道 */
        .map(r=>({r,width:r[1]-r[0]})).filter(x=>x.width>=MIN_W)
        .sort((a,b2)=>Math.abs((a.r[0]+a.r[1])/2-natC)-Math.abs((b2.r[0]+b2.r[1])/2-natC));
      if(regs.length){
        const [rL,rR]=regs[0].r;
        w=Math.min(w,rR-rL);
        left=Math.min(Math.max(natC-w/2,rL),Math.max(rL,rR-w));
      }
      /* 两侧都放不下（如气泡横跨中央且很宽）：保持自然位置，允许部分重叠（气泡可拖走） */
    }
  }
  /* shift 语义：相对「全内容盒 margin:auto 居中位」的平移（CSS 契约不变），
     目标位置 left 在轨道盒内逃，两者基准不同，不能用 natC 折算。 */
  const natFullC=(cL+cR)/2;
  setVars(w,left-(natFullC-w/2));
}

export function bindLayout(){
  let frame=null;
  const schedule=()=>{if(frame!==null)return;frame=requestAnimationFrame(()=>{frame=null;relayoutPaper();});};
  window.addEventListener('resize',schedule);
  window.addEventListener('load',schedule);                       // 启动期字体/内容就绪后气泡位置会微调，重算一次
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(schedule);
  document.addEventListener('alongside:reader-open',schedule);
  document.addEventListener('alongside:reader-closed',schedule);
  /* 兜底：气泡 display 切换（0↔实际尺寸）与拖宽都会触发；拖动/点击路径由各调用点显式触发 */
  const bubble=$('#bubble');
  if(typeof ResizeObserver==='function'&&bubble)new ResizeObserver(schedule).observe(bubble);
  /* 兜底 2：启动/恢复等程序化重摆位（改 left/top/width）不经过拖动路径，盯 style 变化重算 */
  if(typeof MutationObserver==='function'&&bubble)new MutationObserver(schedule).observe(bubble,{attributes:true,attributeFilter:['style']});
  if(bubble)bubble.addEventListener('animationend',schedule);
  relayoutPaper();
}
