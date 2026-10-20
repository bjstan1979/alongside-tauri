'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {normalizeSchedule,nextOccurrence}=require('../../alongside-task-schedule.js');
const next=(s,date)=>new Date(nextOccurrence(s,Date.parse(date))).toISOString();
test('calendar schedule honors zone, weekly rollover and exact-time exclusion',()=>{
  const s={kind:'daily',time:'09:00',timezone:'Asia/Shanghai'};
  assert.equal(next(s,'2026-09-23T00:59:59Z'),'2026-09-23T01:00:00.000Z');
  assert.equal(next(s,'2026-09-23T01:00:00Z'),'2026-09-24T01:00:00.000Z');
  assert.equal(next({...s,kind:'weekly',weekday:1},'2026-09-23T01:00:00Z'),'2026-09-28T01:00:00.000Z');
  assert.equal(next({...s,timezone:'UTC'},'2026-12-31T10:00:00Z'),'2027-01-01T09:00:00.000Z');
  assert.equal(nextOccurrence({kind:'once'},Date.now()),null);
});
test('DST gaps skip nonexistent wall times; folds run only once',()=>{
  const s={kind:'daily',time:'02:30',timezone:'America/New_York'};
  assert.equal(next(s,'2026-03-08T00:00:00Z'),'2026-03-09T06:30:00.000Z');
  assert.equal(next({...s,kind:'weekly',weekday:0},'2026-03-08T00:00:00Z'),'2026-03-15T06:30:00.000Z');
  assert.equal(next({...s,time:'01:30'},'2026-11-01T00:00:00Z'),'2026-11-01T05:30:00.000Z');
  assert.equal(next({...s,time:'01:30'},'2026-11-01T05:30:00Z'),'2026-11-02T06:30:00.000Z');
});
test('invalid and unbounded schedules fail closed',()=>{
  for(const s of [{kind:'hourly'},{kind:'once',missed:'all'},{kind:'daily',time:'24:00',timezone:'UTC'},{kind:'daily',time:'09:00',timezone:'not-a-zone'},{kind:'weekly',time:'09:00',timezone:'UTC',weekday:7}])assert.throws(()=>normalizeSchedule(s),e=>e.status===400);
});
