'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {currentTimePrompt,historyTime,projectHistory,currentTime,cleanAssistantTimeMetadata,isCurrentTimeQuestion}=require('../../alongside-history.js');
test('current time includes explicit device zone, weekday, offset and UTC across date boundaries',()=>{
  const date=new Date('2026-09-27T16:30:00.000Z');
  const sh=currentTimePrompt(date,{timeZone:'Asia/Shanghai'});
  assert.match(sh,/2026-09-28.*星期一.*00:30:00.*GMT\+08:00/);
  assert.match(sh,/Asia\/Shanghai/);assert.match(sh,/2026-09-27T16:30:00.000Z/);
  const la=currentTimePrompt(date,{timeZone:'America/Los_Angeles'});
  assert.match(la,/2026-09-27.*09:30:00.*GMT-07:00/);
  assert.match(currentTimePrompt(new Date('2026-01-01T16:30:00Z'),{timeZone:'America/Los_Angeles'}),/GMT-08:00/);
  assert.match(sh,/不从历史对话或长期记忆推断当前日期/);
});
test('history uses absolute client send time, labels legacy zone uncertainty, never invents missing dates',()=>{
  assert.match(historyTime({meta:JSON.stringify({sent_at:'2026-09-26T08:00:00.000Z'}),created_at:'2026-09-27 08:00:00'}),/2026-09-26T08:00:00.000Z/);
  assert.match(historyTime({created_at:'2026-09-27 08:00:00'}),/旧记录未保存时区/);
  assert.equal(historyTime({}), '');assert.equal(historyTime({meta:'null'}),'');
  assert.match(historyTime({meta:JSON.stringify({sent_at:'2026-09-26T08:00:00.000Z',sent_timezone:'Asia/Shanghai'})}),/当时设备时区：Asia\/Shanghai/);assert.equal(historyTime({created_at:'pretend today',meta:'{broken'}),'');
  const rows=[{role:'user',text:'明天面试',created_at:'2026-09-25 08:00:00'},{role:'assistant',text:'我记得',meta:'{"kind":"response"}',created_at:'2026-09-25 08:01:00'}];
  const before=JSON.stringify(rows),history=projectHistory(rows);
  assert.match(history[0].content,/明天面试\n【历史消息.*2026-09-25/);assert.equal(history[1].content,'我记得');
  assert.equal(JSON.stringify(rows),before);
});

test('clock tool reports exact observed minute; assistant metadata is not an answer template',()=>{
  const t=currentTime(new Date('2026-09-27T02:20:29.359Z'),'Asia/Shanghai');assert.equal(t.time,'10:20:29');assert.equal(t.utc_offset,'GMT+08:00');
  const polluted='现在是10:20。\n【历史消息记录时间；桥接设备本地时间，旧记录未保存时区】2026-09-27 07:37:58\n【历史消息发送时间】2026-09-27T02:13:24.178Z；当时设备时区：Asia/Shanghai';
  assert.equal(cleanAssistantTimeMetadata(polluted),'现在是10:20。');assert.equal(cleanAssistantTimeMetadata('正常提到2026-09-27 10:20，不应删除'),'正常提到2026-09-27 10:20，不应删除');
  assert.equal(projectHistory([{role:'assistant',text:polluted,meta:'{"kind":"response"}'}])[0].content,'现在是10:20。');
  assert.ok(isCurrentTimeQuestion('告诉我现在几点了？'));assert.ok(isCurrentTimeQuestion('今天星期几'));assert.ok(!isCurrentTimeQuestion('写一段关于时间的散文'));
});
