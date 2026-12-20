// BlockNote renders the entire input through a DOM serializer. Cache short runs
// of prose, but never split a list, nested group or other context-sensitive run.
const caches = new WeakMap();
function boundary(b){
  if(b.type !== 'paragraph' || b.children?.length || !b.content?.length) return false;
  return b.content.every(c => c.type === 'text') &&
    /^\S/.test(b.content[0].text) && /\S$/.test(b.content.at(-1).text);
}

export function exportProse(editor, blocks, kind, render){
  if(blocks.length < 32) return render(blocks);
  let cache = caches.get(editor);
  if(!cache){
    cache = {html:new WeakMap(), md:new WeakMap()};
    caches.set(editor, cache);
  }
  const parts = [];
  let start = 0;
  for(let i = 16; ; i++){
    const end = Math.min(i, blocks.length);
    if(end < blocks.length && (!boundary(blocks[end-1]) || !boundary(blocks[end]))) continue;
    const group = blocks.slice(start, end);
    const key = group[0], previous = cache[kind].get(key);
    // Compare content too. A stable first block does not imply a stable group.
    const signature = JSON.stringify(group);
    if(previous?.signature === signature) parts.push(previous.output);
    else {
      const output = render(group);
      cache[kind].set(key, {signature, output});
      parts.push(output);
    }
    if(end === blocks.length) break;
    start = end;
    i += 15;
  }
  return parts.join(kind === 'html' ? '' : '\n\n');
}
