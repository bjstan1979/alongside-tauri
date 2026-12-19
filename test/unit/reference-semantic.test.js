'use strict';
// 参考资料语义索引与 /search 字面0命中回落（2026-10-08，Windows 现场驱动）：
// 金瓶梅搜「马鞭打」0 命中（原文「拿马鞭子打了」），需要语义通道救场。
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {installEmbed}=require('../../alongside-embed.js');
const {installReferences}=require('../../alongside-references.js');

const document={title:'金瓶梅测试本',chapters:[
  {title:'第十九回',blocks:[{type:'p',text:'西门庆心中记仇，把这小妮子跣剥去身上衣服，拿马鞭子打了二三十下，打的妮子杀猪般也似叫。'},{type:'p',text:'蒋竹山招赘入门，李瓶儿盼望落空。'}]},
  {title:'第二十回',blocks:[{type:'p',text:'孟玉楼提议大家凑份子，为西门庆贺喜。'}]},
]};

// 确定性假嵌入：关键词命中→固定方向分量，归一化。让"马鞭/打"类查询与含词块高相似。
function fakeEmbed(text){
  const d=new Array(8).fill(0);
  const add=(w,i)=>{if(String(text).includes(w))d[i]+=1;};
  add('马鞭',0);add('鞭',0);add('打',0);add('妮子',0);add('衣服',0);
  add('西门庆',1);add('李瓶儿',2);add('蒋竹山',3);add('孟玉楼',4);add('份子',4);add('贺喜',4);
  const n=Math.sqrt(d.reduce((s,v)=>s+v*v,0))||1;
  return d.map(v=>v/n);
}
function fixture(t,{key='x'.repeat(30)}={}){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ref-embed-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'embedding.json'),JSON.stringify({base:'https://fake.embed/v1',model:'fake-model',key}));
  db.exec("CREATE TABLE notes(note_uid TEXT,user TEXT,bookshelf_uid TEXT);INSERT INTO notes VALUES('alice-note','alice','alice-shelf')");
  const routesEmbed=new Map(),routesRef=new Map(),refCalls=[];
  const embed=installEmbed({db,route:(m,p,h)=>routesEmbed.set(m+' '+p,h),readBody:async r=>JSON.stringify(r),
    json:(_r,s,d)=>({status:s,data:d}),root,interval:0,
    fetchImpl:async(url,opts)=>({ok:true,status:200,json:async()=>({data:JSON.parse(opts.body).input.map(t=>({embedding:fakeEmbed(t)}))})})});
  installReferences({db,route:(m,p,h)=>routesRef.set(m+' '+p,h),readBody:async r=>JSON.stringify(r),
    json:(_r,s,d)=>({status:s,data:d}),
    semanticReferences:async(user,q,opts)=>{refCalls.push({user,q,...opts});return embed.semanticReferences(user,q,opts);}});
  const apiRef=(method,path,body={},query='',USER='alice')=>{
    const u=new URL('http://test/api/references'+path+query);
    const h=routesRef.get(method+' '+u.pathname);
    if(!h)throw new Error('route 未注册: '+method+' '+u.pathname);
    return h({USER,u,req:body,res:{writeHead(){},end(){}}});
  };
  const uploadAndShare=async()=>{
    const up=await apiRef('POST','/upload',{note_uid:'alice-note',name:'金瓶梅.md',kind:'md',data:Buffer.from('x').toString('base64'),document});
    assert.equal(up.status,200,'upload 应成功');
    const id=up.data.reference.id;
    const sh=await apiRef('POST','/share',{note_uid:'alice-note',ids:[id]});
    assert.equal(sh.status,200,'share 应成功');
    return id;
  };
  const search=async(q)=>await apiRef('GET','/search',{},'?note_uid=alice-note&query='+encodeURIComponent(q));
  return {db,embed,apiRef,refCalls,uploadAndShare,search};
}

test('资料索引：shared 资料被嵌入，chunks 落库；重复索引不重嵌',async t=>{
  const {db,embed,uploadAndShare}=fixture(t);
  const id=await uploadAndShare();
  const out=await embed.ensureFreshRefs('alice',{budget:3});
  assert.equal(out.indexed,1,'shared 未索引资料应被索引');
  const chunks=db.prepare('SELECT count(*) c FROM ref_embed_chunks WHERE reference_id=?').get(id).c;
  assert.ok(chunks>=2,'至少两个语义块');
  const meta=db.prepare('SELECT * FROM ref_embed_meta WHERE reference_id=?').get(id);
  assert.equal(meta.chunks,chunks);
  const again=await embed.ensureFreshRefs('alice',{budget:3});
  assert.equal(again.indexed,0,'已索引且模型未变不应重嵌');
});

test('/search 字面命中 → 直接返回不走语义',async t=>{
  const {embed,uploadAndShare,search,refCalls}=fixture(t);
  await uploadAndShare();
  await embed.ensureFreshRefs('alice',{budget:3});
  const r=await search('马鞭子');
  assert.ok(r.data.matches.length>=1,'字面「马鞭子」应直接命中');
  assert.equal(r.data.semantic,undefined,'字面命中不标 semantic');
  assert.equal(refCalls.length,0,'字面命中不得调用语义通道');
});

test('/search 字面 0 命中 → 单次请求内自动回落语义（现场复现：马鞭打）',async t=>{
  const {embed,uploadAndShare,search,refCalls}=fixture(t);
  await uploadAndShare();
  await embed.ensureFreshRefs('alice',{budget:3});
  // '马鞭打' 在原文（'拿马鞭子打了'）无连续字面命中——单次请求直接走回落
  const r=await search('马鞭打');
  assert.ok(refCalls.length>=1,'0 命中应触发语义通道');
  assert.equal(r.data.matches[0].reference_id,r.data.matches[0].id,'搜索结果提供 read_reference 兼容字段');
  assert.equal(r.data.semantic,true,'回落命中标记 semantic:true');
  assert.ok(r.data.matches.length>=1,'语义应召回马鞭打片段');
  assert.equal(typeof r.data.matches[0].id,'string');
  assert.equal(typeof r.data.matches[0].chapter,'number');
  assert.ok(r.data.matches[0].text.includes('马鞭'),'召回内容应与马鞭相关');
});

test('未配置嵌入（key 空）时 /search 字面照常、不炸',async t=>{
  const {uploadAndShare,search}=fixture(t,{key:''});
  await uploadAndShare();
  const r=await search('马鞭子');
  assert.ok(r.data.matches.length>=1,'未启用语义时字面照常');
  const r2=await search('马鞭打');
  assert.equal(r2.data.matches.length,0,'0 命中且语义未启用 → 安静回空');
});

test('资料长块保留末尾，清空正文后移除旧向量并记录已处理',async t=>{
  const {db,embed,uploadAndShare}=fixture(t);
  const id=await uploadAndShare();
  const update=text=>db.prepare('UPDATE reference_assets SET document=? WHERE user=? AND id=?')
    .run(JSON.stringify({chapters:[{blocks:[{text}]}]}),'alice',id);
  update('甲'.repeat(5000)+'马鞭');
  await embed.reindexReference('alice',id);
  assert.ok(db.prepare("SELECT text FROM ref_embed_chunks WHERE text LIKE '%马鞭%'").get());
  update('');
  await embed.reindexReference('alice',id);
  assert.equal(db.prepare('SELECT count(*) n FROM ref_embed_chunks').get().n,0);
  assert.equal(db.prepare('SELECT chunks FROM ref_embed_meta').get().chunks,0);
});
