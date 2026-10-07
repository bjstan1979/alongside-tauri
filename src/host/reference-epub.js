import {preference,persistPreference} from './preferences.js';
import {prepareEPUB,styledEPUBChapter} from './reference-epub-render.js';

function preferredMode(){return preference('epubMode');}
const make=(tag,text)=>{const n=document.createElement(tag);if(text)n.textContent=text;return n;};
export async function mountEPUBReader({bytes,reading,chapter,block,image,content,controls,signal,active,onPosition,onError,onStatus}){
  let book=null,mode=image!==undefined?'original':preferredMode(),ci=chapter,bi=block,seq=0,disposed=false,frame=null,stage=null,resize=null,frameNodes=[],textNodes=[],fixed=null,frameScale=1,displayController=null;
  const current=()=>!disposed&&active();
  const row=make('div');row.className='reader-epub-controls';
  const previous=make('button','‹'),next=make('button','›'),select=make('select'),view=make('select'),figures=make('select');
  previous.type=next.type='button';previous.setAttribute('aria-label','上一章');next.setAttribute('aria-label','下一章');select.setAttribute('aria-label','EPUB 章节');view.setAttribute('aria-label','EPUB 阅读方式');figures.setAttribute('aria-label','本章插图');
  reading.chapters.forEach((c,i)=>{const option=make('option',(i+1)+' · '+c.title);option.value=i;select.append(option);});
  for(const [value,label]of [['original','原样式'],['text','文字']]){const o=make('option',label);o.value=value;view.append(o);}
  row.append(previous,select,next,view,figures);controls.replaceChildren(row);controls.hidden=false;
  const chooseFigures=list=>{figures.replaceChildren(make('option','本章插图'));figures.firstChild.value='';for(const x of list){const o=make('option','图 '+(x.index+1)+' · '+x.alt);o.value=x.index;figures.append(o);}figures.hidden=!list.length;};
  function position(){
    if(!current())return {chapter:ci,block:bi};
    const top=content.getBoundingClientRect().top+12;
    const nodes=mode==='text'?textNodes:frameNodes;
    if(nodes.length&&!fixed){
      const offset=mode==='text'?0:frame.getBoundingClientRect().top;
      let lo=0,hi=nodes.length;
      while(lo<hi){const mid=(lo+hi)>>1;if(nodes[mid].getBoundingClientRect().bottom+offset<=top)lo=mid+1;else hi=mid;}
      const n=nodes[Math.min(lo,nodes.length-1)];
      if(mode==='text'){ci=Number(n.dataset.chapter);bi=Number(n.dataset.block);}else bi=Number(n.dataset.epubBlock);
      select.value=ci;previous.disabled=ci===0;next.disabled=ci===reading.chapters.length-1;
    }
    const chosen=figures.value!==''?Number(figures.value):undefined;
    if(mode==='original'&&chosen!==undefined&&frame){
      const target=frame.contentDocument?.querySelector('[data-epub-image="'+chosen+'"]'),rect=target?.getBoundingClientRect(),top=frame.getBoundingClientRect().top,viewport=content.getBoundingClientRect();
      if(rect&&rect.bottom*frameScale+top>viewport.top&&rect.top*frameScale+top<viewport.bottom)return {chapter:ci,block:bi,image:chosen};
    }
    return {chapter:ci,block:bi};
  }
  function dropFrame(){resize?.disconnect();resize=null;frame?.remove();frame=null;frameNodes=[];fixed=null;stage=null;}
  function scrollToNode(n){if(!n)return;const offset=mode==='text'?0:frame.getBoundingClientRect().top;content.scrollTop+=n.getBoundingClientRect().top*frameScale+offset-content.getBoundingClientRect().top;}
  async function show(targetImage){
    if(!current())return;
    const turn=++seq;displayController?.abort();displayController=new AbortController();
    const local=AbortSignal.any([signal,displayController.signal,AbortSignal.timeout(60000)]),valid=()=>current()&&turn===seq&&!local.aborted;
    select.value=ci;view.value=mode;previous.disabled=ci===0;next.disabled=ci===reading.chapters.length-1;chooseFigures([]);dropFrame();textNodes=[];
    content.replaceChildren();content.setAttribute('aria-busy','true');onStatus('正在打开章节…');
    try{
      if(mode==='text'){
        let fragment=document.createDocumentFragment(),count=0;
        for(const [j,c]of reading.chapters.entries()){
          if(reading.chapters.length>1&&!(/^h[1-6]$/.test(c.blocks[0]?.type)&&c.blocks[0].text.trim()===c.title.trim()))fragment.append(Object.assign(make('h2',c.title),{className:'reader-section-title'}));
          for(const [k,b]of c.blocks.entries()){
            const node=make(b.type==='li'?'p':b.type,b.text);node.className='reader-block'+(b.type==='li'?' reader-list':'');node.dataset.chapter=j;node.dataset.block=k;fragment.append(node);textNodes.push(node);
            if(++count%200===0){content.append(fragment);await new Promise(r=>setTimeout(r,0));if(!valid())return;}
          }
        }
        content.append(fragment);frameScale=1;content.scrollTop=0;
        if(ci||bi)scrollToNode(content.querySelector('[data-chapter="'+ci+'"][data-block="'+bi+'"]'));
        onStatus('全文已显示');
      }else{
        if(!book)book=await prepareEPUB(bytes,reading,local);
        const styled=await styledEPUBChapter(book,ci,local);if(!valid())return;
        fixed=styled.fixed;
        stage=make('div');stage.className='reader-epub-stage';frame=make('iframe');frame.className='reader-epub-frame';frame.title=reading.chapters[ci].title+' · 原样式';
        // Never combine allow-scripts with allow-same-origin. Parent access is
        // only for reading coordinates; all publication scripts are disabled.
        frame.setAttribute('sandbox','allow-same-origin');frame.setAttribute('referrerpolicy','no-referrer');
        frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-write 'none'");
        const ready=new Promise((resolve,reject)=>{const f=frame;const stop=()=>{f.removeEventListener('load',done);reject(local.reason);};const done=()=>{local.removeEventListener('abort',stop);resolve();};f.addEventListener('load',done,{once:true});local.addEventListener('abort',stop,{once:true});});
        frame.srcdoc=styled.html;stage.append(frame);content.append(stage);await ready;if(!valid())return;
        const f=frame,doc=f.contentDocument;
        const size=()=>{if(!current()||turn!==seq||frame!==f)return;
          if(fixed){frameScale=Math.min(1,content.clientWidth/fixed.width);f.style.width=fixed.width+'px';f.style.height=fixed.height+'px';f.style.transform='scale('+frameScale+')';stage.style.height=fixed.height*frameScale+'px';}
          else {frameScale=1;f.style.width='100%';f.style.height='1px';f.style.height=Math.max(120,Math.ceil(doc.documentElement.scrollHeight),Math.ceil(doc.body.scrollHeight))+'px';}
        };
        if(fixed){f.style.width=fixed.width+'px';f.style.height=fixed.height+'px';}else f.style.height='1px';
        await Promise.all([doc.fonts?.ready,...[...doc.images].map(img=>img.decode().catch(()=>{}))]);if(!valid())return;
        size();let lastWidth=content.clientWidth;
        resize=new ResizeObserver(()=>{
          if(content.clientWidth===lastWidth||!current()||turn!==seq)return;
          const saved=position();lastWidth=content.clientWidth;size();
          if(!fixed)scrollToNode(doc.querySelector('[data-epub-block="'+saved.block+'"]'));
        });resize.observe(content);
        frameNodes=[...doc.querySelectorAll('[data-epub-block]')];
        doc.addEventListener('click',event=>{
          const link=event.target.closest('a');if(!link)return;event.preventDefault();
          if(!link.dataset.epubLink)return;
          try{const {path,hash}=JSON.parse(link.dataset.epubLink),index=book.chapters.findIndex(x=>x.path===path);if(index<0)return;
            if(index===ci){scrollToNode(doc.getElementById(hash));position();onPosition(ci,bi);}
            else {ci=index;bi=0;const targetTurn=seq+1;show().then(()=>{if(current()&&seq===targetTurn&&ci===index&&hash)scrollToNode(frame?.contentDocument?.getElementById(hash));});}
          }catch{}
        });
        content.scrollTop=0;content.scrollLeft=0;chooseFigures(styled.images);
        if(targetImage!==undefined)figures.value=String(targetImage);
        const target=targetImage!==undefined?doc.querySelector('[data-epub-image="'+targetImage+'"]'):doc.querySelector('[data-epub-block="'+bi+'"]');
        if(targetImage!==undefined&&!target)throw new Error('原文中未找到这张插图。');
        if(targetImage!==undefined||bi)scrollToNode(target);
        onStatus((fixed?'固定版式':'流式原样式')+' · '+(styled.warnings.length?'部分资源未加载':'原书资源已保留'),styled.warnings.join('；'));
      }
      if(!valid())return;content.removeAttribute('aria-busy');onPosition(ci,bi);
    }catch(e){if(current()&&turn===seq){content.removeAttribute('aria-busy');onError(e);}}
  }
  function navigate(n){if(n<0||n>=reading.chapters.length)return;ci=n;bi=0;show();}
  previous.onclick=()=>navigate(ci-1);next.onclick=()=>navigate(ci+1);select.onchange=()=>navigate(Number(select.value));
  view.onchange=()=>{position();mode=view.value;persistPreference('epubMode',mode);show();};
  figures.onchange=()=>{if(figures.value==='')return;const target=frame?.contentDocument?.querySelector('[data-epub-image="'+Number(figures.value)+'"]');scrollToNode(target);position();onPosition(ci,bi);};
  function destroy(){if(disposed)return;disposed=true;++seq;displayController?.abort();dropFrame();row.remove();book=null;bytes=null;}
  const stop=()=>destroy();signal.addEventListener('abort',stop,{once:true});
  await show(image);
  /* 搜索"下一处"在同一 chapter 内跳 block 时不得整本重开（hash 幂等会吞掉跳转，
     重开也太慢）——jumpToBlock 原地滚到目标块并更新 position。 */
  return {position,start(){ci=bi=0;show();},
    jumpToBlock(targetBlock){
      if(fixed)return false;   // 固定版式无按块滚动
      const frameDoc=frame?.contentDocument;
      const target=frameDoc?frameDoc.querySelector('[data-epub-block="'+targetBlock+'"]'):content.querySelector('[data-chapter="'+ci+'"][data-block="'+targetBlock+'"]');
      if(!target)return false;
      scrollToNode(target);position();onPosition(ci,targetBlock);   // 上报请求目标块，不与闭包 bi 混用
      return true;
    },
    destroy(){signal.removeEventListener('abort',stop);destroy();}};
}
