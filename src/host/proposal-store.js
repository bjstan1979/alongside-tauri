import {apiFetch,bridgeToken} from './bridge.js';
import {state} from './state.js';
import {currentPageTitle, noteToMarkdown, workspaceDocument, workspaceHTML} from './workspace.js';

// Durable proposals are canonical; browser envelopes are only recovery caches.
const pending = new Map();
let owner=null;
export function proposalOwner(){
  const token=bridgeToken();
  if(owner!==token){pending.clear();owner=token;}
  return owner;
}
export function assertProposalOwner(token){
  if(proposalOwner()!==token)throw new Error('登录身份已变化，请重新打开笔记。');
}
export function proposalIdentity(){ return {note_uid:state.noteUid,page_id:state.pageId}; }
export function proposalIsCurrent(p){ return p?.note_uid===state.noteUid && p?.page_id===state.pageId; }
export function captureProposalDraft(){
  return JSON.parse(JSON.stringify({title:currentPageTitle(),content_md:noteToMarkdown(),content_html:workspaceHTML(),content_json:workspaceDocument()}));
}
export function pageSnapshot(note){
  return {title:note.title,content_md:note.content_md,content_html:note.content_html??null,content_json:note.content_json??null};
}
export async function proposalRequest(params, body){
  const res=await apiFetch('/api/note-proposals'+(params?'?'+new URLSearchParams(params):''),body?{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  }:{});
  const data=await res.json();
  if(!res.ok)throw new Error(data.error||'提案保存失败：HTTP '+res.status);
  return data;
}
export async function fetchOfficialPage(identity){
  const res=await apiFetch('/api/notes/get',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(identity)});
  const data=await res.json();
  if(!res.ok||!data.note)throw new Error(data.error||'无法读取笔记正式版本');
  return data.note;
}
export function rememberProposal(p){
  proposalOwner();
  let pages=pending.get(p.note_uid);if(!pages)pending.set(p.note_uid,pages=new Map());
  pages.set(p.page_id,p);
}
export function forgetProposal(p){ proposalOwner();pending.get(p.note_uid)?.delete(p.page_id); }
export function pendingProposalPages(noteUid=state.noteUid){ proposalOwner();return [...(pending.get(noteUid)?.keys()||[])]; }
export async function fetchNoteProposals(noteUid=state.noteUid){
  const token=proposalOwner();
  const {proposals}=await proposalRequest({note_uid:noteUid});
  assertProposalOwner(token);
  if(!Array.isArray(proposals))throw new Error('提案响应格式错误');
  pending.set(noteUid,new Map(proposals.map(p=>[p.page_id,p])));
  return proposals;
}
export function persistProposal(p,draft,metadata=p.metadata){
  // Serialize writes for each facade. Failed CAS does not erase the visible draft.
  const token=proposalOwner();
  const run=async()=>{
    assertProposalOwner(token);
    const {proposal,version}=await proposalRequest(null,{action:'stage',note_uid:p.note_uid,page_id:p.page_id,
      ...(p.proposal_id?{proposal_id:p.proposal_id,expected_proposal_version:p.proposal_version}:{}),
      base:p.base,draft,metadata});
    assertProposalOwner(token);
    Object.assign(p,proposal);rememberProposal(p);
    if(proposalIsCurrent(p)&&version!=null)state.noteVersion=version;
    document.dispatchEvent(new Event('alongside:proposals'));
    return p;
  };
  const next=(p.saveChain||Promise.resolve()).then(run,run);
  p.saveChain=next.catch(()=>{});
  return next;
}
