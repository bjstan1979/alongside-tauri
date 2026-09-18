// bughunt-ai-1.js — 静态协议审计 + T3 半截消息检查
// 只读研究 + DB 检查，不改产品代码
const Database = (()=>{ try{return require('node:sqlite').DatabaseSync}catch(e){return null} })();
const fs = require('fs');
const html = fs.readFileSync('alongside-notes.html','utf8');
const lines = html.split('\n');
const findLine = (re) => { const i = lines.findIndex(l=>re.test(l)); return i>=0? i+1 : null; };

console.log('=== 静态审计 ===');
console.log('logExchange 落库使用全局 state.session (line', findLine(/async function logExchange/), ')，无 session 覆盖参数');
console.log('executeToolCall set_title 分支 dispatch 后立即 saveAll → 5s 防抖 toolSaveNote 用新 title 落库');
console.log('beforeunload: clearTimeout + sendBeacon 保存 notes，不写 messages（见 alongside-notes.html beforeunload）');

(async () => {
  // T3: 中断恢复后孤儿 tool_calls 检查
  if(Database){
    const db = new Database('alongside.db');
    const rows = db.prepare("SELECT id, session, role, turn_id, request_id, tool_calls_json, text, status, meta FROM messages ORDER BY id DESC LIMIT 120").all();
    const badRows = [];
    for(let i=0;i<rows.length;i++){
      const r = rows[i];
      if(r.role==='assistant' && r.tool_calls_json){
        let hasTool = false;
        for(let j=i-1;j>=0 && rows[j].request_id===r.request_id;j--){
          if(rows[j].role==='tool' && rows[j].tool_call_id){ hasTool=true; break; }
        }
        if(!hasTool) badRows.push({id:r.id, session:r.session, turn:r.turn_id, status:r.status, tools:(()=>{try{return JSON.parse(r.tool_calls_json).map(t=>t.function?.name).join(',')}catch(e){return 'PARSE_FAIL'}})()});
      }
      // tool 行的 request_id 与 assistant tool_calls 行不匹配 → 孤儿 tool
      if(r.role==='tool' && r.tool_call_id){
        let hasParent = false;
        for(let j=i+1;j<rows.length && rows[j].request_id===r.request_id;j++){
          if(rows[j].role==='assistant' && rows[j].tool_calls_json){
            try{ if(JSON.parse(rows[j].tool_calls_json).some(t=>t.id===r.tool_call_id)) hasParent=true; }catch(e){}
            break;
          }
        }
        if(!hasParent) badRows.push({id:r.id, session:r.session, turn:r.turn_id, status:r.status, note:'孤儿tool消息'});
      }
      // text 载荷不完整 JSON
      if(r.role==='tool' && r.text){
        try{ JSON.parse(r.text); }catch(e){ badRows.push({id:r.id, note:'tool text 非JSON', snippet:String(r.text).slice(0,80)}); }
      }
    }
    console.log('\n=== 孤儿 tool_calls / tool 消息扫描（最近120条）===');
    console.log(badRows.length? JSON.stringify(badRows,null,1) : '未发现孤儿记录');
  }
})().catch(e=>{ console.error(e); process.exit(1); });
