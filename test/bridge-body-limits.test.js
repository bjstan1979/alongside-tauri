'use strict';
/* H3：readBody 的请求体读取必须有上限：
   1) 超限时不能只是 reject —— 残留的上传流必须连 socket 一起收掉，客户端要收到 413；
   2) 空闲超时（发了数据然后挂住）必须 408；
   3) 两道时间上限都必须可被 env 调小，否则测试没法跑得快。
   同时锁住原有 JSON 语义：/api/logs 允许数组、多字节 UTF-8 跨 chunk 不能损坏。 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{once}=require('node:events');

/* 起一个临时 bridge，env 里的 BODY_IDLE_MS / BODY_DEADLINE_MS 让超时在秒级可测。 */
async function startBridge(t, env={}){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-body-')),root=path.resolve(__dirname,'..');
  for(const f of fs.readdirSync(root).filter(x=>/^alongside-.*\.js$/.test(x)))fs.copyFileSync(path.join(root,f),path.join(tmp,f));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='body-token';
  const child=spawn(process.execPath,[path.join(tmp,'alongside-bridge.js'),String(port)],{env:{
    ...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token,ALONGSIDE_TLS_KEY:'',ALONGSIDE_TLS_CERT:'',
    ALONGSIDE_HTTPS_PORT:'',ALONGSIDE_HTTP_DISABLED:'0',...env},stdio:'ignore'});
  for(let i=0;i<100;i++){try{await fetch(base);break;}catch{await new Promise(r=>setTimeout(r,50));}}
  t.after(async()=>{ if(child.exitCode===null&&child.signalCode===null){const e=once(child,'exit');child.kill('SIGTERM');await e;} fs.rmSync(tmp,{recursive:true,force:true}); });
  return {base,port,token,post:(p,body,hdr)=>fetch(base+'/api/'+p,{method:'POST',headers:{'X-Alongside-Token':token,'Content-Type':'application/json',...(hdr||{})},body:body===undefined?undefined:JSON.stringify(body)})};
}

/* 裸 socket：能明确看到状态行、响应体与“连接被关断”这三件事。
   按 UTF-8 解码，否则中文错误说明会变成乱码（上一版用 latin1 导致断言假失败）。 */
function rawRequest(port, {path, body='', total=5000}){
  return new Promise((resolve,reject)=>{
    const s=net.connect(port,'127.0.0.1',()=>{
      s.write(`POST ${path} HTTP/1.1\r\nHost: h\r\nX-Alongside-Token: body-token\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n`);
      s.write(Buffer.from(body,'utf8'));
    });
    let buf='';
    s.on('data',d=>buf+=d);
    // ECONNRESET 是预期结果：客户端还在推 64KB，服务端已发完 413 并销毁 socket。
    // 关键是 413 必须完整送达（这靠响应头里的 Content-Length 保住），
    // 以及连接确实被关断（而不是留一个永不排空的半开连接）。
    s.on('close',()=>resolve({text:buf.toString('utf8'),closed:true}));
    s.on('error',e=>resolve({text:buf.toString('utf8'),closed:true,err:e.code}));
    setTimeout(()=>{try{s.destroy();}catch(e){}},total);
  });
}

test('body over limit gets 413 and the connection is torn down',async t=>{
  const {port}=await startBridge(t);
  // /api/inbox/archive 的 readBody 上限是 4096 字节，送 64KB 必然超限。
  const res=await rawRequest(port,{path:'/api/inbox/archive',body:JSON.stringify({name:'x'.repeat(64*1024)}),total:6000});
  const statusLine=res.text.split('\r\n')[0];
  assert.match(statusLine,/^HTTP\/1\.1 413 /,'超限必须回 413，实际 '+statusLine);
  assert.match(res.text,/请求体超过 4KB 上限/,'413 应说清具体上限（4KB 不得显示成 0MB）');
  assert.equal(res.closed,true,'413 之后连接必须被服务端关断，不能留半开连接');
  assert.match(res.text,/Connection: close/i,'413 必须宣告关闭连接');
  // 响应完整：带 Content-Length 就不能被销毁 socket 截断
  const m=/Content-Length: (\d+)/i.exec(res.text);
  assert.ok(m,'413 响应必须带 Content-Length，否则销毁 socket 时客户端读不全');
  const body=res.text.slice(res.text.indexOf('\r\n\r\n')+4);
  assert.equal(Buffer.byteLength(body),Number(m[1]),'响应体应完整送达，实际 '+Buffer.byteLength(body)+'/'+m[1]);
  assert.match(JSON.parse(body).error,/请求体超过 4KB/);
});

test('MCP oversized body gets 413 and is torn down instead of 200 Invalid Request',async t=>{
  const {port}=await startBridge(t);
  const payload=JSON.stringify({jsonrpc:'2.0',id:1,method:'ping',pad:'x'.repeat(300*1024)});
  const res=await rawRequest(port,{path:'/mcp',body:payload,total:6000});
  const statusLine=res.text.split('\r\n')[0];
  assert.match(statusLine,/^HTTP\/1\.1 413 /,'MCP 超限必须 413，实际 '+statusLine);
  assert.equal(res.closed,true,'413 后必须断开残留上传流');
  assert.match(res.text,/Connection: close/i);
  assert.doesNotMatch(res.text,/"Invalid Request"/);
});

test('idle client that stops mid-body gets 408 within the idle window',async t=>{
  const {port}=await startBridge(t,{ALONGSIDE_BODY_IDLE_MS:'1000'});
  // 声明 1MB，但只发 34 字节然后挂住：触发空闲超时（不是总时限）
  const res=await new Promise(resolve=>{
    const s=net.connect(port,'127.0.0.1',()=>{
      s.write(`POST /api/logs HTTP/1.1\r\nHost: h\r\nX-Alongside-Token: body-token\r\nContent-Type: application/json\r\nContent-Length: 1000000\r\nConnection: close\r\n\r\n`);
      s.write('{"name":"aaaa');
    });
    let buf='';
    s.on('data',d=>buf+=d);
    s.on('close',()=>resolve({text:buf.toString('utf8')}));
    setTimeout(()=>s.destroy(),8000);
  });
  const statusLine=res.text.split('\r\n')[0];
  assert.match(statusLine,/^HTTP\/1\.1 408 /,'挂住的客户端应得 408，实际 '+statusLine);
  assert.match(res.text,/超时/,'408 应带超时说明');
  assert.match(res.text,/Connection: close/i,'408 必须宣告关闭连接');
});

test('idle timeout measures gap between chunks, not total transfer time',async t=>{
  // 这是 H3 最容易做错的地方：client 每 600ms 发一字节，跨度 3s。
  // 单看总时限会误杀，但空闲超时是按“相邻两包间隔”算的，不该被切。
  const {port}=await startBridge(t,{ALONGSIDE_BODY_IDLE_MS:'1500',ALONGSIDE_BODY_DEADLINE_MS:'30000'});
  const res=await new Promise(resolve=>{
    const s=net.connect(port,'127.0.0.1',()=>{
      s.write(`POST /api/logs HTTP/1.1\r\nHost: h\r\nX-Alongside-Token: body-token\r\nContent-Type: application/json\r\nContent-Length: 6\r\nConnection: close\r\n\r\n`);
      let n=0;
      const t2=setInterval(()=>{ s.write('x'); if(++n>=5){clearInterval(t2); s.write('}');} },600);
    });
    let buf='';
    s.on('data',d=>buf+=d);
    s.on('close',()=>resolve({text:buf.toString('utf8')}));
    setTimeout(()=>s.destroy(),12000);
  });
  assert.doesNotMatch(res.text,/408/,'间歇送数据不应被判空闲超时，实际 '+res.text.split('\r\n')[0]);
});

test('total deadline cuts off a client that never goes idle but overruns its window',async t=>{
  // 持续滴水（每 200ms 一包，永不空闲）却超过总时限：只能靠发送时限收尾。
  const {port}=await startBridge(t,{ALONGSIDE_BODY_IDLE_MS:'5000',ALONGSIDE_BODY_DEADLINE_MS:'1200'});
  const res=await new Promise(resolve=>{
    const s=net.connect(port,'127.0.0.1',()=>{
      s.write(`POST /api/logs HTTP/1.1\r\nHost: h\r\nX-Alongside-Token: body-token\r\nContent-Type: application/json\r\nContent-Length: 1000000\r\nConnection: close\r\n\r\n`);
      const t2=setInterval(()=>s.write(Buffer.alloc(64,0x63)),200);
      setTimeout(()=>{clearInterval(t2);s.destroy();},9000);
    });
    let buf='';
    s.on('data',d=>buf+=d);
    s.on('close',()=>resolve({text:buf.toString('utf8')}));
    s.on('error',()=>resolve({text:buf.toString('utf8')}));
  });
  const statusLine=res.text.split('\r\n')[0];
  assert.match(statusLine,/^HTTP\/1\.1 408 /,'持续滴水超总时限应得 408，实际 '+statusLine);
  assert.match(res.text,/发送超时/,'应说明是发送总时限触发');
});

test('oversized body reported on /api/logs still allows JSON arrays (semantics preserved)',async t=>{
  const {post}=await startBridge(t);
  // /api/logs 是唯一允许顶层数组的端点 —— 改 readBody 不能顺手把这个豁免弄丢
  const r=await post('logs',[{level:'info',msg:'a'},{level:'warn',msg:'b'}]);
  // 数组被接受：不是 400“请求体必须是 JSON 对象”
  assert.notEqual(r.status,400,'/api/logs 仍应接受顶层数组，实际 '+r.status);
  // 非数组对象依然被接受
  const r2=await post('logs',{entries:[]});
  assert.equal(r2.status,r.status,'/api/logs 对对象与数组应一视同仁');
});

test('multi-byte UTF-8 split across chunks still decodes correctly',async t=>{
  // readBody 收 Buffer、末尾一次性解码，就是为了这个。改了超时机制不能把它弄回逐块 toString。
  const {port}=await startBridge(t);
  const name='记忆笔记-🧠-café';
  const payload=JSON.stringify({tag:name});
  const buf=Buffer.from(payload,'utf8');
  const res=await new Promise(resolve=>{
    const s=net.connect(port,'127.0.0.1',()=>{
      s.write(`POST /api/logs HTTP/1.1\r\nHost: h\r\nX-Alongside-Token: body-token\r\nContent-Type: application/json\r\nContent-Length: ${buf.length}\r\nConnection: close\r\n\r\n`);
      // 每次发 1 字节：强制把多字节字符劈开
      let i=0;
      const t2=setInterval(()=>{ if(i<buf.length) s.write(buf.slice(i,++i)); else {clearInterval(t2); s.end();} },1);
    });
    let out='';
    s.on('data',d=>out+=d);
    s.on('close',()=>resolve({text:out.toString('utf8')}));
    s.on('error',()=>resolve({text:out.toString('utf8')}));
    setTimeout(()=>s.destroy(),10000);
  });
  const statusLine=res.text.split('\r\n')[0];
  assert.match(statusLine,/^HTTP\/1\.1 (200|400) /,'逐字节上传应被正常处理，实际 '+statusLine);
  assert.doesNotMatch(res.text,/JSON|Unexpected|�/,'不应出现解码/解析错误：'+res.text.slice(0,300));
});
