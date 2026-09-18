// bughunt-ai-2.js — T7/T8 逻辑等价测试：applyWorkspaceOps 容错 + docToMarkdown/mdToNoteHTML 往返
// 通过加载产品内嵌模块（alongside-pm.js 是 esbuild 产物，直接 eval 暴露 window.__alongsidePM）
const fs = require('fs');
const vm = require('vm');

// alongside-pm.js 期望浏览器环境（document/window/DOMParser）。用最小 stub 让纯逻辑函数可调用。
function makeStub(){
  const noopEl = () => ({ style:{}, classList:{add(){},remove(){}}, appendChild(){}, addEventListener(){}, setAttribute(){}, textContent:'' });
  return {
    window:{}, document:{ createElement:noopEl, createElementNS:noopEl, querySelector:()=>null, querySelectorAll:()=>[], body:noopEl(), head:{appendChild(){}}, addEventListener(){} },
    DOMParser: class { parseFromString(){ return { querySelectorAll:()=>[], body:{children:[]} }; } },
    MutationObserver: class { observe(){} disconnect(){} },
    requestAnimationFrame: f=>setTimeout(f,0), cancelAnimationFrame: clearTimeout,
    localStorage:{ getItem:()=>null, setItem(){}, removeItem(){} }, navigator:{}, location:{},
    history:{}, CustomEvent: class {}, FileReader: class {}, Image: class {}, getComputedStyle: ()=>({getPropertyValue:()=>''}),
  };
}
const stub = makeStub();
stub.window = stub;
const sandbox = { ...stub, console, setTimeout, clearTimeout, Text: class Text {}, Buffer };
vm.createContext(sandbox);
const code = fs.readFileSync('alongside-pm.js','utf8');
// bundle 末尾通常把 API 挂到 window.__alongsidePM
try { vm.runInContext(code, sandbox, {filename:'alongside-pm.js'}); } catch(e){ console.log('eval error (可容忍):', e.message.slice(0,100)); }
const PM = sandbox.window.__alongsidePM || sandbox.__alongsidePM;
if(!PM){ console.log('无法取得 __alongsidePM，列出导出:', Object.keys(sandbox).slice(0,40)); process.exit(0); }
console.log('PM exports:', Object.keys(PM).join(','));

// ---- T7: applyWorkspaceOps 参数容错 —— 需要真实 view；降级为 schema 级检查 mdToPMNode
console.log('\n=== T7 容错检查（mdToPMNode / mdToNoteHTML 层） ===');
const cases = [null, undefined, "not json", '{"a":1}', '', '[]', '{"note":"line1\\nline2"}', '{"note":""}', '{"note":"# h\\n> q"}'];
for(const c of cases){
  let r;
  try{ r = PM.mdToPMNode ? JSON.stringify(safeJson(c)) : 'n/a'; }catch(e){ r='THROW:'+e.message; }
  // 真正的测试是 mdToNoteHTML 容错（若有导出）
  let h;
  try{ h = PM.mdToNoteHTML ? JSON.stringify(PM.mdToNoteHTML(typeof c==='string'&&c.startsWith('{')?JSON.parse(c).note??'':String(c))).slice(0,90) : 'n/a'; }
  catch(e){ h = 'THROW:'+e.message.slice(0,80); }
  console.log('input', JSON.stringify(c).slice(0,30), '→ mdToNoteHTML:', h);
}
function safeJson(s){ try{ return JSON.parse(s); }catch(e){ return {__err:e.message}; } }

// ---- T8: docToMarkdown 往返 —— 需要构建 doc；若无 doc 构建器，用 mdToNoteHTML + htmlToDoc
console.log('\n=== T8 往返（md → htmlToDoc → docToMarkdown） ===');
const roundtrip = (md) => {
  try{
    const html = PM.mdToNoteHTML ? PM.mdToNoteHTML(md) : null;
    if(html == null) return 'mdToNoteHTML 未导出';
    let doc = null;
    if(PM.htmlToDoc && PM.schema){ doc = PM.htmlToDoc(html); return PM.docToMarkdown(doc); }
    return 'htmlToDoc/schema 未导出（需要 view）';
  }catch(e){ return 'THROW: '+e.message.slice(0,120); }
};
const samples = [
  '普通段落',
  '标题行\n\n# 一级\n## 二级\n正文',
  '> 引用一段\n> 第二行',
  '> 外层\n> > 内层嵌套',
  '带 **粗体** 和 *斜体* 和 `code`',
  '> [!ALONGSIDE] 表格\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |',
  '> [!ALONGSIDE] 图\n> ![alt](/images/test.png)\n> <!-- alongside-img-alt: 描述 -->',
  '\n\n\n   \n',
  '尾随空格   \n制表\t',
];
for(const s of samples){
  console.log('IN :', JSON.stringify(s).slice(0,60));
  console.log('OUT:', JSON.stringify(roundtrip(s)).slice(0,160));
}
