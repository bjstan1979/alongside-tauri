// Small ZIP STORE writer: UTF-8 names, CRC32, no dependency or network request.
// Intended for bounded notebook text exports, not ZIP64 or arbitrary paths.
const encoder=new TextEncoder();
const table=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});
function crc32(bytes){let crc=0xffffffff;for(const b of bytes)crc=table[(crc^b)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
export function safeExportName(value){return Array.from(String(value||'').replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g,'_').replace(/[. ]+$/g,'').trim()).slice(0,80).join('')||'未命名笔记';}
export function markdownZip(files){
  if(!Array.isArray(files)||!files.length||files.length>1000)throw new Error('导出页数无效');
  const chunks=[],directory=[],seen=new Set();let offset=0,centralSize=0,total=0;
  const header=size=>{const bytes=new Uint8Array(size);return {bytes,v:new DataView(bytes.buffer)};};
  for(const file of files){
    if(typeof file.name!=='string'||/[\/\\\x00]/.test(file.name)||seen.has(file.name))throw new Error('导出文件名无效或重复');seen.add(file.name);
    if(typeof file.text!=='string')throw new Error('导出正文无效');
    const name=encoder.encode(file.name),data=encoder.encode(file.text);total+=data.length;
    if(!name.length||name.length>65535||total>65*1024*1024)throw new Error('导出内容过大');
    const crc=crc32(data),local=header(30),central=header(46);
    local.v.setUint32(0,0x04034b50,true);local.v.setUint16(4,20,true);local.v.setUint16(6,0x800,true);
    local.v.setUint16(12,33,true); // 1980-01-01, deterministic archive metadata.
    local.v.setUint32(14,crc,true);local.v.setUint32(18,data.length,true);local.v.setUint32(22,data.length,true);local.v.setUint16(26,name.length,true);
    central.v.setUint32(0,0x02014b50,true);central.v.setUint16(4,20,true);central.v.setUint16(6,20,true);central.v.setUint16(8,0x800,true);central.v.setUint16(14,33,true);
    central.v.setUint32(16,crc,true);central.v.setUint32(20,data.length,true);central.v.setUint32(24,data.length,true);central.v.setUint16(28,name.length,true);central.v.setUint32(42,offset,true);
    chunks.push(local.bytes,name,data);directory.push(central.bytes,name);offset+=30+name.length+data.length;centralSize+=46+name.length;
  }
  const end=header(22);end.v.setUint32(0,0x06054b50,true);end.v.setUint16(8,files.length,true);end.v.setUint16(10,files.length,true);end.v.setUint32(12,centralSize,true);end.v.setUint32(16,offset,true);
  return new Blob([...chunks,...directory,end.bytes],{type:'application/zip'});
}
