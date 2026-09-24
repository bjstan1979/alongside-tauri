'use strict';
// Page one remains in notes for lossless legacy compatibility. Additional pages
// are independent documents; note version is the CAS boundary for the whole book.
function createPages(db){
  for(const [table,column,definition] of [['notes','current_page_id',"TEXT NOT NULL DEFAULT 'page-1'"],['note_revisions','page_id',"TEXT NOT NULL DEFAULT 'page-1'"]]){
    if(!db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name===column))db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+definition);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS note_pages(user TEXT NOT NULL,note_uid TEXT NOT NULL,page_id TEXT NOT NULL,position INTEGER NOT NULL,title TEXT NOT NULL,content_md TEXT NOT NULL,content_html TEXT,content_json TEXT,words INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid,page_id),UNIQUE(user,note_uid,position));`);
  const extra=n=>db.prepare('SELECT * FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid);
  const all=n=>[{page_id:'page-1',position:1,title:n.title,content_md:n.content_md,content_html:n.content_html,content_json:n.content_json,words:n.words},...extra(n)];
  const list=n=>[{page_id:'page-1',position:1,title:n.title,words:n.words},...db.prepare('SELECT page_id,position,title,words FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid)];
  const page=(n,id='page-1')=>id==='page-1'?{page_id:'page-1',position:1,title:n.title,content_md:n.content_md,content_html:n.content_html,content_json:n.content_json,words:n.words}:db.prepare('SELECT * FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get(n.user,n.note_uid,id);
  const view=(n,id=n.current_page_id||'page-1')=>{const p=page(n,id);if(!p)throw Object.assign(new Error('笔记页不存在'),{status:404});const index=list(n);return {...n,...p,id:n.id,note_title:n.title,page_count:index.length,pages:index};};
  const full=n=>{
    const size=db.prepare('SELECT coalesce(sum(length(CAST(content_md AS BLOB))),0) bytes FROM note_pages WHERE user=? AND note_uid=?').get(n.user,n.note_uid).bytes+Buffer.byteLength(n.content_md);
    if(size>64*1024*1024)throw Object.assign(new Error('整本正文超过64MB，请按页读取或导出。'),{status:413});
    return [n.content_md,...db.prepare('SELECT content_md FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(n.user,n.note_uid).map(p=>p.content_md)].join('\n\n---\n\n');
  };
  const search=(n,q)=>{
    const rows=db.prepare('SELECT page_id,position,title,substr(content_md,max(1,instr(content_md,?)-100),600) snippet FROM note_pages WHERE user=? AND note_uid=? AND instr(content_md,?)>0 ORDER BY position LIMIT 20').all(q,n.user,n.note_uid,q);
    const i=n.content_md.indexOf(q);if(i>=0)rows.unshift({page_id:'page-1',position:1,title:n.title,snippet:n.content_md.slice(Math.max(0,i-100),i+500)});return rows.slice(0,20);
  };
  const write=(n,id,p)=>{
    if(id==='page-1')db.prepare('UPDATE notes SET title=?,content_md=?,content_html=?,content_json=?,words=? WHERE user=? AND note_uid=?').run(p.title,p.content_md,p.content_html,p.content_json,p.words,n.user,n.note_uid);
    else {const r=db.prepare('UPDATE note_pages SET title=?,content_md=?,content_html=?,content_json=?,words=? WHERE user=? AND note_uid=? AND page_id=?').run(p.title,p.content_md,p.content_html,p.content_json,p.words,n.user,n.note_uid,id);if(!r.changes)throw Object.assign(new Error('笔记页不存在'),{status:404});}
  };
  return {all,list,page,view,full,search,write};
}
module.exports={createPages};
