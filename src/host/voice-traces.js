// A trace describes a textual event, never authorship or a style preference.
import { compareParagraph, paragraphText } from './paragraph-history.js';

function sentences(text){
  return text.split(/(?<=[。！？!?\n])|(?<=\.)\s+/u).map(s=>s.trim())
    .filter(s=>s.length<=120 && (s.match(/[\p{L}\p{N}]/gu)||[]).length>=6);
}

function event(a,b,c,actor){
  if(!a || !b || !c || a===b || b===c)return null;
  const first=sentences(a),middle=new Set(sentences(b));
  const visible=sentences(c);
  const back=visible.find(s=>first.includes(s) && !middle.has(s));
  if(back)return {kind:actor==='agent'?'afterAI':'back',quote:back};
  if(actor!=='user')return null;
  const held=visible.find(s=>first.includes(s) && middle.has(s));
  return held?{kind:'held',quote:held}:null;
}

// Use bounded excerpts to shortlist. Confirm both edits from full snapshots,
// including continuity and the live editor, before showing anything.
export async function findVoiceTrace(rows,{uid,pageId,live,detail,current}){
  const later=new Map(),pairs=[];
  for(const row of rows || []){
    if(row.note_uid!==uid || (row.page_id||'page-1')!==pageId)continue;
    if(!['agent','user'].includes(row.origin) || row.restored_from || row.source_message_id || !row.blocks_json)break;
    let changes;
    try{changes=JSON.parse(row.blocks_json);}catch{break;}
    for(const entry of [...(changes?.增||[]),...(changes?.删||[])])later.delete(entry.id);
    for(const change of changes?.改||[]){
      const {id,type,before,after}=change;
      const next=later.get(id);
      later.delete(id);
      if(type!=='paragraph' || !id || typeof before!=='string'||typeof after!=='string')continue;
      if(next && next.change.before===after && next.row.seq>row.seq){
        const hint=event(before,after,next.change.after,row.origin);
        if(hint)pairs.push({hint,id,row,next:next.row});
      }
      if(row.origin==='user')later.set(id,{row,change});
    }
  }
  pairs.sort((a,b)=>Number(a.hint.kind==='held')-Number(b.hint.kind==='held') || b.next.seq-a.next.seq);
  for(const {id,row,next} of pairs.slice(0,3)){
    if(!current())return null;
    const block=live(id);
    if(block?.type!=='paragraph'|| !paragraphText(block)?.trim())continue;
    const refs=[row,next].map(r=>({uid,pageId,blockId:id,id:r.id,seq:r.seq}));
    const snapshots=await Promise.all(refs.map(detail));
    if(!current())return null;
    const [early,late]=snapshots.map((d,i)=>compareParagraph(d,refs[i],live(id)));
    if(!early || !late ||
      early.before.status!=='present' || early.selected.status!=='present' ||
      late.before.status!=='present' || late.selected.status!=='present' || late.now.status!=='present' ||
      early.selected.text!==late.before.text || late.selected.text!==late.now.text)continue;
    const hit=event(early.before.text,early.selected.text,late.selected.text,row.origin);
    if(hit)return {...hit,refs,initial:early.before.seq,liveText:late.now.text};
  }
  return null;
}
