// One depth-first index for the agent snapshot, edit checks and editor operations.
export function indexBlocks(doc){
  const index = new Map();
  function visit(siblings, parent = null){
    siblings.forEach((block, position) => {
      if(index.has(block.id)) throw new Error("块 ID 重复，无法安全定位");
      const entry = { block, position, siblings, parent, root: parent?.root || block };
      index.set(block.id, entry);
      if(block.children?.length) visit(block.children, entry);
    });
  }
  visit(doc);
  return index;
}

export function siblingRange(first, last){
  if(!last || first.siblings !== last.siblings) throw new Error("区间两端必须是同一父块下的同级块");
  if(last.position < first.position) throw new Error("replace_range 终点在起点之前");
  return first.siblings.slice(first.position, last.position + 1);
}

// Compare the entire structure (including marks, props and children), once per
// batch, so multiple operations on one block see their own previous changes.
export function verifyBlockVersions(snapshot, doc, ops){
  const live = indexBlocks(doc);
  const conflict = id => { throw new Error("块版本冲突（" + id + "），请重新 read_workspace 核对后再编辑"); };
  const check = id => {
    const before = snapshot.index.get(id), now = live.get(id);
    if(!before && !now) return; // retain editor's bad-ID diagnostics
    if(!before || !now || !snapshot.visible.has(id) ||
       JSON.stringify(before.block) !== JSON.stringify(now.block)) conflict(id);
    for(let a = before.parent, b = now.parent; a || b; a = a.parent, b = b.parent){
      if(!a || !b || a.block.id !== b.block.id) conflict(id);
    }
  };
  for(const op of ops){
    if(op.op === "replace_all"){
      if(snapshot.next != null) throw new Error("正文尚未读完，请按 next 继续 read_workspace 后再重写全文");
      if(JSON.stringify(snapshot.doc) !== JSON.stringify(doc)) conflict("全文");
      continue;
    }
    if(!op.target_id) continue;
    check(op.target_id);
    if(snapshot.next != null && ["replace","delete","replace_range","move_before","move_after"].includes(op.op)){
      const last = snapshot.index.get(op.op === "replace_range" ? op.end_id : op.target_id);
      let tail = last?.block;
      while(tail?.children?.length) tail = tail.children.at(-1);
      if(tail && !snapshot.visible.has(tail.id)) throw new Error("目标子树尚未读完，请按 next 继续 read_workspace");
    }
    if(op.op === "move_before" || op.op === "move_after") check(op.destination_id);
    if(op.op === "replace_range" && op.end_id){
      check(op.end_id);
      const range = index => siblingRange(index.get(op.target_id), index.get(op.end_id));
      if(live.has(op.target_id) && live.has(op.end_id) &&
         JSON.stringify(range(snapshot.index)) !== JSON.stringify(range(live))) conflict("替换区间");
    }
  }
}
