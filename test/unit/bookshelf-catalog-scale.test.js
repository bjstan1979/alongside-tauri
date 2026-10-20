'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {catalog}=require('../../alongside-bookshelves');

test('catalog grouping preserves shelf order, note order, empty shelves and user-scoped SQL',()=>{
 const shelves=[{bookshelf_uid:'b'},{bookshelf_uid:'a'},{bookshelf_uid:'empty'}];
 const notes=[{bookshelf_uid:'a',note_uid:'1'},{bookshelf_uid:'b',note_uid:'2'},{bookshelf_uid:'a',note_uid:'3'}];
 const db={prepare(sql){return {all(...args){assert.ok(args.every(x=>x==='owner'));return sql.includes('SELECT b.*')?shelves:notes;}};}};
 assert.deepEqual(catalog(db,'owner'),shelves.map(s=>({...s,notes:notes.filter(n=>n.bookshelf_uid===s.bookshelf_uid)})));
});

test('catalog groups 100k notes with one key lookup per note rather than shelf-by-note scanning',()=>{
 let accesses=0;
 const shelves=Array.from({length:10000},(_,i)=>({bookshelf_uid:`s${i}`}));
 const notes=Array.from({length:100000},(_,i)=>({get bookshelf_uid(){accesses++;return `s${i%10000}`;},note_uid:`n${i}`}));
 const db={prepare(sql){return {all(){return sql.includes('SELECT b.*')?shelves:notes;}};}};
 const result=catalog(db,'owner');
 assert.equal(accesses,notes.length);
 assert.equal(result.length,10000);
 assert.ok(result.every(s=>s.notes.length===10));
});
