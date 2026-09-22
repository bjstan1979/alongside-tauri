/* Shared persistence contract. No editor/DOM dependency: bridge and browser agree. */
(function(root, factory){
  const api = factory();
  if(typeof module === 'object' && module.exports) module.exports = api;
  else root.AlongsideCore = api;
})(globalThis, function(){
  'use strict';
  const types = new Set(['paragraph','heading','bulletListItem','numberedListItem','checkListItem','toggleListItem','quote','codeBlock','table','image','video','audio','file','divider','diagram','mindmap']);
  const plain = x => x && typeof x === 'object' && !Array.isArray(x);
  function document(value){
    if(value == null) return null; // Only absent JSON permits legacy Markdown import.
    const d = typeof value === 'string' ? JSON.parse(value) : value;
    const fail = () => { throw new Error('Invalid or unsupported Alongside document'); };
    if(!plain(d) || d.schema !== 1 || d.format !== 'alongside-blocknote' || !Array.isArray(d.blocks) || !d.blocks.length) fail();
    let count = 0;
    const ids = new Set();
    function inline(items, depth = 0){
      if(!Array.isArray(items) || depth > 4) fail();
      for(const c of items){
        if(++count > 100000 || !plain(c)) fail();
        if(c.type === 'text'){
          if(typeof c.text !== 'string' || !plain(c.styles)) fail();
          for(const [k,v] of Object.entries(c.styles)){
            if(['bold','italic','underline','strike','code'].includes(k)){ if(typeof v !== 'boolean') fail(); }
            else if(['textColor','backgroundColor'].includes(k)){ if(typeof v !== 'string') fail(); }
            else fail();
          }
        }else if(c.type === 'link' && typeof c.href === 'string') inline(c.content, depth + 1);
        else fail();
      }
    }
    function blocks(items, depth){
      if(!Array.isArray(items) || depth > 64) fail();
      for(const b of items){
        if(++count > 100000 || !plain(b) || !types.has(b.type) || typeof b.id !== 'string' || !b.id || ids.has(b.id)) fail();
        ids.add(b.id);
        if(!plain(b.props) || Object.values(b.props).some(v => v !== null && !['string','number','boolean'].includes(typeof v))) fail();
        if(b.type === 'table'){
          if(b.content?.type !== 'tableContent' || !Array.isArray(b.content.rows) || !b.content.rows.length) fail();
          for(const row of b.content.rows){
            if(!Array.isArray(row.cells) || !row.cells.length) fail();
            for(const cell of row.cells) inline(Array.isArray(cell) ? cell : cell?.content);
          }
        }else if(['image','video','audio','file','divider'].includes(b.type)){
          if(b.content != null) fail();
        }else inline(b.content);
        blocks(b.children, depth + 1);
      }
    }
    blocks(d.blocks, 0);
    return JSON.parse(JSON.stringify(d)); // snapshot; never retain mutable editor objects
  }
  function encode(value){ const d = document(value); return d == null ? null : JSON.stringify(d); }
  function equal(a, b){
    const sorted = x => Array.isArray(x) ? x.map(sorted) : plain(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, sorted(x[k])])) : x;
    return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  }
  /* Captured identity + optional revision and latest-request lane. An A→B→A
     trip is stale even when the UID matches, because docEpoch has advanced. */
  function createWorkspaceScope(read){
    const lanes = new Map();
    function invalidate(lane){ lanes.set(lane, (lanes.get(lane) || 0) + 1); }
    function capture({lane, revision = false, document = true} = {}){
      if(lane) invalidate(lane);
      const s = read(), token = lane ? lanes.get(lane) : null;
      const identity = {noteUid:s.noteUid, session:s.session, docEpoch:s.docEpoch, workspaceGeneration:s.workspaceGeneration, workspaceRevision:s.workspaceRevision};
      return Object.freeze({...identity, current(){
        const now = read();
        return now.noteUid === identity.noteUid && now.session === identity.session && now.workspaceGeneration === identity.workspaceGeneration
          && (!document || now.docEpoch === identity.docEpoch)
          && (!revision || now.workspaceRevision === identity.workspaceRevision) && (!lane || lanes.get(lane) === token);
      }});
    }
    return {capture, invalidate};
  }
  return {document, encode, equal, createWorkspaceScope};
});
