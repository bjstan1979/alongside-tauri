import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, budget, compact } from '../../alongside-context.js';

const mk=(n,sz)=>Array.from({length:n},(_,i)=>({role:'user',content:'x'.repeat(sz)}));

test('compactAtRatio：阈值越低越早触发（同量消息，低 ratio 触发而高 ratio 不触发）', () => {
  // budget(16384,64000)=14848；estimate(mk(10,3000))≈10000+开销
  const msgs=mk(10,3000);
  const noTrigger = plan(msgs,[],16384,64000,1000,0.9,100000);   // 0.9×14848=13363 > ~10100
  const trigger   = plan(msgs,[],16384,64000,1000,0.5,100000);   // 0.5×14848=7424 < ~10100
  assert.equal(noTrigger,null,'0.9 阈值下不应触发');
  assert.ok(Array.isArray(trigger),'0.5 阈值下应触发整理');
});

test('compactBudget：单次抽取上限生效（cap 小则一次选中的块更少）', () => {
  const msgs=mk(30,8000);   // 每块 ≈2667 token
  const big   = plan(msgs,[],16384,64000,1000,0.5,100000);
  const small = plan(msgs,[],16384,64000,1000,0.5,20000);
  assert.ok(big.length>small.length,'cap 20k 选块数必须少于 cap 100k');
  assert.ok(small.length>0,'cap 20k 仍要选出可整理块');
});

test('非法 ratio/budget 静默回默认（配置错误不能锁死聊天）', () => {
  const msgs=mk(20,3000);
  const sane = plan(msgs,[],16384,64000,1000,0.9,100000);
  const junk = plan(msgs,[],16384,64000,1000,NaN,Infinity);
  const neg  = plan(msgs,[],16384,64000,1000,-1,0);
  assert.equal(JSON.stringify(junk?.length??null), JSON.stringify(sane?.length??null));
  assert.equal(JSON.stringify(neg?.length??null), JSON.stringify(sane?.length??null));
});

test('compact 接受 ratio/budget 并透传（不抛错即路径通）', async () => {
  // 12 条超阈值消息 + 1 条当前问题：ratio 0.5 触发整理，末条当前轮保留
  const mk=(n,sz)=>Array.from({length:n},()=>({role:'user',content:'x'.repeat(sz)}));
  const archived=[];
  const result=await compact({
    messages:[...mk(12,3000),{role:'user',content:'当前问题'}],
    tools:[],maxOutput:16384,window:64000,ratio:0.5,budget:20000,
    archive:async selected=>{archived.push(selected);return 'arch-1';},
    summarize:async()=>({choices:[{message:{content:'记忆'},finish_reason:'stop'}]}),
  });
  assert.ok(result.changed);
  assert.equal(result.calls,1);
  assert.equal(archived.length,1);
  assert.ok(archived[0].length>=1);
});
