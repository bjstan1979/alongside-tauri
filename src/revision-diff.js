/* Read-only text comparison. Preserve both snapshots exactly; no Markdown/HTML execution.
   Align lines first, then refine changed runs by grapheme. A shared cell budget bounds
   quadratic work; large rewrites stay lossless but use coarser delete/insert runs. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = text => Array.from(segmenter.segment(text), item => item.segment);
function append(parts, type, text){
  if(!text) return;
  if(parts.at(-1)?.type === type) parts.at(-1).text += text;
  else parts.push({type, text});
}
// Avoid a confetti of red/green around one or two coincidentally matching characters
// inside a rewritten sentence. Merge nearby replacement runs, never crossing a newline.
function readableReplacements(parts){
  const out=[];
  for(let i=0;i<parts.length;){
    if(parts[i].type === "equal"){ append(out,"equal",parts[i++].text);continue; }
    let removed="",added="";
    while(i<parts.length){
      const part=parts[i];
      if(part.type !== "equal"){
        if(part.type === "delete") removed+=part.text; else added+=part.text;
        i++;continue;
      }
      const changeNext=parts[i+1] && parts[i+1].type !== "equal";
      if(removed && added && changeNext && part.text.length<=16 && !/[\r\n]/.test(part.text) && graphemes(part.text).length<=2){
        removed+=part.text;added+=part.text;i++;continue;
      }
      break;
    }
    append(out,"delete",removed);append(out,"insert",added);
  }
  return out;
}
function align(a, b, budget){
  let start = 0, endA = a.length, endB = b.length;
  while(start < endA && start < endB && a[start] === b[start]) start++;
  while(endA > start && endB > start && a[endA-1] === b[endB-1]){ endA--; endB--; }
  const parts = [];
  append(parts, "equal", a.slice(0,start).join(""));
  const n = endA-start, m = endB-start, cells = (n+1)*(m+1);
  if(!n || !m || cells > budget.left){
    if(n && m) budget.coarse = true;
    append(parts, "delete", a.slice(start,endA).join(""));
    append(parts, "insert", b.slice(start,endB).join(""));
  }else{
    budget.left -= cells;
    const width = m+1, table = new Uint32Array(cells);
    for(let i=n-1;i>=0;i--) for(let j=m-1;j>=0;j--)
      table[i*width+j] = a[start+i] === b[start+j]
        ? table[(i+1)*width+j+1]+1
        : Math.max(table[(i+1)*width+j],table[i*width+j+1]);
    let i=0,j=0;
    while(i<n || j<m){
      if(i<n && j<m && a[start+i] === b[start+j]){ append(parts,"equal",a[start+i]);i++;j++; }
      else if(i<n && (j===m || table[(i+1)*width+j]>=table[i*width+j+1])) append(parts,"delete",a[start+i++]);
      else append(parts,"insert",b[start+j++]);
    }
  }
  append(parts,"equal",a.slice(endA).join(""));
  return parts;
}
export function diffRevisionText(before, after){
  before = String(before ?? ""); after = String(after ?? "");
  if(before === after) return {parts:before ? [{type:"equal",text:before}] : [],coarse:false};
  const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];
  const lineBudget = {left:750000,coarse:false};
  const lineParts = align(lines(before),lines(after),lineBudget);
  const budget = {left:lineBudget.left,coarse:lineBudget.coarse}, parts = [];
  for(let i=0;i<lineParts.length;){
    if(lineParts[i].type === "equal"){
      append(parts,"equal",lineParts[i++].text);continue;
    }
    let removed="",added="";
    while(i<lineParts.length && lineParts[i].type !== "equal"){
      const part=lineParts[i++];
      if(part.type === "delete") removed+=part.text; else added+=part.text;
    }
    if(!removed || !added){ append(parts,"delete",removed);append(parts,"insert",added);continue; }
    // Avoid segmenting huge rewritten sections on the UI thread. Never truncate their text.
    if(removed.length+added.length>24000){
      budget.coarse=true;append(parts,"delete",removed);append(parts,"insert",added);continue;
    }
    for(const part of align(graphemes(removed),graphemes(added),budget)) append(parts,part.type,part.text);
  }
  return {parts:readableReplacements(parts),coarse:budget.coarse};
}
