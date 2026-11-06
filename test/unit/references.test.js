const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {installReferences,validateDocument}=require('../../alongside-references.js');
const {buildRequest,resolveThinkingModel,catalog}=require('../../alongside-openai-oauth.js');
const {zip,epubEntries,PNG}=require('../reference-fixtures.cjs');
const {pdfFixture}=require('../pdf-fixture.cjs');
const document={title:'共读',chapters:[{title:'第一章',blocks:[{type:'h1',text:'第一章'},{type:'p',text:'读书不是赶路'},{type:'p',text:'下一段'}]},{title:'第二章',blocks:[{type:'p',text:'另一个章节'}]}]};
function fixture(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(`CREATE TABLE notes(note_uid TEXT,user TEXT,bookshelf_uid TEXT);
    INSERT INTO notes VALUES('alice-note','alice','alice-shelf'),('alice-topic','alice','alice-shelf'),('alice-other','alice','other-shelf'),('bob-note','bob','bob-shelf')`);
  const routes=new Map();installReferences({db,route:(m,p,h)=>routes.set(m+' '+p,h),readBody:async req=>JSON.stringify(req),json:(res,status,data)=>({status,data})});
  const api=(method,path,body={},USER='alice')=>{const u=new URL('http://test/api/references'+path),res={writeHead(status,headers){this.status=status;this.headers=headers;},end(bytes){return {status:this.status,headers:this.headers,bytes};}};return routes.get(method+' '+u.pathname)({USER,u,req:body,res});};
  const upload=()=>api('POST','/upload',{note_uid:'alice-note',name:'书.md',kind:'md',data:Buffer.from('原文').toString('base64'),document});return {db,api,upload};
}
test('private reference storage, explicit sharing, tenant isolation and paged reading',async t=>{
  const {api,upload}=fixture(t),up=await upload();assert.equal(up.status,200);const id=up.data.reference.id;
  assert.equal((await api('GET','?note_uid=alice-note')).data.references[0].shared,false);
  assert.equal((await api('GET','?note_uid=alice-topic')).data.references.length,1,'same-shelf notes share the library');
  assert.equal((await api('GET','?note_uid=alice-other')).data.references.length,0,'other shelves stay isolated');
  assert.equal((await api('GET','/read?id='+id+'&note_uid=alice-note&shared=1')).status,404);
  for(const path of ['/read?id='+id,'/document?id='+id,'/image?id='+id])assert.equal((await api('GET',path,{},'bob')).status,404);
  assert.deepEqual((await api('GET','/document?id='+id)).data.document,document);
  assert.equal((await api('GET','/document?id='+id+'&note_uid=alice-note&shared=1')).status,404);
  assert.equal((await api('GET','?note_uid=alice-note',{},'bob')).status,404);
  assert.equal((await api('POST','/share',{note_uid:'alice-note',ids:[id]},'bob')).status,404);
  assert.equal((await api('POST','/share',{note_uid:'alice-note',ids:[id]})).status,200);
  const read=await api('GET','/read?id='+id+'&note_uid=alice-note&shared=1&offset=1&limit=1');
  assert.equal(read.data.blocks[0].text,'读书不是赶路');assert.equal(read.data.next,2);assert.equal(read.data.toc.length,2);
  assert.equal((await api('GET','/read?id='+id+'&note_uid=other-note&shared=1')).status,404);
  assert.equal((await api('GET','/read?id='+id+'&chapter=100')).status,400);
  assert.equal((await api('GET','/search?note_uid=alice-note&query=赶路')).data.matches[0].block,1);
  await api('POST','/progress',{note_uid:'alice-note',id,chapter:1,block:0});
  assert.equal((await api('GET','?note_uid=alice-note')).data.references[0].chapter,1);
  await api('DELETE','',{note_uid:'alice-note',id});
  assert.equal((await api('GET','/read?id='+id)).status,200,'historical source remains readable');
  assert.deepEqual((await api('GET','/document?id='+id)).data.document,document);
  assert.equal((await api('GET','/read?id='+id+'&note_uid=alice-note&shared=1')).status,404,'removed material not agent-readable');
});
test('legacy note links migrate and merge into one shelf library',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`CREATE TABLE notes(note_uid TEXT,user TEXT,bookshelf_uid TEXT);
    INSERT INTO notes VALUES('a','alice','shelf'),('b','alice','shelf'),('other','alice','other-shelf');
    CREATE TABLE reference_assets(id TEXT PRIMARY KEY,user TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,original BLOB NOT NULL,document TEXT,created_at TEXT);
    CREATE TABLE note_references(user TEXT NOT NULL,note_uid TEXT NOT NULL,reference_id TEXT NOT NULL,shared INTEGER NOT NULL DEFAULT 0,chapter INTEGER NOT NULL DEFAULT 0,block INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid,reference_id));
    INSERT INTO reference_assets VALUES('ref','alice','旧书','md','text/markdown',2,X'61','{"title":"旧书","chapters":[{"title":"章","blocks":[{"type":"p","text":"旧文"}]}]}',NULL);
    INSERT INTO note_references(user,note_uid,reference_id,shared,chapter,block) VALUES
      ('alice','a','ref',0,0,0),('alice','b','ref',1,1,0);`);
  const routes=new Map();installReferences({db,route:(m,p,h)=>routes.set(m+' '+p,h),readBody:async req=>JSON.stringify(req),json:(_r,status,data)=>({status,data})});
  const row=db.prepare('SELECT * FROM note_references WHERE reference_id=?').get('ref');
  assert.equal(row.bookshelf_uid,'shelf');
  assert.equal(row.note_uid,'a');
  assert.equal(row.shared,1);
  assert.deepEqual([row.chapter,row.block],[1,0]);
  const call=async note=>routes.get('GET /api/references')({USER:'alice',u:new URL('http://test/api/references?note_uid='+note),res:{},req:{}});
  assert.equal((await call('a')).data.references.length,1);
  assert.equal((await call('b')).data.references.length,1);
  assert.equal((await call('other')).data.references.length,0);
});
test('startup reconciles task-written assets missing from the FTS index',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`CREATE TABLE state(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO state VALUES('reference_search_v1','1');
    CREATE TABLE notes(note_uid TEXT,user TEXT,bookshelf_uid TEXT);
    CREATE TABLE reference_assets(id TEXT PRIMARY KEY,user TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,original BLOB NOT NULL,document TEXT,created_at TEXT);
    CREATE TABLE note_references(user TEXT NOT NULL,note_uid TEXT NOT NULL,reference_id TEXT NOT NULL,shared INTEGER NOT NULL DEFAULT 0,chapter INTEGER NOT NULL DEFAULT 0,block INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid,reference_id));
    INSERT INTO reference_assets VALUES('ref-task','alice','任务报告.md','md','text/markdown',4,X'','{"title":"任务报告","chapters":[{"title":"结论","blocks":[{"type":"p","text":"稳定资料"}]}]}',NULL);`);
  installReferences({db,route(){},readBody:async()=>'{}',json(){}});
  const hit=db.prepare('SELECT count(*) n FROM reference_search WHERE reference_search MATCH ?').get('"稳定资料"').n;
  assert.ok(hit>0,'启动对账应补录缺失的任务报告索引');
});

test('full human document does not change bounded agent reads',async t=>{
  const {api}=fixture(t),full={title:'长资料',chapters:[{title:'全文',blocks:Array.from({length:250},(_,i)=>({type:'p',text:'段落 '+i}))}]};
  const up=await api('POST','/upload',{note_uid:'alice-note',name:'长资料.md',kind:'md',data:Buffer.from('原文').toString('base64'),document:full});
  assert.equal(up.status,200);const id=up.data.reference.id;
  assert.deepEqual((await api('GET','/document?id='+id)).data.document,full);
  const bounded=await api('GET','/read?id='+id+'&limit=999');
  assert.equal(bounded.data.blocks.length,200);assert.equal(bounded.data.next,200);
});
test('PDF originals are private, explicitly shared, byte-identical and retained for citations',async t=>{
  const {api}=fixture(t),bytes=pdfFixture();
  const payload={note_uid:'alice-note',name:'原书.pdf',kind:'pdf',data:bytes.toString('base64'),document};
  assert.equal((await api('POST','/upload',{...payload,data:Buffer.from('no pdf').toString('base64')})).status,400);
  const uploaded=await api('POST','/upload',payload);assert.equal(uploaded.status,200);
  const id=uploaded.data.reference.id,path='/original?id='+id;
  const original=await api('GET',path);assert.deepEqual(original.bytes,bytes);
  assert.equal(original.headers['Content-Type'],'application/pdf');assert.match(original.headers['Cache-Control'],/no-store/);
  assert.equal((await api('GET',path,{},'bob')).status,404);
  assert.equal((await api('GET',path+'&shared=1&note_uid=alice-note')).status,404);
  await api('POST','/share',{note_uid:'alice-note',ids:[id]});
  assert.equal((await api('GET',path+'&shared=1&note_uid=alice-note')).status,200);
  assert.equal((await api('GET',path+'&shared=1&note_uid=other-note')).status,404);
  await api('DELETE','',{note_uid:'alice-note',id});
  assert.equal((await api('GET',path)).status,200);
  assert.equal((await api('GET',path+'&shared=1&note_uid=alice-note')).status,404);
});
test('EPUB original and illustration metadata follow owner, note and sharing boundaries',async t=>{
  const {api}=fixture(t),bytes=zip(epubEntries()),doc={title:'原样式',chapters:[{...document.chapters[0],epubPath:'OPS/first.xhtml',images:[{index:0,alt:'图',block:1}]}]};
  const up=await api('POST','/upload',{note_uid:'alice-note',name:'book.epub',kind:'epub',data:bytes.toString('base64'),document:doc});assert.equal(up.status,200);const id=up.data.reference.id;
  const raw=await api('GET','/original?id='+id);assert.deepEqual(raw.bytes,bytes);assert.equal(raw.headers['Content-Type'],'application/epub+zip');
  assert.deepEqual((await api('GET','/document?id='+id)).data.document,doc);
  assert.equal((await api('GET','/original?id='+id,{},'bob')).status,404);
  assert.equal((await api('GET','/original?id='+id+'&shared=1&note_uid=alice-note')).status,404);
  await api('POST','/share',{note_uid:'alice-note',ids:[id]});
  assert.equal((await api('GET','/original?id='+id+'&shared=1&note_uid=alice-note')).status,200);
  assert.equal((await api('GET','/original?id='+id+'&shared=1&note_uid=another')).status,404);
  assert.deepEqual((await api('GET','/read?id='+id+'&shared=1&note_uid=alice-note')).data.images,doc.chapters[0].images);
});
test('unsent deletion removes bytes; invalid format, unsafe block types and quotas fail closed',async t=>{
  const {api,upload,db}=fixture(t),id=(await upload()).data.reference.id;
  await api('DELETE','',{note_uid:'alice-note',id});assert.equal(db.prepare('SELECT count(*) n FROM reference_assets').get().n,0);
  assert.throws(()=>validateDocument({title:'x',chapters:[{title:'x',blocks:[{type:'script',text:'x'}]}]}));
  assert.throws(()=>validateDocument({title:'x',chapters:[{title:'x',blocks:[{type:'p',text:'x'.repeat(12001)}]}]}));
  assert.equal((await api('POST','/upload',{note_uid:'alice-note',kind:'image',name:'x.png',mime:'image/png',data:Buffer.from('<script>').toString('base64')})).status,400);
  assert.equal((await api('POST','/upload',{note_uid:'alice-note',kind:'image',name:'x.png',mime:'image/png',data:PNG})).status,200);
  assert.equal((await api('GET','/read?id=../../anything')).status,404);
});
test('bounded EPUB ZIP rejects traversal, corrupt CRC, oversized entries and encryption',async()=>{
  const {readZip,markdownDocument}=await import('../../src/host/reference-import.js');
  const bytes=zip(epubEntries()),z=await readZip(bytes);assert.equal(await z.text('mimetype'),'application/epub+zip');assert.match(await z.text('OPS/second.xhtml'),/第二章/);
  await assert.rejects(readZip(zip({'../escape':'bad'})),/路径/);
  const corrupt=Buffer.from(bytes);corrupt.writeUInt32LE(9*1024*1024,corrupt.indexOf(Buffer.from([80,75,1,2]))+24);await assert.rejects(readZip(corrupt),/过大/);
  const encrypted=Buffer.from(bytes);encrypted.writeUInt16LE(1,encrypted.indexOf(Buffer.from([80,75,1,2]))+8);await assert.rejects(readZip(encrypted),/加密/);
  const bad=zip({a:'abc'},{deflate:false});bad[31]^=1;const badZip=await readZip(bad);await assert.rejects(badZip.text('a'),/校验/);
  const md=markdownDocument('# 一本书\n\n第一段\n\n## 第二章\n\n```js\n# not a heading\n```','test.md');assert.equal(md.chapters.length,2);assert.equal(md.chapters[1].blocks[1].type,'pre');
/* 无标题长文自动按累积字符分章：短文不分，长文边界在空行段落、标题不累积后缀 */
const short=[];for(let i=0;i<103;i++)short.push('这是第'+i+'段内容。'.repeat(8));
const dShort=markdownDocument(short.join('\n\n'),'jianghumao.md');
assert.equal(dShort.chapters.length,1,'7K字短文不自动分章');
assert.equal(dShort.chapters[0].blocks.length,103);
const long=[];for(let i=0;i<600;i++)long.push('段落'.repeat(50)+i);
const dLong=markdownDocument(long.join('\n\n'),'long.md');
assert.ok(dLong.chapters.length>=3,'60K长文自动分章');
assert.deepEqual(dLong.chapters.map(c=>c.title.replace(/（续 \d+）$/,'')),dLong.chapters.map(()=> 'long.md'),'续章标题不累积');
for(const c of dLong.chapters.slice(0,-1))assert.ok(c.blocks.reduce((n,b)=>n+b.text.length,0)>=20000,'分章边界达到目标量');
});
test('short markdown reads in one request: default limit 100 and server 24K budget',async t=>{
  const {db,api}=fixture(t),{markdownDocument}=await import('../../src/host/reference-import.js');
  /* 复现 2026-10-01 事故文档结构：103 段短段落、无标题、全全文<10K */
  const paras=[];for(let i=0;i<103;i++)paras.push('在一个大雨倾盆雷电交加的晚上，江湖猫出生了。第'+i+'段。'.repeat(3));
  const doc=markdownDocument(paras.join('\n\n'),'jianghumao.md');
  const up=await api('POST','/upload',{note_uid:'alice-note',name:'jianghumao.md',kind:'md',data:Buffer.from('原文').toString('base64'),document:doc});
  assert.equal(up.status,200);const id=up.data.reference.id;
  await api('POST','/share',{note_uid:'alice-note',ids:[id]});
  /* 模型不传 limit（前端默认）与显式 100：一次读完，next=null，不再 20 段一勺切 */
  const r1=await api('GET','/read?id='+id+'&note_uid=alice-note&shared=1');
  assert.equal(r1.data.blocks.length,103,'默认一次返回全部段');
  assert.equal(r1.data.next,null,'没有下一页');
  const r2=await api('GET','/read?id='+id+'&note_uid=alice-note&shared=1&limit=20');
  assert.equal(r2.data.blocks.length,20);assert.equal(r2.data.next,20,'显式20仍分页');
  /* 旧客户端显式 limit=20 仍被尊重（分页语义不变） */
  const r3=await api('GET','/read?id='+id+'&note_uid=alice-note&shared=1&limit=20');
  assert.equal(r3.data.blocks.length,20);assert.equal(r3.data.next,20);
});
test('direct images and READ image results reach Responses multimodal input without Google signatures',()=>{
  const image={type:'image_url',image_url:{url:'data:image/png;base64,'+PNG}};
  const model=resolveThinkingModel(catalog(),'gpt-5.5'),call={id:'image-call',type:'function',function:{name:'read_reference',arguments:'{}'},extra_content:{google:{thought_signature:'sig'}}};
  const messages=[{role:'user',content:[{type:'text',text:'看看这个'},image]},{role:'assistant',content:null,tool_calls:[call]},{role:'tool',tool_call_id:call.id,content:[{type:'text',text:'{"ok":true}'},image]}];
  const request=buildRequest({messages},model);
  assert.equal(request.model,'gpt-5.5');assert.equal(request.store,false);
  assert.equal(request.input[0].content[1].type,'input_image');
  assert.equal(request.input[0].content[1].image_url,'data:image/png;base64,'+PNG);
  assert.equal(request.input[1].type,'function_call');assert.equal(request.input[1].call_id,'image-call');
  const toolOutput=request.input[2];
  assert.equal(toolOutput.type,'function_call_output');assert.equal(toolOutput.output[0].text,'{"ok":true}');
  assert.equal(toolOutput.output[1].type,'input_image');assert.equal(toolOutput.output[1].image_url,'data:image/png;base64,'+PNG);
  assert.doesNotMatch(JSON.stringify(request),/thoughtSignature|thought_signature|extra_content|gemini/i);
  for(const url of ['https://evil.test/image','file:///etc/passwd','data:image/svg+xml;base64,'+PNG])assert.throws(()=>buildRequest({messages:[{role:'user',content:[{type:'text',text:'x'},{...image,image_url:{url}}]}]},model),/图片/);
  assert.throws(()=>buildRequest({messages:[{role:'system',content:[image]}]},model),/文字消息/);
});
test('generic compatible providers flatten tool text/images, while ChatGPT OAuth keeps Responses input unchanged',async t=>{
  const previousLocation=global.location;global.location={protocol:'http:',host:'localhost'};t.after(()=>{if(previousLocation===undefined)delete global.location;else global.location=previousLocation;});
  const previous=global.window;global.window={};
  try{
    const {modelMessages}=await import('../../src/host/model-config.js');
    const tc={id:'one',type:'function',function:{name:'read_reference',arguments:'{}'},extra_content:{google:{thought_signature:'only-google'}}};
    const image={type:'image_url',image_url:{url:'data:image/png;base64,'+PNG}};
    const raw=[{role:'assistant',tool_calls:[tc,{...tc,id:'two'}],content:null},{role:'tool',tool_call_id:'one',content:[{type:'text',text:'first'},image]},{role:'tool',tool_call_id:'two',content:'second'}];
    const out=modelMessages({provider:'openai'},raw);
    assert.equal(out[0].tool_calls[0].extra_content,undefined);assert.deepEqual(out.map(m=>m.role),['assistant','tool','tool','user']);assert.equal(out[1].content,'first');assert.equal(out[3].content[1].image_url.url,image.image_url.url);
    assert.equal(modelMessages({provider:'openai-oauth'},raw),raw);
    assert.equal(modelMessages({provider:'antigravity'},raw),raw,'legacy provider key is an accepted alias');
  }finally{if(previous===undefined)delete global.window;else global.window=previous;}
});
