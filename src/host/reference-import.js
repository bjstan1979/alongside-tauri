// Reading copies are inert text blocks, never publisher HTML/CSS or scripts.
// EPUB ZIP entries stay in memory; nothing is extracted to filesystem paths.
const decoder=new TextDecoder('utf-8',{fatal:true});
const limit=32*1024*1024;
function safePath(name){
  if(!name||name.startsWith('/')||/[\\\x00-\x1f]/.test(name)||name.split('/').some(p=>p==='..')||/^[a-z]+:/i.test(name))throw new Error('EPUB 中包含不安全的文件路径。');
  return name;
}
function crc32(bytes){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
export async function readZip(bytes){
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u16=p=>v.getUint16(p,true),u32=p=>v.getUint32(p,true);
  let end=-1;
  for(let p=bytes.length-22;p>=Math.max(0,bytes.length-65557);p--)if(u32(p)===0x06054b50&&p+22+u16(p+20)===bytes.length){end=p;break;}
  if(end<0)throw new Error('不是完整的 EPUB 文件。');
  const count=u16(end+10),start=u32(end+16),size=u32(end+12);
  if(u16(end+4)||u16(end+6)||u16(end+8)!==count||count>5000||!count||start+size!==end)throw new Error('不支持这种 EPUB 压缩格式或文件过大。');
  const entries=new Map();let p=start,total=0;
  for(let n=0;n<count;n++){
    if(p+46>end||u32(p)!==0x02014b50)throw new Error('EPUB 目录损坏。');
    const flags=u16(p+8),method=u16(p+10),crc=u32(p+16),packed=u32(p+20),unpacked=u32(p+24),nameLen=u16(p+28),extra=u16(p+30),comment=u16(p+32),offset=u32(p+42);
    if(p+46+nameLen+extra+comment>end)throw new Error('EPUB 目录损坏。');
    const name=safePath(decoder.decode(bytes.subarray(p+46,p+46+nameLen)));
    if(flags&1)throw new Error('暂不支持加密 EPUB，请使用无加密版本。');
    total+=unpacked;
    if(total>limit||unpacked>8*1024*1024||![0,8].includes(method)||entries.has(name)||offset+30>start||u32(offset)!==0x04034b50)throw new Error('EPUB 内容过大、重复或压缩格式无效。');
    const dataStart=offset+30+u16(offset+26)+u16(offset+28);
    if(dataStart+packed>start || u16(offset+8)!==method || u16(offset+6)!==flags || decoder.decode(bytes.subarray(offset+30,offset+30+u16(offset+26)))!==name)throw new Error('EPUB 文件条目损坏。');
    entries.set(name,{method,crc,unpacked,data:bytes.subarray(dataStart,dataStart+packed)});p+=46+nameLen+extra+comment;
  }
  if(p!==end)throw new Error('EPUB 目录不完整。');
  const cache=new Map();
  return {has:name=>entries.has(name),async text(name){
    safePath(name);if(cache.has(name))return cache.get(name);
    const e=entries.get(name);if(!e)throw new Error('EPUB 缺少章节文件：'+name);
    let out=e.data;
    if(e.method===8){
      const reader=new Blob([e.data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const chunks=[];let size=0;
      try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>e.unpacked||size>8*1024*1024)throw new Error('EPUB 解压大小超过限制。');chunks.push(value);}}
      finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
      out=new Uint8Array(size);let pos=0;for(const c of chunks){out.set(c,pos);pos+=c.length;}
    }
    if(out.length!==e.unpacked||crc32(out)!==e.crc)throw new Error('EPUB 文件校验失败，可能已损坏。');
    const text=decoder.decode(out);cache.set(name,text);return text;
  }};
}
function xml(text){
  // DTDs are unnecessary for reading text and could hide entity expansion.
  if(/<!ENTITY/i.test(text))throw new Error('EPUB 包含不支持的 XML 实体声明。');
  // XHTML ebooks often use HTML named entities supplied by an external DTD.
  // Decode only isolated entity names, never publisher markup or external DTDs.
  const entityDecoder=document.createElement('textarea');
  text=text.replace(/&([a-zA-Z][a-zA-Z0-9]+);/g,(entity,name)=>{
    if(['amp','lt','gt','quot','apos'].includes(name))return entity;
    entityDecoder.innerHTML=entity;const decoded=entityDecoder.value;
    return decoded===entity?entity:[...decoded].map(c=>'&#'+c.codePointAt(0)+';').join('');
  });
  const doc=new DOMParser().parseFromString(text.replace(/<!DOCTYPE[^>]*>/gi,''),'application/xhtml+xml');
  if(doc.getElementsByTagName('parsererror').length)throw new Error('EPUB XML 无法解析。');return doc;
}
const elements=(root,name)=>[...root.getElementsByTagNameNS('*',name)];
const blocksFrom=(type,text)=>{
  text=String(text||'').replace(/\r/g,'').trim();const result=[];
  for(let i=0;i<text.length;i+=6000)result.push({type,text:text.slice(i,i+6000)});return result;
};
export function markdownDocument(text,name){
  if(text.includes('\0'))throw new Error('Markdown 文件包含二进制内容。');
  if(text.length>3000000)throw new Error('资料最多支持 300 万字符。');
  const chapters=[];let chapter={title:name,blocks:[]},paragraph=[],code=null;
  const flush=()=>{chapter.blocks.push(...blocksFrom('p',paragraph.join('\n')));paragraph=[];};
  for(const line of text.replace(/^\uFEFF/,'').split(/\r?\n/)){
    const fence=/^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if(code){if(fence&&fence[1][0]===code.fence[0]&&fence[1].length>=code.fence.length&&!fence[2].trim()){chapter.blocks.push(...blocksFrom('pre',code.lines.join('\n')));code=null;}else code.lines.push(line);continue;}
    if(fence){flush();code={fence:fence[1],lines:[]};continue;}
    const heading=/^(#{1,6})\s+(.+)$/.exec(line);
    if(heading){flush();if(heading[1].length<=2 && chapter.blocks.length){chapters.push(chapter);chapter={title:heading[2],blocks:[]};}else if(!chapter.blocks.length)chapter.title=heading[2];chapter.blocks.push(...blocksFrom('h'+heading[1].length,heading[2]));}
    else if(!line.trim())flush();
    else if(/^\s*([-*+] |\d+[.)] )/.test(line)){flush();chapter.blocks.push(...blocksFrom('li',line.replace(/^\s*([-*+] |\d+[.)] )/,'')));}
    else if(/^>\s?/.test(line)){flush();chapter.blocks.push(...blocksFrom('blockquote',line.replace(/^>\s?/,'')));}
    else paragraph.push(line);
  }
  flush();if(code)chapter.blocks.push(...blocksFrom('pre',code.lines.join('\n')));
  if(chapter.blocks.length)chapters.push(chapter);
  if(!chapters.length)throw new Error('文件里没有可阅读的文字。');
  return {title:chapters[0].title||name,chapters};
}
export async function epubDocument(bytes,name){
  const zip=await readZip(bytes);
  if(!zip.has('mimetype')||(await zip.text('mimetype')).trim()!=='application/epub+zip')throw new Error('不是有效的 EPUB 文件。');
  if(zip.has('META-INF/encryption.xml')){
    const encryption=xml(await zip.text('META-INF/encryption.xml'));
    // Font obfuscation is common and is not book DRM; fonts are never loaded.
    if(elements(encryption,'EncryptionMethod').some(n=>!['http://www.idpf.org/2008/embedding','http://ns.adobe.com/pdf/enc#RC'].includes(n.getAttribute('Algorithm'))))throw new Error('暂不支持有 DRM 加密的 EPUB。');
  }
  const container=xml(await zip.text('META-INF/container.xml'));
  const opf=elements(container,'rootfile')[0]?.getAttribute('full-path');if(!opf)throw new Error('EPUB 缺少阅读目录。');
  const pkg=xml(await zip.text(opf)),base=opf.includes('/')?opf.slice(0,opf.lastIndexOf('/')+1):'';
  const resolve=href=>{
    if(!href || /^[a-z]+:|^\/|\\/i.test(href))throw new Error('EPUB 包含外部章节。');
    const parts=[];for(const part of (base+decodeURIComponent(href.split('#')[0])).split('/')){if(part==='..'){if(!parts.length)throw new Error('EPUB 路径越界。');parts.pop();}else if(part&&part!=='.')parts.push(part);}return safePath(parts.join('/'));
  };
  const items=new Map(elements(pkg,'item').map(n=>[n.getAttribute('id'),n]));
  const title=elements(pkg,'title')[0]?.textContent.trim()||name,chapters=[];let total=0,blockCount=0;
  for(const ref of elements(pkg,'itemref')){
    const item=items.get(ref.getAttribute('idref'));if(!item)throw new Error('EPUB 章节顺序不完整。');
    if(!['application/xhtml+xml','text/html'].includes(item.getAttribute('media-type')))continue;
    const doc=xml(await zip.text(resolve(item.getAttribute('href')))),body=elements(doc,'body')[0];if(!body)continue;
    const blocks=[];
    const add=(type,text)=>{for(const block of blocksFrom(type,text)){total+=block.text.length;if(++blockCount>40000||total>3000000)throw new Error('这本书超过第一版的阅读容量。');blocks.push(block);}};
    const walk=node=>{
      if(node.nodeType===3){add('p',node.textContent);return;}
      if(node.nodeType!==1||['script','style','iframe','object','svg','noscript','head'].includes(node.localName))return;
      if(node.localName==='img'){add('p','〔插图'+(node.getAttribute('alt')?'：'+node.getAttribute('alt'):'')+'；当前为文字阅读版〕');return;}
      if(['p','h1','h2','h3','h4','h5','h6','pre','blockquote','li'].includes(node.localName)){
        for(const unsafe of node.querySelectorAll('script,style,iframe,object,svg'))unsafe.remove();
        add(node.localName,node.textContent);return;
      }
      for(const child of node.childNodes)walk(child);
    };
    walk(body);if(!blocks.length)continue;
    if(chapters.length>=1500)throw new Error('这本书超过第一版的阅读容量。');
    const heading=blocks.find(b=>/^h[1-6]$/.test(b.type));
    chapters.push({title:heading?.text||elements(doc,'title')[0]?.textContent.trim()||'第 '+(chapters.length+1)+' 节',blocks});
  }
  if(!chapters.length)throw new Error('EPUB 中没有可阅读的文字章节。');return {title,chapters};
}
export async function parseReference(file,options={}){
  const name=file.name||'粘贴的图片.png';
  if(file.size>20*1024*1024)throw new Error('单份资料最多 20 MB。');
  const bytes=new Uint8Array(await file.arrayBuffer());
  let kind,mime=file.type,document=null;
  if(/\.(md|markdown)$/i.test(name)){kind='md';if(file.size>4*1024*1024)throw new Error('Markdown 文件最多 4 MB。');document=markdownDocument(decoder.decode(bytes),name);}
  else if(/\.epub$/i.test(name)){kind='epub';document=await epubDocument(bytes,name);}
  else if(/\.pdf$/i.test(name)){
    if(!new TextDecoder().decode(bytes.subarray(0,1024)).includes('%PDF-'))throw new Error('PDF 文件格式无效。');
    kind='pdf';mime='application/pdf';
    const {pdfDocument}=await import('./reference-pdf.js');
    document=await pdfDocument(bytes,name,options);
  }
  else {
    kind='image';if(file.size>4*1024*1024)throw new Error('单张图片最多 4 MB，请缩小后上传。');
    mime=bytes[0]===137&&bytes[1]===80?'image/png':bytes[0]===255&&bytes[1]===216?'image/jpeg':String.fromCharCode(...bytes.slice(0,3))==='GIF'?'image/gif':String.fromCharCode(...bytes.slice(8,12))==='WEBP'?'image/webp':'';
    if(!mime)throw new Error('支持 PNG、JPEG、WebP、GIF、MD、EPUB 和 PDF。');
  }
  // FileReader avoids spreading multi-megabyte buffers into a JS call stack.
  const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(new Error('文件读取失败。'));r.readAsDataURL(file);});
  return {name,kind,mime,data,document};
}
