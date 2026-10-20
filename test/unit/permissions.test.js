'use strict';
/* permissions.can 纯函数单测（2026-10-09 工程建议#1 最小版）：
   断言与迁移前各入口的原始条件逐字对齐（workspace.js toolSaveNote/flushBeforeUnload、
   chat.js send、boot.js onTransaction 兜底），防止收敛时语义漂移。 */
const test=require('node:test'),assert=require('node:assert/strict');

test('save gate mirrors the three original toolSaveNote guards verbatim',async t=>{
  const {can}=await import('../../src/host/permissions.js');
  assert.deepEqual(can('save',{}),{ok:true});
  assert.equal(can('save',{restoringRevision:true}).message,'保存暂停：正在恢复历史版本。');
  assert.equal(can('save',{persistenceBlocked:'X'}).message,'保存失败：X');
  assert.equal(can('save',{workspaceConflict:true}).message,'保存冲突：请先在对话中选择保留本地草稿或使用数据库版本。');
  /* 组合时按原顺序首个命中（restoring 优先于 conflict，与原 if 链一致） */
  assert.match(can('save',{restoringRevision:true,workspaceConflict:true}).message,/^保存暂停/);
});

test('flush_unload gate covers all six original refusal conditions',async t=>{
  const {can}=await import('../../src/host/permissions.js');
  const base={hasPmView:true,systemReplacing:false,switchingWorkspace:false,activeProposal:false,
    saveConflictPhase:false,persistenceBlocked:false,restoringRevision:false,savePending:0};
  assert.equal(can('flush_unload',base).ok,true);
  for(const key of ['hasPmView','systemReplacing','switchingWorkspace','activeProposal','saveConflictPhase','persistenceBlocked','restoringRevision'])
    assert.equal(can('flush_unload',{...base,[key]:key==='hasPmView'?false:true}).ok,false,key+' 应拒');
  assert.equal(can('flush_unload',{...base,savePending:1}).ok,false,'在途保存应拒');
  assert.equal(can('flush_unload',{...base,savePending:0}).ok,true);
});

test('send gate keeps busy/turning toasts and stays silent on generating',async t=>{
  const {can}=await import('../../src/host/permissions.js');
  assert.equal(can('send',{}).ok,true);
  assert.equal(can('send',{contextActionBusy:true}).toastKey,'正在更新对话，请稍后发送。');
  assert.equal(can('send',{turningPage:true}).toastKey,'正在翻页，稍后再发送。');
  /* generating 的静默拒绝留在 send()（与 hasPendingReferences/空稿同流），不在 can 层 */
  assert.equal(can('send',{generating:true}).ok,true);
});

test('abort_stale_on_edit fires only when the lock failed while generating',async t=>{
  const {can}=await import('../../src/host/permissions.js');
  const gen={remote:false,toolExecuting:false,systemReplacing:false,generating:true,hasGenerationAbort:true,generationAbortAborted:false,workspaceLocked:false};
  assert.equal(can('abort_stale_on_edit',gen).ok,true,'锁失效+生成中 → 旧兜底中断');
  for(const key of ['remote','toolExecuting','systemReplacing'])
    assert.equal(can('abort_stale_on_edit',{...gen,[key]:true}).ok,false,key+' 豁免');
  assert.equal(can('abort_stale_on_edit',{...gen,workspaceLocked:true}).ok,false,'锁生效时不兜底');
  assert.equal(can('abort_stale_on_edit',{...gen,generating:false}).ok,false,'非生成期不兜底');
  assert.equal(can('abort_stale_on_edit',{...gen,generationAbortAborted:true}).ok,false,'已中止不重复');
  assert.equal(can('abort_stale_on_edit',{...gen,hasGenerationAbort:false}).ok,false,'无中止器不兜底');
});
