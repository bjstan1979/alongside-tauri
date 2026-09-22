'use strict';
const zlib=require('node:zlib');
function crc32(b){let c=0xffffffff;for(const n of b){c^=n;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function zip(entries,{deflate=true}={}){
  const locals=[],central=[];let offset=0;
  for(const [name,value] of Object.entries(entries)){
    const filename=Buffer.from(name),raw=Buffer.from(value),packed=deflate?zlib.deflateRawSync(raw):raw,crc=crc32(raw);
    const l=Buffer.alloc(30);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(deflate?8:0,8);l.writeUInt32LE(crc,14);l.writeUInt32LE(packed.length,18);l.writeUInt32LE(raw.length,22);l.writeUInt16LE(filename.length,26);
    const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(deflate?8:0,10);c.writeUInt32LE(crc,16);c.writeUInt32LE(packed.length,20);c.writeUInt32LE(raw.length,24);c.writeUInt16LE(filename.length,28);c.writeUInt32LE(offset,42);
    locals.push(l,filename,packed);central.push(c,filename);offset+=l.length+filename.length+packed.length;
  }
  const dir=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(entries).length,8);end.writeUInt16LE(Object.keys(entries).length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,dir,end]);
}
function epubEntries(){return {
  mimetype:'application/epub+zip',
  'META-INF/container.xml':'<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
  'OPS/book.opf':'<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>在字里行间一起读</dc:title></metadata><manifest><item id="b" href="second.xhtml" media-type="application/xhtml+xml"/><item id="a" href="first.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
  'OPS/first.xhtml':'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head><body><h1>第一章 · 看见</h1><p>读书不是赶路，是把注意力交还给自己。</p><script>window.referenceXSS=1</script><p>这一段来自第一章，可以与笔记里的同一句区分。</p><p>停顿&nbsp;&mdash;&nbsp;接着读。</p></body></html>',
  'OPS/second.xhtml':'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章</title></head><body><h1>第二章 · 相伴</h1>'+Array.from({length:85},(_,i)=>'<p>第 '+i+' 段：并肩读书，我们把值得保留的想法写下来。</p>').join('')+'</body></html>',
};}
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ZkAAAAASUVORK5CYII=';
module.exports={zip,epubEntries,PNG};
