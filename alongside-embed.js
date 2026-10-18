'use strict';
// 语义检索层：把每篇笔记每页的正文块切成片段，经 OpenAI 兼容 /embeddings 接口
// （默认 SiliconFlow Qwen/Qwen3-Embedding-0.6B，配置见 embedding.json）嵌入为向量，
// Float32 存 SQLite BLOB；检索在进程内做余弦相似度，不引入原生扩展。
// 设计约束：
//   - 本地优先：向量与片段文本都留在本机库；外部只外发片段明文给嵌入服务。
//   - 无密钥整体关闭：所有端点回 {enabled:false}，搜索回退 LIKE，绝不阻塞主路径。
//   - 机会式索引：不挂保存路径（写入口零风险）；查询前与周期 tick 把
//     notes.updated_at 落后的篇目补索引，单篇失败记入 meta、留下次重试。
//   - 密钥来源（优先级递减）：环境变量 ALONGSIDE_EMBED_API_KEY /
//     ALONGSIDE_EMBED_KEY_FILE > <root>/embedding.json 的 key/key_file。
//     密钥与 base 永不出现在任何 API 响应里。
const fs=require('node:fs');
const path=require('node:path');
const bad=(message,status=400)=>{const e=new Error(message);e.status=status;throw e;};
const DEFAULT_BASE='https://api.siliconflow.cn/v1';
const DEFAULT_MODEL='Qwen/Qwen3-Embedding-0.6B';
const CHUNK_TARGET=500,CHUNK_HARD=1100,TEXT_CAP=4000,BATCH=32,MIN_SCORE=0.22;
const localMs=s=>{const t=Date.parse(String(s||'').replace(' ','T'));return Number.isFinite(t)?t:0;};
// 密钥文件支持 KEY=VALUE 行（如 siliconflow.env 的 QMD_OPENAI_API_KEY=…）或整文件即密钥。
function readKeyFile(file){
  let raw='';try{raw=fs.readFileSync(file,'utf8');}catch{return '';}
  const lines=raw.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const pairs=lines.filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(i+1).trim()];}).filter(p=>p[1]);
  const hit=pairs.find(([k])=>/API_KEY/i.test(k))||pairs.find(([k])=>/KEY/i.test(k));
  return hit?hit[1]:(lines[0]&&lines[0].length>=20&&!lines[0].includes('=')?lines[0]:'');
}
function resolveConfig(root,env=process.env){
  const cfg={base:DEFAULT_BASE,model:DEFAULT_MODEL,key:'',keyFile:''};
  try{
    const f=JSON.parse(fs.readFileSync(path.join(String(root||'.'),'embedding.json'),'utf8'));
    if(typeof f.base==='string'&&f.base.trim())cfg.base=f.base.trim().replace(/\/+$/,'');
    if(typeof f.model==='string'&&f.model.trim())cfg.model=f.model.trim();
    if(typeof f.key==='string')cfg.key=f.key.trim();
    if(typeof f.key_file==='string')cfg.keyFile=f.key_file.trim();
  }catch{}
  if(env.ALONGSIDE_EMBED_BASE)cfg.base=String(env.ALONGSIDE_EMBED_BASE).replace(/\/+$/,'');
  if(env.ALONGSIDE_EMBED_MODEL)cfg.model=String(env.ALONGSIDE_EMBED_MODEL);
  if(env.ALONGSIDE_EMBED_API_KEY)cfg.key=String(env.ALONGSIDE_EMBED_API_KEY).trim();
  /* 文档化优先级递减：KEY_FILE 只在无已解析密钥时才读——否则文件缺失/空读会把
     已就绪的 API_KEY 静默清空，语义检索无声降级为 LIKE */
  if(!cfg.key&&env.ALONGSIDE_EMBED_KEY_FILE)cfg.key=readKeyFile(env.ALONGSIDE_EMBED_KEY_FILE);
  if(!cfg.key&&cfg.keyFile)cfg.key=readKeyFile(cfg.keyFile);
  cfg.enabled=cfg.key.length>=20;
  return cfg;
}
/* ---- BlockNote JSON → 纯文本片段（服务端自己的轻量抽取，只喂嵌入与摘要，不参与序列化契约） ---- */
function inlineText(content){
  if(typeof content==='string')return content;
  if(!Array.isArray(content))return '';
  let out='';
  for(const c of content){
    if(!c||typeof c!=='object')continue;
    if(typeof c.text==='string')out+=c.text;
    else if(Array.isArray(c.content))out+=inlineText(c.content);
    else if(typeof c.value==='string')out+=c.value;
  }
  return out;
}
function tableText(content){
  const rows=content&&Array.isArray(content.rows)?content.rows:[];
  return rows.map(r=>(Array.isArray(r)?r:[]).map(cell=>typeof cell==='string'?cell:inlineText(Array.isArray(cell)?cell:[cell])).join(' ')).filter(Boolean).join('\n');
}
function blockText(b){
  if(!b||typeof b!=='object')return '';
  const p=b.props||{};
  if(['image','video','audio','file'].includes(b.type))return String(p.caption||p.name||'');
  if(b.type==='divider')return '';
  let t=b.type==='table'?tableText(b.content):inlineText(b.content);
  if(!t&&typeof b.content==='string')t=b.content; // mindmap/diagram 自持源码
  return t.trim();
}
function extractUnits(json){ // → [{id,text,heading}] 深度优先（列表子块跟随父块语境）
  let doc=null;try{doc=typeof json==='string'?JSON.parse(json):json;}catch{return [];}
  const units=[];
  const walk=(arr,depth)=>{
    for(const b of Array.isArray(arr)?arr:[]){
      if(!b||typeof b!=='object'||!b.id||depth>6)continue;
      const text=blockText(b);
      if(text)units.push({id:String(b.id),text,heading:b.type==='heading'});
      if(Array.isArray(b.children))walk(b.children,depth+1);
    }
  };
  walk(doc&&Array.isArray(doc.blocks)?doc.blocks:[],0);
  return units;
}
/* 相邻小段合并成片段（标题必起新段），超长硬切；锚定片段首个块 id，供前端跳转。 */
function chunkUnits(units){
  const chunks=[];let cur=null;
  const flush=()=>{if(cur&&cur.text.trim())chunks.push({anchorId:cur.anchorId,ord:chunks.length,text:cur.text.trim().slice(0,TEXT_CAP)});cur=null;};
  for(const u of units){
    const pieces=[];
    for(let i=0;i<u.text.length;i+=CHUNK_HARD)pieces.push(u.text.slice(i,i+CHUNK_HARD));
    for(let pi=0;pi<pieces.length;pi++){
      const piece=(pi?pieces[pi-1].slice(-6)+'…':'')+pieces[pi]; // 续片带少量上文避免孤立歧义
      if(u.heading&&cur)flush();
      if(!cur)cur={anchorId:u.id,text:piece};
      else if(cur.text.length+piece.length+1>CHUNK_HARD){flush();cur={anchorId:u.id,text:piece};}
      else cur.text+=' '+piece;
      if(cur.text.length>=CHUNK_TARGET&&!u.heading)flush();
    }
  }
  flush();
  return chunks;
}
/* 旧笔记兜底：content_json 缺失或解析失败时按空行切 content_md；
   没有块 id 可锚（anchorId=''），语义搜索照常可用，只是前端不能跳块。 */
function chunkUnitsFromMd(md){
  const paras=String(md||'').split(/\n{2,}/).map(s=>s.trim()).filter(Boolean);
  const chunks=[];let cur=null;
  const flush=()=>{if(cur&&cur.text.trim())chunks.push({anchorId:'',ord:chunks.length,text:cur.text.trim().slice(0,TEXT_CAP)});cur=null;};
  for(const p of paras){
    if(!cur)cur={text:p};
    else if(cur.text.length+p.length+1>CHUNK_HARD){flush();cur={text:p};}
    else cur.text+=' '+p;
    if(cur.text.length>=CHUNK_TARGET)flush();
  }
  flush();
  return chunks;
}
function cosine(a,b){
  let dot=0,na=0,nb=0;
  const n=Math.min(a.length,b.length);
  for(let i=0;i<n;i++){dot+=a[i]*b[i];na+=a[i]*a[i];nb+=b[i]*b[i];}
  const d=Math.sqrt(na)*Math.sqrt(nb);return d?dot/d:0;
}
function toVec(blob,dim){
  if(!blob||!dim)return null;
  try{return new Float32Array(blob.buffer.slice(blob.byteOffset,blob.byteOffset+dim*4));}catch{return null;}
}
const normOf=v=>{let s=0;for(let i=0;i<v.length;i++)s+=v[i]*v[i];return Math.sqrt(s)||0;};
/* Vector decoding/norms are cached per user and transactional revision.
   SQLite triggers track INSERT/UPDATE/DELETE, including writes from other
   connections; count/max(rowid) cannot detect updates or rowid reuse. */
function vectorCache(loadRows,fingerprint){
  let cached=null;
  return user=>{
    const fp=fingerprint(user),key=JSON.stringify([user,fp.revision]);
    if(cached&&cached.key===key)return cached.rows;
    const rows=loadRows(user);
    cached={key,rows};
    return rows;
  };
}
/* ---- 嵌入客户端：批量、重试、4xx（非 429）不重试 ---- */
async function embedTexts(cfg,http,texts,{signal,beforeRequest,timeoutMs=60000,attempts=3}={}){
  const out=[];
  for(let i=0;i<texts.length;i+=BATCH){
    const slice=texts.slice(i,i+BATCH).map(t=>String(t).slice(0,TEXT_CAP));
    let last=null;
    for(let attempt=0;attempt<attempts;attempt++){
      signal?.throwIfAborted();
      beforeRequest?.();
      try{
        const res=await http(cfg.base+'/embeddings',{method:'POST',
          headers:{'Content-Type':'application/json','Authorization':'Bearer '+cfg.key},
          body:JSON.stringify({model:cfg.model,input:slice,encoding_format:'float'}),
          signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs)});
        if(!res.ok){
          const err=new Error('embeddings HTTP '+res.status);
          if(res.status>=400&&res.status<500&&res.status!==429){last=err;break;}
          last=err;throw err;
        }
        const data=await res.json();
        const arr=data&&Array.isArray(data.data)?data.data:null;
        if(!arr||arr.length!==slice.length||arr.some(d=>!Array.isArray(d?.embedding)||!d.embedding.length))
          throw new Error('嵌入响应格式无效');
        for(const d of arr)out.push(Float32Array.from(d.embedding));
        last=null;break;
      }catch(e){signal?.throwIfAborted();last=e;if(attempt<attempts-1)await new Promise(r=>setTimeout(r,800*(attempt+1)));}
    }
    if(last)throw last;
  }
  return out;
}
function installEmbed({db,route,readBody,json,root,log=()=>{},now=Date.now,interval=90000,fetchImpl}){
  const cfg=resolveConfig(root);
  const http=fetchImpl||( (u,o)=>fetch(u,o));
  const client=(texts,options)=>embedTexts(cfg,http,texts,options);
  db.exec(`CREATE TABLE IF NOT EXISTS note_embed_chunks(
    user TEXT NOT NULL,note_uid TEXT NOT NULL,page_id TEXT NOT NULL,
    block_id TEXT NOT NULL,ord INTEGER NOT NULL,
    text TEXT NOT NULL,hash TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',vec BLOB,dim INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user,note_uid,page_id,block_id,ord));
    CREATE TABLE IF NOT EXISTS note_embed_meta(
    user TEXT NOT NULL,note_uid TEXT NOT NULL,indexed_at INTEGER NOT NULL,
    model TEXT NOT NULL DEFAULT '',chunks INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',last_seq INTEGER NOT NULL DEFAULT 0,
    updated_mark TEXT NOT NULL DEFAULT '',PRIMARY KEY(user,note_uid));`);
  if(!db.prepare('PRAGMA table_info(note_embed_meta)').all().some(c=>c.name==='last_seq'))
    db.exec('ALTER TABLE note_embed_meta ADD COLUMN last_seq INTEGER NOT NULL DEFAULT 0');
  if(!db.prepare('PRAGMA table_info(note_embed_meta)').all().some(c=>c.name==='updated_mark'))
    db.exec("ALTER TABLE note_embed_meta ADD COLUMN updated_mark TEXT NOT NULL DEFAULT ''");
  /* ---- 参考资料语义索引（2026-10-08）：字面 /search 对同义改写无能为力（实测：
     金瓶梅搜「马鞭打」0 命中，原文是「拿马鞭子打了二三十下」）。把 shared 参考
     资料的 document 章节/块也嵌入，0 命中时回落语义。资料 document 静态（导入后
     不变）：无 stale 双信号，按「未索引/模型不同」判定，大文档分批机会式推进。 ---- */
  db.exec(`CREATE TABLE IF NOT EXISTS ref_embed_chunks(
    user TEXT NOT NULL,reference_id TEXT NOT NULL,chapter INTEGER NOT NULL,
    block INTEGER NOT NULL,ord INTEGER NOT NULL,
    text TEXT NOT NULL,hash TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',vec BLOB,dim INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user,reference_id,chapter,block,ord));
    CREATE TABLE IF NOT EXISTS ref_embed_meta(
    user TEXT NOT NULL,reference_id TEXT NOT NULL,indexed_at INTEGER NOT NULL,
    model TEXT NOT NULL DEFAULT '',chunks INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',PRIMARY KEY(user,reference_id));`);
  for(const [table] of [['note_embed_chunks'],['ref_embed_chunks']])
    if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name==='model'))
      db.exec(`ALTER TABLE ${table} ADD COLUMN model TEXT NOT NULL DEFAULT ''`);
  db.exec(`CREATE TABLE IF NOT EXISTS embed_cache_revisions(
    kind TEXT NOT NULL,user TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(kind,user));`);
  for(const [kind,table]of [['note','note_embed_chunks'],['ref','ref_embed_chunks']]){
    for(const op of ['INSERT','DELETE','UPDATE']){
      const aliases=op==='UPDATE'?['OLD','NEW']:[op==='DELETE'?'OLD':'NEW'];
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_cache_${op.toLowerCase()} AFTER ${op} ON ${table} BEGIN
        ${aliases.map(alias=>`INSERT INTO embed_cache_revisions(kind,user,revision) VALUES('${kind}',${alias}.user,1)
          ON CONFLICT(kind,user) DO UPDATE SET revision=revision+1;`).join('\n')}
        END;`);
    }
  }
  const cacheRevision=db.prepare('SELECT revision FROM embed_cache_revisions WHERE kind=? AND user=?');
  const hasRefAssets=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='reference_assets'").get();
  /* 单篇资料索引：章节/块展平 → 复用 notes 的分块节奏（CHUNK_TARGET 聚合），
     按 hash 复用旧向量，整篇替换。参考资料无页概念，坐标直接用章节/块号。 */
  async function indexReference(user,refId){
    const row=db.prepare('SELECT document FROM reference_assets WHERE user=? AND id=?').get(user,refId);
    if(!row||!row.document)bad('资料不存在或无可检索文本。',404);
    let doc;try{doc=JSON.parse(row.document);}catch{bad('资料文本解析失败。',400);}
    const units=[];
    for(let ci=0;ci<(doc.chapters||[]).length;ci++){
      const blocks=(doc.chapters[ci].blocks||[]);
      for(let bi=0;bi<blocks.length;bi++){
        const text=String(blocks[bi].text||'').trim();
        if(text)units.push({chapter:ci,block:bi,text});
      }
    }
    if(!units.length)return {chunks:0,embedded:0};
    /* 块聚合到 CHUNK_TARGET 节奏：连续小块合并，超 CHUNK_HARD 切开（与 chunkUnits 一致）。
       章界强制切新段：跨章合并会污染坐标（chapter/block 归属失真）。 */
    const chunks=[];let cur=null;
    const flush=()=>{if(cur&&cur.text.trim())chunks.push({...cur,ord:chunks.length,text:cur.text.trim().slice(0,TEXT_CAP)});cur=null;};
    for(const u of units){
      if(cur&&cur.chapter!==u.chapter)flush();
      if(!cur){cur={...u};}
      else if(cur.text.length+u.text.length+1>CHUNK_HARD){flush();cur={...u};}
      else cur.text+=' '+u.text;
      if(cur.text.length>=CHUNK_TARGET)flush();
    }
    flush();
    for(const c of chunks)c.hash=hashOf(c.text);
    const old=db.prepare('SELECT hash,vec,dim FROM ref_embed_chunks WHERE user=? AND reference_id=? AND model=?').all(user,refId,cfg.model);
    const reuse=new Map();for(const o of old)if(!reuse.has(o.hash)&&o.vec)reuse.set(o.hash,{vec:o.vec,dim:o.dim});
    const missing=chunks.filter(c=>!reuse.has(c.hash));
    let vecs=[];
    if(missing.length){vecs=await client(missing.map(c=>c.text));}
    const vi={i:0};
    const vecFor=c=>{const r=reuse.get(c.hash);if(r)return r;const v=vecs[vi.i++];return v?{vec:Buffer.from(v.buffer,v.byteOffset,v.byteLength),dim:v.length}:null;};
    const ins=db.prepare('INSERT OR IGNORE INTO ref_embed_chunks(user,reference_id,chapter,block,ord,text,hash,model,vec,dim) VALUES(?,?,?,?,?,?,?,?,?,?)');
    db.exec('BEGIN');
    try{
      db.prepare('DELETE FROM ref_embed_chunks WHERE user=? AND reference_id=?').run(user,refId);
      for(const c of chunks){
        const v=vecFor(c);
        if(v)ins.run(user,refId,c.chapter,c.block,c.ord,c.text,c.hash,cfg.model,v.vec,v.dim);
      }
      db.prepare(`INSERT INTO ref_embed_meta(user,reference_id,indexed_at,model,chunks,error) VALUES(?,?,?,?,?,'')
        ON CONFLICT(user,reference_id) DO UPDATE SET indexed_at=excluded.indexed_at,model=excluded.model,chunks=excluded.chunks,error=''`)
        .run(user,refId,now(),cfg.model,chunks.length);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    return {chunks:chunks.length,embedded:vecs.length};
  }
  /* 待索引的 shared 资料：书架范围内、从未索引过或模型不同。大文档分批：按
     estimate 体量升序（小文档先完成，大书后台慢慢补），budget 控单轮批次。 */
  const staleRefs=(user,limit)=>{
    if(!hasRefAssets())return [];
    return db.prepare(`SELECT a.id,a.size FROM reference_assets a
      JOIN note_references nr ON nr.user=a.user AND nr.reference_id=a.id AND nr.shared=1 AND nr.bookshelf_uid<>''
      LEFT JOIN ref_embed_meta m ON m.user=a.user AND m.reference_id=a.id
      WHERE a.user=? AND a.document IS NOT NULL AND (m.indexed_at IS NULL OR m.model<>?)
      GROUP BY a.id ORDER BY a.size ASC LIMIT ?`).all(user,cfg.model,limit).map(r=>r.id);
  };
  let refIndexing=false;
  async function ensureFreshRefs(user,{budget=2}={}){
    if(!cfg.enabled||refIndexing)return {indexed:0,failed:0};
    refIndexing=true;
    let indexed=0,failed=0;
    try{
      for(const refId of staleRefs(user,budget)){
        try{await indexReference(user,refId);indexed++;}
        catch(e){failed++;log('[embed] 资料索引失败',refId,e?.message);
          try{db.prepare('UPDATE ref_embed_meta SET indexed_at=?,error=? WHERE user=? AND reference_id=?').run(now(),String(e?.message||e).slice(0,300),user,refId);}catch{}}
      }
    }finally{refIndexing=false;}
    return {indexed,failed};
  }
  /* 检索缓存实例：缓存行不含 text/标题（按 top-K 回查），笔记存在性用 live 集合每次
     查询时新鲜校验——笔记删除/改名即时反映，与旧 JOIN 语义一致。 */
  const noteVecCache=vectorCache(
    user=>db.prepare('SELECT note_uid,page_id,block_id,ord,vec,dim FROM note_embed_chunks WHERE user=?').all(user)
      .map(r=>{const v=toVec(r.vec,r.dim);return {note_uid:r.note_uid,page_id:r.page_id,block_id:r.block_id,ord:r.ord,dim:r.dim,vec:v,norm:v?normOf(v):0};})
      .filter(r=>r.vec),
    user=>cacheRevision.get('note',user)||{revision:0});
  const refVecCache=vectorCache(
    user=>db.prepare('SELECT reference_id,chapter,block,ord,vec,dim FROM ref_embed_chunks WHERE user=?').all(user)
      .map(r=>{const v=toVec(r.vec,r.dim);return {reference_id:r.reference_id,chapter:r.chapter,block:r.block,ord:r.ord,dim:r.dim,vec:v,norm:v?normOf(v):0};})
      .filter(r=>r.vec),
    user=>cacheRevision.get('ref',user)||{revision:0});
  const bestScore=(vecs,qn,r)=>{
    /* 维度不匹配的行直接跳过：换模型后新旧维度混存期间，截断会算出
       静默错误的相似度并可混过 MIN_SCORE 污染结果 */
    let score=0;
    for(let qi=0;qi<vecs.length;qi++){
      const q=vecs[qi];
      if(q.length!==r.dim||!qn[qi]||!r.norm)continue;
      let dot=0;const v=r.vec;
      for(let i=0;i<q.length;i++)dot+=q[i]*v[i];
      const s=dot/(qn[qi]*r.norm);
      if(s>score)score=s;
    }
    return score;
  };
  /* 参考资料语义检索：同一书架 scope（与 /search 的字面范围一致），返回 /search
     兼容形状（id/title/chapter/chapterTitle/block/text + score），调用方零改造。 */
  function searchRefChunks(user,vecs,{bookshelfUid='',limit=8}={}){
    if(!vecs.length)return [];
    const scope=new Set(db.prepare(`SELECT DISTINCT nr.reference_id FROM note_references nr
      WHERE nr.user=? AND nr.shared=1 AND nr.bookshelf_uid<>'' ${bookshelfUid?'AND nr.bookshelf_uid=?':''}`)
      .all(...(bookshelfUid?[user,bookshelfUid]:[user])).map(r=>r.reference_id));
    const rows=refVecCache(user),qn=vecs.map(normOf),scored=[];
    for(const r of rows){
      if(!scope.has(r.reference_id))continue;
      const score=bestScore(vecs,qn,r);
      if(score>=MIN_SCORE)scored.push({reference_id:r.reference_id,chapter:r.chapter,block:r.block,ord:r.ord,score});
    }
    scored.sort((a,b)=>b.score-a.score);
    return scored.slice(0,limit).map(hit=>{
      const row=db.prepare('SELECT c.text,a.name AS ref_name FROM ref_embed_chunks c JOIN reference_assets a ON a.user=c.user AND a.id=c.reference_id WHERE c.user=? AND c.reference_id=? AND c.chapter=? AND c.block=? AND c.ord=?').get(user,hit.reference_id,hit.chapter,hit.block,hit.ord);
      return row?{id:hit.reference_id,title:row.ref_name||'',chapter:hit.chapter,
        chapterTitle:'',block:hit.block,text:String(row.text||'').slice(0,300),score:Number(hit.score.toFixed(4))}:null;
    }).filter(Boolean);
  }
  /* 给 /search 的回落入口：字面 0 命中时调用。安静降级（失败回空），并顺手
     触发小步索引让未索引资料逐步就绪。 */
  const semanticReferences=async(user,q,{bookshelfUid='',limit=8}={})=>{
    if(!cfg.enabled)return [];
    try{
      const vecs=await client([String(q||'').slice(0,800)]);
      const hits=searchRefChunks(user,vecs,{bookshelfUid,limit});
      if(!hits.length)ensureFreshRefs(user,{budget:1}).catch(()=>{});
      return hits;
    }catch(e){log('[embed] 资料语义检索失败',e?.message);return [];}
  };
  const hasTables=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='notes'").get();
  const pagesOf=(user,uid)=>{
    const n=db.prepare('SELECT content_json,content_md FROM notes WHERE user=? AND note_uid=?').get(user,uid);
    if(!n)return null;
    const list=[{page_id:'page-1',content_json:n.content_json,content_md:n.content_md}];
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_pages'").get())
      for(const p of db.prepare('SELECT page_id,content_json,content_md FROM note_pages WHERE user=? AND note_uid=? ORDER BY position').all(user,uid))list.push(p);
    return list;
  };
  const hashOf=t=>{const h=require('node:crypto').createHash('sha256');h.update(String(t));return h.digest('hex').slice(0,24);};
  /* 单篇索引：逐页抽取→切片→按 hash 复用旧向量，只对变化片段重新嵌入，整页替换。 */
  async function indexNote(user,uid){
    const pages=pagesOf(user,uid);
    if(!pages)bad('笔记不存在。',404);
    let chunks=[],embedded=0;
    for(const page of pages){
      const fresh=chunkUnits(extractUnits(page.content_json)).map(c=>({...c,hash:hashOf(c.text)}));
      if(!fresh.length&&page.content_md)for(const c of chunkUnitsFromMd(page.content_md))fresh.push({...c,hash:hashOf(c.text)});
      const old=db.prepare('SELECT hash,vec,dim FROM note_embed_chunks WHERE user=? AND note_uid=? AND page_id=? AND model=?').all(user,uid,page.page_id,cfg.model);
      const reuse=new Map();for(const o of old)if(!reuse.has(o.hash)&&o.vec)reuse.set(o.hash,{vec:o.vec,dim:o.dim});
      const missing=fresh.filter(c=>!reuse.has(c.hash));
      let vecs=[];
      if(missing.length){vecs=await client(missing.map(c=>c.text));embedded+=vecs.length;}
      const vi={i:0};
      const vecFor=c=>{const r=reuse.get(c.hash);if(r)return r;const v=vecs[vi.i++];return v?{vec:Buffer.from(v.buffer,v.byteOffset,v.byteLength),dim:v.length}:null;};
      /* 删旧与插新同事务：DELETE 在 autocommit 里先跑时，崩溃/插入失败会留下零/半页向量，
         meta 又未更新——已付费的旧向量永久丢失且检索静默漏页 */
      const ins=db.prepare('INSERT OR IGNORE INTO note_embed_chunks(user,note_uid,page_id,block_id,ord,text,hash,model,vec,dim) VALUES(?,?,?,?,?,?,?,?,?,?)');
      db.exec('BEGIN');
      try{
        db.prepare('DELETE FROM note_embed_chunks WHERE user=? AND note_uid=? AND page_id=?').run(user,uid,page.page_id);
        for(const c of fresh){
          const v=vecFor(c);
          if(v)ins.run(user,uid,page.page_id,c.anchorId,c.ord,c.text,c.hash,cfg.model,v.vec,v.dim);
        }
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
      chunks=chunks.concat(fresh);
    }
    db.prepare(`INSERT INTO note_embed_meta(user,note_uid,indexed_at,model,chunks,error,last_seq,updated_mark) VALUES(?,?,?,?,?,'',?,?)
      ON CONFLICT(user,note_uid) DO UPDATE SET indexed_at=excluded.indexed_at,model=excluded.model,chunks=excluded.chunks,error='',last_seq=excluded.last_seq,updated_mark=excluded.updated_mark`)
      .run(user,uid,now(),cfg.model,chunks.length,headSeq(user,uid),db.prepare('SELECT updated_at FROM notes WHERE user=? AND note_uid=?').get(user,uid)?.updated_at||'');
    return {chunks:chunks.length,embedded};
  }
  /* 过期双信号：①修订账本 seq（客户端保存后必入账，单调递增）；
     ②updated_at 精确字符串比对（兜住不入账的标题/页操作写入；同秒内的
     纯内容改动由 ①兜住）。 */
  const hasRevisions=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_revisions'").get();
  const headSeq=(user,uid)=>hasRevisions()
    ?(db.prepare('SELECT max(seq) s FROM note_revisions WHERE user=? AND note_uid=?').get(user,uid)?.s||0):0;
  /* 过期篇目：从未索引过、模型换过、或双信号任一超前。 */
  const staleNotes=(user,limit)=>{
    if(!hasTables())return [];
    const rows=db.prepare(`SELECT n.note_uid AS note_uid,n.updated_at AS updated_at,m.indexed_at AS indexed_at,m.model AS model,m.last_seq AS last_seq,m.updated_mark AS updated_mark
      FROM notes n LEFT JOIN note_embed_meta m ON m.user=n.user AND m.note_uid=n.note_uid WHERE n.user=?`).all(user);
    const out=rows.filter(r=>!r.indexed_at||r.model!==cfg.model
      ||String(r.updated_at||'')!==String(r.updated_mark||'')
      ||(hasRevisions()?headSeq(user,r.note_uid)>(r.last_seq||0):false));
    out.sort((a,b)=>localMs(b.updated_at)-localMs(a.updated_at));
    return out.slice(0,limit).map(r=>r.note_uid);
  };
  let indexing=false;
  async function ensureFresh(user,{budget=3}={}){
    if(!cfg.enabled||indexing)return {indexed:0,failed:0};
    indexing=true;
    let indexed=0,failed=0;
    try{
      for(const uid of staleNotes(user,budget)){
        try{await indexNote(user,uid);indexed++;}
        catch(e){failed++;log('[embed] 索引失败',uid,e?.message);
          try{db.prepare('UPDATE note_embed_meta SET indexed_at=?,error=? WHERE user=? AND note_uid=?').run(now(),String(e?.message||e).slice(0,300),user,uid);}catch{}}
      }
    }finally{indexing=false;}
    return {indexed,failed};
  }
  /* 向量检索：载入用户全部片段的解码缓存（本地个人库量级），得分=对查询向量组的最大余弦。 */
  function searchChunks(user,vecs,{noteUid='',excludeNoteUid='',excludeKeys=[],limit=8}={}){
    if(!vecs.length)return [];
    const live=new Set(db.prepare('SELECT note_uid FROM notes WHERE user=?').all(user).map(r=>r.note_uid));
    const rows=noteVecCache(user),qn=vecs.map(normOf);
    const exclude=new Set(excludeKeys.map(k=>k.page_id+'|'+k.block_id));
    const scored=[];
    for(const r of rows){
      if(!live.has(r.note_uid))continue;
      if(noteUid&&r.note_uid!==noteUid)continue;
      if(excludeNoteUid&&r.note_uid===excludeNoteUid)continue;
      if(exclude.has(r.page_id+'|'+r.block_id))continue;
      const score=bestScore(vecs,qn,r);
      if(score>=MIN_SCORE)scored.push({...r,score});
    }
    scored.sort((a,b)=>b.score-a.score);
    return scored.slice(0,limit).map(hit=>{
      const row=db.prepare('SELECT c.text,n.title AS note_title,p.title AS page_title,p.position AS page_position FROM note_embed_chunks c JOIN notes n ON n.user=c.user AND n.note_uid=c.note_uid LEFT JOIN note_pages p ON p.user=c.user AND p.note_uid=c.note_uid AND p.page_id=c.page_id WHERE c.user=? AND c.note_uid=? AND c.page_id=? AND c.block_id=? AND c.ord=?').get(user,hit.note_uid,hit.page_id,hit.block_id,hit.ord);
      return row?{note_uid:hit.note_uid,page_id:hit.page_id,block_id:hit.block_id,
        score:Number(hit.score.toFixed(4)),snippet:String(row.text||'').slice(0,300),
        note_title:row.note_title||'',page_title:row.page_title||'',page:row.page_position||1}:null;
    }).filter(Boolean);
  }
  /* 给 ferment 与 /api/notes/search 的内部入口：任何失败都安静降级为空结果。 */
  const bounded=ms=>new Promise(r=>{const t=setTimeout(()=>r(),ms);t.unref?.();});
  const semantic=async(user,q,{excludeNoteUid='',excludeKeys=[],noteUid='',limit=6}={})=>{
    if(!cfg.enabled)return [];
    try{
      /* 补索引与检索解耦：最多等 3 秒（常见无过期或单批重嵌内即可完成），
         超时不阻塞检索；后台 tick 会继续把索引补齐，下次检索即可命中。 */
      await Promise.race([ensureFresh(user,{budget:2}),bounded(3000)]);
      const vecs=await client([String(q||'').slice(0,800)]);
      return searchChunks(user,vecs,{noteUid,excludeNoteUid,excludeKeys,limit});
    }catch(e){log('[embed] 语义检索失败',e?.message);return [];}
  };
  const reg=(method,path,fn)=>route(method,path,async ctx=>{ctx.res.setHeader('Cache-Control','no-store');
    try{return json(ctx.res,200,await fn(ctx));}
    catch(e){if(!e.status)log('[embed] 端点异常',method,path,e?.stack||e?.message||e);
      return json(ctx.res,e.status||400,{error:e.status?e.message:'嵌入检索操作失败，请重试。'});}});
  reg('GET','/api/embed/status',({USER})=>{
    const chunks=db.prepare('SELECT count(*) c FROM note_embed_chunks WHERE user=?').get(USER)?.c||0;
    const notes=db.prepare('SELECT count(*) c FROM notes WHERE user=?').get(USER)?.c||0;
    const indexed=db.prepare("SELECT count(*) c FROM note_embed_meta WHERE user=? AND error=''").get(USER)?.c||0;
    return {enabled:cfg.enabled,model:cfg.enabled?cfg.model:'',chunks,notes,indexed,
      stale:staleNotes(USER,1000).length};
  });
  reg('POST','/api/embed/reindex',async({USER,req})=>{
    if(!cfg.enabled)bad('未配置嵌入模型（embedding.json 缺少密钥），语义检索不可用。',409);
    const b=JSON.parse(await readBody(req,4096)||'{}');
    const uid=String(b.note_uid||'');
    if(!uid)bad('需要 note_uid。');
    if(!db.prepare('SELECT 1 FROM notes WHERE user=? AND note_uid=?').get(USER,uid))bad('笔记不存在。',404);
    const pages=pagesOf(USER,uid).length;
    /* 手动重建与后台机会式索引同用 indexing 闸：indexNote 内部多 await，
     两条路径并发会双花嵌入 API 并产生暂时性的空/重向量状态 */
    if(indexing)bad('嵌入索引正在进行，请稍后再试。',409);
    indexing=true;
    let out;
    try{ out=await indexNote(USER,uid); }finally{ indexing=false; }
    return {ok:true,...out,pages};
  });
  reg('POST','/api/search/semantic',async({USER,req})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    const q=typeof b.q==='string'?b.q.trim().slice(0,400):'';
    if(!q)bad('需要搜索词。');
    if(!cfg.enabled)return {enabled:false,results:[]};
    const results=await semantic(USER,q,{noteUid:typeof b.note_uid==='string'?b.note_uid:'',
      limit:Math.min(Number(b.limit)||8,20)});
    return {enabled:true,results};
  });
  reg('POST','/api/related',async({USER,req})=>{
    const b=JSON.parse(await readBody(req,65536)||'{}');
    const uid=String(b.note_uid||''),pageId=String(b.page_id||'page-1');
    const texts=Array.isArray(b.texts)?b.texts.filter(t=>t&&typeof t.text==='string'&&t.text.trim()).slice(0,8):[];
    if(!texts.length)bad('需要至少一段正文文本。');
    if(!cfg.enabled)return {enabled:false,results:[]};
    await Promise.race([ensureFresh(USER,{budget:2}),bounded(3000)]);
    const vecs=await client(texts.map(t=>String(t.text).slice(0,800)));
    const results=searchChunks(USER,vecs,{excludeKeys:texts.map(t=>({page_id:pageId,block_id:String(t.id||'')})),
      limit:Math.min(Number(b.limit)||8,20)});
    return {enabled:true,results};
  });
  /* 跨笔记旧想法回访：默认用本篇标题+开头作查询，召回其他笔记里意思相近的旧段落。
     陪伴者工具 recall_related 与本端点同源；排除本篇，聚焦跨笔记连续性。 */
  reg('POST','/api/recall-related',async({USER,req})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    const uid=String(b.note_uid||'');
    if(!uid)bad('需要 note_uid。');
    if(!cfg.enabled)return {enabled:false,results:[]};
    const cols=columnsOf('notes');
    const n=db.prepare('SELECT title,content_md'+(cols.has('current_page_id')?',current_page_id':'')+' FROM notes WHERE user=? AND note_uid=?').get(USER,uid);
    if(!n)bad('笔记不存在。',404);
    /* 1.5.1 正文可分多页：只拿 notes.content_md 会让「以当前页为上下文」的回访
       退化成第 1 页内容。优先请求指定的页，其次会话当前页，最后回首页。 */
    let pageMd='';
    const wantPage=typeof b.page_id==='string'&&b.page_id?String(b.page_id).slice(0,100):String(n.current_page_id||'');
    if(wantPage&&wantPage!=='page-1'&&hasMessageTable('note_pages')){
      const p=db.prepare('SELECT content_md FROM note_pages WHERE user=? AND note_uid=? AND page_id=?').get(USER,uid,wantPage);
      if(p)pageMd=String(p.content_md||'');
    }
    if(!pageMd)pageMd=String(n.content_md||'');
    const q=typeof b.q==='string'&&b.q.trim()?b.q.trim().slice(0,400):(String(n.title||'')+' '+pageMd.slice(0,300)).trim();
    const results=await semantic(USER,q,{excludeNoteUid:uid,limit:Math.min(Number(b.limit)||8,20)});
    return {enabled:true,results};
  });
  /* Conversation recall is an opt-in query path, separate from note/reference vectors.
     Historical user words are clues, never inferred companion facts. No background
     work or transaction survives an await; one gate covers indexing and rebuilds. */
  db.exec(`CREATE TABLE IF NOT EXISTS message_semantic_preferences(
    user TEXT NOT NULL,bookshelf_uid TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user,bookshelf_uid));
    CREATE TABLE IF NOT EXISTS message_embed_chunks(
    user TEXT NOT NULL,bookshelf_uid TEXT NOT NULL,message_id INTEGER NOT NULL,
    session TEXT NOT NULL,turn_id TEXT,created_at TEXT,text TEXT NOT NULL,
    ord INTEGER NOT NULL,hash TEXT NOT NULL,model TEXT NOT NULL,vec BLOB,dim INTEGER NOT NULL,
    PRIMARY KEY(user,bookshelf_uid,message_id,ord));
    CREATE TABLE IF NOT EXISTS message_embed_meta(
    user TEXT NOT NULL,bookshelf_uid TEXT NOT NULL,message_id INTEGER NOT NULL,
    hash TEXT NOT NULL,model TEXT NOT NULL,indexed_at INTEGER NOT NULL,chunks INTEGER NOT NULL,
    PRIMARY KEY(user,bookshelf_uid,message_id));`);
  const hasMessageTable=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const columnsOf=name=>new Set(db.prepare(`PRAGMA table_info(${name})`).all().map(c=>c.name));
  if(hasMessageTable('messages')&&['id','user'].every(c=>columnsOf('messages').has(c)))
    db.exec(`CREATE TRIGGER IF NOT EXISTS messages_embed_delete AFTER DELETE ON messages BEGIN
      DELETE FROM message_embed_chunks WHERE user=OLD.user AND message_id=OLD.id;
      DELETE FROM message_embed_meta WHERE user=OLD.user AND message_id=OLD.id;
    END;`);
  if(hasMessageTable('bookshelves')&&['user','bookshelf_uid'].every(c=>columnsOf('bookshelves').has(c)))
    db.exec(`CREATE TRIGGER IF NOT EXISTS bookshelves_message_embed_delete AFTER DELETE ON bookshelves BEGIN
      DELETE FROM message_embed_chunks WHERE user=OLD.user AND bookshelf_uid=OLD.bookshelf_uid;
      DELETE FROM message_embed_meta WHERE user=OLD.user AND bookshelf_uid=OLD.bookshelf_uid;
      DELETE FROM message_semantic_preferences WHERE user=OLD.user AND bookshelf_uid=OLD.bookshelf_uid;
    END;`);
  function messageShelf(user,uid,expected){
    if(!hasMessageTable('notes')||!columnsOf('notes').has('bookshelf_uid'))bad('笔记不存在。',404);
    const n=db.prepare('SELECT bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(user,uid);
    if(!n||!n.bookshelf_uid||(expected!==undefined&&n.bookshelf_uid!==expected))bad('笔记不存在或书架已改变。',404);
    if(hasMessageTable('bookshelves')&&!db.prepare('SELECT 1 FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(user,n.bookshelf_uid))bad('书架不存在。',404);
    return n.bookshelf_uid;
  }
  function liveMessages(user,shelf){
    if(!hasMessageTable('messages'))throw new Error('message_schema_unavailable');
    const cols=columnsOf('messages');
    if(!['id','user','session','role','text','turn_id','created_at','tool_calls_json'].every(c=>cols.has(c)))throw new Error('message_schema_unavailable');
    const scope=hasMessageTable('context_scope_bindings')
      ?' UNION SELECT session FROM context_scope_bindings WHERE user=? AND bookshelf_uid=?':'';
    const sessions=db.prepare(`SELECT session FROM notes WHERE user=? AND bookshelf_uid=?${scope}`)
      .all(...(scope?[user,shelf,user,shelf]:[user,shelf])).map(r=>r.session).filter(Boolean);
    if(!sessions.length)return [];
    let excluded='',args=[user,...sessions];
    if(hasMessageTable('context_excluded_turns')){
      const shelves=hasMessageTable('bookshelves')?' UNION SELECT bookshelf_uid FROM bookshelves WHERE user=? AND bookshelf_uid=?':'';
      excluded=` AND NOT EXISTS(SELECT 1 FROM context_excluded_turns e WHERE e.user=m.user AND e.session=m.session AND e.turn_id=m.turn_id AND e.note_uid IN (SELECT note_uid FROM notes WHERE user=? AND bookshelf_uid=?${shelves}))`;
      args.push(user,shelf,...(shelves?[user,shelf]:[]));
    }
    return db.prepare(`SELECT id,session,turn_id,created_at,text FROM messages m WHERE user=?
      AND session IN (${sessions.map(()=>'?').join(',')}) AND role='user' AND tool_calls_json IS NULL
      ${cols.has('tool_call_id')?'AND tool_call_id IS NULL':''}
      ${cols.has('tool_name')?'AND tool_name IS NULL':''}${excluded} ORDER BY id DESC`).all(...args)
      .filter(r=>r.text.trim().length>=12&&/[\p{L}\p{N}]/u.test(r.text))
      .map(r=>({...r,hash:hashOf(JSON.stringify([r.text,r.session,r.turn_id,r.created_at]))}));
  }
  const messageAtomic=fn=>{
    db.exec('SAVEPOINT message_embed_write');
    try{const out=fn();db.exec('RELEASE message_embed_write');return out;}
    catch(e){db.exec('ROLLBACK TO message_embed_write; RELEASE message_embed_write');throw e;}
  };
  const messageOptedIn=(user,shelf)=>db.prepare('SELECT enabled FROM message_semantic_preferences WHERE user=? AND bookshelf_uid=?').get(user,shelf)?.enabled===1;
  const requireMessageConsent=(user,shelf)=>{if(!messageOptedIn(user,shelf))throw new Error('not_opted_in');};
  for(const method of ['GET','POST'])reg(method,'/api/companion-history/semantic/preferences',async({USER,req,u})=>{
    const b=method==='POST'?JSON.parse(await readBody(req,4096)||'{}'):{};
    if(method==='POST'&&(!b||typeof b!=='object'||Array.isArray(b)||
      Object.keys(b).some(k=>!['note_uid','enabled'].includes(k))||typeof b.note_uid!=='string'||typeof b.enabled!=='boolean'))
      bad('需要对象参数：note_uid 字符串和 enabled 布尔值。');
    const uid=method==='POST'?b.note_uid:(u?.searchParams.get('note_uid')||'');
    if(!uid.trim())bad('需要 note_uid。');
    const shelf=messageShelf(USER,uid);
    if(method==='POST'){
      if(typeof b.enabled!=='boolean')bad('enabled must be boolean.');
      messageAtomic(()=>{
        db.prepare(`INSERT INTO message_semantic_preferences VALUES(?,?,?) ON CONFLICT(user,bookshelf_uid)
          DO UPDATE SET enabled=excluded.enabled`).run(USER,shelf,b.enabled?1:0);
        if(!b.enabled){
          db.prepare('DELETE FROM message_embed_chunks WHERE user=? AND bookshelf_uid=?').run(USER,shelf);
          db.prepare('DELETE FROM message_embed_meta WHERE user=? AND bookshelf_uid=?').run(USER,shelf);
        }
      });
    }
    return {note_uid:uid,enabled:messageOptedIn(USER,shelf),provider_enabled:cfg.enabled};
  });
  let messageIndexing=false;
  function messageState(user,shelf){
    const rows=liveMessages(user,shelf),meta=new Map(db.prepare('SELECT * FROM message_embed_meta WHERE user=? AND bookshelf_uid=?').all(user,shelf).map(r=>[r.message_id,r]));
    const pending=rows.filter(r=>{const m=meta.get(r.id);return !m||m.hash!==r.hash||m.model!==cfg.model;});
    return {rows,pending,status:{eligible:rows.length,indexed:rows.length-pending.length,remaining:pending.length,partial:pending.length>0,busy:messageIndexing,budget:12,chunk_budget:32}};
  }
  async function indexMessages(user,uid,shelf,rebuild=false,options){
    if(messageIndexing)return {reason:'indexing_busy'};
    messageIndexing=true;
    try{
      messageShelf(user,uid,shelf);
      requireMessageConsent(user,shelf);
      if(rebuild)messageAtomic(()=>{
        db.prepare('DELETE FROM message_embed_chunks WHERE user=? AND bookshelf_uid=?').run(user,shelf);
        db.prepare('DELETE FROM message_embed_meta WHERE user=? AND bookshelf_uid=?').run(user,shelf);
      });
      const texts=[],pending=[];
      for(const row of messageState(user,shelf).pending.slice(0,12)){
        // Newest first, keep whole messages; at most 32 chunks / one HTTP batch.
        const count=Math.ceil(Math.min(row.text.length,3200)/800);
        if(texts.length+count>32)break;
        const start=texts.length;
        for(let i=0;i<Math.min(row.text.length,3200);i+=800)texts.push(row.text.slice(i,i+800));
        pending.push({row,start,end:texts.length});
      }
      const vectors=texts.length?await client(texts,options):[];
      messageShelf(user,uid,shelf);
      requireMessageConsent(user,shelf);
      if(vectors.some(v=>!v.length||!Array.from(v).every(Number.isFinite)))throw new Error('invalid_vectors');
      const liveById=new Map(liveMessages(user,shelf).map(r=>[r.id,r]));
      for(const {row,start,end} of pending){
        const live=liveById.get(row.id);
        if(!live||live.hash!==row.hash)continue;
        const chunks=texts.slice(start,end),vecs=vectors.slice(start,end);
        messageShelf(user,uid,shelf);
        requireMessageConsent(user,shelf);
        messageAtomic(()=>{
          db.prepare('DELETE FROM message_embed_chunks WHERE user=? AND bookshelf_uid=? AND message_id=?').run(user,shelf,row.id);
          const insert=db.prepare('INSERT INTO message_embed_chunks VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
          chunks.forEach((text,i)=>insert.run(user,shelf,row.id,row.session,row.turn_id,row.created_at,text,i,row.hash,cfg.model,Buffer.from(vecs[i].buffer,vecs[i].byteOffset,vecs[i].byteLength),vecs[i].length));
          db.prepare(`INSERT INTO message_embed_meta VALUES(?,?,?,?,?,?,?) ON CONFLICT(user,bookshelf_uid,message_id)
            DO UPDATE SET hash=excluded.hash,model=excluded.model,indexed_at=excluded.indexed_at,chunks=excluded.chunks`)
            .run(user,shelf,row.id,row.hash,cfg.model,now(),chunks.length);
        });
      }
      return {};
    }finally{messageIndexing=false;}
  }
  for(const rebuild of [false,true])reg('POST',`/api/companion-history/semantic${rebuild?'/reindex':''}`,async({USER,req})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    if(!b||typeof b!=='object'||Array.isArray(b)||typeof b.note_uid!=='string'||
      (Object.hasOwn(b,'continue')&&(typeof b.continue!=='boolean'||!rebuild)))bad('无效的语义检索参数。');
    const uid=b.note_uid;
    if(!uid.trim())bad('需要 note_uid。');
    const shelf=messageShelf(USER,uid);
    if(!messageOptedIn(USER,shelf))return {enabled:false,results:[],reason:'not_opted_in',indexing:{partial:true}};
    if(!cfg.enabled)return {enabled:false,results:[],reason:'disabled',indexing:{partial:true}};
    const q=typeof b.q==='string'?b.q.trim().slice(0,800):'';
    if(!rebuild&&!q)bad('需要搜索词。');
    // Shared 12s deadline covers indexing and query, one attempt per HTTP call.
    // Abort the transport itself, never race an upload against a detached timer.
    const options={signal:AbortSignal.timeout(12000),timeoutMs:12000,attempts:1,beforeRequest:()=>{
      messageShelf(USER,uid,shelf);requireMessageConsent(USER,shelf);
    }};
    try{
      const out=await indexMessages(USER,uid,shelf,rebuild&&b.continue!==true,options);
      messageShelf(USER,uid,shelf);
      if(rebuild)return {enabled:true,results:[],...out,indexing:messageState(USER,shelf).status};
      requireMessageConsent(USER,shelf);
      const [query]=await client([q],options);
      messageShelf(USER,uid,shelf);
      requireMessageConsent(USER,shelf);
      const state=messageState(USER,shelf),live=new Map(state.rows.map(r=>[r.id,r])),best=new Map();
      for(const c of db.prepare('SELECT * FROM message_embed_chunks WHERE user=? AND bookshelf_uid=? AND model=?').all(USER,shelf,cfg.model)){
        const r=live.get(c.message_id);
        if(!r||r.hash!==c.hash||!c.vec||c.vec.length!==c.dim*4||query.length!==c.dim)continue;
        const v=toVec(c.vec,c.dim);if(!v)continue;
        const score=cosine(query,v);
        if(!Number.isFinite(score)||score<MIN_SCORE||(best.get(r.id)?.score||0)>=score)continue;
        const offset=c.ord*800;
        best.set(r.id,{id:r.id,message_id:r.id,session:r.session,turn_id:r.turn_id,created_at:r.created_at,
          role:'user',text:r.text.slice(offset,offset+700),excerpt:r.text.slice(offset,offset+700),offset,total:r.text.length,
          score:Number(score.toFixed(4)),provenance:{user:USER,bookshelf_uid:shelf,message_id:r.id,session:r.session,turn_id:r.turn_id,created_at:r.created_at},
          epistemic_status:'correctable_historical_clue'});
      }
      const limit=Math.max(1,Math.min(20,Math.trunc(Number(b.limit)||8)));
      return {enabled:true,results:[...best.values()].sort((a,b)=>b.score-a.score).slice(0,limit),...out,indexing:state.status};
    }catch(e){
      if(e.status)throw e;
      log('[embed] conversation recall failed',e?.message);
      messageShelf(USER,uid,shelf);
      if(!messageOptedIn(USER,shelf))return {enabled:false,results:[],reason:'not_opted_in',indexing:{partial:true}};
      let status={partial:true};try{status=messageState(USER,shelf).status;}catch{}
      return {enabled:true,results:[],reason:e.message==='message_schema_unavailable'?'message_schema_unavailable':'embedding_failed',indexing:status};
    }
  });
  const timer=interval&&cfg.enabled?setInterval(()=>Promise.resolve().then(async()=>{
    if(indexing||refIndexing)return;
    const users=db.prepare('SELECT DISTINCT user FROM notes').all().map(r=>r.user);
    for(const u of users){await ensureFresh(u,{budget:1});await ensureFreshRefs(u,{budget:1});}
  }).catch(e=>log('[embed] 后台索引异常',e?.message)),interval):null;
  timer?.unref?.();
  return {semantic,semanticReferences,ensureFresh,ensureFreshRefs,reindex:indexNote,reindexReference:indexReference,config:()=>({enabled:cfg.enabled,model:cfg.model}),close(){if(timer)clearInterval(timer);}};
}
module.exports={installEmbed,resolveConfig,extractUnits,chunkUnits,chunkUnitsFromMd,cosine,blockText};
