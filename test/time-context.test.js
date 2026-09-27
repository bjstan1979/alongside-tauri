'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {currentTimePrompt,historyTime,projectHistory}=require('../alongside-history.js');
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
  assert.match(history[0].content,/明天面试\n【历史消息.*2026-09-25/);assert.match(history[1].content,/2026-09-25/);
  assert.equal(JSON.stringify(rows),before);
});
