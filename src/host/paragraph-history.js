// The ledger's blocks_json is a bounded index, never the text to compare.
// Read the two snapshots by exact identity. Same-looking sentences can be
// in different paragraphs or on different pages.
import core from '../../alongside-core.js';

const textTypes=new Set(['paragraph','heading','quote','bulletListItem','numberedListItem','checkListItem','toggleListItem']);

export function paragraphChange(row, {uid,pageId,blockId}){
  if(!blockId || row.note_uid!==uid || (row.page_id||'page-1')!==pageId)return null;
  try{
    const changes=JSON.parse(row.blocks_json);
    for(const action of ['改','增','删']){
      const item=changes?.[action]?.find(item=>item?.id===blockId);
      if(item){
        const excerpt=action==='删'?item.before:item.after;
        return {action,excerpt:typeof excerpt==='string'?excerpt:''};
      }
    }
  }catch{ /* Legacy entries can be missing a block index. */ }
  return null;
}

function findBlock(blocks,id){
  for(const block of blocks){
    if(block.id===id)return block;
    const child=findBlock(block.children,id);
    if(child)return child;
  }
}

function inlineText(content){
  return content.map(c=>c.type==='link'?inlineText(c.content):c.text).join('');
}

export function paragraphText(block){
  if(!block || !textTypes.has(block.type) || !Array.isArray(block.content))return null;
  return inlineText(block.content);
}

function savedParagraph(row,blockId){
  try{
    const doc=core.document(row.content_json);
    if(doc){
      const block=findBlock(doc.blocks,blockId);
      if(!block)return {seq:row.seq,status:'absent'};
      const text=paragraphText(block);
      if(text!==null)return {seq:row.seq,status:'present',text};
    }
  }catch{ /* Do not guess by matching old Markdown or a 400-character excerpt. */ }
  return {seq:row.seq,status:'unknown'};
}

export function compareParagraph(data,source,live){
  const {revision:row,prev_revision:prev}=data;
  if(!row || row.id!==source.id || row.seq!==source.seq || !paragraphChange(row,source))return null;
  const validPrevious=prev && prev.note_uid===source.uid && (prev.page_id||'page-1')===source.pageId &&
    Number.isSafeInteger(prev.seq) && prev.seq<row.seq;
  const text=live?.id===source.blockId?paragraphText(live):null;
  return {
    before: validPrevious?savedParagraph(prev,source.blockId):{status:prev===null?'first':'unknown'},
    selected: savedParagraph(row,source.blockId),
    now: text===null?{status:'unknown'}:{status:'present',text}
  };
}

export function canDiscussParagraph(comparison){
  return comparison?.now?.status==='present' && comparison.selected?.status==='present' && !!(comparison.selected.text || comparison.now.text);
}
