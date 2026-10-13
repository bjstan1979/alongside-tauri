'use strict';
// Durable review drafts are not official pages and never advance note.version.
const crypto=require('node:crypto');
const codec=require('./alongside-core.js');
const {countWords}=require('./alongside-bridge-notefns.js');
const BODY_LIMIT=8*1024*1024, PAGE_LIMIT=4*1024*1024;
function installProposals({db,route,readBody,json,pages}){
  db.exec(`CREATE TABLE IF NOT EXISTS note_proposals(
    user TEXT NOT NULL,note_uid TEXT NOT NULL,page_id TEXT NOT NULL,
    proposal_id TEXT NOT NULL,proposal_version INTEGER NOT NULL,
    base_json TEXT NOT NULL,draft_json TEXT NOT NULL,metadata_json TEXT NOT NULL,
    PRIMARY KEY(user,note_uid,page_id),UNIQUE(proposal_id));
    CREATE TRIGGER IF NOT EXISTS note_proposals_delete_note AFTER DELETE ON notes BEGIN
      DELETE FROM note_proposals WHERE user=OLD.user AND note_uid=OLD.note_uid;
    END;
    CREATE TRIGGER IF NOT EXISTS note_proposals_delete_page AFTER DELETE ON note_pages BEGIN
      DELETE FROM note_proposals WHERE user=OLD.user AND note_uid=OLD.note_uid AND page_id=OLD.page_id;
    END;`);
  const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
  const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
  const identity=(x,name)=>{if(typeof x!=='string'||!x||x.length>100)fail(400,'无效的 '+name);return x;};
  const auth=USER=>{if(typeof USER!=='string'||!USER)fail(401,'需要登录');};
  const note=(USER,uid)=>{const n=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,uid);if(!n)fail(404,'笔记不存在');return n;};
  const member=(n,id)=>{const p=pages.page(n,id);if(!p)fail(404,'笔记页不存在');return p;};
  const snapshot=p=>({title:p.title,content_md:p.content_md,content_html:p.content_html??null,content_json:p.content_json??null});
  const validateSnapshot=p=>{
    if(!object(p)||typeof p.title!=='string'||p.title.length>300||typeof p.content_md!=='string'||
      !Object.hasOwn(p,'content_html')||!(p.content_html===null||typeof p.content_html==='string')||!Object.hasOwn(p,'content_json'))fail(400,'无效的页面快照');
    let content_json;try{content_json=codec.encode(p.content_json);}catch{fail(400,'无效的结构化正文');}
    if(p.content_json===undefined)fail(400,'无效的结构化正文');
    return {...snapshot(p),content_json};
  };
  const equal=(a,b)=>a.title===b.title&&a.content_md===b.content_md&&a.content_html===b.content_html&&codec.equal(codec.document(a.content_json),codec.document(b.content_json));
  const metadata=value=>{
    if(value!==undefined&&!object(value))fail(400,'无效的 metadata');
    const out={};for(const [key,max] of [['summary',300],['tool_name',100],['turn_id',100],['request_id',200]]){
      const v=value?.[key];if(v!==undefined&&v!==null&&(typeof v!=='string'||v.length>max))fail(400,'无效的 '+key);out[key]=v??null;
    }
    // UI signatures are arrays of block snapshots, not scalar hashes. They are
    // review hints only; base/draft remain the authoritative apply boundary.
    // readBody parses JSON, so these values are already serializable; the full
    // stored-row limit below bounds their size along with both documents.
    for(const key of ['beforeSig','agentSig']){
      const v=value?.[key];
      if(v!==undefined&&v!==null&&typeof v!=='string'&&!Array.isArray(v)&&!object(v))fail(400,'无效的 '+key);
      out[key]=v??null;
    }
    return out;
  };
  const decode=r=>({proposal_id:r.proposal_id,proposal_version:r.proposal_version,note_uid:r.note_uid,page_id:r.page_id,base:JSON.parse(r.base_json),draft:JSON.parse(r.draft_json),metadata:JSON.parse(r.metadata_json)});
  const row=(USER,b)=>db.prepare('SELECT * FROM note_proposals WHERE user=? AND note_uid=? AND page_id=?').get(USER,b.note_uid,b.page_id);
  const cas=(r,b)=>{if(!r||b.proposal_id!==r.proposal_id||!Number.isSafeInteger(b.expected_proposal_version)||b.expected_proposal_version!==r.proposal_version)fail(409,'提案已变化，请重新读取后重试。');};
  // No asynchronous work inside this boundary; SAVEPOINT also composes with callers.
  const atomic=fn=>{db.exec('SAVEPOINT note_proposal_write');try{const out=fn();db.exec('RELEASE SAVEPOINT note_proposal_write');return out;}catch(e){db.exec('ROLLBACK TO SAVEPOINT note_proposal_write; RELEASE SAVEPOINT note_proposal_write');throw e;}};
  const hasRequestId=db.prepare('PRAGMA table_info(note_revisions)').all().some(c=>c.name==='request_id');
  const revision=(n,id,seq,origin,p,m)=>{
    const columns=['user','note_uid','seq','origin','actor','turn_id','tool_name','summary','content_md','content_len','session','content_json','page_id'];
    const values=[n.user,n.note_uid,seq,origin,origin==='agent'?'并肩':'系统',origin==='agent'?m.turn_id:null,origin==='agent'?(m.tool_name||'apply_proposal'):null,origin==='agent'?(m.summary||'应用暂存提案'):'应用提案前的页面版本',p.content_md,Buffer.byteLength(p.content_md),n.session,p.content_json,id];
    if(hasRequestId){columns.push('request_id');values.push(origin==='agent'?m.request_id:null);}
    db.prepare('INSERT INTO note_revisions('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')').run(...values);
  };
  route('GET','/api/note-proposals',({u,res,USER})=>{
    try{
      auth(USER);const uid=u.searchParams.get('note_uid'),id=u.searchParams.get('page_id');
      if(uid!==null){identity(uid,'note_uid');const n=note(USER,uid);if(id!==null)member(n,identity(id,'page_id'));}
      else if(id!==null)identity(id,'page_id');
      // Join through both owning note and extant page, never return deleted/orphan drafts.
      const rows=db.prepare(`SELECT p.* FROM note_proposals p JOIN notes n ON n.user=p.user AND n.note_uid=p.note_uid
        WHERE p.user=? AND (? IS NULL OR p.note_uid=?) AND (? IS NULL OR p.page_id=?)
        AND (p.page_id='page-1' OR EXISTS(SELECT 1 FROM note_pages np WHERE np.user=p.user AND np.note_uid=p.note_uid AND np.page_id=p.page_id))
        ORDER BY p.note_uid,p.page_id`).all(USER,uid,uid,id,id);
      return json(res,200,{proposals:rows.map(decode)});
    }catch(e){if(e.status)return json(res,e.status,{error:e.message});throw e;}
  });
  const post=action=>async({req,res,USER})=>{
    try{
      auth(USER);let b;try{b=JSON.parse(await readBody(req,BODY_LIMIT));}catch(e){if(e.status)throw e;fail(400,'请求体必须是 JSON 对象');}
      if(!object(b))fail(400,'请求体必须是 JSON 对象');
      identity(b.note_uid,'note_uid');identity(b.page_id,'page_id');const op=action||b.action;
      if(!['stage','apply','discard'].includes(op))fail(400,'无效的提案操作');
      const base=op==='stage'?validateSnapshot(b.base):null,draft=op==='stage'?validateSnapshot(b.draft):null,m=op==='stage'?metadata(b.metadata):null;
      if(op==='stage'&&Buffer.byteLength(JSON.stringify({base,draft,metadata:m}))>PAGE_LIMIT)fail(413,'每页提案最多4MB');
      const result=atomic(()=>{
        const n=note(USER,b.note_uid),p=member(n,b.page_id),r=row(USER,b);
        if(op==='stage'){
          if(r){
            cas(r,b);
            if(Buffer.byteLength(JSON.stringify({base:JSON.parse(r.base_json),draft,metadata:m}))>PAGE_LIMIT)fail(413,'每页提案最多4MB');
            const updated=db.prepare('UPDATE note_proposals SET draft_json=?,metadata_json=?,proposal_version=proposal_version+1 WHERE user=? AND note_uid=? AND page_id=? AND proposal_id=? AND proposal_version=?')
              .run(JSON.stringify(draft),JSON.stringify(m),USER,b.note_uid,b.page_id,r.proposal_id,r.proposal_version);
            if(!updated.changes)fail(409,'提案已变化');
          }else{
            if(b.proposal_id!==undefined||b.expected_proposal_version!==undefined)fail(409,'提案已变化，请重新读取。');
            if(!equal(base,snapshot(p)))fail(409,'原页面已变化，请重新读取后暂存。');
            if(db.prepare('SELECT count(*) n FROM note_proposals WHERE user=? AND note_uid=?').get(USER,b.note_uid).n>=1000)fail(413,'每篇笔记最多1000页提案');
            db.prepare('INSERT INTO note_proposals VALUES(?,?,?,?,?,?,?,?)').run(USER,b.note_uid,b.page_id,crypto.randomUUID(),1,JSON.stringify(base),JSON.stringify(draft),JSON.stringify(m));
          }
          return {proposal:decode(row(USER,b)),version:n.version};
        }
        cas(r,b);
        let revision_seq;
        if(op==='apply'){
          const stored=decode(r);if(!equal(snapshot(p),stored.base))fail(409,'目标页面已变化，提案仍保留。');
          let seq=db.prepare('SELECT max(seq) seq FROM note_revisions WHERE user=? AND note_uid=?').get(USER,n.note_uid).seq||0;
          const last=db.prepare('SELECT content_md,content_json FROM note_revisions WHERE user=? AND note_uid=? AND page_id=? ORDER BY seq DESC LIMIT 1').get(USER,n.note_uid,b.page_id);
          if(!last||last.content_md!==p.content_md||!codec.equal(codec.document(last.content_json),codec.document(p.content_json)))revision(n,b.page_id,++seq,'system',snapshot(p),{});
          pages.write(n,b.page_id,{...stored.draft,words:countWords(stored.draft.content_md)});
          const bumped=db.prepare("UPDATE notes SET version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND note_uid=? AND version=?").run(USER,n.note_uid,n.version);
          if(!bumped.changes)fail(409,'笔记已变化，提案仍保留。');
          revision_seq=++seq;revision(n,b.page_id,seq,'agent',stored.draft,stored.metadata);
        }
        const deleted=db.prepare('DELETE FROM note_proposals WHERE user=? AND note_uid=? AND page_id=? AND proposal_id=? AND proposal_version=?').run(USER,b.note_uid,b.page_id,r.proposal_id,r.proposal_version);
        if(!deleted.changes)fail(409,'提案已变化');
        return {note:pages.view(note(USER,b.note_uid),b.page_id),...(op==='apply'?{revision_seq}:{})};
      });
      return json(res,200,result);
    }catch(e){if(e.status)return json(res,e.status,{error:e.message});throw e;}
  };
  route('POST','/api/note-proposals',post());
  for(const op of ['stage','apply','discard'])route('POST','/api/note-proposals/'+op,post(op));
}
module.exports={installProposals};
