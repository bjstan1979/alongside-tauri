import {getView} from './editor-adapter.js';
import {state} from './state.js';

// One local writing place per note. Never persist excerpts or copy draft text
// into the chat. A position is relative to the inline node, not the whole page.
const storageKey = () => 'alongside.writing-place.v1.' + state.noteUid;
function fingerprint(node){
  const text = node.textBetween(0,node.content.size,'\n','\uFFFC');
  let hash = 0;
  for(let i=0;i<text.length;i++) hash = (Math.imul(hash,31) + text.charCodeAt(i)) | 0;
  return [node.type.name,node.content.size,hash].join('/');
}

export function writingPlace(){
  try{
    const p = JSON.parse(localStorage.getItem(storageKey()));
    if(state.noteUid && typeof p?.id==='string' && typeof p.page==='string' &&
       Number.isSafeInteger(p.offset) && p.offset>=0 && Number.isFinite(p.time)) return p;
  }catch{}
  return null;
}

export function rememberWritingPlace(){
  const view = getView();
  if(!state.noteUid || !view?.hasFocus() || state.switchingWorkspace || state.turningPage ||
    state.restoringRevision || state.generating || state.toolExecuting || state.systemReplacing) return;
  const head = view.state.selection.$head;
  if(!head?.parent.isTextblock || head.depth<2) return;
  const parent = head.node(-1);
  if(parent.type.name!=='blockContainer' || !parent.attrs.id) return;
  const point = {page:state.pageId,id:parent.attrs.id,offset:head.parentOffset,
    signature:fingerprint(head.parent),time:Date.now()};
  try { localStorage.setItem(storageKey(),JSON.stringify(point)); } catch {}
}

export function resolveWritingPlace(point){
  if(point.page!==state.pageId) return null;
  const view = getView();
  let result = null;
  view?.state.doc.descendants((node,pos)=>{
    if(result) return false;
    if(node.type.name!=='blockContainer' || node.attrs.id!==point.id) return;
    const inline = node.firstChild;
    if(!inline?.isTextblock) return false;
    const exact = point.signature===fingerprint(inline) && point.offset<=inline.content.size;
    const offset = exact ? point.offset : 0;
    const preview = inline.textBetween(Math.max(0,offset-48),Math.min(inline.content.size,offset+64),' ',' ');
    result = {exact,preview,pos:pos+2+offset};
    return false;
  });
  return result;
}

export function focusWritingPlace(point){
  const target = resolveWritingPlace(point);
  if(!target) return false;
  const view = getView();
  const selection = view.state.selection.constructor.near(view.state.doc.resolve(target.pos));
  view.dispatch(view.state.tr.setSelection(selection).setMeta('addToHistory',false).scrollIntoView());
  view.focus();
  return true;
}

export function clearWritingPlace(point){
  try{ if(writingPlace()?.time===point.time) localStorage.removeItem(storageKey()); }catch{}
}
