'use strict';
// Private reference material. Originals and normalized reading copies live in the
// same SQLite backup as notes; no file is served from the public /images path.
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { imageDataUrl } = require('./alongside-antigravity.js');
const MAX_FILE = 20 * 1024 * 1024;
function fail(message, status=400){ const e=new Error(message);e.status=status;throw e; }
function identity(value){ if(typeof value!=='string'||!value||value.length>160)fail('无效的资料或笔记标识。');return value; }
function index(value,max){const n=Number(value??0);if(!Number.isInteger(n)||n<0||n>max)fail('阅读位置超出范围。');return n;}
function validateDocument(doc){
  if(!doc || typeof doc.title!=='string' || !Array.isArray(doc.chapters) || !doc.chapters.length || doc.chapters.length>1500)fail('无法读取资料目录。');
  let chars=0,blocks=0;
  const chapters=doc.chapters.map(c=>{
    if(!c || typeof c.title!=='string' || !Array.isArray(c.blocks) || !c.blocks.length)fail('章节内容无效。');
    const out=c.blocks.map(b=>{
      if(!b || !['p','h1','h2','h3','h4','h5','h6','pre','blockquote','li'].includes(b.type) || typeof b.text!=='string' || b.text.length>12000)fail('段落内容无效或过长。');
      chars+=b.text.length;if(++blocks>40000||chars>3000000)fail('资料过长，第一版最多支持 300 万字符。',413);
      return {type:b.type,text:b.text};
    });
    const extra={};
    /* md 直传的图片索引：与 EPUB 同结构（zipPath 存 data URL），无 epubPath。
       归一化 index/钳 block，预 Consistency：所有 kind 的 images 出库后都有连续 index。 */
    if(c.epubPath===undefined&&Array.isArray(c.images)&&c.images.length){
      extra.images=c.images.filter(x=>x&&typeof x.alt==='string'&&x.alt.length<=240&&Number.isInteger(x.block)&&x.block>=0&&x.block<out.length&&typeof x.zipPath==='string')
        .map((x,i)=>{validateZipPath(x.zipPath);return {index:i,alt:x.alt,block:x.block,zipPath:x.zipPath};})
        .slice(0,32);
      if(!extra.images.length)delete extra.images;
    }
    if(c.epubPath!==undefined){
      if(typeof c.epubPath!=='string'||!c.epubPath||c.epubPath.length>1024||/^[\/]|[\\\x00-\x1f]|^[a-z][a-z\d+.-]*:/i.test(c.epubPath)||c.epubPath.split('/').some(p=>p==='..'))fail('EPUB 章节路径无效。');
      extra.epubPath=c.epubPath;
      if(!Array.isArray(c.images)||c.images.length>2000)fail('EPUB 插图目录无效。');
      extra.images=c.images.map((x,i)=>{
        if(!x||x.index!==i||typeof x.alt!=='string'||x.alt.length>240||!Number.isInteger(x.block)||x.block<0||x.block>=out.length)fail('EPUB 插图位置无效。');
        const img={index:i,alt:x.alt,block:x.block};
        if(x.zipPath!==undefined){validateZipPath(x.zipPath);img.zipPath=x.zipPath;}
        return img;
      });
    }
    return {title:c.title.slice(0,240),blocks:out,...extra};
  });
  const zipImages=chapters.flatMap(c=>c.images||[]).filter(x=>x.zipPath);
  if(zipImages.filter(x=>x.zipPath.startsWith('data:')).length>96)fail('内嵌插图过多，最多 96 张。');
  if(zipImages.length>4000)fail('插图过多，最多 4000 张。');
  return {title:doc.title.slice(0,240),chapters};
}
function validateZipPath(v){
  // ZIP 资料插图的可取回位置：包内安全路径，或 mammoth 从 docx 抽出的内嵌 data URL。
  if(typeof v!=='string'||!v)fail('ZIP 插图位置无效。');
  if(v.startsWith('data:')){
    if(!/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(v)||v.length>2*1024*1024)fail('ZIP 内嵌插图无效或过大。');
    return;
  }
  if(v.length>1024||/^[\/]|[\\\x00-\x1f]|^[a-z][a-z\d+.-]*:/i.test(v)||v.split('/').some(p=>p==='..'))fail('ZIP 插图位置无效。');
}
function installReferences({db,route,readBody,json,semanticReferences=null,root=null}){
  const {writeOriginal,readOriginal:readStoredOriginal,removeOriginal}=require('./alongside-reference-files.js');
  db.exec(`CREATE TABLE IF NOT EXISTS reference_assets (
    id TEXT PRIMARY KEY,user TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,mime TEXT NOT NULL,
    size INTEGER NOT NULL,original BLOB NOT NULL,document TEXT,created_at TEXT DEFAULT (datetime('now','localtime')));
    CREATE TABLE IF NOT EXISTS note_references (
    user TEXT NOT NULL,note_uid TEXT NOT NULL,bookshelf_uid TEXT,reference_id TEXT NOT NULL,shared INTEGER NOT NULL DEFAULT 0,
    chapter INTEGER NOT NULL DEFAULT 0,block INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user,note_uid,reference_id));
    CREATE INDEX IF NOT EXISTS reference_owner ON reference_assets(user,id);`);
  /* 资料正文 FTS5 索引：/search 不再逐份 JSON.parse 全部共享资料并在内存里扫块。
     trigram 支持中文子串；不可用时保持原有扫描路径。 */
  let refSearchReady=false;
  try{
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS reference_search USING fts5(reference_id UNINDEXED,user UNINDEXED,chapter UNINDEXED,block UNINDEXED,chapter_title UNINDEXED,title,text,tokenize='trigram');");
    db.exec("CREATE TRIGGER IF NOT EXISTS reference_search_ad AFTER DELETE ON reference_assets BEGIN DELETE FROM reference_search WHERE reference_id=OLD.id AND user=OLD.user; END;");
    refSearchReady=true;
  }catch(e){ console.warn('[references] FTS5 不可用，资料搜索回落文档扫描：'+(e.message||e)); }
  function indexReference(id,user,doc){
    if(!refSearchReady||!doc)return;
    try{
      db.prepare('DELETE FROM reference_search WHERE reference_id=? AND user=?').run(id,user);
      const insert=db.prepare('INSERT INTO reference_search(reference_id,user,chapter,block,chapter_title,title,text) VALUES(?,?,?,?,?,?,?)');
      const title=String(doc.title||'');
      for(let ci=0;ci<(doc.chapters||[]).length;ci++){
        const chapter=doc.chapters[ci],chapterTitle=String(chapter?.title||'');
        for(let bi=0;bi<(chapter?.blocks||[]).length;bi++){const text=String(chapter.blocks[bi]?.text||'');if(text)insert.run(id,user,ci,bi,chapterTitle,title,text);}
      }
    }catch(e){ console.warn('[references] 资料索引写入失败：'+(e.message||e)); }
  }
  if(refSearchReady){
    try{
      if(!db.prepare("SELECT 1 FROM state WHERE key='reference_search_v1'").get()){
        const started=Date.now(),indexed=[];
        db.exec('BEGIN');
        try{
          db.exec('DELETE FROM reference_search;');
          for(const row of db.prepare('SELECT id,user,document FROM reference_assets WHERE document IS NOT NULL').all()){
            let doc;try{doc=JSON.parse(row.document);}catch{continue;}
            indexReference(row.id,row.user,doc);indexed.push(row.id);
          }
          db.exec('COMMIT');
        }catch(e){ db.exec('ROLLBACK');throw e; }
        db.prepare("INSERT OR REPLACE INTO state(key,value) VALUES('reference_search_v1','1')").run();
        console.log('[references] 资料索引回填完成：'+indexed.length+' 份，'+(Date.now()-started)+'ms');
      }
    }catch(e){ console.warn('[references] 资料索引回填失败（搜索会回落扫描）：'+(e.message||e)); }
  }
  const columns=db.prepare('PRAGMA table_info(reference_assets)').all().map(c=>c.name);
  if(!columns.includes('origin_task_run'))db.exec('ALTER TABLE reference_assets ADD COLUMN origin_task_run TEXT');
  if(!columns.includes('retained'))db.exec('ALTER TABLE reference_assets ADD COLUMN retained INTEGER NOT NULL DEFAULT 0');
  if(!columns.includes('source_url'))db.exec('ALTER TABLE reference_assets ADD COLUMN source_url TEXT');
  if(!columns.includes('original_path'))db.exec('ALTER TABLE reference_assets ADD COLUMN original_path TEXT');
  /* 旧库一次性把 original BLOB 外置到 <data>/references/<id>：先写文件再清空列，
     崩溃后下次启动会重试；读写路径同时兼容未迁移的 BLOB 行。 */
  if(root){
    try{
      const pending=db.prepare('SELECT id,user FROM reference_assets WHERE length(original)>0').all();
      let moved=0;
      for(const row of pending){
        const full=db.prepare('SELECT original FROM reference_assets WHERE id=? AND user=?').get(row.id,row.user);
        if(!full?.original?.length)continue;
        writeOriginal(root,row.id,full.original);
        db.prepare("UPDATE reference_assets SET original=X'',original_path=? WHERE id=? AND user=?").run(row.id,row.id,row.user);
        moved++;
      }
      if(moved)console.log('[references] 原件外置完成：'+moved+' 份');
    }catch(e){ console.warn('[references] 原件外置失败（仍从数据库读取）：'+(e.message||e)); }
  }
  if(!db.prepare('PRAGMA table_info(note_references)').all().some(c=>c.name==='bookshelf_uid'))db.exec('ALTER TABLE note_references ADD COLUMN bookshelf_uid TEXT');
  db.exec(`UPDATE note_references
    SET bookshelf_uid=(SELECT n.bookshelf_uid FROM notes n WHERE n.user=note_references.user AND n.note_uid=note_references.note_uid)
    WHERE bookshelf_uid IS NULL OR bookshelf_uid=''`);
  // Older builds could link one asset to several notes. References now have one
  // shelf-level link; retain the most useful reading state and broadest sharing.
  db.exec(`UPDATE note_references SET
      shared=(SELECT max(other.shared) FROM note_references other WHERE other.user=note_references.user AND other.bookshelf_uid=note_references.bookshelf_uid AND other.reference_id=note_references.reference_id),
      chapter=(SELECT other.chapter FROM note_references other WHERE other.user=note_references.user AND other.bookshelf_uid=note_references.bookshelf_uid AND other.reference_id=note_references.reference_id ORDER BY other.shared DESC,other.rowid DESC LIMIT 1),
      block=(SELECT other.block FROM note_references other WHERE other.user=note_references.user AND other.bookshelf_uid=note_references.bookshelf_uid AND other.reference_id=note_references.reference_id ORDER BY other.shared DESC,other.rowid DESC LIMIT 1)
    WHERE rowid IN (SELECT min(rowid) FROM note_references WHERE bookshelf_uid IS NOT NULL AND bookshelf_uid<>'' GROUP BY user,bookshelf_uid,reference_id)`);
  db.exec(`DELETE FROM note_references WHERE bookshelf_uid IS NOT NULL AND bookshelf_uid<>''
    AND rowid NOT IN (SELECT min(rowid) FROM note_references WHERE bookshelf_uid IS NOT NULL AND bookshelf_uid<>'' GROUP BY user,bookshelf_uid,reference_id)`);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS note_reference_shelf_owner ON note_references(user,bookshelf_uid,reference_id) WHERE bookshelf_uid IS NOT NULL AND bookshelf_uid<>''");
  const getAsset=(user,id,original=false)=>{const row=db.prepare('SELECT id,user,name,kind,mime,size,document,origin_task_run,source_url,original_path'+(original?',original':'')+' FROM reference_assets WHERE user=? AND id=?').get(user,identity(id));if(!row)fail('资料不存在或无权访问。',404);return row;};
  const originalBytes=row=>{
    if(row.original&&row.original.length)return Buffer.from(row.original);
    return readStoredOriginal(root,row.id);
  };
  const getLink=(user,uid,id)=>{
    const shelf=scope(user,uid);
    return db.prepare('SELECT * FROM note_references WHERE user=? AND bookshelf_uid=? AND reference_id=?').get(user,shelf,identity(id));
  };
  function scope(user,uid){
    identity(uid);
    const owner=db.prepare('SELECT user,bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(user,uid);
    if(!owner?.bookshelf_uid)fail('笔记尚未归入有效书架。',404);
    return owner.bookshelf_uid;
  }
  const metadata=row=>({id:row.id,name:row.name,kind:row.kind,mime:row.mime,size:row.size,title:row.document?JSON.parse(row.document).title:row.name,shared:!!row.shared,chapter:row.chapter||0,block:row.block||0,origin_task_run:row.origin_task_run||null,source_url:row.source_url||null});
  const register=(method,url,fn)=>route(method,'/api/references'+url,async ctx=>{
    try{return json(ctx.res,200,await fn(ctx));}catch(e){return json(ctx.res,e.status||400,{error:e.status?e.message:'资料处理失败，请检查文件格式后重试。'});}
  });
  register('GET','',({USER,u})=>{
    const shelf=scope(USER,u.searchParams.get('note_uid'));
    /* 任务成果按任务收拢：LEFT JOIN 提供同书架跨笔记的 task_id/标题/完成时间/未读状态，老资料缺失关联时字段为 null。 */
    const hasTasks=db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name='task_runs'").get().n>0;
    const fields=hasTasks?',r.task_id origin_task_id,r.finished_at origin_task_finished_at,r.seen origin_task_seen,t.title origin_task_title':',NULL origin_task_id,NULL origin_task_finished_at,NULL origin_task_seen,NULL origin_task_title';
    const taskJoin=hasTasks?' LEFT JOIN task_runs r ON a.origin_task_run=r.id AND r.user=a.user LEFT JOIN planned_tasks t ON r.task_id=t.id AND t.user=a.user':'';
    return {references:db.prepare(`SELECT a.id,a.name,a.kind,a.mime,a.size,a.origin_task_run,a.source_url,json_extract(a.document,'$.title') title,n.shared,n.chapter,n.block,n.note_uid origin_note_uid${fields}
      FROM reference_assets a JOIN note_references n ON a.id=n.reference_id AND a.user=n.user${taskJoin}
      WHERE n.user=? AND n.bookshelf_uid=? ORDER BY a.created_at,a.id`).all(USER,shelf).map(row=>({...metadata(row),title:row.title||row.name,origin_note_uid:row.origin_note_uid,origin_task_id:row.origin_task_id||null,origin_task_finished_at:row.origin_task_finished_at||null,origin_task_seen:row.origin_task_seen==null?null:!!row.origin_task_seen,origin_task_title:row.origin_task_title||null}))};
  });
  register('POST','/upload',async({USER,req})=>{
    const b=JSON.parse(await readBody(req,34*1024*1024));scope(USER,b.note_uid);
    if(typeof b.name!=='string'||!b.name.trim()||b.name.length>240||!['image','md','epub','pdf','webpage','zip'].includes(b.kind))fail('支持图片、Markdown、EPUB、PDF、网页文字和 ZIP 压缩包。');
    let sourceUrl=null;
    if(b.kind==='webpage'){
      try{const u=new URL(b.source_url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.href.length>4096)throw new Error();u.hash='';sourceUrl=u.href;}
      catch{fail('网页来源地址无效。');}
    }
    if(typeof b.data!=='string'||b.data.length>Math.ceil(MAX_FILE/3)*4||!b.data.length||!/^[A-Za-z0-9+/]+={0,2}$/.test(b.data))fail('文件过大或编码无效。',413);
    const bytes=Buffer.from(b.data,'base64');
    if(bytes.toString('base64')!==b.data||bytes.length>MAX_FILE)fail('文件编码无效。');
    let document=null,mime=b.mime;
    if(b.kind==='image'){
      if(bytes.length>4*1024*1024)fail('单张图片最多 4 MB，请缩小后上传。',413);
      try{imageDataUrl({mimeType:mime,data:b.data});}catch{fail('图片格式或内容无效。');}
    }else{
      if(b.kind==='epub' && !bytes.subarray(0,4).equals(Buffer.from([80,75,3,4])))fail('EPUB 文件格式无效。');
      if(b.kind==='zip' && !bytes.subarray(0,4).equals(Buffer.from([80,75,3,4])))fail('ZIP 文件格式无效。');
      if(b.kind==='pdf' && !bytes.subarray(0,1024).includes(Buffer.from('%PDF-')))fail('PDF 文件格式无效。');
      if(['md','webpage'].includes(b.kind) && bytes.length>4*1024*1024)fail('文字资料最多 4 MB。',413);
      document=JSON.stringify(validateDocument(b.document));mime=b.kind==='pdf'?'application/pdf':b.kind==='zip'?'application/zip':['md','webpage'].includes(b.kind)?'text/markdown':'application/epub+zip';
    }
    const shelf=scope(USER,b.note_uid);
    const count=db.prepare('SELECT count(*) n FROM note_references WHERE user=? AND bookshelf_uid=?').get(USER,shelf).n;
    if(count>=40)fail('这个书架最多关联 40 份资料，请先移除不再讨论的资料。',413);
    const used=db.prepare('SELECT coalesce(sum(size+coalesce(length(CAST(document AS BLOB)),0)),0) n FROM reference_assets WHERE user=?').get(USER).n;
    if(used+bytes.length+(document?Buffer.byteLength(document):0)>256*1024*1024)fail('本地资料已达 256 MB 上限。',413);
    const id='ref-'+crypto.randomUUID();
    let external=false;
    db.exec('BEGIN');
    try{
      const parsedDocument=document?JSON.parse(document):null;
      if(root){try{writeOriginal(root,id,bytes);external=true;}catch(e){console.warn('[references] 原件外置失败，改存数据库：'+(e.message||e));}}
      db.prepare('INSERT INTO reference_assets(id,user,name,kind,mime,size,original,document,source_url,original_path) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,USER,b.name,b.kind,mime,bytes.length,external?Buffer.alloc(0):bytes,document,sourceUrl,external?id:null);
      indexReference(id,USER,parsedDocument);
      db.prepare('INSERT INTO note_references(user,note_uid,bookshelf_uid,reference_id) VALUES(?,?,?,?)').run(USER,b.note_uid,shelf,id);db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');if(external)removeOriginal(root,id);throw e;}
    return {reference:metadata(getAsset(USER,id))};
  });
  register('POST','/share',async({USER,req})=>{
    const b=JSON.parse(await readBody(req,16384));scope(USER,b.note_uid);
    if(!Array.isArray(b.ids)||b.ids.length>40)fail('资料清单无效。');
    for(const id of b.ids)if(!getLink(USER,b.note_uid,id))fail('资料已移除，请重新选择。',404);
    const shelf=scope(USER,b.note_uid),update=db.prepare('UPDATE note_references SET shared=1 WHERE user=? AND bookshelf_uid=? AND reference_id=?');
    db.exec('BEGIN');try{for(const id of b.ids)update.run(USER,shelf,id);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
    return {ok:true};
  });
  register('DELETE','',async({USER,req})=>{
    const b=JSON.parse(await readBody(req,16384));scope(USER,b.note_uid);
    const link=getLink(USER,b.note_uid,b.id);if(!link)fail('资料未关联到当前书架。',404);
    db.prepare('DELETE FROM note_references WHERE user=? AND bookshelf_uid=? AND reference_id=?').run(USER,link.bookshelf_uid,b.id);
    // Shared originals are retained for historical citations, never silently
    // break a note's source links. Unsent uploads have no historical consumers.
    if(!link.shared && !db.prepare('SELECT 1 FROM note_references WHERE user=? AND reference_id=?').get(USER,b.id)){const removed=db.prepare('DELETE FROM reference_assets WHERE id=? AND user=? AND retained=0 AND origin_task_run IS NULL').run(b.id,USER);if(removed.changes)removeOriginal(root,b.id);}
    return {ok:true};
  });
  register('POST','/progress',async({USER,req})=>{
    const b=JSON.parse(await readBody(req,16384)),asset=getAsset(USER,b.id),doc=asset.document?JSON.parse(asset.document):null;
    const chapter=index(b.chapter,doc?doc.chapters.length-1:0),block=index(b.block,doc?doc.chapters[chapter].blocks.length-1:0);
    if(!getLink(USER,b.note_uid,b.id))fail('资料不属于当前书架。',404);
    const shelf=scope(USER,b.note_uid);
    db.prepare('UPDATE note_references SET chapter=?,block=? WHERE user=? AND bookshelf_uid=? AND reference_id=?').run(chapter,block,USER,shelf,b.id);return {ok:true};
  });
  function readable(USER,u,original=false){
    const row=getAsset(USER,u.searchParams.get('id'),original);
    if(u.searchParams.get('shared')==='1' && !getLink(USER,u.searchParams.get('note_uid'),row.id)?.shared)fail('资料尚未发送或已从当前笔记移除。',404);
    return row;
  }
  // Human reader only. Agent tools retain the bounded, chapter-based /read contract.
  register('GET','/document',({USER,u})=>{
    const row=readable(USER,u);
    return {reference:metadata(row),document:row.document?JSON.parse(row.document):null};
  });
  // Binary is fetched by our reader, not navigated as an active PDF document.
  // Authorization is identical to text reads, including explicit tool sharing.
  route('GET','/api/references/original',({USER,u,res})=>{
    try{
      const row=readable(USER,u,true);if(!['pdf','epub','zip'].includes(row.kind))fail('此接口仅提供 PDF、EPUB 或 ZIP 原件。');
      const bytes=originalBytes(row);if(!bytes)fail('资料原件不可用。',404);
      res.writeHead(200,{'Content-Type':row.kind==='pdf'?'application/pdf':row.kind==='zip'?'application/zip':'application/epub+zip','Content-Length':row.size,
        'Cache-Control':'private, no-store','Content-Disposition':'attachment; filename="reference.'+row.kind+'"',
        'X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'",'Cross-Origin-Resource-Policy':'same-origin'});
      return res.end(bytes);
    }catch(e){return json(res,e.status||400,{error:e.status?e.message:'资料读取失败。'});}
  });
  register('GET','/read',({USER,u})=>{
    const row=readable(USER,u),doc=row.document?JSON.parse(row.document):null;
    if(!doc)return {reference:metadata(row),image:true};
    const chapter=index(u.searchParams.get('chapter'),doc.chapters.length-1),c=doc.chapters[chapter];
    const offset=index(u.searchParams.get('offset'),c.blocks.length),limit=Math.min(200,Math.max(1,Number(u.searchParams.get('limit'))||200));
    const blocks=[];let size=0;
    /* 24K 是响应体积防爆线：超长块（表格/整章一体的导入）会单块超线，
       首块必须无条件带上，否则 offset 永远推进不了（next=offset 死循环） */
    for(let i=offset;i<c.blocks.length&&blocks.length<limit;i++){if(size+c.blocks[i].text.length>24000&&blocks.length)break;blocks.push({...c.blocks[i],index:i});size+=c.blocks[i].text.length;}
    return {reference:metadata(row),toc:doc.chapters.map((c,i)=>({index:i,title:c.title,blocks:c.blocks.length})),chapter,title:c.title,blocks,total:c.blocks.length,next:offset+blocks.length<c.blocks.length?offset+blocks.length:null,...(c.images?{images:c.images}: {})};
  });
  register('GET','/image',({USER,u})=>{
    const row=readable(USER,u,true);if(row.kind!=='image')fail('这份资料不是图片。');
    const bytes=originalBytes(row);if(!bytes)fail('资料原件不可用。',404);
    return {dataUrl:'data:'+row.mime+';base64,'+bytes.toString('base64')};
  });
  /* 资料内嵌插图按序取图（md 抓取图/docx 内嵌/ZIP 包内/EPUB）：文字阅读版的阅读器与
     agent read_reference 的 image_index 共用。zipPath 是 data URL 时直接回、包内路径时
     解原件取条目；与 zipImageDataUrl 同一安全约束（data 校验/条目存在性）。 */
  register('GET','/image-index',async({USER,u})=>{
    const row=readable(USER,u,true),doc=row.document?JSON.parse(row.document):null;
    if(!doc)fail('这份资料没有内嵌插图。',404);
    const chapter=index(u.searchParams.get('chapter'),doc.chapters.length-1),c=doc.chapters[chapter];
    const idx=index(u.searchParams.get('index'),(c.images||[]).length-1);
    const img=(c.images||[])[idx];
    if(!img||!img.zipPath)fail('插图序号超出范围。',404);
    if(img.zipPath.startsWith('data:'))return {dataUrl:img.zipPath,alt:img.alt};
    if(!['epub','zip'].includes(row.kind))fail('这份资料的插图不可取回。',404);
    /* reference-zip 是浏览器 ESM 模块；文件 URL 必须兼容 Windows 路径及特殊字符。 */
    const zipModule=await import(pathToFileURL(path.join(__dirname,'src','host','reference-zip.js')).href);
    const zipImageDataUrl=zipModule.zipImageDataUrl;
    try{
      const source=originalBytes(row);if(!source)fail('资料原件不可用。',404);
      const u8=new Uint8Array(source.buffer,source.byteOffset,source.length);
      return {dataUrl:await zipImageDataUrl(u8,img.zipPath),alt:img.alt};
    }catch(e){fail('插图读取失败：'+e.message,404);}
  });
  register('GET','/search',async({USER,u})=>{
    const uid=u.searchParams.get('note_uid');scope(USER,uid);
    const query=(u.searchParams.get('query')||'').trim();if(!query||query.length>200)fail('请输入 1 至 200 字的搜索词。');
    const shelf=scope(USER,uid);
    /* FTS 优先：只索引/查询块级文本，不逐份反序列化整个文档。 */
    if(refSearchReady&&query.length>=3){
      try{
        const rows=db.prepare(`SELECT reference_search.reference_id AS reference_id,reference_search.chapter AS chapter,reference_search.block AS block,
            reference_search.chapter_title AS chapter_title,reference_search.title AS title,
            CASE WHEN instr(lower(reference_search.text),lower(?))>0 THEN substr(reference_search.text,max(1,instr(lower(reference_search.text),lower(?))-100),400) ELSE reference_search.text END AS text
          FROM reference_search
          WHERE reference_search MATCH ? AND reference_search.user=?
            AND EXISTS(SELECT 1 FROM note_references n WHERE n.user=reference_search.user AND n.reference_id=reference_search.reference_id AND n.bookshelf_uid=? AND n.shared=1)
          ORDER BY rank LIMIT 20`).all(query,query,'"'+query.replace(/"/g,'""')+'"',USER,shelf);
        const matches=rows.map(row=>({id:row.reference_id,reference_id:row.reference_id,title:row.title,chapter:row.chapter,chapterTitle:row.chapter_title,block:row.block,text:row.text}));
        if(matches.length)return {matches,truncated:false};
        if(semanticReferences){
          try{
            const semantic=await semanticReferences(USER,query,{bookshelfUid:shelf,limit:8});
            if(semantic.length)return {matches:semantic.map(m=>({...m,reference_id:m.reference_id||m.id})),truncated:false,semantic:true};
          }catch(e){/* 语义失败回空——字面路径已 0 命中，不再额外报错 */}
        }
        return {matches:[],truncated:false};
      }catch(e){ console.warn('[references] FTS 查询失败，回落扫描：'+(e.message||e)); }
    }
    const rows=db.prepare('SELECT a.id,a.name,a.document FROM reference_assets a JOIN note_references n ON a.id=n.reference_id AND a.user=n.user WHERE n.user=? AND n.bookshelf_uid=? AND n.shared=1 AND a.document IS NOT NULL').iterate(USER,shelf),matches=[];
    for(const row of rows){const doc=JSON.parse(row.document);for(let ci=0;ci<doc.chapters.length;ci++){const c=doc.chapters[ci];for(let bi=0;bi<c.blocks.length;bi++){
      const at=c.blocks[bi].text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
      if(at>=0){matches.push({id:row.id,reference_id:row.id,title:doc.title,chapter:ci,chapterTitle:c.title,block:bi,text:c.blocks[bi].text.slice(Math.max(0,at-100),at+300)});if(matches.length>=20)return {matches,truncated:true};}
    }}}
    /* 字面 0 命中时回落语义检索（2026-10-08）：同义改写/语序变化字面必空（实测「马鞭打」
       在「拿马鞭子打了」原文 0 命中）。semanticReferences 由 embed 模块注入，
       返回同形状 {id,title,chapter,block,text}+score；失败安静回空不阻塞主路径。 */
    if(!matches.length&&semanticReferences){
      try{
        const semantic=await semanticReferences(USER,query,{bookshelfUid:shelf,limit:8});
        if(semantic.length)return {matches:semantic.map(m=>({...m,reference_id:m.reference_id||m.id})),truncated:false,semantic:true};
      }catch(e){/* 语义失败回空——字面路径已 0 命中，不再额外报错 */}
    }
    return {matches,truncated:false};
  });
}
module.exports={installReferences,validateDocument};
