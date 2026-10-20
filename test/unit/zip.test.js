const {test}=require('node:test'),assert=require('node:assert/strict');
test('Markdown ZIP uses valid UTF8 headers, offsets, lengths and known CRC32',async()=>{
  const {markdownZip,safeExportName}=await import('../../src/host/zip.js');
  const files=[{name:'001-中文.md',text:'123456789'},{name:'002-空页.md',text:''}];
  const b=Buffer.from(await markdownZip(files).arrayBuffer());let pos=0;const offsets=[];
  for(const f of files){offsets.push(pos);assert.equal(b.readUInt32LE(pos),0x04034b50);assert.equal(b.readUInt16LE(pos+6),0x800);assert.equal(b.readUInt16LE(pos+8),0);const n=b.readUInt16LE(pos+26),size=b.readUInt32LE(pos+18);assert.equal(b.subarray(pos+30,pos+30+n).toString(),f.name);assert.equal(b.subarray(pos+30+n,pos+30+n+size).toString(),f.text);assert.equal(b.readUInt32LE(pos+14),f.text?0xcbf43926:0);pos+=30+n+size;}
  const start=pos;
  for(const [i,f]of files.entries()){assert.equal(b.readUInt32LE(pos),0x02014b50);assert.equal(b.readUInt32LE(pos+42),offsets[i]);const n=b.readUInt16LE(pos+28);assert.equal(b.subarray(pos+46,pos+46+n).toString(),f.name);pos+=46+n;}
  assert.equal(b.readUInt32LE(pos),0x06054b50);assert.equal(b.readUInt16LE(pos+10),2);assert.equal(b.readUInt32LE(pos+16),start);assert.equal(b.readUInt32LE(pos+12),pos-start);assert.equal(b.length,pos+22);
  assert.equal(safeExportName('../坏/名字:*?'), '.._坏_名字___');assert.ok(!safeExportName('a'.repeat(200)).includes('/'));assert.equal(safeExportName('   '),'未命名笔记');
  assert.throws(()=>markdownZip([{name:'../bad.md',text:'x'}]));assert.throws(()=>markdownZip([{name:'same',text:''},{name:'same',text:''}]));
});
