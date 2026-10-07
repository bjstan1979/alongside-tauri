// PDF originals remain private. Only selected pages are rasterized, never a whole
// book. PDF.js is lazy-loaded from our own runtime assets (no CDN or PDF scripts).
let library;
async function pdfLibrary(){
  if(!library){
    const url=new URL('/vendor/pdfjs/pdf.min.mjs',location.href).href;
    library=import(/* @vite-ignore */ url).then(pdf=>{
      pdf.GlobalWorkerOptions.workerSrc=new URL('/vendor/pdfjs/pdf.worker.min.mjs',location.href).href;
      return pdf;
    }).catch(e=>{library=null;throw e;});
  }
  return library;
}
export async function loadPDF(bytes,signal){
  signal?.throwIfAborted();
  const pdf=await pdfLibrary();signal?.throwIfAborted();
  const base=new URL('/vendor/pdfjs/',location.href).href;
  const task=pdf.getDocument({data:bytes,cMapUrl:base+'cmaps/',cMapPacked:true,
    standardFontDataUrl:base+'standard_fonts/',wasmUrl:base+'wasm/',iccUrl:base+'iccs/',
    enableXfa:false,stopAtErrors:true,canvasMaxAreaInBytes:32*1024*1024});
  const stop=()=>{task.destroy().catch(()=>{});};
  signal?.addEventListener('abort',stop,{once:true});
  try{
    const doc=await task.promise;signal?.throwIfAborted();
    if(doc.numPages>1500)throw new Error('PDF 最多支持 1500 页。');
    return {doc,async destroy(){signal?.removeEventListener('abort',stop);await task.destroy();}};
  }catch(e){
    signal?.removeEventListener('abort',stop);await task.destroy().catch(()=>{});
    if(signal?.aborted)throw signal.reason;
    if(e.name==='PasswordException')throw new Error('暂不支持需要密码的 PDF，请先提供可直接打开的版本。');
    throw new Error(e.message?.startsWith('PDF 最多')?e.message:'PDF 无法读取，请检查文件是否完整、未加密。');
  }
}
export async function pdfDocument(bytes,name,{signal,onProgress}={}){
  const loaded=await loadPDF(bytes,signal),chapters=[];let chars=0,blocks=0;
  try{
    for(let n=1;n<=loaded.doc.numPages;n++){
      signal?.throwIfAborted();onProgress?.('正在整理 PDF：第 '+n+' / '+loaded.doc.numPages+' 页…');
      const page=await loaded.doc.getPage(n),text=await page.getTextContent();
      let line='',lines=[];
      for(const item of text.items){if(typeof item.str!=='string')continue;line+=item.str+(item.hasEOL?'\n':' ');if(item.hasEOL){lines.push(line.trim());line='';}}
      if(line.trim())lines.push(line.trim());
      const raw=lines.join('\n').trim(),out=[];
      for(let i=0;i<raw.length;i+=6000)out.push({type:'p',text:raw.slice(i,i+6000)});
      if(!out.length)out.push({type:'p',text:'〔本页没有可提取的文字，请读取原页图像；这不代表页面为空。〕'});
      chars+=raw.length;blocks+=out.length;
      if(chars>3000000||blocks>40000)throw new Error('PDF 的文字索引超过容量，请分卷后添加。');
      chapters.push({title:'第 '+n+' 页',blocks:out});page.cleanup();
    }
    return {title:name.replace(/\.pdf$/i,''),chapters};
  }finally{await loaded.destroy();}
}
function checkPage(doc,page){if(!Number.isInteger(page)||page<1||page>doc.numPages)throw new Error('PDF 页码超出范围。');}
function checkCrop(crop){
  if(crop===undefined)return null;
  if(!crop||!['x','y','width','height'].every(k=>typeof crop[k]==='number'&&Number.isFinite(crop[k]))||crop.x<0||crop.y<0||crop.width<=0||crop.height<=0||crop.x+crop.width>1||crop.y+crop.height>1)throw new Error('裁图范围须位于页面内，使用 0 到 1 的相对坐标。');
  return crop;
}
export async function renderPDFPage(doc,pageNumber,{signal,crop}={}){
  checkPage(doc,pageNumber);crop=checkCrop(crop);signal?.throwIfAborted();
  const page=await doc.getPage(pageNumber),natural=page.getViewport({scale:1});signal?.throwIfAborted();
  if(!Number.isFinite(natural.width)||!Number.isFinite(natural.height)||natural.width<=0||natural.height<=0)throw new Error('PDF 页面尺寸无效。');
  const region=crop||{x:0,y:0,width:1,height:1},w=natural.width*region.width,h=natural.height*region.height;
  const scale=Math.min(2400/Math.max(w,h),Math.sqrt(4000000/(w*h)),8);
  const viewport=page.getViewport({scale}),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.ceil(w*scale));canvas.height=Math.max(1,Math.ceil(h*scale));
  const rendering=page.render({canvasContext:canvas.getContext('2d'),viewport,
    transform:[1,0,0,1,-region.x*viewport.width,-region.y*viewport.height],background:'rgb(255,255,255)'});
  const stop=()=>rendering.cancel();signal?.addEventListener('abort',stop,{once:true});
  try{await rendering.promise;signal?.throwIfAborted();return canvas;}
  catch(e){canvas.width=canvas.height=0;throw e;}
  finally{signal?.removeEventListener('abort',stop);page.cleanup();}
}
export async function pdfPageImage(bytes,page,{signal,crop}={}){
  const loaded=await loadPDF(bytes,signal);
  try{
    const canvas=await renderPDFPage(loaded.doc,page,{signal,crop});
    try{
      const dataUrl=canvas.toDataURL('image/jpeg',0.88);
      if(dataUrl.length>4*1024*1024)throw new Error('这页图像过大，请指定较小的 crop 区域。');
      return dataUrl;
    }finally{canvas.width=canvas.height=0;}
  }finally{await loaded.destroy();}
}

// A one-page reader bounds canvas memory even for thousand-page books. Page
// navigation, text mode and zoom are local; none of them trigger model requests.
export async function mountPDFReader({bytes,reading,chapter,block,content,controls,signal,active,onPosition,onError}){
  const loaded=await loadPDF(bytes,signal);
  let seq=0,page=Math.max(1,Math.min(chapter+1,loaded.doc.numPages||1)),currentBlock=block,mode='original',zoom='fit',renderController=null,disposed=false;
  const make=(tag,text)=>{const n=document.createElement(tag);if(text)n.textContent=text;return n;};
  const previous=make('button','‹'),next=make('button','›'),input=make('input'),total=make('span','/ '+loaded.doc.numPages),view=make('select'),magnification=make('select');
  previous.type=next.type='button';previous.setAttribute('aria-label','上一页');next.setAttribute('aria-label','下一页');
  input.type='number';input.min='1';input.max=String(loaded.doc.numPages);input.setAttribute('aria-label','PDF 页码');
  view.setAttribute('aria-label','PDF 阅读方式');magnification.setAttribute('aria-label','PDF 缩放');
  for(const [value,label]of [['original','原页'],['text','文字']]){const o=make('option',label);o.value=value;view.append(o);}
  for(const [value,label]of [['fit','适合宽度'],['1','100%'],['1.5','150%'],['2','200%']]){const o=make('option',label);o.value=value;magnification.append(o);}
  const row=make('div');row.className='reader-pdf-controls';row.append(previous,input,total,next,view,magnification);
  const current=()=>!disposed&&active();
  async function show(){
    if(!current())return;
    const turn=++seq;renderController?.abort();const local=renderController=new AbortController();
    /* abort 必须闭包本次渲染自己的 controller：闭包外层可变变量时，早先残留的监听会误中止新一轮渲染 */
    const abort=()=>local.abort();
    signal.addEventListener('abort',abort,{once:true});
    const valid=()=>current()&&turn===seq&&!local.signal.aborted;
    input.value=page;previous.disabled=page===1;next.disabled=page===loaded.doc.numPages;
    magnification.disabled=mode==='text';content.setAttribute('aria-busy','true');
    try{
      const surface=make('div');surface.className='reader-pdf-surface';
      if(mode==='original'){
        const canvas=await renderPDFPage(loaded.doc,page,{signal:local.signal});
        if(!valid()){canvas.width=canvas.height=0;return;}
        canvas.setAttribute('role','img');canvas.setAttribute('aria-label','PDF 第 '+page+' 页原页；切换文字模式可复制文字');
        canvas.className='reader-pdf-canvas';
        if(zoom!=='fit'){const pdfPage=await loaded.doc.getPage(page);if(!valid())return;canvas.style.width=(pdfPage.getViewport({scale:Number(zoom)}).width)+'px';canvas.style.maxWidth='none';}
        surface.append(canvas);
      }else{
        surface.classList.add('reader-pdf-text');
        const chapter=reading.chapters[page-1];if(!chapter)throw new Error('该页没有对应的文字索引。');
        for(const [i,b]of chapter.blocks.entries()){const n=make('p',b.text);n.className='reader-block';n.dataset.block=i;surface.append(n);}
      }
      if(!valid())return;
      for(const old of content.querySelectorAll('canvas'))old.width=old.height=0;
      content.replaceChildren(surface);content.scrollTop=0;content.scrollLeft=0;
      if(mode==='text'&&currentBlock){const target=surface.querySelector('[data-block="'+currentBlock+'"]');if(target)content.scrollTop=target.offsetTop-surface.offsetTop;}
      content.removeAttribute('aria-busy');onPosition?.(page-1,currentBlock);
    }catch(e){if(valid()){content.replaceChildren(make('p','这一页暂时无法显示，请重试翻页或切换文字视图。'));content.removeAttribute('aria-busy');onError?.(e);}}
    finally{signal.removeEventListener('abort',abort);}
  }
  function navigate(value){
    const n=Number(value);if(!Number.isInteger(n)||n<1||n>loaded.doc.numPages){input.value=page;return;}
    page=n;currentBlock=0;show();
  }
  previous.onclick=()=>navigate(page-1);next.onclick=()=>navigate(page+1);input.onchange=()=>navigate(input.value);
  view.onchange=()=>{mode=view.value;show();};magnification.onchange=()=>{zoom=magnification.value;show();};
  function destroy(){if(disposed)return;disposed=true;++seq;renderController?.abort();row.remove();loaded.destroy().catch(()=>{});}
  if(!current()){destroy();return null;}
  if(loaded.doc.numPages!==reading.chapters.length){destroy();throw new Error('PDF 页数与文字索引不一致，请重新导入。');}
  controls.replaceChildren(row);controls.hidden=false;
  signal.addEventListener('abort',destroy,{once:true});
  await show();
  return {destroy(){signal.removeEventListener('abort',destroy);destroy();},start:()=>navigate(1)};
}
