import test from 'node:test';
import assert from 'node:assert/strict';
import {BlockNoteEditor} from '@blocknote/core';
import {alongsideSchema, ALL_16_BLOCK_TYPES} from '../src/bn/advanced-blocks.js';
import core from '../alongside-core.js';

test('versioned document covers every editor block without losing IDs, props or inline styles', () => {
  const editor = BlockNoteEditor.create({schema:alongsideSchema});
  for(const type of ALL_16_BLOCK_TYPES){
    editor.insertBlocks([{type, ...(type === 'table' ? {content:{type:'tableContent',rows:[{cells:[['A'],['B']]}]}} : {})}], editor.document.at(-1), 'after');
  }
  const doc = JSON.parse(JSON.stringify({schema:1, format:'alongside-blocknote', blocks:editor.document}));
  assert.deepEqual(core.document(core.encode(doc)), doc);
  const restored = BlockNoteEditor.create({schema:alongsideSchema, initialContent:core.document(doc).blocks});
  assert.deepEqual(JSON.parse(JSON.stringify(restored.document)), doc.blocks);
});

test('legacy null accepted; corrupt and unknown JSON fails closed', () => {
  assert.equal(core.document(null),null);
  const block = {id:'b',type:'paragraph',props:{},children:[],content:[{type:'text',text:'你好',styles:{bold:true}}]};
  const doc = {schema:1,format:'alongside-blocknote',blocks:[block]};
  assert.throws(() => core.document('{'));
  assert.throws(() => core.document({...doc,schema:2}));
  assert.throws(() => core.document({...doc,blocks:[]}));
  assert.throws(() => core.document({...doc,blocks:[block,block]}));
  assert.throws(() => core.document({...doc,blocks:[{...block,type:'future'}]}));
  const snap = core.document(doc); block.content[0].text='changed';
  assert.equal(snap.blocks[0].content[0].text,'你好');
  assert.ok(core.equal({b:2,a:1},{a:1,b:2}));
});

test('workspace scopes isolate note, session, document, ABA visits, edits and latest requests', () => {
  const state = {noteUid:'A',session:'sA',docEpoch:1,workspaceGeneration:1,workspaceRevision:1};
  const scopes = core.createWorkspaceScope(() => state);
  const doc = scopes.capture(), edit=scopes.capture({revision:true}), save=scopes.capture({document:false});
  state.workspaceRevision++;
  assert.ok(doc.current()); assert.ok(!edit.current());
  state.docEpoch++;
  assert.ok(!doc.current()); assert.ok(save.current());
  const first=scopes.capture({lane:'history'}),second=scopes.capture({lane:'history'});
  assert.ok(!first.current()); assert.ok(second.current());
  scopes.invalidate('history'); assert.ok(!second.current());
  state.noteUid='B'; assert.ok(!save.current());
  state.noteUid='A'; state.workspaceGeneration++; assert.ok(!save.current());
  const session = scopes.capture(); state.session='new'; assert.ok(!session.current());
});
