'use strict';
const {extractLinks,pageHref}=require('./alongside-page-links.js');
function installPageLinks({db,route,json,readBody}){
  const hasBookshelves=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bookshelves'").get();
  const hasPage1Title=()=>db.prepare("PRAGMA table_info(notes)").all().some(c=>c.name==='page1_title');
  const select=",n.bookshelf_uid,COALESCE(b.title,'') bookshelf_title,COALESCE(p2.name,'') agent_name";
  /* LEFT JOIN：bookshelf_uid 为空/悬垂的笔记（迁移中途、被孤立书架）不能从目录里静默消失，
     否则 targets 少列、POST 假 404、incoming 环节产出无元数据坏条目（与 bookshelves 修复迁移同判定） */
  const join="LEFT JOIN bookshelves b ON b.user=n.user AND b.bookshelf_uid=n.bookshelf_uid LEFT JOIN bookshelf_profiles p2 ON p2.user=b.user AND p2.bookshelf_uid=b.bookshelf_uid";
  const catalog=user=>{
    const p1Plain=hasPage1Title()?'COALESCE(page1_title,title)':'title';
    const p1Aliased=hasPage1Title()?'COALESCE(n.page1_title,n.title)':'n.title';
    if(!hasBookshelves)return [
      ...db.prepare(`SELECT note_uid,'page-1' page_id,1 position,${p1Plain} title,note_uid book_id,title note_title,'' bookshelf_uid,'' bookshelf_title,'' agent_name FROM notes WHERE user=?`).all(user),
      ...db.prepare("SELECT p.note_uid,p.page_id,p.position,p.title,p.note_uid book_id,n.title note_title,'' bookshelf_uid,'' bookshelf_title,'' agent_name FROM note_pages p JOIN notes n ON n.user=p.user AND n.note_uid=p.note_uid WHERE p.user=?").all(user)
    ];
    return [
      ...db.prepare(`SELECT n.note_uid,'page-1' page_id,1 position,${p1Aliased} title,n.note_uid book_id,n.title note_title${select} FROM notes n ${join} WHERE n.user=?`).all(user),
      ...db.prepare(`SELECT p.note_uid,p.page_id,p.position,p.title,p.note_uid book_id,n.title note_title${select} FROM note_pages p JOIN notes n ON n.user=p.user AND n.note_uid=p.note_uid ${join} WHERE p.user=?`).all(user)
    ];
  };
  const key=p=>JSON.stringify([p.note_uid,p.page_id]);
  const describe=p=>({...p,href:pageHref(p.note_uid,p.page_id)});
  function resolve(target,index,titles){
    const p=index.get(key(target));
    const hits=target.legacy?(titles.get(target.legacy)||[]):p?[p]:[];
    return hits.length===1?describe(hits[0]):{...target,missing:!hits.length,ambiguous:hits.length>1};
  }
  route('GET','/api/page-links/targets',({USER,u,res})=>{
    const q=(u.searchParams.get('q')||'').trim().toLocaleLowerCase().slice(0,200),uid=u.searchParams.get('note_uid'),scope=u.searchParams.get('scope'),shelfUid=u.searchParams.get('bookshelf_uid');
    const offset=Math.max(0,Math.min(100000,Number(u.searchParams.get('offset'))||0));
    const rows=catalog(USER).filter(p=>(
      scope==='same'?p.note_uid===uid:
      scope==='other'?p.note_uid!==uid:
      scope==='shelf'?p.note_uid!==uid&&p.bookshelf_uid===(shelfUid||''):
      true
    )&&(!q||(p.bookshelf_title+' '+p.agent_name+' '+p.note_title+' '+p.title).toLocaleLowerCase().includes(q)))
      .sort((a,b)=>(a.bookshelf_title||'').localeCompare(b.bookshelf_title||'')||a.note_title.localeCompare(b.note_title)||a.note_uid.localeCompare(b.note_uid)||a.position-b.position);
    json(res,200,{targets:rows.slice(offset,offset+100).map(describe),more:offset+100<rows.length});
  });
  route('POST','/api/page-links',async({USER,req,res})=>{
    let b;try{b=JSON.parse(await readBody(req,4*1024*1024))||{};}catch{return json(res,400,{error:'请求体必须是合法 JSON'});}
    if(typeof b.note_uid!=='string'||!b.note_uid||typeof b.page_id!=='string'||!b.page_id)return json(res,400,{error:'note_uid 与 page_id 必填'});
    const rows=catalog(USER),current=rows.find(p=>p.note_uid===b.note_uid&&p.page_id===b.page_id);
    if(!current)return json(res,404,{error:'笔记页不存在'});
    const index=new Map(rows.map(p=>[key(p),p])),titles=new Map();
    for(const p of rows)if(p.page_id==='page-1'){const keys=new Set([p.note_title,p.title].filter(Boolean));for(const k of keys)titles.set(k,[...(titles.get(k)||[]),p]);}
    const candidate=" AND (instr(content_md,'#alongside/')>0 OR instr(content_md,'[[')>0)";
    const docs=db.prepare(`SELECT note_uid,'page-1' page_id,content_md FROM notes WHERE user=? ${candidate} UNION ALL SELECT note_uid,page_id,content_md FROM note_pages WHERE user=? ${candidate}`).all(USER,USER);
    const outgoing=extractLinks(typeof b.markdown==='string'?b.markdown:docs.find(p=>key(p)===key(current))?.content_md).map(t=>resolve(t,index,titles));
    const incoming=[];
    for(const doc of docs){
      if(key(doc)===key(current))continue;
      if(extractLinks(doc.content_md).some(t=>{const r=resolve(t,index,titles);return !r.missing&&!r.ambiguous&&key(r)===key(current);}))incoming.push(describe(index.get(key(doc))));
    }
    json(res,200,{outgoing,incoming});
  });
}
module.exports={installPageLinks};
