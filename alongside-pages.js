'use strict';
// Page one remains in notes for lossless legacy compatibility. Additional pages
// are independent documents; note version is the CAS boundary for the whole book.
function createPages(db){
  for(const [table,column,definition] of [['notes','current_page_id',"TEXT NOT NULL DEFAULT 'page-1'"],['notes','wake_page_id','TEXT'],['notes','wake_base_version','INTEGER NOT NULL DEFAULT 0'],['notes','wake_version','INTEGER NOT NULL DEFAULT 0'],['note_revisions','page_id',"TEXT NOT NULL DEFAULT 'page-1'"]]){
    if(!db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name===column))db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+definition);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS note_pages(user TEXT NOT NULL,note_uid TEXT NOT NULL,page_id TEXT NOT NULL,position INTEGER NOT NULL,title TEXT NOT NULL,content_md TEXT NOT NULL,content_html TEXT,content_json TEXT,words INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid,page_id),UNIQUE(user,note_uid,position));`);
  const extra=n=>db.prepare('SELECT * FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid);
  const all=n=>[{page_id:'page-1',position:1,title:n.title,content_md:n.content_md,content_html:n.content_html,content_json:n.content_json,words:n.words},...extra(n)];
  const list=n=>[{page_id:'page-1',position:1,title:n.title,words:n.words},...db.prepare('SELECT page_id,position,title,words FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid)];
  const page=(n,id='page-1')=>id==='page-1'?{page_id:'page-1',position:1,title:n.title,content_md:n.content_md,content_html:n.content_html,content_json:n.content_json,words:n.words}:db.prepare('SELECT * FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get(n.user,n.note_uid,id);
  const view=(n,id=n.current_page_id||'page-1')=>{const p=page(n,id);if(!p)throw Object.assign(new Error('笔记页不存在'),{status:404});const index=list(n);return {...n,...p,id:n.id,note_title:n.title,page_count:index.length,pages:index};};
  const markdown=n=>{
    const size=db.prepare('SELECT coalesce(sum(length(CAST(content_md AS BLOB))),0) bytes FROM note_pages WHERE user=? AND note_uid=?').get(n.user,n.note_uid).bytes+Buffer.byteLength(n.content_md);
    if(size>64*1024*1024)throw Object.assign(new Error('整本正文超过64MB，请按页读取或导出。'),{status:413});
    return [{page_id:'page-1',position:1,title:n.title,content_md:n.content_md},...db.prepare('SELECT page_id,position,title,content_md FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid)];
  };
  const full=n=>markdown(n).map(p=>p.content_md).join('\n\n---\n\n');
  /* Word 导出用：逐页块结构（content_json 与 content_md 同步落库；旧页可能缺 json，调用方降级） */
  const jsonPages=n=>{
    const size=db.prepare('SELECT coalesce(sum(length(CAST(content_md AS BLOB))),0) bytes FROM note_pages WHERE user=? AND note_uid=?').get(n.user,n.note_uid).bytes+Buffer.byteLength(n.content_md);
    if(size>64*1024*1024)throw Object.assign(new Error('整本正文超过64MB，请按页读取或导出。'),{status:413});
    return [{page_id:'page-1',position:1,title:n.title,content_json:n.content_json},...db.prepare('SELECT page_id,position,title,content_json FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid)];
  };
  const search=(n,q)=>{
    const rows=db.prepare('SELECT page_id,position,title,substr(content_md,max(1,instr(content_md,?)-100),600) snippet FROM note_pages WHERE user=? AND note_uid=? AND instr(content_md,?)>0 ORDER BY position LIMIT 20').all(q,n.user,n.note_uid,q);
    const i=n.content_md.indexOf(q);if(i>=0)rows.unshift({page_id:'page-1',position:1,title:n.title,snippet:n.content_md.slice(Math.max(0,i-100),i+500)});return rows.slice(0,20);
  };
  const write=(n,id,p)=>{
    if(id==='page-1')db.prepare('UPDATE notes SET title=?,content_md=?,content_html=?,content_json=?,words=? WHERE user=? AND note_uid=?').run(p.title,p.content_md,p.content_html,p.content_json,p.words,n.user,n.note_uid);
    else {const r=db.prepare('UPDATE note_pages SET title=?,content_md=?,content_html=?,content_json=?,words=? WHERE user=? AND note_uid=? AND page_id=?').run(p.title,p.content_md,p.content_html,p.content_json,p.words,n.user,n.note_uid,id);if(!r.changes)throw Object.assign(new Error('笔记页不存在'),{status:404});}
  };
  // Only a contiguous suffix of writes to the companion page can be rebased.
  // Any ordinary save, restore or page turn breaks the suffix automatically.
  const canSave=(n,expected,id,session)=>expected===n.version||(
    Number.isInteger(expected)&&expected>=n.wake_base_version&&expected<n.version&&
    n.version===n.wake_version&&id!==n.wake_page_id&&session===n.session);
  /* ---- 结构操作（页序调整/删除页）：由 agent 工具路由在事务内调用，账本记录结构变更 ---- */
  const seqNext=n=>db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(n.user,n.note_uid).seq||0;
  const recordRevision=(n,pageId,e)=>db.prepare("INSERT INTO note_revisions(user,note_uid,seq,origin,actor,turn_id,tool_name,summary,content_md,content_len,session,content_json,page_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(n.user,n.note_uid,e.seq,e.origin,e.actor||'并肩',e.turn_id||null,e.tool_name||null,String(e.summary).slice(0,300),e.content_md,Buffer.byteLength(e.content_md),e.session||n.session,e.content_json??null,pageId);
  const reorder=(n,order)=>{
    const fail=message=>{throw Object.assign(new Error(message),{status:400});};
    if(!Array.isArray(order))fail('order 须为附加页 page_id 的数组');
    const extra=db.prepare('SELECT page_id,title FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid);
    const ids=extra.map(p=>p.page_id);
    if(order.length!==ids.length)fail('order 必须恰好包含全部 '+ids.length+' 个附加页的 page_id（第 1 页恒为首页，不参与排序）');
    if(new Set(order).size!==order.length||!order.every(id=>typeof id==='string'&&ids.includes(id)))fail('order 与现有页不一致：须为现有 page_id 的完整重排，不可重复、遗漏或虚构');
    // Position is UNIQUE: shift everything out of the way before renumbering.
    db.prepare('UPDATE note_pages SET position=position+10000 WHERE user=? AND note_uid=?').run(n.user,n.note_uid);
    const result=order.map((id,i)=>{const row=extra.find(p=>p.page_id===id);db.prepare('UPDATE note_pages SET position=? WHERE user=? AND note_uid=? AND page_id=?').run(i+2,n.user,n.note_uid,id);return {page_id:id,position:i+2,title:row.title};});
    return result;
  };
  const removePage=(n,pageId)=>{
    const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
    if(typeof pageId!=='string'||!pageId||pageId.length>100)fail('无效的页身份');
    if(pageId==='page-1')fail('第 1 页是笔记的首页与本体，不能删除。');
    const p=db.prepare('SELECT * FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get(n.user,n.note_uid,pageId);
    if(!p)fail('笔记页不存在',404);
    if(n.wake_page_id===pageId)fail('该页是后台任务的专属页，任务来路仍指向它，暂不支持删除。');
    const index=list(n);
    if(index.length<=1)fail('笔记至少要保留一页。');
    const position=index.find(x=>x.page_id===pageId).position;
    const codec=require('./alongside-core.js');
    let seq=seqNext(n);
    // The ledger is the only recovery path once the row is gone: always keep a
    // full snapshot of the page unless the latest entry is already identical.
    const last=db.prepare('SELECT content_md,content_json FROM note_revisions WHERE user=? AND note_uid=? AND page_id=? ORDER BY seq DESC LIMIT 1').get(n.user,n.note_uid,pageId);
    if(!last||last.content_md!==p.content_md||!codec.equal(codec.document(last.content_json),codec.document(p.content_json))){
      recordRevision(n,pageId,{seq:++seq,origin:'system',actor:'系统',tool_name:'delete_page',summary:'删除第 '+position+' 页「'+p.title+'」前的最后版本',content_md:p.content_md,content_json:p.content_json});
    }
    /* SAVEPOINT is safe both standalone and inside a caller transaction. */
    db.exec('SAVEPOINT page_remove');
    try{
    db.prepare('DELETE FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').run(n.user,n.note_uid,pageId);
    const rest=db.prepare('SELECT page_id FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid);
    db.prepare('UPDATE note_pages SET position=position+10000 WHERE user=? AND note_uid=?').run(n.user,n.note_uid);
    rest.forEach((row,i)=>db.prepare('UPDATE note_pages SET position=? WHERE user=? AND note_uid=? AND page_id=?').run(i+2,n.user,n.note_uid,row.page_id));
    db.exec('RELEASE SAVEPOINT page_remove');
    return {page_id:pageId,title:p.title,position};
    }catch(e){try{db.exec('ROLLBACK TO SAVEPOINT page_remove; RELEASE SAVEPOINT page_remove');}catch{}throw e;}
  };
  function appendWake(n,run,text,actor,at=Date.now(),audio=[]){
    // Caller owns the transaction with task completion and chat publication.
    const codec=require('./alongside-core.js'),uuid=()=>require('node:crypto').randomUUID();
    const fail=message=>{throw Object.assign(new Error(message),{status:409});};
    if(typeof text!=='string'||(!text.trim()&&!audio.length)||text.length>12000)fail('专属页内容须为1至12000字符，或附有音频。');
    if(!Array.isArray(audio)||audio.length>4||audio.some(x=>!x||typeof x.url!=='string'||!/^\/images\/audio-[a-z0-9-]+\.[a-z0-9]+$/i.test(x.url)||typeof x.caption!=='string'||x.caption.length>300))fail('专属页音频参数无效。');
    if(db.prepare("SELECT 1 FROM note_revisions WHERE user=? AND note_uid=? AND request_id=? AND tool_name='write_wake_page'").get(n.user,n.note_uid,run.id))return;
    const old=n.wake_page_id?page(n,n.wake_page_id):null;
    if(n.wake_page_id&&!old)fail('专属页不存在，未写入其他页。');
    if(!old&&list(n).length>=1000)fail('笔记已达1000页，无法创建专属页。');
    const block=(type,text,level)=>({id:uuid(),type,props:{textColor:'default',backgroundColor:'default',textAlignment:'left',...(level?{level,isToggleable:false}:{})},content:[{type:'text',text,styles:{}}],children:[]});
    const title=old?.title||'醒来后留下的想法',pageId=old?.page_id||'p-'+uuid();
    // Never flatten existing human formatting, diagrams or images to Markdown.
    const doc=old?codec.document(old.content_json):{format:'alongside-blocknote',schema:1,blocks:[block('heading',title,1)]};
    if(!doc)fail('专属页缺少结构化正文，请先打开并保存该页。');
    // 设备本地时区的时间戳（不再硬编码 Asia/Shanghai；服务端与用户可能不在同一时区）
    const stamp=new Date(at).toLocaleString('zh-CN',{hour12:false})+' · '+(actor||'陪伴者');
    const label=block('paragraph',stamp);label.props.textColor='gray';label.content[0].styles.italic=true;
    doc.blocks.push(label,...text.trim().split(/\n\s*\n/).filter(Boolean).map(s=>block('paragraph',s)),...audio.map(a=>({id:uuid(),type:'audio',props:{backgroundColor:'default',name:a.caption||'',url:a.url,caption:a.caption||'',showPreview:true},children:[]})));
    const contentJson=codec.encode(doc);
    // Leave room in the 8MB save request for HTML/Markdown and JSON escaping.
    if(Buffer.byteLength(contentJson)>2*1024*1024)fail('专属页已较大，请先整理内容再让陪伴者追加。');
    const literal=s=>s.replace(/([\\`*_{}\[\]<>#!|~.+=()-])/g,'\\$1');
    const audioMd=a=>'<audio src="'+a.url.replace(/"/g,'%22')+'" controls></audio>\n\n';
    const md=(old?.content_md||'# '+literal(title)+'\n')+'\n\n*'+literal(stamp)+'*\n\n'+(text.trim()?literal(text.trim())+'\n':'')+audio.map(audioMd).join('');
    if(!old)db.prepare('INSERT INTO note_pages(user,note_uid,page_id,position,title,content_md) VALUES(?,?,?,?,?,?)').run(n.user,n.note_uid,pageId,list(n).length+1,title,'');
    /* 字数统计单一真相源（2026-10-09 外部建议#7a）：与保存链（routes-notes →
       notefns.countWords）同一条 CJK+字母+数字规则，不再各写一份内联循环 */
    const words=require('./alongside-bridge-notefns.js').countWords(md);
    write(n,pageId,{title,content_md:md,content_html:null,content_json:contentJson,words});
    let seq=db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(n.user,n.note_uid).seq||0;
    const last=old&&db.prepare('SELECT content_md,content_json FROM note_revisions WHERE user=? AND note_uid=? AND page_id=? ORDER BY seq DESC LIMIT 1').get(n.user,n.note_uid,pageId);
    if(old&&(!last||last.content_md!==old.content_md||!codec.equal(codec.document(last.content_json),codec.document(old.content_json)))){
      db.prepare("INSERT INTO note_revisions(user,note_uid,seq,origin,actor,summary,content_md,content_len,session,content_json,page_id) VALUES(?,?,?,'system','系统','专属页写入前的版本',?,?,?,?,?)").run(n.user,n.note_uid,++seq,old.content_md,old.content_md.length,n.session,old.content_json,pageId);
    }
    db.prepare("INSERT INTO note_revisions(user,note_uid,seq,origin,actor,turn_id,request_id,tool_name,summary,content_md,content_len,session,content_json,page_id) VALUES(?,?,?,'agent',?,?,?,'write_wake_page','唤醒后留下的想法',?,?,?,?,?)").run(n.user,n.note_uid,++seq,actor||'陪伴者','task-'+run.id,run.id,md,md.length,n.session,contentJson,pageId);
    db.prepare("UPDATE notes SET wake_page_id=?,wake_base_version=?,wake_version=version+1,version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND note_uid=?").run(pageId,n.version===n.wake_version?n.wake_base_version:n.version,n.user,n.note_uid);
    return {page_id:pageId};
  }
  return {all,list,page,view,full,markdown,jsonPages,search,write,canSave,appendWake,reorder,removePage,recordRevision};
}
module.exports={createPages};
