// Pure milestone classification and non-recompressed discussion evolution helpers for「来路」.
import { apiFetch } from './bridge.js';
import { el, firstChars, showToast } from './dom.js';
import { t } from './i18n.js';

export function classifyRevisionMilestone(r){
  let added=0, modified=0, deleted=0, hasHeading=false;
  if(r && r.blocks_json){
    try{
      const b=typeof r.blocks_json==='string'?JSON.parse(r.blocks_json):r.blocks_json;
      const a=Array.isArray(b?.['增'])?b['增']:[];
      const m=Array.isArray(b?.['改'])?b['改']:[];
      const d=Array.isArray(b?.['删'])?b['删']:[];
      added=a.length; modified=m.length; deleted=d.length;
      hasHeading=[...a,...m,...d].some(x=>x&&x.type==='heading');
    }catch{ /* ignore malformed legacy blocks_json */ }
  }
  const total=added+modified+deleted;
  const isDialogue=Boolean(r?.origin==='agent'||r?.turn_id||r?.source_message_id);
  const isRestore=Boolean(r?.restored_from);
  let isMilestone=false, tag='', kind='minor';
  if(isRestore){ isMilestone=true; tag=t('版本回退'); kind='restore'; }
  else if(isDialogue && (total>=2 || hasHeading || r?.source_message_id)){ isMilestone=true; tag=t('对话重构'); kind='dialogue'; }
  else if(hasHeading || (added>=1 && deleted>=1) || added+deleted>=2){ isMilestone=true; tag=t('结构调整'); kind='structure'; }
  else if(total>=3 || r?.origin==='agent'){ isMilestone=true; tag=t('大幅修改'); kind='major'; }
  const parts=[];
  if(added) parts.push('+'+added);
  if(modified) parts.push('~'+modified);
  if(deleted) parts.push('-'+deleted);
  return {isMilestone, tag, kind, added, modified, deleted, total, isDialogue, countsText:parts.join(' ')};
}

export function buildRevisionScrubber({chrono, currentRev, onJump, current}){
  const curIdx=chrono.findIndex(x=>x.id===currentRev.id);
  if(curIdx<0 || chrono.length<2) return null;
  let scrubTimer=null;
  const scrubber=el('div','revision-scrubber');
  const jumpTo=idx=>{
    const nextRev=chrono[idx];
    if(!nextRev || nextRev.id===currentRev.id) return;
    onJump(nextRev);
  };
  const prevBtn=el('button','revision-scrubber-step','◀');
  prevBtn.type='button'; prevBtn.title=t('上一版'); prevBtn.disabled=curIdx<=0;
  prevBtn.addEventListener('click',()=>jumpTo(curIdx-1));
  const range=el('input','revision-scrubber-range');
  range.type='range'; range.min='0'; range.max=String(chrono.length-1); range.value=String(curIdx);
  range.setAttribute('aria-label',t('正文演变滑块'));
  const readout=el('span','revision-scrubber-label',t('演变 ')+(curIdx+1)+'/'+chrono.length+' · #'+currentRev.seq);
  range.addEventListener('input',()=>{
    const v=Number(range.value);
    const previewRev=chrono[v];
    if(previewRev) readout.textContent=t('演变 ')+(v+1)+'/'+chrono.length+' · #'+previewRev.seq;
    clearTimeout(scrubTimer);
    scrubTimer=setTimeout(()=>{ if(current()) jumpTo(v); },140);
  });
  range.addEventListener('change',()=>{
    clearTimeout(scrubTimer);
    jumpTo(Number(range.value));
  });
  const nextBtn=el('button','revision-scrubber-step','▶');
  nextBtn.type='button'; nextBtn.title=t('下一版'); nextBtn.disabled=curIdx>=chrono.length-1;
  nextBtn.addEventListener('click',()=>jumpTo(curIdx+1));
  scrubber.append(prevBtn,range,nextBtn,readout);
  return scrubber;
}

// Windows can split a single serialized message. Decode it once its closing
// boundary arrives, keeping only the unfinished part between requests.
function archiveReader(uid,session,id){
  let offset=0, pending='';
  return async ()=>{
    const q=new URLSearchParams({note_uid:uid,session:session||'default',id,offset:String(offset)});
    const r=await apiFetch('/api/context/read?'+q);
    if(!r.ok) throw new Error('HTTP '+r.status);
    const d=await r.json();
    const base=offset-pending.length, raw=pending+d.text;
    const rows=[];
    let rest='';
    for(const span of d.source_spans){
      const start=span.start-base, end=span.end-base;
      if(end>raw.length) rest=raw.slice(start);
      else rows.push(JSON.parse(raw.slice(start,end)));
    }
    pending=rest;
    offset=d.next;
    return {rows,more:offset!=null};
  };
}

export function renderEvolutionSegmentDetail({seg, idx, total, uid, session, detail, revisionDialog, chosen, revisionButton}){
  revisionDialog.dataset.selected='true';
  detail.classList.remove('has-conversation');
  detail.dataset.view='version';
  const choose=revisionButton(t('← 选择其他记录'),()=>{ delete revisionDialog.dataset.selected; },'revision-choose');
  const toolbar=el('div','revision-toolbar');
  const heading=el('div','revision-record-heading');
  heading.append(
    el('h3','',t('讨论脉络 · 第 ')+(idx+1)+t(' 段记忆')),
    el('p','revision-meta',t('共 ')+total+t(' 段 · 原始摘要未二次压缩，按需反喂给并肩 AI'))
  );
  toolbar.append(choose,heading);
  const body=el('div','revision-body');
  const card=el('article','revision-preview evolution-detail');
  const raw=String(seg.content||'').replace(/^\[[^\]]*\]\s*/,'').trim();
  for(const chunk of raw.split(/\n{2,}/).filter(Boolean)){
    const isPivot=/想法变迁|正文转向/.test(chunk);
    card.append(el('p',isPivot?'evolution-pivot-block':'',chunk));
  }
  if(seg._context){
    const origWrap=el('div','evolution-raw-wrap');
    const readPage=archiveReader(uid,session,seg._context);
    const readBtn=revisionButton(t('回查压缩前原话'),async()=>{
      readBtn.disabled=true;
      try{
        const {rows,more}=await readPage();
        if(!chosen()) return;
        let pre=origWrap.querySelector('pre');
        if(!pre){ pre=el('pre','evolution-raw-text',''); origWrap.append(pre); }
        for(const m of rows){
          const text=typeof m.content==='string'?m.content:JSON.stringify(m.content??m.tool_calls??'');
          pre.textContent+=(pre.textContent?'\n\n':'')+(m.role||'')+' · '+text;
        }
        if(more){ readBtn.textContent=t('继续读取原话'); readBtn.disabled=false; }
        else readBtn.remove();
      }catch(e){
        if(chosen()){ readBtn.disabled=false; showToast(e.message||t('读取原话失败')); }
      }
    });
    origWrap.append(readBtn);
    card.append(origWrap);
  }
  body.append(card);
  detail.replaceChildren(toolbar,body);
}

export async function loadEvolutionList({uid, session, list, detail, revisionDialog, current, nextSelection, revisionButton, revisionState, onBackMilestones}){
  revisionState(detail,t('正在读取讨论脉络…'));
  try{
    const q=new URLSearchParams({note_uid:uid,session:session||'default'});
    const res=await apiFetch('/api/context?'+q);
    if(!res.ok) throw new Error('HTTP '+res.status);
    const data=await res.json();
    if(!current()) return;
    const hist=Array.isArray(data.history)?data.history:[];
    const segs=hist.filter(m=>m&&m._context&&!m._contextPaged);
    const paged=hist.find(m=>m&&m._contextPaged);
    if(!segs.length && !paged){
      list.append(el('p','revision-state',t('当前讨论尚未触发长对话记忆归档。')));
      list.append(revisionButton(t('查看关键转折'),onBackMilestones,'revision-cursor'));
      const emptyBox=el('div','revision-body');
      const art=el('article','revision-preview evolution-empty');
      art.append(
        el('h3','',t('讨论脉络与想法变迁')),
        el('p','',t('当你和并肩持续深入讨论、对话达到整理阈值时，系统会自动把早期讨论按时间段整理为「想法变迁与正文转向」记忆，且永不对已有摘要做二次压缩。')),
        el('p','',t('这些客观轨迹会沉淀在这里，并按需反喂给 AI，帮助你和并肩始终记得为什么这样改。目前你可以先在「关键转折」或「全部修订」里拖动演变滑块，配合关联对话回看每一步。'))
      );
      emptyBox.append(art);
      detail.replaceChildren(emptyBox);
      return;
    }
    const archived=[];
    const archiveList=el('div','evolution-archive');
    function appendSegment(seg,idx,group,target,select){
      const clean=String(seg.content||'').replace(/^\[[^\]]*\]\s*/,'').trim();
      const row=el('button','revision-row is-evolution-seg');
      row.type='button';
      row.append(
        el('strong','',t('第 ')+(idx+1)+t(' 段讨论记忆')),
        el('span','',firstChars(clean,54)),
        el('small','',t('未再压缩 · 可回查原话'))
      );
      const openSeg=()=>{
        list.querySelectorAll('[aria-current]').forEach(x=>x.removeAttribute('aria-current'));
        row.setAttribute('aria-current','true');
        const chosen=nextSelection();
        renderEvolutionSegmentDetail({seg,idx,total:group.length,uid,session,detail,revisionDialog,chosen,revisionButton});
      };
      row.addEventListener('click',openSeg);
      target.append(row);
      if(select) openSeg();
    }
    if(paged){
      const readPage=archiveReader(uid,session,paged._context);
      const moreBtn=revisionButton(t('读取早期讨论'),async()=>{
        moreBtn.disabled=true;
        try{
          const {rows,more}=await readPage();
          if(!current() || !archiveList.isConnected) return;
          const first=archived.length;
          archived.push(...rows);
          rows.forEach((seg,i)=>appendSegment(seg,first+i,archived,archiveList,!segs.length && !first && !i));
          if(more){
            moreBtn.disabled=false;
            moreBtn.textContent=t('继续读取早期讨论');
          }else moreBtn.remove();
        }catch(e){
          if(current()){ moreBtn.disabled=false; showToast(e.message); }
        }
      },'evolution-more');
      list.append(el('p','revision-day',t('更早的讨论记忆已分页归档（未再压缩）')),archiveList,moreBtn);
      if(!segs.length) revisionState(detail,t('读取早期讨论'));
      else list.append(el('p','revision-day',t('最近的讨论')));
    }
    segs.forEach((seg,idx)=>appendSegment(seg,idx,segs,list,idx===segs.length-1));
  }catch(e){
    if(!current()) return;
    revisionState(detail,t('暂时无法读取讨论脉络（')+(e.message||'')+t('）。'));
  }
}
