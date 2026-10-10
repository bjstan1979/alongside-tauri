'use strict';
// Repeatable in-memory comparison of the former full-note join and a single-page SQL window.
// Run with: node --expose-gc scripts/bench-ferment-window.cjs
const { DatabaseSync } = require('node:sqlite');
const { performance } = require('node:perf_hooks');

const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE notes(user TEXT,note_uid TEXT,content_md TEXT); CREATE TABLE note_pages(user TEXT,note_uid TEXT,page_id TEXT,position INTEGER,content_md TEXT,PRIMARY KEY(user,note_uid,page_id));');
const pages = 300, charsPerPage = 32768, iterations = 100;
const content = i => `page-${i}:` + String.fromCharCode(0x4e00 + i).repeat(charsPerPage - 8);
db.prepare('INSERT INTO notes VALUES(?,?,?)').run('u', 'n', content(0));
const insert = db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?)');
for (let i = 1; i < pages; i++) insert.run('u', 'n', 'p' + i, i + 1, content(i));

const getNote = db.prepare('SELECT content_md FROM notes WHERE user=? AND note_uid=?');
const getPages = db.prepare('SELECT page_id,content_md FROM note_pages WHERE user=? AND note_uid=? ORDER BY position');
const getPage = db.prepare('SELECT content_md FROM note_pages WHERE user=? AND note_uid=? AND page_id=?');
const windowChars = 1200;
const pageMeta = [{id:null,length:content(0).length}, ...Array.from({length:pages-1},(_,i)=>({id:'p'+(i+1),length:content(i+1).length}))];
const totalChars = pageMeta.reduce((n,p)=>n+p.length,0)+(pageMeta.length-1)*2;
function offsetFor(i){return (i*windowChars)%totalChars;}
function formerWindow(i) {
  const first=getNote.get('u','n').content_md;
  const extras=getPages.all('u','n').map(p=>p.content_md);
  return [first,...extras].join('\n\n').slice(offsetFor(i),offsetFor(i)+windowChars);
}
function pageWindow(i) {
  const offset=offsetFor(i);let cursor=0;
  for(let n=0;n<pageMeta.length;n++){
    const end=cursor+pageMeta[n].length;
    if(offset<end){
      const out=[];let remaining=windowChars,pos=offset-cursor;
      for(let j=n;j<pageMeta.length&&remaining>0;j++){
        const page=j===0?getNote.get('u','n').content_md:getPage.get('u','n',pageMeta[j].id).content_md;
        if(j>n){out.push('\n\n');remaining-=2;if(remaining<=0)break;}
        const piece=page.slice(j===n?pos:0,j===n?pos+remaining:remaining);
        out.push(piece);remaining-=piece.length;
      }
      return out.join('');
    }
    cursor=end;
    if(n<pageMeta.length-1){if(offset<cursor+2)return '\n\n'.slice(offset-cursor,offset-cursor+windowChars);cursor+=2;}
  }
  return '';
}
for(let i=0;i<iterations;i++)if(formerWindow(i)!==pageWindow(i))throw new Error(`window schemes diverge at ${i}`);
function measure(name, fn) {
  if (global.gc) global.gc();
  const before = process.memoryUsage();
  let peakHeap = before.heapUsed;
  const started = performance.now();
  for (let i = 0; i < iterations; i++) {
    fn(i);
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  }
  const elapsed = performance.now() - started;
  const after = process.memoryUsage();
  console.log(JSON.stringify({ name, pages, totalChars: pages * charsPerPage, iterations,
    meanMs: +(elapsed / iterations).toFixed(3),
    heapPeakIncreaseMiB: +((peakHeap - before.heapUsed) / 1048576).toFixed(1),
    rssIncreaseMiB: +((after.rss - before.rss) / 1048576).toFixed(1) }));
}
measure('former-full-join', formerWindow);
measure('single-page-window', pageWindow);
db.close();
