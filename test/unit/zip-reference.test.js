/* ZIP 资料单测（src/host/reference-zip.js + alongside-references.js 服务端校验）。
   浏览器才能跑 DOM/图片解码路径（见 docs/regression-zip-reference.js），
   这里覆盖纯函数层：条目分类、包内路径解析、readZip 列表/解压、服务端 schema。 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const {zip}=require('../reference-fixtures.cjs');
const {validateDocument}=require('../../alongside-references.js');

const names=new Set(['pkg/肖明的笔记.html','pkg/file/2026-01-02/350792/a.png','pkg/Docs/readme.md','独立.txt']);
const lowered=new Map([...names].map(n=>[n.toLowerCase(),n]));

test('classifyZipEntry：文档/图片/目录/其他分类',async()=>{
  const {classifyZipEntry}=await import('../../src/host/reference-zip.js');
  assert.equal(classifyZipEntry('a/b.md'),'md');
  assert.equal(classifyZipEntry('笔记.MARKDOWN'),'md');
  assert.equal(classifyZipEntry('x/y.txt'),'md');
  assert.equal(classifyZipEntry('a.htm'),'html');
  assert.equal(classifyZipEntry('a.HTML'),'html');
  assert.equal(classifyZipEntry('a.docx'),'docx');
  assert.equal(classifyZipEntry('a.png'),'image');assert.equal(classifyZipEntry('a.JPG'),'image');
  assert.equal(classifyZipEntry('a/'),'dir');
  assert.equal(classifyZipEntry('a.svg'),'other');assert.equal(classifyZipEntry('a.exe'),'other');
});

test('resolveZipRef：相对目录、越界、编码、大小写、协议白名单',async()=>{
  const {resolveZipRef}=await import('../../src/host/reference-zip.js');
  const r=(href,base='pkg/肖明的笔记.html')=>resolveZipRef(names,lowered,base,href);
  // flomo 场景：html 在顶层目录，img 引用 file/... 相对包内目录
  assert.equal(r('file/2026-01-02/350792/a.png'),'pkg/file/2026-01-02/350792/a.png');
  // ../ 与根相对
  assert.equal(r('../独立.txt'),'独立.txt');
  assert.equal(r('/独立.txt'),'独立.txt');
  // 百分号编码与大小写回退
  assert.equal(r('docs/README.md'),'pkg/Docs/readme.md');
  // data:image 合法直通（docx 内嵌），超长拒绝
  const small='data:image/png;base64,'+'A'.repeat(64);
  assert.equal(r(small),small);
  assert.equal(r('data:image/png;base64,'+'A'.repeat(3*1024*1024)),null);
  // 外部协议与危险输入
  assert.equal(r('https://evil/x.png'),null);
  assert.equal(r('javascript:alert(1)'),null);
  assert.equal(r('a\\b.png'),null);
  assert.equal(r('../../../../etc/passwd'),null);
  assert.equal(r('file/不存在的图.png'),null);
  assert.equal(r(''),null);
});

test('readZip：names() 列表 + deflate 解压往返（含 UTF-8 名与二进制）',async()=>{
  const {readZip}=await import('../../src/host/reference-import.js');
  const bytes=new Uint8Array(zip({'pkg/肖.html':'<p>hi</p>','b.bin':Buffer.from([1,2,3,255])},{deflate:true}));
  const z=await readZip(bytes);
  assert.deepEqual(z.names().sort(),['b.bin','pkg/肖.html']);
  assert.equal(await z.text('pkg/肖.html'),'<p>hi</p>');
  assert.equal(Buffer.from(await z.bytes('b.bin')).toString('hex'),'010203ff');
  const stored=await readZip(new Uint8Array(zip({'s.md':'x'},{deflate:false})));
  assert.equal(await stored.text('s.md'),'x');
  await assert.rejects(()=>readZip(new Uint8Array(64)),/ZIP|EPUB|压缩/);
});

test('validateDocument：ZIP 插图 zipPath（包内路径与 data URL）入库规则',()=>{
  const base=(zipPath)=>({title:'t',chapters:[{title:'c',epubPath:'pkg/x.html',blocks:[{type:'p',text:'a'}],images:[{index:0,alt:'图',block:0,zipPath}]}]});
  assert.deepEqual(validateDocument(base('pkg/file/a.png')).chapters[0].images,[{index:0,alt:'图',block:0,zipPath:'pkg/file/a.png'}]);
  assert.equal(validateDocument(base('data:image/png;base64,AAAA')).chapters[0].images[0].zipPath,'data:image/png;base64,AAAA');
  for(const bad of ['/abs.png','a/../b.png','http://x/y.png','C:\\\\x.png','a'.repeat(1025)])
    assert.throws(()=>validateDocument(base(bad)),/插图位置无效|内嵌插图无效/);
  assert.throws(()=>validateDocument(base('data:image/png;base64,'+'A'.repeat(3*1024*1024))),/内嵌插图无效或过大/);
  /* 2026-10-06：data 图总上限 32→96（md 抓取图同契约），33 章不再拒；改用 97 章验证 */
  const many={title:'t',chapters:Array.from({length:97},(_,i)=>({title:'c'+i,epubPath:'z'+i,blocks:[{type:'p',text:'x'}],images:[{index:0,alt:'',block:0,zipPath:'data:image/png;base64,AAAA'}]}))};
  assert.throws(()=>validateDocument(many),/内嵌插图过多/);
  const ok33={title:'t',chapters:Array.from({length:33},(_,i)=>({title:'c'+i,epubPath:'z'+i,blocks:[{type:'p',text:'x'}],images:[{index:0,alt:'',block:0,zipPath:'data:image/png;base64,AAAA'}]}))};
  assert.equal(validateDocument(ok33).chapters.flatMap(c=>c.images||[]).length,33);
  // 旧格式（EPUB 无 zipPath）不受影响
  const epub={title:'t',chapters:[{title:'c',epubPath:'OPS/a.xhtml',blocks:[{type:'p',text:'x'}],images:[{index:0,alt:'a',block:0}]}]};
  assert.deepEqual(validateDocument(epub).chapters[0].images,[{index:0,alt:'a',block:0}]);
});
