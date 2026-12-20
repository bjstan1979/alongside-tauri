// Offsets are JS string indices. Never separate the halves of a surrogate pair.
export function sliceEnd(text, start, budget){
  let end = Math.min(text.length, start + budget);
  if(end === text.length) return end;
  const line = start + text.slice(start,end).lastIndexOf('\n');
  if(line > start + budget * 0.7) return line + 1;
  if(/[\uD800-\uDBFF]/.test(text[end-1])) end--;
  return end;
}

// A block spanning chunks becomes editable only when its final fragment is read.
// Sequential continuation ensures an unseen gap cannot be marked as covered.
export function workspaceChunks(records){
  const chunks = [];
  let chunk;
  function begin(){
    chunk = {text:'', ids:[]};
    chunks.push(chunk);
  }
  begin();
  for(const {id, tag, md} of records){
    let start = 0;
    do {
      const end = sliceEnd(md,start,22000);
      const part = start || end < md.length ? ' offset="'+start+'"' : '';
      const text = tag + part + ']\n' + md.slice(start,end) + '\n[/block]';
      if(chunk.text && chunk.text.length + text.length + 2 > 24000) begin();
      chunk.text += (chunk.text ? '\n\n' : '') + text;
      if(end === md.length) chunk.ids.push(id);
      start = end;
    } while(start < md.length);
  }
  return chunks;
}

// One ordered, read-only book snapshot. No saving, opening pages or changing
// the user's selection. Page IDs and offsets stay outside untrusted prose.
export function reviewSlice(documents, offset){
  let base = 0, budget = 20000;
  const sections = [];
  for(const page of documents){
    const text = page.content_md || '';
    const start = Math.max(0, offset - base);
    base += text.length;
    if(start >= text.length || budget < 2 || sections.length >= 32) continue;
    const end = sliceEnd(text,start,budget);
    sections.push({page_id:page.page_id, position:page.position, title:page.title,
      start, end, text:text.slice(start,end), source:page.source || 'saved'});
    budget -= end - start;
    if(end < text.length) budget = 0;
  }
  const until = offset + sections.reduce((n,s)=>n+s.text.length,0);
  return {sections, offset, total:base, next:until < base ? until : null};
}
