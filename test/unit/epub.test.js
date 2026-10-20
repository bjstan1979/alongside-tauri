const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {validateDocument}=require('../../alongside-references.js');
test('EPUB path resolution and binary ZIP reads keep assets inside the book',async()=>{
  const {epubPath,readZip}=await import('../../src/host/reference-import.js');
  const {zip}=require('../reference-fixtures.cjs'),bytes=Buffer.from([0,255,1,250]);
  assert.equal(epubPath('OPS/chapters/one.xhtml','../images/a%20b.png'),'OPS/images/a b.png');
  for(const href of ['https://evil/a','//evil/a','/api/session','../../escape','%2Fetc/a','%5cetc','data:image/png,x'])assert.throws(()=>epubPath('OPS/a.xhtml',href));
  assert.deepEqual(Buffer.from(await (await readZip(zip({'img.bin':bytes}))).bytes('img.bin')),bytes);
});
test('EPUB metadata rejects unsafe paths and invalid illustration coordinates',()=>{
  const c={title:'章',blocks:[{type:'p',text:'段'}],epubPath:'OPS/one.xhtml',images:[{index:0,alt:'图',block:0}]};
  const doc={title:'书',chapters:[c]};assert.deepEqual(validateDocument(doc),doc);
  for(const bad of [{epubPath:'../escape'},{epubPath:'https://evil/a'},{images:[{index:2,alt:'x',block:0}]},{images:[{index:0,alt:'x',block:9}]}])assert.throws(()=>validateDocument({title:'书',chapters:[{...c,...bad}]}));
});
test('EPUB CSS rewrites URLs and escaped image-set, bounds imports and drops raw syntax',async()=>{
  const {sanitizeEPUBCSS}=await import('../../src/host/reference-epub-render.js');let calls=[];
  const asset=async(value,kind)=>{calls.push([value,kind]);if(kind==='css')return '.imported{color:green}';if(value==='local.png')return 'data:image/png;base64,AA==';return '';};
  const css=await sanitizeEPUBCSS('@import "base.css";.x{color:red;background:url(local.png);background-image:im\\61ge-set("https://evil.test/a" 1x);behavior:url(evil);--raw:url(https://evil.test/b);content:"</style><script>bad</script>"}','OPS/book.xhtml',asset);
  assert.match(css,/\.imported\{color:green\}/);assert.match(css,/data:image\/png/);assert.ok(!css.includes('https://evil'));assert.ok(!css.includes('behavior'));assert.ok(!css.includes('</style>'));assert.ok(calls.length<10);
  const media=await sanitizeEPUBCSS('@import "a.css" print; @namespace h "http://www.w3.org/1999/xhtml";h|p{color:red}','OPS/book.xhtml',asset);
  assert.match(media,/@media print/);assert.match(media,/@namespace h/);
});
test('IDPF and Adobe font obfuscation is reversible and never touches bytes beyond its prefix',async()=>{
  const {unobfuscateFont}=await import('../../src/host/reference-epub-render.js');const original=Uint8Array.from({length:2000},(_,i)=>i%256),uid='urn:uuid:12345678-1234-1234-1234-123456789abc';
  for(const [algorithm,key,len]of [['http://www.idpf.org/2008/embedding',crypto.createHash('sha1').update(uid).digest(),1040],['http://ns.adobe.com/pdf/enc#RC',Buffer.from(uid.slice(9).replaceAll('-',''),'hex'),1024]]){const obfuscated=original.slice();for(let i=0;i<len;i++)obfuscated[i]^=key[i%key.length];assert.deepEqual(await unobfuscateFont(obfuscated,algorithm,uid),original);}
  await assert.rejects(unobfuscateFont(original,'DRM',uid));
});
