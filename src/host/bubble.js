import {preference,persistPreference} from './preferences.js';
import { t } from './i18n.js';
// bubble: host-page module. See docs/host-modules.md for ownership and startup.
import {apiFetch,bridgeToken} from './bridge.js';
import {flushMessages} from './message-outbox.js';
import {acquireTaskForeground} from './task-session.js';
import { noModelNotice, aiRespond } from './chat.js';
import { $, bInput, bubble, orb, showToast } from './dom.js';
import { beginGenerating, finishGenerating } from './generation.js';
import { useRealAPI } from './model-config.js';
import { hideRef } from './selection.js';
import { clearBubbleThread, logExchange, newId, setSession, syncSessionPointer } from './sessions.js';
import { state, workspaceScope } from './state.js';
import { dbSaveTimer, persistCurrentWorkspace, toolSaveNote, updateWatch } from './workspace.js';

let materialPlacement=null;
import { relayoutPaper } from './layout.js';
const temporaryPlacement=()=>materialPlacement&&bubble.style.left===materialPlacement.shifted&&bubble.style.top===materialPlacement.top;

/* ---------- 页脚长条（dock bottom） ----------
   Riso 三区构图的第三种摆放：像贴在稿纸页脚的胶带便签，横贯正文下方。
   - 入位：拖到窗口底部磁吸带内松手，或点头部「下缘入位」按钮。
   - 脱离：再拖离磁吸带即回悬浮便签；小屏（≤900px）不提供该形态。
   - 持久化：单独存 bubbleDock 偏好；bubblePos 只记悬浮几何。
   - 资料（增刊）优先：增刊全屏时长条让位收起，不与增刊争地。 */
const DOCK_ZONE=56;          // 距视口底边的磁吸高度（指针进入即预览）
const canDock=()=>innerWidth>900;
let floatGeom=null;           // 悬浮几何快照：入位时暂存，脱离时还原
export function dockedBubble(){return bubble.classList.contains('dock-bottom');}
function applyDock(on,opts={}){
  const from=dockedBubble();
  if(on&&from)return;
  if(on&&!canDock())return;                  // 小屏不提供长条形态
  if(!on){
    if(!from)return;
    bubble.classList.remove('dock-bottom');
    orb.classList.remove('dock-bottom');
    document.body.classList.remove('bubble-docked','collapsed-dock');
    document.documentElement.style.removeProperty('--dock-w');   // 脱离长条后拖宽值作废
    const g=floatGeom||loadBubblePos()||{};
    const w=Math.max(Math.min(280,innerWidth-16),Math.min(g.w||340,innerWidth-16));
    const h=Math.max(Math.min(280,innerHeight-16),Math.min(g.h||420,innerHeight-16));
    bubble.style.width=w+'px';bubble.style.height=h+'px';
    bubble.style.setProperty('--bs',Math.min(w/340,1.9).toFixed(3));
    const p=clamp(g.x!=null?g.x:Math.max(24,innerWidth-w-48),g.y!=null?g.y:88,w,h);
    bubble.style.left=p.x+'px';bubble.style.top=p.y+'px';
    orb.style.left=(p.x+w-66)+'px';orb.style.top=p.y+'px';
    floatGeom=null;
    if(opts.persist!==false)persistPreference('bubbleDock',false);
    if(!state.collapsed)bInput.focus();
  }else{
    materialPlacement=null;                    // 长条与「Courtesy 让位」互斥
    floatGeom={x:parseFloat(bubble.style.left),y:parseFloat(bubble.style.top),w:parseFloat(bubble.style.width),h:parseFloat(bubble.style.height)};
    bubble.classList.add('dock-bottom');
    orb.classList.add('dock-bottom');
    document.body.classList.add('bubble-docked');
    /* 清掉内联几何，让 .dock-bottom 的 CSS 接管横跨布局（--dock-w 若有则保留拖宽） */
    for(const k of ['left','top','width','height'])bubble.style[k]='';
    orb.style.left='';orb.style.top='';
    if(state.collapsed)parkDockedOrb();   // 启动即收起：泊位+反链收缩标记，不能只靠 toggleBubble
    bubble.style.maxHeight='none';
    bubble.style.setProperty('--bs',Math.min(Math.max((innerWidth-32)/620,1),1.5).toFixed(3));
    if(opts.persist!==false)persistPreference('bubbleDock',true);
  }
  const btn=$('#dockBtn');
  if(btn){
    const label=dockedBubble()?t('脱离页脚，回到悬浮便签'):t('贴到页脚，横向铺开');
    btn.title=label;btn.setAttribute('aria-label',label);
    btn.querySelector('i').className=dockedBubble()?'ph ph-arrow-line-up':'ph ph-arrow-line-down';
  }
  saveBubblePos();
  relayoutPaper();
}
/* 恢复会话时调用：偏好里带 dock 且当前视口容得下时直接入位，不播动画 */
export function restoreDockIfNeeded(){
  const dock=preference('bubbleDock');
  if(dock&&canDock())applyDock(true,{persist:false});   // 收起态也恢复 dock（applyDock 内 parkDockedOrb 收敛泊位）
  else if(state.collapsed)parkDockedOrb();              // 悬浮态收起：同样固定泊位，不回旧坐标
}

// A one-time courtesy move on opening the material panel, never a docking rule.
// Manual dragging remains unrestricted. Closing restores an untouched position.
export function avoidMaterials(open,persist=true){
  if(!open){
    if(temporaryPlacement()){bubble.style.left=materialPlacement.left;orb.style.left=materialPlacement.orbLeft;}
    materialPlacement=null;return;
  }
  if(innerWidth<=900){if(!state.collapsed)toggleBubble(false,persist);return;}
  if(dockedBubble())return;   // 页脚长条横贯下方，与右缘增刊天然不冲突
  const panel=$('#materialsPanel').getBoundingClientRect(),rect=bubble.getBoundingClientRect();
  const left=parseFloat(bubble.style.left)||rect.left,w=parseFloat(bubble.style.width)||340;
  if(left+w<=panel.left-12)return;
  // The supplement pane owns the right edge. Move the companion to a left
  // margin note instead of crowding the seam beside the pane.
  const x='24px';
  materialPlacement={left:bubble.style.left,top:bubble.style.top,orbLeft:orb.style.left,shifted:x};
  bubble.style.left=x;orb.style.left=(parseFloat(x)+w-66)+'px';
}

function saveBubblePos(){
  try{
    const g=dockedBubble()?floatGeom:null;   // 长条态不记几何，只延续悬浮快照
    const px=v=>{const n=parseInt(v);return Number.isFinite(n)?n:null;};
    persistPreference("bubblePos", {
      x: g?(Number.isFinite(g.x)?g.x:null):px(temporaryPlacement()?materialPlacement.left:bubble.style.left),
      y: g?(Number.isFinite(g.y)?g.y:null):px(bubble.style.top),
      w: g?(Number.isFinite(g.w)?g.w:null):px(bubble.style.width),
      h: g?(Number.isFinite(g.h)?g.h:null):px(bubble.style.height),
      collapsed: state.collapsed,
    });
  }catch(e){}
}

function loadBubblePos(){
  return preference("bubblePos");
}

/* ---------- 拖动 ---------- */
const handle = $("#dragHandle");

let dragging = false, dx = 0, dy = 0;

function clamp(x, y, w, h){
  return {
    x: Math.max(8, Math.min(x, innerWidth - w - 8)),
    y: Math.max(8, Math.min(y, innerHeight - h - 8)),
  };
}

/* ---------- 展开 / 收起 ---------- */
function placeBubbleDefault(){
  const pos = loadBubblePos();
  /* 长条类残留（如启动期 announce 提前入位）先回到几何基线，避免内联几何叠在长条类上 */
  if(dockedBubble()){
    bubble.classList.remove('dock-bottom');orb.classList.remove('dock-bottom');
    document.body.classList.remove('bubble-docked');floatGeom=null;
  }
  const minW = Math.min(280, innerWidth - 16);
  const w = Math.max(minW, Math.min(pos.w || 340, innerWidth - 16));
  const minH = Math.min(280, innerHeight - 16);
  const h = Math.max(minH, Math.min(pos.h || 420, innerHeight - 16));
  bubble.style.width = w + "px";
  bubble.style.height = h + "px";
  bubble.style.setProperty("--bs", Math.min(w/340, 1.9).toFixed(3));
  if(pos.h) bubble.style.maxHeight = "none";
  const x = pos.x != null ? pos.x : Math.max(24, innerWidth - w - 48);
  const y = pos.y != null ? pos.y : 88;
  const p = clamp(x, y, w, h);
  bubble.style.left = p.x + "px";
  bubble.style.top = p.y + "px";
  orb.style.left = (p.x + w - 66) + "px";
  orb.style.top = p.y + "px";
  if(!$('#materialsPanel')?.hidden&&!materialPlacement)avoidMaterials(true,false);
  relayoutPaper();
}

/* 长条态收起时的统一收敛：泊位坐标 + 反链收缩标记（collapsed-dock 类）。
   toggleBubble 与 applyDock(启动恢复/跨页同步) 都走这里，状态不漏。 */
function parkDockedOrb(){
  document.body.classList.add('collapsed-dock');   // 反链条随长条隐藏收缩，正文区恢复全高
  /* 用户指定泊位：顶栏马克笔(fmtBar)左侧的空旷固定位；取不到时退顶栏右端 */
  const bar=document.querySelector('.topbar'), fmt=document.getElementById('fmtBar');
  const r=fmt?fmt.getBoundingClientRect():(bar?bar.getBoundingClientRect():{left:innerWidth-120,bottom:52});
  orb.style.left=Math.max(8,Math.round(r.left-24-orb.offsetWidth))+'px';
  orb.style.top=Math.max(6,Math.round((r.bottom-orb.offsetHeight)/2))+'px';
}

function toggleBubble(force,persist=true){
  const show = force != null ? force : state.collapsed;
  state.collapsed = !show;
  bubble.style.display = show ? "flex" : "none";
  orb.style.display = show ? "none" : "grid";
  orb.classList.remove("has-new");
  /* 收起一律泊入顶栏固定位（用户要求：任何时候收起都是工具栏马克笔左侧的固定图标）；
     dock 态额外加 collapsed-dock 让反链条收缩、正文区恢复全高 */
  if(!show){
    if(dockedBubble())document.body.classList.add('collapsed-dock');
    parkDockedOrb();
  }
  if(show && dockedBubble()){
    document.body.classList.remove('collapsed-dock');
  }
  if(show){ bInput.focus(); }
  if(persist)saveBubblePos();
  relayoutPaper();   // 可见性切换后再测量，避免用旧状态算让位（长条重显亦由此让出正文底部）
}

/* ---------- 调整大小（右下角手柄） ---------- */
const resizeH = $("#resizeH");

let resizing = false;

const finishResize = ()=>{
  relayoutPaper();
  if(resizing){ resizing = false; saveBubblePos(); }
};

/* ---------- 输入框占位文字自适应高度 ----------
   placeholder 长（如"说一句，或让我在光标处插入：表格、大纲、待办"）
   在窄气泡下会截断。按内容估行数动态增高（最多3行）。 */
function fitPlaceholderHeight(){
  // 输入框里有内容时，高度由内容决定（与 input 事件的 scrollHeight 逻辑一致）。
  // 不能按 placeholder 估行——否则打字后光标一动，selectionchange 触发本函数把高度压回去，文字上下跳。
  if(bInput.value){
    bInput.style.height = "auto";
    bInput.style.height = Math.min(bInput.scrollHeight, 100) + "px";
    return;
  }
  const ph = bInput.placeholder || "";
  // 大致估算：每行可容纳 (气泡宽-按钮-边距) / 字号 的中文字符
  const perLine = Math.max(8, Math.floor((bubble.clientWidth - 90) / (12.5 * (parseFloat(bubble.style.getPropertyValue("--bs")) || 1))));
  const lines = Math.min(3, Math.max(1, Math.ceil(ph.length / perLine)));
  const lineH = 12.5 * (parseFloat(bubble.style.getPropertyValue("--bs")) || 1) * 1.6;
  bInput.style.height = Math.min(100, 8 + lines * lineH + 6) + "px";
}

export function bindBubble(){
  handle.addEventListener("pointerdown", e=>{
    if(bubble.ownerDocument!==document)return;
    if(e.target.closest("button")) return;
    dragging = true;
    handle.setPointerCapture(e.pointerId);
    dx = e.clientX - bubble.offsetLeft;
    dy = e.clientY - bubble.offsetTop;
  });
  handle.addEventListener("pointermove", e=>{
    if(!dragging) return;
    materialPlacement=null;
    if(dockedBubble()){
      /* 从长条里拖出：越过磁吸带上沿才算脱离，指针仍在带内则保持长条 */
      if(e.clientY<innerHeight-DOCK_ZONE-24){
        applyDock(false);
        dx = e.clientX - bubble.offsetLeft;   // 抓点跟随，脱出后不跳位
        dy = e.clientY - bubble.offsetTop;
      }
      return;
    }
    const p = clamp(e.clientX - dx, e.clientY - dy, bubble.offsetWidth, bubble.offsetHeight);
    bubble.style.left = p.x + "px";
    bubble.style.top = p.y + "px";
    orb.style.left = (p.x + bubble.offsetWidth - 66) + "px";
    orb.style.top = p.y + "px";
  });
  handle.addEventListener("pointerup", e=>{
    if(!dragging)return;
    dragging=false;
    if(!dockedBubble()&&canDock()&&e.clientY>=innerHeight-DOCK_ZONE)applyDock(true);
    else{saveBubblePos();relayoutPaper();}
  });
  /* 圆球也能拖；收起态下的长条偏好同样保留（展开即复入位） */
  orb.addEventListener("pointerdown", e=>{
    if(e.button !== 0) return;
    const ox = e.clientX - orb.offsetLeft, oy = e.clientY - orb.offsetTop;
    let moved = false;
    const move = ev=>{
      moved = true;
      const p = clamp(ev.clientX - ox, ev.clientY - oy, orb.offsetWidth, orb.offsetHeight);
      orb.style.left = p.x + "px"; orb.style.top = p.y + "px";
    };
    const cancel = ()=>{   // pointercancel：系统手势/Esc 打断拖拽时清理监听，避免卡在拖拽态
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
    const up = ev=>{
      cancel();
      if(moved){ saveBubblePos(); relayoutPaper(); }
      else toggleBubble();      // 原地点击 = 展开（长条态收起后，点球回长条）
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  });
  orb.addEventListener("keydown", e => {
    if(e.key === "Enter" || e.key === " "){ e.preventDefault(); toggleBubble(); }
  });
  $("#minBtn").addEventListener("click", ()=> bubble.ownerDocument!==document ? bubble.ownerDocument.defaultView.close() : toggleBubble(false));
  /* 新会话重读当前页；旧会话保留在同一陪伴者的来路中。 */
  $("#refreshBtn").addEventListener("click", async ()=>{
    if(state.generating||state.turningPage||state.switchingWorkspace) return;
    beginGenerating();
    state.activeTurn=newId('turn');state.activeRequest=newId('req');
    try{
      await acquireTaskForeground();
      const scope=workspaceScope.capture({document:false}),who=bridgeToken();
      clearTimeout(dbSaveTimer);
      await flushMessages(scope.session);
      const saved=await toolSaveNote(null,true);
      if(!/^(已保存|已更新)/.test(saved))throw new Error(saved);
      if(!scope.current()||who!==bridgeToken())throw new Error('笔记已变化，未切换当前对话。');
      await syncSessionPointer();
      const body=JSON.stringify({action:'restart',note_uid:scope.noteUid,session:scope.session,expected_version:state.noteVersion,next_session:newId('s')});
      let response;
      for(let attempt=0;attempt<2;attempt++){
        try{response=await apiFetch('/api/session',{method:'POST',body});break;}catch(e){if(attempt||!scope.current()||who!==bridgeToken())throw e;}
      }
      const result=await response.json();
      if(!response.ok)throw new Error(result.error||'新会话创建失败');
      if(!scope.current()||who!==bridgeToken())throw new Error('笔记已切换，新会话留在原笔记。');
      state.workspaceGeneration++;
      setSession(result.session);state.noteVersion=result.version;
      persistCurrentWorkspace();
      clearBubbleThread(t('已开启新会话，正在重新阅读当前页。此前的相处记录仍可在“来路”回看。'));
      await acquireTaskForeground();
      hideRef();
      updateWatch();
      // 点按“重新阅读”是用户的明确邀请，按本篇意图回应。
      if(useRealAPI()){
        const prompt='这是同一位陪伴者的新会话。请重新读取当前页的最新正文，用两三句话说说你看到的核心内容和值得继续想的地方；不要修改正文。';
        await logExchange('user',{text:prompt,meta:{kind:'request',readOnly:true}});
        await aiRespond(prompt,null,{readOnly:true});
      } else {
        noModelNotice(true);
      }
    } catch(e){showToast('重新阅读未完成：'+e.message);} finally {
      finishGenerating();state.activeTurn=null;state.activeRequest=null;
    }
  });
  resizeH.addEventListener("pointerdown", e=>{
    if(bubble.ownerDocument!==document||dockedBubble())return;   // 长条态隐藏手柄，也不响应
    resizing = true;
    resizeH.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  resizeH.addEventListener("pointermove", e=>{
    if(!resizing) return;
    if(dockedBubble()){resizing=false;return;}   // 兜底：长条态不进入右下缩放
    materialPlacement=null;
    const minW = Math.min(280, innerWidth - 16);
    const w = Math.max(minW, Math.min(e.clientX - bubble.offsetLeft + 12, innerWidth - bubble.offsetLeft - 8));
    const minH = Math.min(280, innerHeight - 16);
    const h = Math.max(minH, Math.min(e.clientY - bubble.offsetTop + 12, innerHeight - bubble.offsetTop - 8));
    bubble.style.width = w + "px";
    bubble.style.height = h + "px";
    bubble.style.maxHeight = "none";
    bubble.style.setProperty("--bs", Math.min(w/340, 1.9).toFixed(3));
  });
  resizeH.addEventListener("pointerup", finishResize);
  resizeH.addEventListener("pointercancel", finishResize);
  resizeH.addEventListener("lostpointercapture", finishResize);
  resizeH.addEventListener("keydown", e => {
    if(bubble.ownerDocument!==document)return;
    if(dockedBubble())return;   // 长条态高度由顶边拖调接管，键盘缩放跳过
    const dx = e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0;
    const dy = e.key === "ArrowDown" ? 16 : e.key === "ArrowUp" ? -16 : 0;
    if(!dx && !dy) return;
    materialPlacement=null;
    e.preventDefault();
    const w = Math.max(Math.min(280, innerWidth - 16), Math.min(bubble.offsetWidth + dx, innerWidth - bubble.offsetLeft - 8));
    const h = Math.max(Math.min(280, innerHeight - 16), Math.min(bubble.offsetHeight + dy, innerHeight - bubble.offsetTop - 8));
    bubble.style.width = w + "px"; bubble.style.height = h + "px";
    bubble.style.maxHeight = "none"; saveBubblePos();
    relayoutPaper();
  });
  // placeholder 赋值时自动触发（用属性代理太重，改为在所有赋值点后调用 fitPlaceholderHeight）
  window.addEventListener("resize",()=>{
    fitPlaceholderHeight();
    if(dockedBubble()&&!canDock())applyDock(false,{persist:false});   // 缩窄到小屏：退回悬浮，偏好保留
    else if(!dockedBubble()&&canDock()&&preference('bubbleDock')&&!state.collapsed)applyDock(true,{persist:false});   // 宽回来：按偏好复入位
    if(!$('#materialsPanel')?.hidden)avoidMaterials(true,false);
  });
  $('#dockBtn')?.addEventListener("click",()=>applyDock(!dockedBubble()));
/* 长条顶边拖调高度（::after 命中区在长条内部顶端）：ns-resize，写入 --dock-h 并联动正文垫底 */
  {
    let sizing=false,startY=0,startH=0;
    bubble.addEventListener("pointerdown",e=>{
      if(!dockedBubble()||e.target.closest("button,textarea,a"))return;
      const rect=bubble.getBoundingClientRect();
      if(e.clientY>rect.top+9)return;   // 只在内部顶端 9px 带内启动
      sizing=true;startY=e.clientY;startH=rect.height;
      bubble.setPointerCapture(e.pointerId);e.preventDefault();
    });
    bubble.addEventListener("pointermove",e=>{
      if(!sizing)return;
      const h=Math.round(Math.max(180,Math.min(startH+(startY-e.clientY),Math.min(440,innerHeight-140))));
      document.documentElement.style.setProperty('--dock-h',h+'px');
      relayoutPaper();
    });
    const stop=()=>{if(!sizing)return;sizing=false;relayoutPaper();};
    bubble.addEventListener("pointerup",stop);
    bubble.addEventListener("pointercancel",stop);
  }

  /* ---------- 长条左右边缘拖宽：与左右 dock / 悬浮手柄同语，宽度自由可调 ----------
     写入根级 --dock-w（CSS width: min(var(--dock-w,980px), 100vw-32px) 消费），
     增刊让位规则自动兼容；脱离长条时清除。上下限：≥420 可读，≤视口-32。 */
  {
    const edgeL=document.createElement('div');edgeL.className='dock-edge edge-l';
    const edgeR=document.createElement('div');edgeR.className='dock-edge edge-r';
    edgeL.setAttribute('role','separator');edgeL.setAttribute('aria-label',t('拖拽调整长条宽度'));
    edgeR.setAttribute('role','separator');edgeR.setAttribute('aria-label',t('拖拽调整长条宽度'));
    bubble.append(edgeL,edgeR);
    let sizing=false,side=0,startX=0,startW=0;
    const begin=e=>{
      if(!dockedBubble())return;
      if(!e.target.classList || !e.target.classList.contains('dock-edge'))return;
      side=e.target===edgeL?-1:1;
      sizing=true;startX=e.clientX;startW=bubble.getBoundingClientRect().width;
      bubble.setPointerCapture(e.pointerId);e.preventDefault();
    };
    bubble.addEventListener("pointerdown",begin);
    bubble.addEventListener("pointermove",e=>{
      if(!sizing)return;
      const maxW=innerWidth-32;
      const w=Math.round(Math.max(420,Math.min(startW + side*(e.clientX-startX),maxW)));
      document.documentElement.style.setProperty('--dock-w',w+'px');
      relayoutPaper();
    });
    const stopEdge=()=>{if(!sizing)return;sizing=false;relayoutPaper();};
    bubble.addEventListener("pointerup",stopEdge);
    bubble.addEventListener("pointercancel",stopEdge);
  }
  /* 跨标签页同步：只响应明确的 bubbleDock 键变更（初始加载 announce keys=null 由
     boot 的 restoreDockIfNeeded 负责恢复，不在这里抢先入位——否则会早于 placeBubbleDefault
     加类，随后内联几何叠在长条类上，出现「类在几何不在」的中间态） */
  window.addEventListener('alongside:preferences',e=>{
    if(!e.detail?.keys||!e.detail.keys.includes('bubbleDock'))return;
    const want=!!preference('bubbleDock');
    if(want!==dockedBubble()){if(want&&canDock())applyDock(true,{persist:false});else if(!want)applyDock(false,{persist:false});}
  });
}

export { fitPlaceholderHeight, loadBubblePos, placeBubbleDefault, toggleBubble };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get handle(){ return handle; },
  applyDock, dockedBubble,
});
