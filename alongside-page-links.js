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
  const source=String(markdown||'').split('\n').map(line=>{
    const f=/^\s*(`{3,}|~{3,})/.exec(line);
    if(f){if(!fenced)fenced=f[1];else if(f[1][0]===fenced[0]&&f[1].length>=fenced.length)fenced=null;return '';}
    return fenced?'':line;
  }).join('\n').replace(/(`+)[\s\S]*?\1/g,'');
  const links=[],seen=new Set();
  for(const m of source.matchAll(/(?<![\\!])\[(?:\\.|[^\]\\])*\]\((#alongside\/[^\s)]+)\)|(?<![\\])\[\[([^\]\n|]+)\]\]/g)){
    const target=m[1]?parsePageHref(m[1]):{legacy:m[2].trim()};if(!target)continue;
    const key=JSON.stringify(target);if(!seen.has(key)){seen.add(key);links.push(target);}
  }
  return links;
}
module.exports={pageHref,parsePageHref,extractLinks};
