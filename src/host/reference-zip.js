// reference-zip: host-page module. ZIP 压缩包资料（flomo 导出 / MD / Word / HTML）。
// 与 EPUB 同一文档模型：原件留库不动，document 只存章节 blocks 与插图索引
// （zipPath 指向包内条目，docx 内嵌图为 data URL）。大 HTML 按月（flomo）或
// 标题分章，agent 分段阅读、按 image_index 逐张取图，不把整包塞进上下文。
import { readZip, markdownDocument } from './reference-import.js';
import { loadMammoth } from './vendor.js';

const IMAGE_MIME={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'};
const MAX_DOCS=300,MAX_CHAPTERS=1400,MAX_IMAGES=4000,MAX_DATA_IMAGES=32,MAX_DATA_URL=2*1024*1024,MAX_CHARS=2_900_000;
const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
const PLACEHOLDER='；文字版占位，用 image_index 看原图〕';

function extOf(name){const m=/\.([a-z0-9]+)$/i.exec(name);return m?m[1].toLowerCase():'';}
function baseName(name){return name.split('/').pop()||name;}
function stripExt(name){return name.replace(/\.[a-z0-9]+$/i,'');}
function isJunk(name){return name.split('/').some(p=>p==='__MACOSX'||p.startsWith('._')||p==='.DS_Store'||p==='Thumbs.db');}
function isDataImage(src){return /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(src)&&src.length<=MAX_DATA_URL;}

/* 把引用地址解析为 zip 内条目名：先按 html/md 所在目录拼相对路径，其次按包根
   相对路径，再退大小写不敏感匹配。data:image 地址原样返回（docx 内嵌图）；
   找不到返回 null（保留占位文字，不中断导入）。导出供单测覆盖。 */
export function resolveZipRef(names,lowered,baseDir,href){
  if(!href)return null;
  const raw=String(href).split('#')[0].split('?')[0].trim();
  if(!raw)return null;
  if(/^(https?:|file:|cid:|mailto:)/i.test(raw))return null;
  if(/^data:image\//i.test(raw))return isDataImage(raw)?raw:null;
  let text=raw;
  try{text=decodeURIComponent(raw);}catch(e){}
  if(/[\\\x00-\x1f]/.test(text)||/^[a-z][a-z\d+.-]*:/i.test(text))return null;
  const norm=parts=>{
    const out=[];
    for(const part of parts){
      if(!part||part==='.')continue;
      if(part==='..'){if(!out.length)return null;out.pop();}
      else out.push(part);
    }
    return out.length?out.join('/'):null;
  };
  const candidates=[];
  if(text.startsWith('/')){const n=norm(text.slice(1).split('/'));if(n)candidates.push(n);}
  else{
    const dir=baseDir.includes('/')?baseDir.slice(0,baseDir.lastIndexOf('/')+1):'';
    const n1=norm((dir+text).split('/')),n2=norm(text.split('/'));
    if(n1)candidates.push(n1);
    if(n2&&!candidates.includes(n2))candidates.push(n2);
  }
  for(const c of candidates){
    if(names.has(c))return c;
    const hit=lowered.get(c.toLowerCase());
    if(hit)return hit;
  }
  return null;
}

/* 文件分类：dir / md / html / docx / image / other（导出供单测） */
export function classifyZipEntry(name){
  if(name.endsWith('/'))return 'dir';
  const ext=extOf(name);
  if(['md','markdown','txt'].includes(ext))return 'md';
  if(['html','htm'].includes(ext))return 'html';
  if(ext==='docx')return 'docx';
  if(IMAGE_MIME[ext])return 'image';
  return 'other';
}

function blocksFrom(type,text){
  text=String(text||'').replace(/\r/g,'').trim();
  const result=[];
  for(let i=0;i<text.length;i+=6000)result.push({type,text:text.slice(i,i+6000)});
  return result;
}

const SKIP_TAGS=['script','style','noscript','iframe','object','embed','head','nav','footer','button','form','input','select','textarea','svg'];
const TEXT_TAGS={p:'p',h1:'h1',h2:'h2',h3:'h3',h4:'h4',h5:'h5',h6:'h6',pre:'pre',blockquote:'blockquote',li:'li',figcaption:'p',td:'p',th:'p'};

/* DOM → 有序条目流：{kind:'block',type,text} 与 {kind:'image',alt,zipPath,placeholder}。
   图片的 placeholder 是它自己的占位文本块对象——组装章节时占位块即锚点，
   block 下标天然正确。克隆域内先剔脚本、<br> 转真实换行；含 <img> 的文本
   元素按容器拆开遍历，保证 p 内嵌图也能入索引（EPUB 旧实现只覆盖直接子节点）。 */
function elementItems(root,ctx){
  const items=[];
  const addBlock=(type,text)=>{for(const b of blocksFrom(type,text))items.push({kind:'block',...b});};
  const addImage=img=>{
    const alt=(img.getAttribute('alt')||'').replace(/\s+/g,' ').trim().slice(0,200);
    const src=img.getAttribute('src')||'';
    let zipPath=null;
    if(/^data:/i.test(src)){if(isDataImage(src)&&ctx.dataTotal<MAX_DATA_IMAGES){zipPath=src;ctx.dataTotal++;ctx.imageTotal++;}}
    else{zipPath=resolveZipRef(ctx.names,ctx.lowered,ctx.baseDir,src);if(zipPath)ctx.imageTotal++;}
    const label=alt&&alt!=='memo image'?alt:baseName(src);
    const over=ctx.imageTotal>MAX_IMAGES;
    const placeholder={kind:'block',type:'p',text:'〔图片：'+(label||'图片 '+(ctx.imageTotal+1))+(over?'；超出收录上限〕':(zipPath?PLACEHOLDER:'；包内未找到，未收录〕'))};
    if(zipPath&&!over)items.push({kind:'image',alt:(label||'').slice(0,240),zipPath,placeholder});
    else items.push(placeholder);
  };
  const walk=node=>{
    if(node.nodeType===3){if(node.textContent.trim())addBlock('p',node.textContent);return;}
    if(node.nodeType!==1)return;
    const tag=node.localName.toLowerCase();
    if(SKIP_TAGS.includes(tag))return;
    if(tag==='img'){addImage(node);return;}
    if(TEXT_TAGS[tag]){
      if(node.querySelector('img')){for(const child of node.childNodes)walk(child);return;}
      addBlock(TEXT_TAGS[tag],node.textContent);return;
    }
    for(const child of node.childNodes)walk(child);
  };
  const scope=root.cloneNode(true);
  for(const unsafe of scope.querySelectorAll('script,style,iframe,object,svg,noscript'))unsafe.remove();
  for(const br of scope.querySelectorAll('br'))br.replaceWith('\n');
  walk(scope);
  return items;
}

/* 单张 <img>（flomo .files）转条目流 */
function imageItem(img,ctx){
  const holder=img.ownerDocument.createElement('div');
  holder.appendChild(img.cloneNode(false));
  return elementItems(holder,ctx);
}

/* 条目流 → 章节：h1/h2 开新章（同 markdownDocument 分章规则），空章丢弃 */
function itemsToChapters(items,firstTitle){
  const chapters=[{title:firstTitle,blocks:[],images:[]}];
  for(const it of items){
    let cur=chapters[chapters.length-1];
    if(it.kind==='image'){
      cur.blocks.push(it.placeholder);
      cur.images.push({alt:it.alt,zipPath:it.zipPath,block:cur.blocks.length-1});
      continue;
    }
    if(/^h[12]$/.test(it.type)&&cur.blocks.length){
      cur={title:it.text.slice(0,200),blocks:[],images:[]};
      chapters.push(cur);
    }else if(/^h[1-6]$/.test(it.type)&&!cur.blocks.length)cur.title=it.text.slice(0,200);
    cur.blocks.push(it);
  }
  return chapters.filter(c=>c.blocks.length);
}

/* 通用 HTML 文档 */
function htmlChapters(doc,ctx,fallbackTitle){
  doc.querySelectorAll('script,style,noscript,iframe,object,embed,nav,footer,aside,form').forEach(n=>n.remove());
  const root=doc.querySelector('article')||doc.querySelector('main')||doc.body||doc.documentElement;
  if(!root)return [];
  const title=(doc.querySelector('title')?.textContent||'').trim();
  return itemsToChapters(elementItems(root,ctx),title||fallbackTitle);
}

/* flomo 导出：<div class="memos"> 内每条 .memo = time + content + files(img)。
   导出为最新在前，先反转为时间升序再按月分章。 */
function flomoChapters(doc,ctx){
  const memos=[...doc.querySelectorAll('.memos .memo')];
  if(!memos.length)return [];
  const entries=[];
  for(const memo of memos){
    const time=(memo.querySelector(':scope > .time')?.textContent||'').replace(/\s+/g,' ').trim();
    const content=memo.querySelector(':scope > .content');
    const items=[];
    if(time)items.push({kind:'block',type:'p',text:'【'+time+'】'});
    if(content)items.push(...elementItems(content,ctx));
    for(const img of memo.querySelectorAll(':scope > .files img'))items.push(...imageItem(img,ctx));
    if(!items.some(it=>it.kind==='block'&&it.text.trim()))continue;
    entries.push({month:/^\d{4}-\d{2}/.test(time)?time.slice(0,7):'未标注时间',items});
  }
  entries.reverse();
  entries.sort((a,b)=>a.month<b.month?-1:a.month>b.month?1:0);
  const chapters=[];
  const append=(chapter,items)=>{
    for(const it of items){
      if(it.kind==='image'){chapter.blocks.push(it.placeholder);chapter.images.push({alt:it.alt,zipPath:it.zipPath,block:chapter.blocks.length-1});}
      else chapter.blocks.push(it);
    }
  };
  for(const e of entries){
    let chapter=chapters[chapters.length-1];
    if(!chapter||chapter.title!==e.month){
      if(chapters.length>=MAX_CHAPTERS){append(chapter,e.items);continue;}
      chapter={title:e.month,blocks:[],images:[]};chapters.push(chapter);
    }
    append(chapter,e.items);
  }
  return chapters.filter(c=>c.blocks.length);
}

/* Markdown：先把 ![](path) 换成可定位标记，markdownDocument 建章后回填插图位置 */
function markdownChapters(text,ctx,fallbackTitle){
  const refs=[];let n=0;
  const marked=text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g,(m,alt,src)=>{
    n++;
    const label=(alt||baseName(src)).slice(0,240);
    let zipPath=null;
    if(/^data:/i.test(src)){if(isDataImage(src)&&ctx.dataTotal<MAX_DATA_IMAGES){zipPath=src;ctx.dataTotal++;ctx.imageTotal++;}}
    else{zipPath=resolveZipRef(ctx.names,ctx.lowered,ctx.baseDir,src);if(zipPath)ctx.imageTotal++;}
    if(!zipPath)return '〔图片：'+label+'；包内未找到，未收录〕';
    if(ctx.imageTotal>MAX_IMAGES)return '〔图片：'+label+'；超出收录上限〕';
    const token='〔zipimg'+n+'｜'+label+'〕';
    refs.push({token,label,zipPath});
    return token;
  });
  const built=markdownDocument(marked,fallbackTitle),chapters=built.chapters;
  for(const c of chapters){
    c.images=[];
    for(const ref of refs){
      const at=c.blocks.findIndex(b=>b.text.includes(ref.token));
      if(at<0)continue;
      c.blocks[at].text=c.blocks[at].text.split(ref.token).join('〔图片：'+ref.label+PLACEHOLDER);
      c.images.push({alt:ref.label,block:at,zipPath:ref.zipPath});
    }
  }
  return chapters;
}

async function docxToHtml(bytes){
  /* mammoth 按需拉取：不再启动即载；失败/离线交由下方可读错误 */
  try{ await loadMammoth(); }catch{}
  if(typeof window.mammoth!=='object'||typeof window.mammoth.convertToHtml!=='function')
    throw new Error('Word 组件（mammoth）未加载，请刷新页面后重试。');
  const copy=new Uint8Array(bytes.length);copy.set(bytes);
  const res=await window.mammoth.convertToHtml({arrayBuffer:copy.buffer});
  return res.value||'';
}

/* 资料库直传 .docx：mammoth 语义 HTML → htmlChapters 同一管线（按 h1/h2 分章）。
   ctx 只给图片内嵌 data URL 预算；无包内路径。DOCX 图片 mammoth 默认转 data URL，
   elementItems 会把 img 收录为带 zipPath(=data URL) 的插图项。 */
export async function docxChapters(bytes,fallbackTitle){
  const html=await docxToHtml(bytes);
  const doc=new DOMParser().parseFromString(html,'text/html');
  const ctx={names:new Set(),lowered:new Map(),baseDir:'',imageTotal:0,dataTotal:0};
  return htmlChapters(doc,ctx,fallbackTitle);
}

export async function zipDocument(bytes,name,{onProgress}={}){
  let zip;
  try{zip=await readZip(bytes);}
  catch(e){throw new Error('ZIP 压缩包无法读取（可能已损坏或格式不兼容）。');}
  const names=new Set(zip.names());
  const lowered=new Map([...names].map(n=>[n.toLowerCase(),n]));
  const docs=[...names].filter(n=>!isJunk(n)&&['md','html','docx'].includes(classifyZipEntry(n))).sort(collator.compare);
  if(docs.length>MAX_DOCS)throw new Error('ZIP 内文档超过 '+MAX_DOCS+' 个，请分批上传。');
  if(!docs.length)throw new Error('压缩包里没有可阅读的文档（支持 MD、Word、HTML 与纯文本，flomo 导出直接上传）。');
  const ctx={names,lowered,baseDir:'',imageTotal:0,dataTotal:0};
  const chapters=[];let chars=0;
  for(const [index,path] of docs.entries()){
    onProgress?.('正在整理 ZIP：'+(index+1)+' / '+docs.length+'（'+baseName(path)+'）…');
    const kind=classifyZipEntry(path),fallbackTitle=stripExt(baseName(path));
    ctx.baseDir=path;
    let part=[];
    try{
      if(kind==='md')part=markdownChapters(await zip.text(path),ctx,fallbackTitle);
      else if(kind==='html'){
        const doc=new DOMParser().parseFromString(await zip.text(path),'text/html');
        part=doc.querySelector('.memos .memo')?flomoChapters(doc,ctx):htmlChapters(doc,ctx,fallbackTitle);
      }else if(kind==='docx')part=htmlChapters(new DOMParser().parseFromString(await docxToHtml(await zip.bytes(path)),'text/html'),ctx,fallbackTitle);
    }catch(e){
      if(/阅读容量|超过|过多|mammoth/.test(e.message))throw e;
      part=[{title:fallbackTitle+'（无法解析）',blocks:[{type:'p',text:'此文件无法解析：'+e.message}],images:[]}];   // 单文件失败不拖垮整包
    }
    for(const c of part){
      for(const b of c.blocks)chars+=b.text.length;
      if(chars>MAX_CHARS)throw new Error('压缩包文字总量超过阅读容量（约 300 万字符），请拆分后上传。');
      c.epubPath=path;
      if(chapters.length>=MAX_CHAPTERS){
        const last=chapters[chapters.length-1];
        const offset=last.blocks.length;
        last.blocks.push(...c.blocks);
        if(c.images?.length){
          last.images=last.images||[];
          for(const x of c.images)last.images.push({...x,block:x.block+offset});
        }
      }else chapters.push(c);
    }
  }
  if(!chapters.some(c=>c.blocks.length))throw new Error('压缩包里没有可阅读的文字。');
  for(const c of chapters)c.images=(c.images||[]).map((x,i)=>({index:i,alt:x.alt,block:Math.min(x.block,Math.max(0,c.blocks.length-1)),zipPath:x.zipPath}));
  return {title:stripExt(baseName(name))||'ZIP 资料',chapters};
}

/* agent 按需取图：包内条目解压（或 docx 内嵌 data URL 直用），并校验可解码。
   与 epubImage 同一约束：给模型的是真实解码过的图像，不是文件名。 */
export async function zipImageDataUrl(original,zipPath,signal){
  signal?.throwIfAborted();
  let url;
  if(zipPath.startsWith('data:')){
    if(!isDataImage(zipPath))throw new Error('内嵌插图无效或过大。');
    url=zipPath;
  }else{
    const mime=IMAGE_MIME[extOf(zipPath)];
    if(!mime)throw new Error('这张插图格式暂不支持。');
    const zip=await readZip(original);
    if(!zip.has(zipPath))throw new Error('这张插图在压缩包中缺失。');
    const data=await zip.bytes(zipPath);
    signal?.throwIfAborted();
    let binary='';
    for(let i=0;i<data.length;i+=0x8000)binary+=String.fromCharCode(...data.subarray(i,i+0x8000));
    url='data:'+mime+';base64,'+btoa(binary);
  }
  const img=new Image();img.src=url;
  await new Promise((resolve,reject)=>{
    const stop=()=>{img.src='';reject(signal?.reason||new Error('插图读取中断。'));};
    signal?.addEventListener('abort',stop,{once:true});
    img.decode().then(resolve,reject).finally(()=>signal?.removeEventListener('abort',stop));
  });
  return url;
}
