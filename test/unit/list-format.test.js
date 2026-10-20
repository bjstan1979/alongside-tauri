const {test}=require('node:test'),assert=require('node:assert/strict');
const modulePromise=import('../../src/bn/list-format.js');
function fixture(types,selected=true){
 const blocks=types.map((type,i)=>({id:'b'+i,type,content:[{text:'原文',styles:{bold:true}}],children:[]}));
 let transactions=0,focused=false;const patches=[];
 const editor={isEditable:true,getSelection:()=>selected?{blocks}:undefined,getTextCursorPosition:()=>({block:blocks[0]}),
  focus:()=>{focused=true;},transact:fn=>{transactions++;fn();},updateBlock:(b,patch)=>{patches.push({id:b.id,patch});}};
 return {editor,blocks,patches,state:()=>({transactions,focused})};
}
test('list conversion uses one transaction and type-only patches for selected blocks',async()=>{
 const {toggleList}=await modulePromise,f=fixture(['paragraph','heading','bulletListItem']);
 assert.equal(toggleList(f.editor,'numberedListItem'),null);
 assert.deepEqual(f.state(),{transactions:1,focused:true});
 assert.deepEqual(f.patches,f.blocks.map(b=>({id:b.id,patch:{type:'numberedListItem'}})));
});
test('same list toggles off; mixed types normalize; cursor-only selection works',async()=>{
 const {toggleList}=await modulePromise;
 for(const type of ['bulletListItem','numberedListItem']){
  const all=fixture([type,type]);toggleList(all.editor,type);assert.ok(all.patches.every(p=>p.patch.type==='paragraph'));
  const mixed=fixture([type,'paragraph']);toggleList(mixed.editor,type);assert.ok(mixed.patches.every(p=>p.patch.type===type));
  const cursor=fixture(['paragraph'],false);toggleList(cursor.editor,type);assert.equal(cursor.patches[0].patch.type,type);
 }
});
test('non-text blocks and read-only editor are not destructively converted',async()=>{
 const {toggleList}=await modulePromise;
 for(const type of ['table','image','codeBlock','diagram','callout']){
  const f=fixture(['paragraph',type]);assert.match(toggleList(f.editor,'bulletListItem'),/请选择/);assert.equal(f.state().transactions,0);assert.deepEqual(f.patches,[]);
 }
 const locked=fixture(['paragraph']);locked.editor.isEditable=false;assert.match(toggleList(locked.editor,'numberedListItem'),/不可编辑/);assert.deepEqual(locked.patches,[]);
});
