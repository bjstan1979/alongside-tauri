'use strict';
// Stable, portable page destinations. Labels and page positions are presentation only.
const PREFIX='#alongside/';
function pageHref(note_uid,page_id){return PREFIX+encodeURIComponent(note_uid)+'/'+encodeURIComponent(page_id);}
function parsePageHref(href){
  const m=/^#alongside\/([^/\s?#]+)\/([^/\s?#]+)$/.exec(String(href||''));if(!m)return null;
  try{const note_uid=decodeURIComponent(m[1]),page_id=decodeURIComponent(m[2]);
    if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(note_uid)||!/^[-\w]{1,100}$/.test(page_id))return null;
    return {note_uid,page_id};
  }catch{return null;}
}
function extractLinks(markdown){
  // Code examples must not create backlinks; escaped brackets remain literal.
  let fenced=null;
  const fencedSource=String(markdown||'').split('\n').map(line=>{
    /* CommonMark：围栏标记最多允讲 3 个前导空格，4+ 空格是缩进代码内容，不得切换围栏状态 */
    const f=/^ {0,3}(`{3,}|~{3,})/.exec(line);
    if(f){if(!fenced)fenced=f[1];else if(f[1][0]===fenced[0]&&f[1].length>=fenced.length)fenced=null;return '';}
    return fenced?'':line;
  }).join('\n');
  /* 行内代码 span 按段落界定（CommonMark 不允许代码 span 跨空行配对），且反斜杠转义的反引号
     不参与配对：原先全文 [\s\S]*? 配对会把散文里一个游离反引号与后文任意反引号凑成一对，
     吞掉中间的真实链接（反向链接漏报）。 */
  const BT='\u0000ALN_BT\u0000';
  const source=fencedSource.split(/\n{2,}/).map(para=>para
    .replace(/\\`/g,BT)
    .replace(/(`+)[\s\S]*?\1/g,'')
    .split(BT).join('`')).join('\n\n');
  const links=[],seen=new Set();
  for(const m of source.matchAll(/(?<![\\!])\[(?:\\.|[^\]\\])*\]\((#alongside\/[^\s)]+)\)|(?<![\\!])\[\[([^\]\n]+)\]\]/g)){
    /* wiki 别名 [[页名|别名]] 归一到页名；空目标/超长目标丢弃（与 pageHref 同级长度约束） */
    const target=m[1]?parsePageHref(m[1]):(()=>{const legacy=m[2].split('|')[0].trim().slice(0,200);return legacy?{legacy}:null;})();
    if(!target)continue;
    const key=JSON.stringify(target);if(!seen.has(key)){seen.add(key);links.push(target);}
  }
  return links;
}
module.exports={pageHref,parsePageHref,extractLinks};
