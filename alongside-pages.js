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
  function appendWake(n,run,text,actor,at=Date.now()){
    // Caller owns the transaction with task completion and chat publication.
    const codec=require('./alongside-core.js'),uuid=()=>require('node:crypto').randomUUID();
    const fail=message=>{throw Object.assign(new Error(message),{status:409});};
    if(typeof text!=='string'||!text.trim()||text.length>12000)fail('专属页内容须为1至12000字符。');
    if(db.prepare("SELECT 1 FROM note_revisions WHERE user=? AND note_uid=? AND request_id=? AND tool_name='write_wake_page'").get(n.user,n.note_uid,run.id))return;
    const old=n.wake_page_id?page(n,n.wake_page_id):null;
    if(n.wake_page_id&&!old)fail('专属页不存在，未写入其他页。');
    if(!old&&list(n).length>=1000)fail('笔记已达1000页，无法创建专属页。');
    const block=(type,text,level)=>({id:uuid(),type,props:{textColor:'default',backgroundColor:'default',textAlignment:'left',...(level?{level,isToggleable:false}:{})},content:[{type:'text',text,styles:{}}],children:[]});
    const title=old?.title||'醒来后留下的想法',pageId=old?.page_id||'p-'+uuid();
    // Never flatten existing human formatting, diagrams or images to Markdown.
    const doc=old?codec.document(old.content_json):{format:'alongside-blocknote',schema:1,blocks:[block('heading',title,1)]};
    if(!doc)fail('专属页缺少结构化正文，请先打开并保存该页。');
    const stamp=new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+' · '+(actor||'陪伴者');
    const label=block('paragraph',stamp);label.props.textColor='gray';label.content[0].styles.italic=true;
    doc.blocks.push(label,...text.trim().split(/\n\s*\n/).map(s=>block('paragraph',s)));
    const contentJson=codec.encode(doc);
    // Leave room in the 8MB save request for HTML/Markdown and JSON escaping.
    if(Buffer.byteLength(contentJson)>2*1024*1024)fail('专属页已较大，请先整理内容再让陪伴者追加。');
    const literal=s=>s.replace(/([\\`*_{}\[\]<>#!|~.+=()-])/g,'\\$1');
    const md=(old?.content_md||'# '+literal(title)+'\n')+'\n\n*'+literal(stamp)+'*\n\n'+literal(text.trim())+'\n';
    if(!old)db.prepare('INSERT INTO note_pages(user,note_uid,page_id,position,title,content_md) VALUES(?,?,?,?,?,?)').run(n.user,n.note_uid,pageId,list(n).length+1,title,'');
    let words=0;for(let i=0;i<md.length;i++){const c=md.charCodeAt(i);if(c>=0x4e00&&c<=0x9fa5||c>=97&&c<=122||c>=65&&c<=90||c>=48&&c<=57)words++;}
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
  return {all,list,page,view,full,markdown,search,write,canSave,appendWake};
}
module.exports={createPages};
