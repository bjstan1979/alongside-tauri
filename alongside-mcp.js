'use strict';
// MCP（Model Context Protocol）只读端点：把 alongside 笔记库以 JSON-RPC 2.0 工具
// 暴露给本机其他 agent（ZCode / Claude 等 MCP 客户端）。无状态 HTTP：每个请求自带
// 方法与参数；鉴权与 /api 同源（注入 authUser，X-Alongside-Token 头或 ?token=）。
// 只读边界：列笔记/搜索/读正文/修订账本。刻意不暴露写入——外部 agent 的写作必须
// 走应用内的提案审阅与修订账本（来路完整是产品底线），不能从旁路写库。
function installMCP({route,readBody,json,db,embed,authUser}){
  const bad=(message,status=400)=>{const e=new Error(message);e.status=status;throw e;};
  const clamp=(v,lo,hi,dflt)=>{const n=Number(v);return Number.isInteger(n)&&n>=lo&&n<=hi?n:dflt;};
  const TOOLS=[
    {name:'list_notes',description:'列出 alongside 笔记库中最近的笔记：note_uid、标题、字数与更新时间。',
     inputSchema:{type:'object',properties:{limit:{type:'integer',minimum:1,maximum:200,description:'默认 50'}},required:[]},
     run:(USER,a)=>({notes:db.prepare('SELECT note_uid,title,words,updated_at FROM notes WHERE user=? ORDER BY updated_at DESC LIMIT ?').all(USER,clamp(a?.limit,1,200,50))})},
    {name:'search_notes',description:'搜索 alongside 笔记：关键词全文命中 + 语义相近段落（嵌入层可用时）。返回笔记与段落片段，read_note 用 note_uid 续读。',
     inputSchema:{type:'object',properties:{q:{type:'string',description:'关键词或意思描述'},limit:{type:'integer',minimum:1,maximum:20,description:'默认 10'}},required:['q']},
     run:async(USER,a)=>{
       const q=String(a?.q||'').trim();if(!q)throw bad('q 必填');if(q.length>200)throw bad('q 过长（最多 200 字符）');
       const like='%'+q.replace(/[\\%_]/g,'\\$&')+'%';
       const notes=db.prepare("SELECT note_uid,title,words,substr(content_md,1,300) AS snippet,updated_at FROM notes WHERE user=? AND (title LIKE ? ESCAPE '\\' OR content_md LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT ?").all(USER,like,like,clamp(a?.limit,1,20,10));
       /* 语义层故障降级为关键词结果：工具契约承诺「嵌入层可用时」才附语义段 */
       let semantic=[];
       try{ semantic=embed?await embed.semantic(USER,q,{limit:clamp(a?.limit,1,20,6)}):[]; }catch(e){ console.warn('[mcp] semantic search degraded to keyword-only:',e?.message||e); semantic=[]; }
       return {notes,semantic};
     }},
    {name:'read_note',description:'按 note_uid 读取 alongside 笔记全文（Markdown，4000 字分段，next 非 null 时用 offset 续读）。',
     inputSchema:{type:'object',properties:{note_uid:{type:'string'},offset:{type:'integer',minimum:0,description:'上次返回的 next'}},required:['note_uid']},
     run:(USER,a)=>{
       const n=db.prepare('SELECT title,content_md FROM notes WHERE user=? AND note_uid=?').get(USER,String(a?.note_uid||''));
       if(!n)throw bad('笔记不存在',404);
       const md=String(n.content_md||''),off=clamp(a?.offset,0,1e9,0);
       return {title:n.title,offset:off,total:md.length,content:md.slice(off,off+4000),next:off+4000<md.length?off+4000:null};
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
    try{body=JSON.parse(await readBody(req,262144)||'{}');}catch(e){body=null;}
    const id=body&&typeof body==='object'?(body.id??null):null;
    if(!body||typeof body!=='object'||body.jsonrpc!=='2.0'||typeof body.method!=='string')
      return reply(id,{error:{code:-32600,message:'Invalid Request'}});
    if(body.method==='initialize')
      return reply(id,{result:{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'alongside',version:'1.0.0'}}});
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
      if(res.headersSent){ try{ res.end(); }catch(e){} return; }
      console.error('[mcp] internal error:',e);return reply(null,{error:{code:-32603,message:'Internal error'}});
    }
  });
}
module.exports={installMCP};
