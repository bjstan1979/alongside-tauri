'use strict';
// MCP（Model Context Protocol）只读端点：把 alongside 笔记库以 JSON-RPC 2.0 工具
// 暴露给本机其他 agent（ZCode / Claude 等 MCP 客户端）。无状态 HTTP：每个请求自带
// 方法与参数；鉴权与 /api 同源（注入 authUser，X-Alongside-Token 头或 ?token=）。
// 只读边界：列笔记/搜索/读正文/修订账本。刻意不暴露写入——外部 agent 的写作必须
// 走应用内的提案审阅与修订账本（来路完整是产品底线），不能从旁路写库。
function installMCP({route,readBody,json,db,embed,authUser,pages}){
  const bad=(message,status=400)=>{const e=new Error(message);e.status=status;throw e;};
  const clamp=(v,lo,hi,dflt)=>{const n=Number(v);return Number.isInteger(n)&&n>=lo&&n<=hi?n:dflt;};
  /* note_pages 由 createPages 在启动时建好；这里只探测一次，避免每个请求都查 schema。
     pages 模块未注入时（老调用方/单页夹具）退回只读 notes，行为与旧版一致。 */
  const pgs=(()=>{try{return pages&&db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_pages'").get()?pages:null;}catch{return null;}})();
  let VERSION='1.0.0';
  try{ VERSION=String(require('./package.json').version||VERSION); }catch{}
  const TOOLS=[
    {name:'list_notes',description:'列出 alongside 笔记库中最近的笔记：note_uid、标题、字数（含全部页）、页数与更新时间。',
     inputSchema:{type:'object',properties:{limit:{type:'integer',minimum:1,maximum:200,description:'默认 50'}},required:[]},
     run:(USER,a)=>({notes:db.prepare(pgs
       ? 'SELECT n.note_uid,n.title,n.words+coalesce((SELECT sum(p.words) FROM note_pages p WHERE p.user=n.user AND p.note_uid=n.note_uid),0) AS words,(SELECT count(*) FROM note_pages p WHERE p.user=n.user AND p.note_uid=n.note_uid)+1 AS pages,n.updated_at FROM notes n WHERE n.user=? ORDER BY n.updated_at DESC LIMIT ?'
       : 'SELECT note_uid,title,words,1 AS pages,updated_at FROM notes WHERE user=? ORDER BY updated_at DESC LIMIT ?').all(USER,clamp(a?.limit,1,200,50))})},
    {name:'search_notes',description:'搜索 alongside 笔记：关键词全文命中（含后续页）+ 语义相近段落（嵌入层可用时）。notes 为第 1 页命中，pages 为后续页命中（带 page_id/position），read_note 用 note_uid 续读。',
     inputSchema:{type:'object',properties:{q:{type:'string',description:'关键词或意思描述'},limit:{type:'integer',minimum:1,maximum:20,description:'默认 10'}},required:['q']},
     run:async(USER,a)=>{
       const q=String(a?.q||'').trim();if(!q)throw bad('q 必填');if(q.length>200)throw bad('q 过长（最多 200 字符）');
       const like='%'+q.replace(/[\\%_]/g,'\\$&')+'%',limit=clamp(a?.limit,1,20,10);
       const hasPage1Title=db.prepare('PRAGMA table_info(notes)').all().some(c=>c.name==='page1_title');
       const titleMatch=hasPage1Title?"(n.title LIKE ? ESCAPE '\\' OR coalesce(n.page1_title,'') LIKE ? ESCAPE '\\' OR n.content_md LIKE ? ESCAPE '\\')":"(n.title LIKE ? ESCAPE '\\' OR n.content_md LIKE ? ESCAPE '\\')";
       const titleMatchSimple=hasPage1Title?"(title LIKE ? ESCAPE '\\' OR coalesce(page1_title,'') LIKE ? ESCAPE '\\' OR content_md LIKE ? ESCAPE '\\')":"(title LIKE ? ESCAPE '\\' OR content_md LIKE ? ESCAPE '\\')";
       const params=hasPage1Title?[USER,like,like,like,limit]:[USER,like,like,limit];
       const notes=db.prepare(pgs
         ? `SELECT n.note_uid,n.title,n.words+coalesce((SELECT sum(p.words) FROM note_pages p WHERE p.user=n.user AND p.note_uid=n.note_uid),0) AS words,substr(n.content_md,1,300) AS snippet,n.updated_at FROM notes n WHERE n.user=? AND ${titleMatch} ORDER BY n.updated_at DESC LIMIT ?`
         : `SELECT note_uid,title,words,substr(content_md,1,300) AS snippet,updated_at FROM notes WHERE user=? AND ${titleMatchSimple} ORDER BY updated_at DESC LIMIT ?`).all(...params);
       /* 第 2..N 页不在 notes 表里：不联查就会「搜不到、读不全」（1.5.1 真实缺陷）。 */
       const pageHits=[];
       if(pgs){
         const rows=db.prepare("SELECT p.note_uid,n.title,p.page_id,p.position,p.title AS page_title,substr(p.content_md,max(1,instr(lower(p.content_md),lower(?))-100),600) AS snippet,n.updated_at FROM note_pages p JOIN notes n ON n.user=p.user AND n.note_uid=p.note_uid WHERE p.user=? AND instr(lower(p.content_md),lower(?))>0 ORDER BY n.updated_at DESC,p.position LIMIT ?").all(q,USER,q,limit);
         pageHits.push(...rows);
       }
       /* 语义层故障降级为关键词结果：工具契约承诺「嵌入层可用时」才附语义段 */
       let semantic=[];
       try{ semantic=embed?await embed.semantic(USER,q,{limit:clamp(a?.limit,1,20,6)}):[]; }catch(e){ console.warn('[mcp] semantic search degraded to keyword-only:',e?.message||e); semantic=[]; }
       return {notes,pages:pageHits,semantic};
     }},
    {name:'read_note',description:'按 note_uid 读取 alongside 笔记全文（全部页按顺序以 --- 分隔，Markdown，4000 字分段，next 非 null 时用 offset 续读）。可用 page_id 只读某一页。',
     inputSchema:{type:'object',properties:{note_uid:{type:'string'},page_id:{type:'string',description:'可选：只读该页（page-1 为首页）'},offset:{type:'integer',minimum:0,description:'上次返回的 next'}},required:['note_uid']},
     run:(USER,a)=>{
       const n=db.prepare('SELECT * FROM notes WHERE user=? AND note_uid=?').get(USER,String(a?.note_uid||''));
       if(!n)throw bad('笔记不存在',404);
       let md=String(n.content_md||''),index=[{page_id:'page-1',position:1,title:n.page1_title??n.title,words:n.words}];
       if(pgs){
         index=pgs.list(n);
         if(a?.page_id){
           const p=pgs.page(n,String(a.page_id));
           if(!p)throw bad('笔记页不存在',404);
           md=String(p.content_md||'');
         }else{
           md=String(pgs.full(n)||'');
         }
       }
       const off=clamp(a?.offset,0,1e9,0);
       return {title:n.title,offset:off,total:md.length,content:md.slice(off,off+4000),next:off+4000<md.length?off+4000:null,pages:index};
     }},
    {name:'note_history',description:'读取 alongside 笔记的修订账本（来路）：每次修改的序号、时间、归因（用户/并肩/系统）与摘要。',
     inputSchema:{type:'object',properties:{note_uid:{type:'string'},limit:{type:'integer',minimum:1,maximum:100,description:'默认 20'}},required:['note_uid']},
     run:(USER,a)=>{const uid=String(a?.note_uid||'');if(!db.prepare('SELECT 1 FROM notes WHERE user=? AND note_uid=?').get(USER,uid))throw bad('笔记不存在',404);return {revisions:db.prepare('SELECT seq,origin,actor,tool_name,summary,created_at FROM note_revisions WHERE user=? AND note_uid=? ORDER BY seq DESC LIMIT ?').all(USER,uid,clamp(a?.limit,1,100,20))};}},
  ];
  route('POST','/mcp',async ctx=>{
    const {req,res,u}=ctx;
    res.setHeader('Cache-Control','no-store');
    const reply=(id,result)=>json(res,200,{jsonrpc:'2.0',id,...result});
    /* 整个 handler 包一層：意外异常必须以 JSON-RPC -32603 包络返回，而不是让
       外层 dispatcher 回纯 HTTP 500（MCP 客户端拿不到结构化错误） */
    try{
    const USER=authUser(req,u);
    if(!USER) return json(res,401,{jsonrpc:'2.0',id:null,error:{code:-32001,message:'unauthorized：缺少或错误的访问令牌'}});
    let body=null;
    try{body=JSON.parse(await readBody(req,262144)||'{}');}catch(e){if(e.status===413||e.status===408)throw e;body=null;}
    const id=body&&typeof body==='object'?(body.id??null):null;
    if(!body||typeof body!=='object'||body.jsonrpc!=='2.0'||typeof body.method!=='string')
      return reply(id,{error:{code:-32600,message:'Invalid Request'}});
    if(body.method==='initialize')
      return reply(id,{result:{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'alongside',version:VERSION}}});
    if(body.method.startsWith('notifications/')){res.writeHead(202);return res.end();}
    if(body.method==='ping') return reply(id,{result:{}});
    if(body.method==='tools/list')
      return reply(id,{result:{tools:TOOLS.map(t=>({name:t.name,description:t.description,inputSchema:t.inputSchema}))}});
    if(body.method==='tools/call'){
      const t=TOOLS.find(x=>x.name===body.params?.name);
      if(!t) return reply(id,{error:{code:-32602,message:'Unknown tool: '+String(body.params?.name)}});
      try{
        const out=await t.run(USER,body.params?.arguments||{});
        const text=JSON.stringify(out);
        /* 超限时在 JSON 字符串内安全截断（stringify 会转义引号/换行），永不产生非法 JSON */
        const payload=text.length<=120000?text:JSON.stringify({truncated:true,total_bytes:text.length,partial:text.slice(0,120000)});
        return reply(id,{result:{content:[{type:'text',text:payload}]}});
      }catch(e){
        const msg=e&&e.status?String(e.message):'工具执行失败（内部错误已记录）';if(!(e&&e.status))console.error('[mcp] tool',body.params?.name,'failed:',e);return reply(id,{result:{content:[{type:'text',text:'错误：'+msg}],isError:true}});
      }
    }
    return reply(id,{error:{code:-32601,message:'Method not found: '+body.method}});
    }catch(e){
      if(e.status===413||e.status===408)throw e;   /* 交给中央处理器发 413/408 并断开上传流 */
      if(res.headersSent){ try{ res.end(); }catch(e){} return; }
      console.error('[mcp] internal error:',e);return reply(null,{error:{code:-32603,message:'Internal error'}});
    }
  });
}
module.exports={installMCP};
