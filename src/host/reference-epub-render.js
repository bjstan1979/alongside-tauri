import parse from 'css-tree/parser';
import walk from 'css-tree/walker';
import generate from 'css-tree/generator';
import {ident} from 'css-tree/utils';
import {openEPUB,epubXML,epubPath,epubChapter} from './reference-import.js';
import { t } from './i18n.js';

const SVG='http://www.w3.org/2000/svg',MATH='http://www.w3.org/1998/Math/MathML';
const mathTags=new Set('math mrow mi mo mn ms mtext mspace mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mtd maligngroup malignmark semantics annotation'.split(' '));
const mathAttrs=new Set('display mathvariant mathsize mathcolor mathbackground stretchy symmetric fence separator accent accentunder lspace rspace linethickness numalign denomalign bevelled notation rowalign columnalign rowspacing columnspacing columnspan rowspan scriptlevel displaystyle'.split(' '));
const htmlTags=new Set('html body main article section div span p h1 h2 h3 h4 h5 h6 header footer aside nav figure figcaption img a br hr strong b em i u s del ins small sub sup mark q blockquote pre code kbd samp var abbr cite dfn time address ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr th td ruby rt rp bdi bdo wbr'.split(' '));
const svgTags=new Set('svg g path rect circle ellipse line polyline polygon text tspan textPath defs use symbol clipPath mask linearGradient radialGradient stop image title desc'.split(' '));
const htmlAttrs=new Set('id class title lang dir width height colspan rowspan scope start reversed value align valign'.split(' '));
const svgAttrs=new Set('id class viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry width height d points transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray opacity offset stop-color stop-opacity gradientUnits gradientTransform clip-path clipPathUnits mask maskUnits maskContentUnits font-family font-size font-weight text-anchor dominant-baseline dx dy rotate'.split(' '));
const dropped=new Set('script style link meta base iframe object embed form input button textarea select option audio video source track canvas noscript'.split(' '));
const noop='data:,';
const escCSS=s=>s.replace(/</g,'\\3c ');

export async function prepareEPUB(bytes,reading,signal){
  signal?.throwIfAborted();const book=await openEPUB(bytes);signal?.throwIfAborted();
  let chapters;
  if(reading.chapters.every(c=>c.epubPath)){
    let cursor=0;
    chapters=reading.chapters.map(c=>{const index=book.spine.findIndex((x,i)=>i>=cursor&&x.path===c.epubPath);if(index<0)throw new Error('EPUB 目录与原件不一致。');cursor=index+1;return book.spine[index];});
  }else{
    // Before styled reading, image-only chapters could be skipped on import.
    // Reproduce that filter, not a new index: old source coordinates stay valid.
    chapters=[];
    for(const item of book.spine){signal?.throwIfAborted();if(epubChapter(epubXML(await book.zip.text(item.path)),{legacy:true}).blocks.length)chapters.push(item);}
    if(chapters.length!==reading.chapters.length)throw new Error('旧 EPUB 索引与原件不一致，请使用文字模式或重新导入。');
  }
  return {...book,chapters,reading};
}
export async function loadEPUBChapter(book,index,signal){
  if(!Number.isInteger(index)||!book.chapters[index])throw new Error('EPUB 章节超出范围。');
  signal?.throwIfAborted();const item=book.chapters[index],doc=epubXML(await book.zip.text(item.path));
  const chapter=epubChapter(doc,{legacy:!book.reading.chapters[index].epubPath});
  const stored=book.reading.chapters[index].blocks;
  if(chapter.blocks.length!==stored.length||chapter.blocks.some((b,i)=>b.text!==stored[i].text||b.type!==stored[i].type))throw new Error('EPUB 文字索引与原件不一致，请重新导入以读取原样式。');
  signal?.throwIfAborted();return {...item,...chapter,doc};
}
function dataURL(bytes,mime){
  let raw='';for(let i=0;i<bytes.length;i+=32768)raw+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return 'data:'+mime+';base64,'+btoa(raw);
}
function imageMime(b){
  if(b[0]===137&&b[1]===80&&b[2]===78&&b[3]===71)return 'image/png';
  if(b[0]===255&&b[1]===216)return 'image/jpeg';
  if(String.fromCharCode(...b.subarray(0,3))==='GIF')return 'image/gif';
  if(String.fromCharCode(...b.subarray(0,4))==='RIFF'&&String.fromCharCode(...b.subarray(8,12))==='WEBP')return 'image/webp';
  return '';
}
export async function unobfuscateFont(bytes,algorithm,identifier){
  if(!algorithm)return bytes;
  let key,limit;
  if(algorithm==='http://www.idpf.org/2008/embedding'){
    if(!identifier||!globalThis.crypto?.subtle)throw new Error('这种字体需要安全连接，暂用系统字体。');
    key=new Uint8Array(await crypto.subtle.digest('SHA-1',new TextEncoder().encode(identifier.replace(/[\x20\t\r\n]/g,''))));limit=1040;
  }else if(algorithm==='http://ns.adobe.com/pdf/enc#RC'){
    const hex=identifier.replace(/^urn:uuid:/i,'').replace(/-/g,'');if(!/^[a-f\d]{32}$/i.test(hex))throw new Error('字体标识无效，暂用系统字体。');
    key=Uint8Array.from(hex.match(/../g),s=>parseInt(s,16));limit=1024;
  }else throw new Error('不支持加密字体。');
  const out=bytes.slice();for(let i=0;i<Math.min(out.length,limit);i++)out[i]^=key[i%key.length];return out;
}

// CSS is parsed, not regex-scrubbed. All URLs are rewritten to validated book
// assets. CSP and a script-disabled iframe are independent final boundaries.
export async function sanitizeEPUBCSS(text,base,asset,{inline=false,depth=0,seen=new Set()}={}){
  if(text.length>1024*1024||depth>8)return '';
  let ast;try{ast=parse(text,{context:inline?'declarationList':'stylesheet',parseCustomProperty:true});}catch{return '';}
  const jobs=[],imports=[];
  walk(ast,{enter(node,item,list){
    if(node.type==='Atrule'){
      const name=ident.decode(node.name).toLowerCase();
      if(name==='import'){
        if(item&&list)list.remove(item);
        const target=node.prelude?.children?.first;
        // Preserve ordinary media conditions; do not flatten layered/supports
        // imports into unconditional rules.
        const parts=node.prelude?[...node.prelude.children]:[];
        if(target&&['Url','String'].includes(target.type)&&(parts.length===1||parts.length===2&&parts[1].type==='MediaQueryList'))imports.push({path:target.value,media:parts[1]?generate(parts[1]):''});
        return walk.skip;
      }
      if(name==='namespace')return walk.skip; // namespace URIs are identifiers, not fetches
      if(!['media','supports','font-face','page','layer','keyframes','-webkit-keyframes'].includes(name)){if(item&&list)list.remove(item);return walk.skip;}
    }
    if(node.type==='Declaration'&&['behavior','-moz-binding'].includes(ident.decode(node.property).toLowerCase())){if(item&&list)list.remove(item);return walk.skip;}
    if(node.type==='Raw'){node.value='';}
    if(node.type==='Url')jobs.push((async()=>{node.value=node.value.startsWith('#')?node.value:await asset(node.value,'auto',false,base)||noop;})());
    if(node.type==='Function'&&/^(?:-webkit-)?image-set$/i.test(ident.decode(node.name)))for(const n of node.children)if(n.type==='String')jobs.push((async()=>{n.value=await asset(n.value,'image',false,base)||noop;})());
  }});
  // Preserve order for local @imports (top-level before ordinary declarations).
  await Promise.all(jobs);
  const imported=[];
  for(const {path,media}of imports){try{const resolved=epubPath(base,path);if(depth>=8||seen.has(resolved))continue;const css=await asset(resolved,'css',true);if(css){const safe=await sanitizeEPUBCSS(css,resolved,asset,{depth:depth+1,seen:new Set([...seen,resolved])});imported.push(media?'@media '+media+'{'+safe+'}':safe);}}catch{}}
  return escCSS(imported.join('\n')+generate(ast));
}

export function epubResources(book,signal){
  const cache=new Map(),warnings=new Set();let used=0,embedded=0;
  const deliver=value=>{signal?.throwIfAborted();embedded+=value.length;if(embedded>24*1024*1024)throw new Error('本章嵌入资源超过 24 MB，请切换文字模式或按张读图。');return value;};
  const asset=async(href,kind='auto',resolved=false,base='',stack=[])=>{
    signal?.throwIfAborted();let path;
    try{path=resolved?href:epubPath(base,href);}catch{warnings.add(t('外部或不安全资源已禁用'));return '';}
    if(!book.zip.has(path)){warnings.add(t('部分书内资源缺失'));return '';}
    if(stack.includes(path)||stack.length>5)return '';
    const key=kind+':'+path;if(cache.has(key))return deliver(await cache.get(key));
    const result=(async()=>{
      let bytes=await book.zip.bytes(path);signal?.throwIfAborted();
      if((used+=bytes.length)>48*1024*1024)throw new Error('本章资源超过阅读容量。');
      if(kind==='css'){if(bytes.length>1024*1024)return '';return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
      const mime=imageMime(bytes);
      if(mime)return dataURL(bytes,mime);
      if(/\.svg$/i.test(path)||book.media.get(path)==='image/svg+xml'){
        const raw=epubXML(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
        const out=document.implementation.createDocument(SVG,'svg');
        const nested=(url,k,r,b)=>asset(url,k,r,b,[...stack,path]);
        const safe=await cloneEPUBNode(raw.documentElement,out,path,nested,new Map(),new Map());
        if(!safe)return '';return dataURL(new TextEncoder().encode(new XMLSerializer().serializeToString(safe)),'image/svg+xml');
      }
      if(kind==='image'){warnings.add(t('部分插图格式暂不支持'));return '';}
      if(/\.(?:otf|ttf|woff2?)$/i.test(path)||/^(?:font\/|application\/(?:vnd.ms-opentype|x-font-))/.test(book.media.get(path)||'')){
        try{bytes=await unobfuscateFont(bytes,book.encryptionMethods.get(path),book.identifier);}catch(e){warnings.add(e.message);return '';}
        const sig=String.fromCharCode(...bytes.subarray(0,4));
        const fontMime=sig==='wOFF'?'font/woff':sig==='wOF2'?'font/woff2':sig==='OTTO'?'font/otf':bytes[0]===0&&bytes[1]===1&&bytes[2]===0&&bytes[3]===0?'font/ttf':'';
        if(fontMime)return dataURL(bytes,fontMime);
      }
      warnings.add(t('部分资源格式暂不支持'));return '';
    })();cache.set(key,result);return deliver(await result);
  };
  return {asset,warnings};
}
async function cloneEPUBNode(node,out,base,asset,blocks,images,depth=0){
  if(depth>200)return null;   // 恶意/畸形章节的深嵌套不再同步递归爆栈拖垮整个渲染
  if(node.nodeType===3)return out.createTextNode(node.textContent);
  if(node.nodeType!==1)return null;
  const tag=node.localName,svg=node.namespaceURI===SVG,math=node.namespaceURI===MATH;
  if(svg&&tag==='style'){const style=out.createElementNS(SVG,'style');style.textContent=await sanitizeEPUBCSS(node.textContent,base,asset);return style;}
  if(dropped.has(tag)||svg&&!svgTags.has(tag)||math&&!mathTags.has(tag)||!svg&&!math&&!htmlTags.has(tag))return null;
  const copy=svg||math?out.createElementNS(svg?SVG:MATH,tag):out.createElement(tag);
  for(const attr of node.attributes){
    const name=attr.name;
    if(((svg?svgAttrs:htmlAttrs).has(name)||math&&mathAttrs.has(name))&&attr.value.length<12000){
      if(svg&&(/url\s*\(/i.test(attr.value)||attr.value.includes('\\'))){if(/^url\(\s*#[\w.-]+\s*\)$/.test(attr.value))copy.setAttribute(name,attr.value);}
      else copy.setAttribute(name,attr.value);
    }
  }
  if(node.hasAttribute('style')){const css=await sanitizeEPUBCSS(node.getAttribute('style'),base,asset,{inline:true});if(css)copy.setAttribute('style',css);}
  if(tag==='img'||svg&&tag==='image'){
    const href=node.getAttribute('src')||node.getAttribute('href')||node.getAttributeNS('http://www.w3.org/1999/xlink','href');
    const url=href?await asset(href,'image',false,base):'';
    if(url)copy.setAttribute(svg?'href':'src',url);
    if(!svg){copy.setAttribute('alt',node.getAttribute('alt')||t('书中插图'));copy.setAttribute('decoding','async');}
  }
  if(svg&&['use','textPath'].includes(tag)){
    const href=node.getAttribute('href')||node.getAttributeNS('http://www.w3.org/1999/xlink','href');if(/^#[\w.-]+$/.test(href||''))copy.setAttribute('href',href);
  }
  if(!svg&&tag==='a'){
    const href=node.getAttribute('href');if(href){try{
      const hash=href.includes('#')?decodeURIComponent(href.slice(href.indexOf('#')+1)):'';
      const path=href.startsWith('#')?base:epubPath(base,href);
      copy.setAttribute('data-epub-link',JSON.stringify({path,hash}));copy.setAttribute('href','#');
    }catch{copy.setAttribute('title',t('外部链接已禁用'));}}
  }
  if(blocks.has(node))copy.setAttribute('data-epub-block',String(blocks.get(node)));
  if(images.has(node)){copy.setAttribute('data-epub-image',String(images.get(node)));copy.setAttribute('aria-label','插图 '+(images.get(node)+1));}
  for(const child of node.childNodes){const safe=await cloneEPUBNode(child,out,base,asset,blocks,images,depth+1);if(safe)copy.append(safe);}
  return copy;
}
export async function styledEPUBChapter(book,index,signal){
  const chapter=await loadEPUBChapter(book,index,signal),resources=epubResources(book,signal);
  const {asset,warnings}=resources,out=document.implementation.createHTMLDocument('');out.head.replaceChildren();
  const policy=out.createElement('meta');policy.httpEquiv='Content-Security-Policy';policy.content="default-src 'none'; script-src 'none'; connect-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; media-src 'none'";out.head.append(policy);
  const style=out.createElement('style');style.textContent='html{color:#252422;background:#fff}body{margin:20px;font:16px/1.8 "PingFang SC","Hiragino Sans GB","Segoe UI","Microsoft YaHei UI","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif;overflow-wrap:anywhere}img,svg{max-width:100%;height:auto}table{max-width:100%}a{color:inherit}';out.head.append(style);
  for(const n of chapter.doc.querySelectorAll('style,link')){
    let css='';
    if(n.localName==='style')css=await sanitizeEPUBCSS(n.textContent,chapter.path,asset);
    else if((n.getAttribute('rel')||'').toLowerCase()==='stylesheet'&&n.getAttribute('href')){try{const path=epubPath(chapter.path,n.getAttribute('href'));css=await sanitizeEPUBCSS(await asset(path,'css',true),path,asset);}catch{warnings.add(t('外部或无效样式已禁用'));}}
    if(css){const s=out.createElement('style');s.textContent=css;out.head.append(s);}
  }
  const blocks=new Map(),images=new Map(chapter.images.map(x=>[x.node,x.index]));
  chapter.nodes.forEach((n,i)=>{const el=n.nodeType===3?n.parentElement:n;if(!blocks.has(el))blocks.set(el,i);});
  const originalBody=chapter.doc.querySelector('body')||chapter.doc.documentElement,safe=await cloneEPUBNode(originalBody,out,chapter.path,asset,blocks,images);
  if(safe){if(safe.localName==='body')out.body.replaceWith(safe);else out.body.append(safe);}
  for(const name of ['class','id','lang','dir'])if(chapter.doc.documentElement.hasAttribute(name))out.documentElement.setAttribute(name,chapter.doc.documentElement.getAttribute(name));
  const viewport=chapter.doc.querySelector('meta[name="viewport"]')?.getAttribute('content')||'';
  const box=chapter.doc.documentElement.localName==='svg'?chapter.doc.documentElement.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number):null;
  const width=Number(/width\s*=\s*([\d.]+)/i.exec(viewport)?.[1]||box?.[2]),height=Number(/height\s*=\s*([\d.]+)/i.exec(viewport)?.[1]||box?.[3]);
  const fixed=chapter.fixed&&width>0&&height>0&&width<=10000&&height<=10000?{width,height}:null;
  if(chapter.fixed&&!fixed)warnings.add(t('未找到有效的固定版式尺寸，按流式显示'));
  if(fixed){const s=out.createElement('style');s.textContent='html,body{margin:0;width:'+width+'px;min-height:'+height+'px}';out.head.append(s);}
  signal?.throwIfAborted();return {html:'<!doctype html>'+out.documentElement.outerHTML,fixed,images:chapter.images.map(({node,...x})=>x),warnings:[...warnings],path:chapter.path};
}
export async function epubImage(book,chapterIndex,imageIndex,signal){
  const chapter=await loadEPUBChapter(book,chapterIndex,signal),image=chapter.images[imageIndex];
  if(!Number.isInteger(imageIndex)||imageIndex<0||!image)throw new Error('EPUB 插图序号超出范围。');
  const {asset}=epubResources(book,signal);let url;
  if(image.node.localName==='svg'){
    const out=document.implementation.createDocument(SVG,'svg');
    const safe=await cloneEPUBNode(image.node,out,chapter.path,asset,new Map(),new Map());
    for(const node of chapter.doc.querySelectorAll('head style,head link[rel="stylesheet"]')){
      let css='';try{if(node.localName==='style')css=await sanitizeEPUBCSS(node.textContent,chapter.path,asset);else{const path=epubPath(chapter.path,node.getAttribute('href'));css=await sanitizeEPUBCSS(await asset(path,'css',true),path,asset);}}catch{}
      if(css){const style=out.createElementNS(SVG,'style');style.textContent=css;safe.prepend(style);}
    }
    url=dataURL(new TextEncoder().encode(new XMLSerializer().serializeToString(safe)),'image/svg+xml');
  }else url=await asset(image.node.getAttribute('src'),'image',false,chapter.path);
  if(!url)throw new Error('这张插图缺失、是外部资源或格式暂不支持。');
  signal?.throwIfAborted();const img=new Image();img.src=url;
  await new Promise((resolve,reject)=>{
    const stop=()=>{img.src='';reject(signal.reason);};signal?.addEventListener('abort',stop,{once:true});
    img.decode().then(resolve,reject).finally(()=>signal?.removeEventListener('abort',stop));
  });
  signal?.throwIfAborted();const w=img.naturalWidth,h=img.naturalHeight;
  if(!w||!h)throw new Error('插图尺寸无法读取。');
  const scale=Math.min(1,2400/Math.max(w,h),Math.sqrt(4000000/(w*h))),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.floor(w*scale));canvas.height=Math.max(1,Math.floor(h*scale));
  try{const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const dataUrl=canvas.toDataURL('image/jpeg',0.88);if(dataUrl.length>4*1024*1024)throw new Error('插图过大，无法发送。');
    return {dataUrl,index:image.index,alt:image.alt,block:image.block};
  }finally{canvas.width=canvas.height=0;img.src='';}
}
