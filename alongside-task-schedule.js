'use strict';
// Calendar schedules use an explicit IANA zone, not the server's local timezone.
const fail=message=>{const e=new Error(message);e.status=400;throw e;};
function normalizeSchedule(value){
  const s=value||{kind:'once',missed:'skip'};
  if(!s||typeof s!=='object'||!['once','daily','weekly'].includes(s.kind)||!['skip','catch_up','ask'].includes(s.missed||'skip'))fail('执行周期或错过时间策略无效。');
  const result={kind:s.kind,missed:s.missed||'skip'};
  if(s.kind==='once')return result;
  if(typeof s.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)||typeof s.timezone!=='string'||s.timezone.length>80)fail('请选择有效的时间和时区。');
  try{new Intl.DateTimeFormat('en',{timeZone:s.timezone}).format(0);}catch{fail('时区无效。');}
  if(s.kind==='weekly'&&(!Number.isInteger(s.weekday)||s.weekday<0||s.weekday>6))fail('请选择每周执行的星期。');
  return {...result,time:s.time,timezone:s.timezone,...(s.kind==='weekly'?{weekday:s.weekday}:{})};
}
function nextOccurrence(schedule,after){
  const s=normalizeSchedule(schedule);if(s.kind==='once')return null;
  /* 调用方传入损坏值（NaN/undefined/Invalid Date）时给出明确错误，而不是跑完 15 轮
     NaN 循环后落进笼统的 400，把真实原因（调用方 bug）掩盖掉 */
  after=Number(after);if(!Number.isFinite(after)||after<=0)fail('无法从无效的时间基准推算下一次执行。');
  const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:s.timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const parts=ts=>Object.fromEntries(fmt.formatToParts(ts).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
  const start=parts(after),[hour,minute]=s.time.split(':').map(Number);
  for(let day=0;day<15;day++){
    const date=new Date(Date.UTC(start.year,start.month-1,start.day+day));if(s.kind==='weekly'&&date.getUTCDay()!==s.weekday)continue;
    const wall=Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate(),hour,minute),offsets=new Set();
    for(const delta of [-36,-12,0,12,36]){const ts=wall+delta*3600000,p=parts(ts);offsets.add(Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute)-ts);}
    const candidates=[...offsets].map(o=>wall-o).filter(ts=>{const p=parts(ts);return p.year===date.getUTCFullYear()&&p.month===date.getUTCMonth()+1&&p.day===date.getUTCDate()&&p.hour===hour&&p.minute===minute;}).sort((a,b)=>a-b);
    // Nonexistent DST time: skip that date. Repeated time: only its first occurrence.
    if(candidates.length&&candidates[0]>after)return candidates[0];
  }
  /* 走到这里说明有效日程算不出下一次：调用方异常或未处理的异国时区边界，属服务端故障，
     必须与用户输入错误（400）区分开，否则监控把服务端 bug 当用户误用 */
  const internal=new Error('无法计算下一次执行时间。');internal.status=500;throw internal;
}
module.exports={normalizeSchedule,nextOccurrence};
