const test = require("node:test");
const assert = require("node:assert/strict");
const {diffRevisionText} = require("../../src/revision-diff.js");
function compare(before,after){
  const result=diffRevisionText(before,after);
  assert.equal(result.parts.filter(p=>p.type!=="insert").map(p=>p.text).join(""),before);
  assert.equal(result.parts.filter(p=>p.type!=="delete").map(p=>p.text).join(""),after);
  return result;
}
test("revision diff pinpoints Chinese replacement with unchanged context",()=>{
  assert.deepEqual(compare("她把灯关上，坐了一会儿。","她把灯打开，坐了一会儿。").parts,[
    {type:"equal",text:"她把灯"},{type:"delete",text:"关上"},{type:"insert",text:"打开"},{type:"equal",text:"，坐了一会儿。"}
  ]);
});
test("revision diff supports insertion, deletion and empty snapshots",()=>{
  assert.deepEqual(compare("","新增").parts,[{type:"insert",text:"新增"}]);
  assert.deepEqual(compare("删除","").parts,[{type:"delete",text:"删除"}]);
  assert.deepEqual(compare("","").parts,[]);
});
test("revision diff groups rewritten phrases instead of scattering short common fragments",()=>{
  const r=compare("会上逐个汇报，不留讨论时间。","先用十分钟交换卡片，再一起讨论。");
  assert.deepEqual(r.parts,[{type:"delete",text:"会上逐个汇报，不留讨论时间"},{type:"insert",text:"先用十分钟交换卡片，再一起讨论"},{type:"equal",text:"。"}]);
});
test("revision diff leaves identical content unmarked",()=>{
  assert.deepEqual(compare("# 标题\n正文","# 标题\n正文").parts,[{type:"equal",text:"# 标题\n正文"}]);
});
test("revision diff handles separate edits and repeated passages",()=>{
  const r=compare("第一段\n重复\n重复\n旧结尾","开场\n第一段\n重复\n新结尾");
  assert.ok(r.parts.some(p=>p.type==="equal" && p.text.includes("第一段")));
});
test("revision diff never splits emoji families or combining accents",()=>{
  const r=compare("家庭👨‍👩‍👧，cafe\u0301。","家庭👩‍👩‍👦，cafe。");
  assert.ok(r.parts.some(p=>p.type==="delete" && p.text.includes("👨‍👩‍👧")));
  assert.ok(r.parts.some(p=>p.type==="insert" && p.text.includes("👩‍👩‍👦")));
  assert.ok(r.parts.some(p=>p.type==="delete" && p.text.includes("e\u0301")));
});
test("revision diff preserves Markdown, literal HTML, whitespace and final newlines",()=>{
  compare('# 标题\r\n<img onerror="x">\n- [ ] 完成\n', '# **标题**\r\n<script>x</script>\n- [x] 完成  ');
});
test("revision diff retains edits past the old 400-character block limit",()=>{
  const prefix="相同的正文。".repeat(200);
  const r=compare(prefix+"昨天",prefix+"今天");
  assert.deepEqual(r.parts.filter(p=>p.type!=="equal"),[{type:"delete",text:"昨"},{type:"insert",text:"今"}]);
});
test("revision diff bounds large rewrites without losing content",()=>{
  const r=compare("甲".repeat(30000),"乙".repeat(30000));
  assert.equal(r.coarse,true);assert.equal(r.parts.length,2);
});
test("revision diff falls back when alignment budget is exhausted",()=>{
  const r=compare("甲".repeat(1000),"乙".repeat(1000));
  assert.equal(r.coarse,true);
});
test("revision diff retains exact snapshots across deterministic mixed edits",()=>{
  let seed=7;const next=()=>{seed=(seed*1664525+1013904223)>>>0;return seed;};
  const tokens=["甲","乙","a"," ","\n","👩🏽‍💻","é","&","<"];
  for(let i=0;i<100;i++){
    const make=()=>Array.from({length:next()%80},()=>tokens[next()%tokens.length]).join("");
    compare(make(),make());
  }
});
