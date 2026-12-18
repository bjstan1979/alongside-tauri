'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {compareParagraph,paragraphChange,canDiscussParagraph}=require('../../src/host/paragraph-history.js');
const source={id:19,seq:7,uid:'note-a',pageId:'page-1',blockId:'line'};
const text=value=>({type:'text',text:value,styles:{}});
const block=(id,value,children=[])=>({type:'paragraph',id,props:{},content:[text(value)],children});
const document=blocks=>JSON.stringify({schema:1,format:'alongside-blocknote',blocks});
const index=JSON.stringify({改:[{id:'line',before:'旧摘要',after:'新摘要'}]});
const saved=(seq,blocks)=>({id:seq+12,seq,note_uid:'note-a',page_id:'page-1',blocks_json:index,content_json:document(blocks)});

test('paragraph history reads full nested, styled and linked text, even beyond the ledger excerpt',()=>{
  const prefix='我想'.repeat(350);
  const older=block('line',prefix);
  older.content.push({type:'link',href:'https://example.org/',content:[text('留下')]});
  const data={prev_revision:saved(4,[block('parent','父段',[older])]),revision:saved(7,[block('line-extra',prefix+'留下'),block('line',prefix+'离开')])};
  const result=compareParagraph(data,source,block('line',prefix+'等等'));
  assert.equal(result.before.text,prefix+'留下');
  assert.equal(result.selected.text,prefix+'离开');
  assert.equal(result.now.text,prefix+'等等');
  assert.equal(result.before.seq,4);
  assert.ok(canDiscussParagraph(result));
});

test('same text, ID prefix, wrong page or stale revision are never evidence',()=>{
  const row=saved(7,[block('line','原样')]);
  const live=block('line','原样');
  for(const patch of [{page_id:'page-2'},{note_uid:'other'},{blocks_json:index.replace('line','line-extra')},{blocks_json:'{'},{blocks_json:null}]){
    assert.equal(paragraphChange({...row,...patch},source),null);
  }
  for(const key of ['id','seq','uid','pageId','blockId']){
    assert.equal(compareParagraph({revision:row},{...source,[key]:'other'},live),null);
  }
  const prev_revision={...saved(5,[block('line','别页')]),page_id:'page-2'};
  const result=compareParagraph({revision:row,prev_revision},source,block('other','原样'));
  assert.equal(result.before.status,'unknown');
  assert.equal(result.now.status,'unknown');
  assert.equal(canDiscussParagraph(result),false);
});

test('first, missing, empty, deleted and unverifiable snapshots remain distinct',()=>{
  const live=block('line','还在');
  const row=saved(7,[block('line','')]);
  assert.equal(canDiscussParagraph(compareParagraph({revision:row,prev_revision:null},source,block('line',''))),false);
  const result=compareParagraph({revision:row,prev_revision:null},source,live);
  assert.deepEqual(result.before,{status:'first'});
  assert.deepEqual(result.selected,{status:'present',seq:7,text:''});
  for(const [content_json,status] of [[null,'unknown'],['{','unknown'],[document([live,live]),'unknown'],[document([block('other','还在')]),'absent']]){
    const c=compareParagraph({revision:{...row,content_json}},source,live);
    assert.equal(c.before.status,'unknown');
    assert.equal(c.selected.status,status);
    assert.equal(canDiscussParagraph(c),false);
  }
});
