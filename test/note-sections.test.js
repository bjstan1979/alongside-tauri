import test from 'node:test';
import assert from 'node:assert/strict';
import {BlockNoteEditor} from '@blocknote/core';
import {alongsideSchema} from '../src/bn/advanced-blocks.js';
import core from '../alongside-core.js';
const paragraph=text=>({id:'p',type:'paragraph',props:{},content:[{type:'text',text,styles:{}}],children:[]});
const section=key=>{const s=core.NOTE_SECTIONS.find(s=>s.key===key);return {id:key,type:'noteSection',props:{section:key,capacity:s.capacity,items:s.items,itemCapacity:s.itemCapacity},children:[]};};
test('section document roundtrips canonical editor JSON and rejects broken structure',()=>{
 const editor=BlockNoteEditor.create({schema:alongsideSchema,initialContent:core.NOTE_SECTIONS.map(s=>({...section(s.key),children:[{type:'paragraph'}]}))});
 const doc={format:'alongside-blocknote',schema:1,blocks:editor.document};
 assert.deepEqual(core.document(JSON.stringify(doc)),JSON.parse(JSON.stringify(doc)));
 assert.throws(()=>core.document({...doc,blocks:doc.blocks.slice(1)}));
 assert.throws(()=>core.document({...doc,blocks:doc.blocks.map((b,i)=>i?b:{...b,props:{...b.props,capacity:NaN}})}));
});
test('manual overflow persists; agent character/entry budgets reject without truncation',()=>{
 const sections=core.NOTE_SECTIONS.map(s=>section(s.key));sections[1].children=[paragraph('字'.repeat(401))];
 const doc={format:'alongside-blocknote',schema:1,blocks:sections};assert.equal(core.document(doc).blocks[1].children[0].content[0].text.length,401);
 assert.throws(()=>core.validateSectionWrite(sections[1],sections[1].children),/容量/);
 assert.equal(core.validateSectionWrite(section('thoughts'),[paragraph('思'.repeat(600))]).count,600);
 assert.throws(()=>core.validateSectionWrite(section('sources'),[paragraph('据'.repeat(121))]),/容量/);
 assert.throws(()=>core.validateSectionWrite(section('questions'),Array.from({length:4},()=>paragraph('问'))),/容量/);
 assert.throws(()=>core.validateSectionWrite(section('thoughts'),[section('sources')]),/嵌套/);
 const nested=paragraph('短');nested.children=[paragraph('长'.repeat(601))];assert.throws(()=>core.validateSectionWrite(section('thoughts'),[nested]),/容量/);
 assert.equal(core.validateSectionWrite(section('thoughts'),[paragraph('📝 中 \n 文')]).count,3);
});
