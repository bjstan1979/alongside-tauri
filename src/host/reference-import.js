// Reading indexes are inert text blocks. Publisher rendering is separately
// sanitized and sandboxed by reference-epub.js; originals are never injected.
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
  const zip={has:name=>entries.has(name),names:()=>[...entries.keys()],async bytes(name){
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
    cache.set(name,out);return out;
  },async text(name){return decoder.decode(await zip.bytes(name));}};
  return zip;
}
export function epubXML(text){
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
const xml=epubXML;
const elements=(root,name)=>[...root.getElementsByTagNameNS('*',name)];
const blocksFrom=(type,text)=>{
  text=String(text||'').replace(/\r/g,'').trim();const result=[];
  for(let i=0;i<text.length;i+=6000)result.push({type,text:text.slice(i,i+6000)});return result;
};
/* md 直传图片支持：本地相对路径/远程 https 图片在导入期抓为 data URL 记入
   images 索引（与 EPUB/ZIP 同一 images 契约），正文落图片占位块。
   预算：24 张/张 2MB/总 24MB——与 mammoth docx 默认转换行为对齐，超限降级为占位文字不中断导入。 */
const MD_IMAGE_LIMITS={count:24,perImage:2*1024*1024,total:24*1024*1024};
export async function collectMarkdownImages(text,{keepTokens=false}={}){
  /* OCR#27：Electron 走 preload 注入的 ipc fetcher（主进程 net.fetch，无 CORS）；
     纯浏览器退到裸 fetch——CORS 放行的源能抓到，其余降级占位（与旧行为一致）。 */
  let fetcher=null;
  if(typeof window!=='undefined'&&typeof window.__alongsideFetchImage==='function')fetcher=window.__alongsideFetchImage;
  else if(typeof window!=='undefined'&&typeof window.fetch==='function')fetcher=src=>window.fetch(src,{mode:'cors'}).then(r=>r.ok?r.arrayBuffer().then(b=>{const u=new Uint8Array(b);let bin='';for(let i=0;i<u.length;i+=8192)bin+=String.fromCharCode.apply(null,u.subarray(i,i+8192));return 'data:'+(r.headers.get('content-type')||'image/png').split(';')[0]+';base64,'+btoa(bin);}):null).catch(()=>null);
  if(!fetcher)return {refs:[],collected:text};   // 无窗口环境（API 单测）：零行为差异
  const re=/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const refs=[];let total=0,n=0,m;
  const pending=[];
  /* OCR#26：计数上限用独立游标——旧写法 refs.length 恒 0，收集永不设限；
     超 24 张的匹配不入 pending，原文保持原样（第 25 张起保持原文）。 */
  while((m=re.exec(text))){
    if(pending.length>=MD_IMAGE_LIMITS.count)break;
    const alt=(m[1]||'').replace(/\s+/g,' ').trim().slice(0,200)||('图片 '+(pending.length+1));
    let src=m[2];try{src=decodeURIComponent(src);}catch{}
    pending.push({full:m[0],alt,src});
  }
  for(const p of pending){
    let zipPath=null;
    if(total<MD_IMAGE_LIMITS.total){   /* 预算耗尽后不再发起抓取（OCR#26） */
      if(/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+\/=]+$/i.test(p.src)){
        if(p.src.length<=MD_IMAGE_LIMITS.perImage&&total+p.src.length<=MD_IMAGE_LIMITS.total){zipPath=p.src;total+=p.src.length;}
      }else if(/^https?:\/\//i.test(p.src)){
        try{const d=await fetcher(p.src);if(d&&d.length<=MD_IMAGE_LIMITS.perImage&&total+d.length<=MD_IMAGE_LIMITS.total){zipPath=d;total+=d.length;}}catch{}
      }
    }
    n++;
    let tokPrefix='ALONGSIDE_MDIMG_';while(text.includes(tokPrefix))tokPrefix+='X';
    const token=keepTokens?(tokPrefix+n+'_TOKEN'):('\u0000MDIMG'+n+'\u0000');   // 先用不可碰撞 token 占住原文位置，序列化后换占位文字
    /* OCR#27 收尾：抓取失败/超预算的 https 图**保持原文语法**（阅读器 inlineMD 行内路径
       兜底渲染为 <img>），不再吞成"未能抓取"占位文字——那是把唯一信息抹掉。 */
    refs.push({token,alt:p.alt,zipPath,placeholder:zipPath?('〔图片：'+p.alt+'；文字版占位，用 image_index 看原图〕'):null});
  }
  /* 按出现序 token 化（只换前 refs.length 个图；第 25 张起保持原文，阅读器兜底渲染） */
  let i=0;
  const rawCollected=text.replace(re,(whole)=>{
    const r=refs[i++];
    return r&&r.placeholder?r.token:whole;   // 无占位（未收录）：原文原样保留
  });
  const collected=keepTokens?rawCollected:rawCollected.replace(/\u0000MDIMG\d+\u0000/g,m=>{const r=refs.find(x=>x.token===m);return r&&r.placeholder?r.placeholder:m;});
  return {refs,collected};
}
export function markdownDocument(text,name){
  if(text.includes('\0'))throw new Error('Markdown 文件包含二进制内容。');
  if(text.length>3000000)throw new Error('资料最多支持 300 万字符。');
  const chapters=[];let chapter={title:name,blocks:[]},paragraph=[],code=null;
  /* 无标题长文（如通篇段落的小说/手稿）自动按累积字符分章：边界在空行段落处，
     不切碎句子。目标 ~20000 字/章，与 read 的 24K 响应预算对齐，
     保证一章一读（2026-10-01 jianghumao.md 7K 字被 20 段一勺切 7 次才读完） */
  const MD_AUTO_CHAPTER_CHARS=20000;
  const chapterChars=()=>chapter.blocks.reduce((n,b)=>n+b.text.length,0);
  /* OCR：续号按基础标题各自计（全局 chapters.length 会在含 h1/h2 的文档里
     把后文第一次分章标成「续 4」这类误导 TOC 的序号） */
  const splitCounts=new Map();
  const maybeSplitChapter=()=>{ if(chapterChars()>=MD_AUTO_CHAPTER_CHARS){const base=String(chapter.title||name).replace(/（续 \d+）$/,'');chapters.push(chapter);const n=(splitCounts.get(base)||0)+1;splitCounts.set(base,n);chapter={title:base+'（续 '+n+'）',blocks:[]};} };
  const flush=()=>{chapter.blocks.push(...blocksFrom('p',paragraph.join('\n')));paragraph=[];maybeSplitChapter();};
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
export function epubPath(base,href){
  if(!href||/^[a-z][a-z\d+.-]*:|^\/|[\\\x00-\x20]/i.test(href))throw new Error('EPUB 包含外部或无效路径。');
  const raw=decodeURIComponent(href.split('#')[0]);
  if(/^[a-z][a-z\d+.-]*:|^\/|[\\\x00-\x1f?]/i.test(raw))throw new Error('EPUB 路径无效。');
  const parts=[];for(const part of ((base.includes('/')?base.slice(0,base.lastIndexOf('/')+1):'')+raw).split('/')){if(part==='..'){if(!parts.length)throw new Error('EPUB 路径越界。');parts.pop();}else if(part&&part!=='.')parts.push(part);}
  return safePath(parts.join('/'));
}
export async function openEPUB(bytes){
  const zip=await readZip(bytes);
  if(!zip.has('mimetype')||(await zip.text('mimetype')).trim()!=='application/epub+zip')throw new Error('不是有效的 EPUB 文件。');
  const encryptionMethods=new Map();
  if(zip.has('META-INF/encryption.xml')){
    const encryption=xml(await zip.text('META-INF/encryption.xml'));
    if(elements(encryption,'EncryptionMethod').some(n=>!['http://www.idpf.org/2008/embedding','http://ns.adobe.com/pdf/enc#RC'].includes(n.getAttribute('Algorithm'))))throw new Error('暂不支持有 DRM 加密的 EPUB。');
    for(const node of elements(encryption,'EncryptedData')){
      const uri=elements(node,'CipherReference')[0]?.getAttribute('URI'),method=elements(node,'EncryptionMethod')[0]?.getAttribute('Algorithm');
      if(uri)encryptionMethods.set(epubPath('',uri),method);
    }
  }
  const container=xml(await zip.text('META-INF/container.xml'));
  const opf=elements(container,'rootfile')[0]?.getAttribute('full-path');if(!opf)throw new Error('EPUB 缺少阅读目录。');
  const pkg=xml(await zip.text(opf));
  const items=new Map(elements(pkg,'item').map(n=>[n.getAttribute('id'),n]));
  const metadata=elements(pkg,'meta'),fixed=metadata.some(n=>n.getAttribute('property')==='rendition:layout'&&n.textContent.trim()==='pre-paginated');
  const uid=pkg.documentElement.getAttribute('unique-identifier');
  const identifier=elements(pkg,'identifier').find(n=>n.getAttribute('id')===uid)?.textContent.replace(/[\x20\t\r\n]/g,'')||'';
  const spine=[],media=new Map();
  for(const item of items.values()){try{media.set(epubPath(opf,item.getAttribute('href')),item.getAttribute('media-type'));}catch{}}
  for(const ref of elements(pkg,'itemref')){
    const item=items.get(ref.getAttribute('idref'));if(!item)throw new Error('EPUB 章节顺序不完整。');
    if(!['application/xhtml+xml','text/html','image/svg+xml'].includes(item.getAttribute('media-type')))continue;
    const properties=(ref.getAttribute('properties')||'').split(/\s+/);
    spine.push({path:epubPath(opf,item.getAttribute('href')),fixed:properties.includes('rendition:layout-pre-paginated')||fixed&&!properties.includes('rendition:layout-reflowable')});
  }
  if(spine.length>1500)throw new Error('EPUB 最多支持 1500 个章节文件。');
  return {zip,spine,media,identifier,encryptionMethods,title:elements(pkg,'title')[0]?.textContent.trim()||''};
}
export function epubChapter(doc,{legacy=false}={}){
  const body=elements(doc,'body')[0]||(doc.documentElement.localName==='svg'?doc.documentElement:null),blocks=[],nodes=[],images=[];
  if(!body)return {blocks,nodes,images,title:''};
  const add=(node,type,text)=>{const out=blocksFrom(type,text);for(const b of out){nodes.push(node);blocks.push(b);}};
  const walk=node=>{
      if(node.nodeType===3){add(node,'p',node.textContent);return;}
      if(node.nodeType!==1||['script','style','iframe','object','svg','noscript','head'].includes(node.localName))return;
      if(node.localName==='img'){add(node,'p','〔插图'+(node.getAttribute('alt')?'：'+node.getAttribute('alt'):'')+'；当前为文字阅读版〕');return;}
      if(['p','h1','h2','h3','h4','h5','h6','pre','blockquote','li'].includes(node.localName)){
        const clean=node.cloneNode(true);for(const unsafe of clean.querySelectorAll('script,style,iframe,object,svg'))unsafe.remove();
        add(node,node.localName,clean.textContent);return;
      }
      for(const child of node.childNodes)walk(child);
    };
  walk(body);
  // Preserve old text coordinates exactly. New image-only chapters get one
  // placeholder; old indexes can be mapped without rewriting any stored record.
  for(const node of [...(body.localName==='svg'?[body]:[]),...body.querySelectorAll('img,svg')]){
    if(node.parentElement?.closest('svg,script,style,object,iframe'))continue;
    if(images.length>=2000)throw new Error('单章插图过多，最多支持 2000 张。');
    const at=nodes.findIndex(n=>n===node||n.nodeType===1&&n.contains(node));
    images.push({node,index:images.length,alt:(node.getAttribute('alt')||node.querySelector('title')?.textContent||'插图 '+(images.length+1)).slice(0,240),block:Math.max(0,at)});
  }
  if(!blocks.length&&!legacy&&images.length)add(body,'p','〔本章为插图，请按需读取图片。〕');
  const heading=blocks.find(b=>/^h[1-6]$/.test(b.type));
  return {blocks,nodes,images,title:heading?.text||elements(doc,'title')[0]?.textContent.trim()||''};
}
export async function epubDocument(bytes,name){
  const book=await openEPUB(bytes),chapters=[];let chars=0,count=0;
  for(const item of book.spine){
    const c=epubChapter(xml(await book.zip.text(item.path)));if(!c.blocks.length)continue;
    for(const b of c.blocks){chars+=b.text.length;if(++count>40000||chars>3000000)throw new Error('这本书超过阅读容量。');}
    chapters.push({title:c.title||'第 '+(chapters.length+1)+' 节',blocks:c.blocks,epubPath:item.path,images:c.images.map(({node,...info})=>info)});
  }
  if(!chapters.length)throw new Error('EPUB 中没有可阅读的章节。');return {title:book.title||name,chapters};
}
export async function parseReference(file,options={}){
  const name=file.name||'粘贴的图片.png';
  if(file.size>20*1024*1024)throw new Error('单份资料最多 20 MB。');
  const bytes=new Uint8Array(await file.arrayBuffer());
  let kind,mime=file.type,document=null;
  if(/\.(md|markdown)$/i.test(name)){
    kind='md';if(file.size>4*1024*1024)throw new Error('Markdown 文件最多 4 MB。');
    /* md 图片抓取（2026-10-06）：![](https://…/data:) 抓为 data URL 入 images 索引，
       正文换图片占位块——AI 可 image_index 读图、阅读器可原位渲染。失败降级为纯占位。 */
    const {refs,collected}=await collectMarkdownImages(decoder.decode(bytes),{keepTokens:true});
    document=markdownDocument(collected,name);
    const placedRefs=refs.filter(r=>r.placeholder);
    if(placedRefs.length){
      /* 使用唯一 token 精确匹配（避免正文里字面的「〔图片：」碰撞或截断复制）。 */
      for(const c of document.chapters){
        let n=0;
        c.images=[];
        for(let bi=0;bi<c.blocks.length;bi++){
          const b=c.blocks[bi];
          for(const hit of placedRefs){
            const at=b.text.indexOf(hit.token);
            if(at<0)continue;
            b.text=b.text.slice(0,at)+hit.placeholder+b.text.slice(at+hit.token.length);
            if(hit.zipPath)c.images.push({index:n++,alt:hit.alt,block:bi,zipPath:hit.zipPath,placeholder:hit.placeholder});
          }
        }
        /* 空数组保留：与 zip 契约一致（服务端归一化后统一带 index）——上方 c.images=[] 已保证无图章节也带空数组 */
      }
    }
  }
  else if(/\.docx$/i.test(name)){
    /* Word 直传资料库：mammoth→HTML→分章，同一套 h1/h2 章规则与插图管线。
       OCR(98ccc4e簇)#6：归一化 images.index——服务端校验要求 index 严格连续，
       缺 index 的插图会被静默丢弃（agent image_index 落空=图片对 AI 不可见）。 */
    kind='zip';const {docxChapters}=await import('./reference-zip.js');
    const chapters=await docxChapters(bytes,name.replace(/\.docx$/i,''));
    if(!chapters.some(c=>c.blocks.length))throw new Error('Word 文档里没有可阅读的文字。');
    let chars=0;for(const c of chapters)for(const b of c.blocks){chars+=b.text.length;if(chars>3000000)throw new Error('资料最多支持 300 万字符。');}
    for(const c of chapters)if(c.images?.length)c.images=c.images.map((x,i)=>({index:i,alt:x.alt,block:Math.min(x.block,Math.max(0,c.blocks.length-1)),zipPath:x.zipPath}));
    document={title:chapters[0].title||name,chapters};
  }
  else if(/\.epub$/i.test(name)){kind='epub';document=await epubDocument(bytes,name);}
  else if(/\.zip$/i.test(name)){kind='zip';const {zipDocument}=await import('./reference-zip.js');document=await zipDocument(bytes,name,options);}
  else if(/\.pdf$/i.test(name)){
    if(!new TextDecoder().decode(bytes.subarray(0,1024)).includes('%PDF-'))throw new Error('PDF 文件格式无效。');
    kind='pdf';mime='application/pdf';
    const {pdfDocument}=await import('./reference-pdf.js');
    document=await pdfDocument(bytes,name,options);
  }
  else {
    kind='image';if(file.size>4*1024*1024)throw new Error('单张图片最多 4 MB，请缩小后上传。');
    mime=bytes[0]===137&&bytes[1]===80?'image/png':bytes[0]===255&&bytes[1]===216?'image/jpeg':String.fromCharCode(...bytes.slice(0,3))==='GIF'?'image/gif':String.fromCharCode(...bytes.slice(8,12))==='WEBP'?'image/webp':'';
    if(!mime)throw new Error('支持 PNG、JPEG、WebP、GIF、MD、Word（.docx）、EPUB、PDF 和 ZIP 压缩包（flomo 导出等）。');
  }
  // FileReader avoids spreading multi-megabyte buffers into a JS call stack.
  const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(new Error('文件读取失败。'));r.readAsDataURL(file);});
  return {name,kind,mime,data,document};
}
