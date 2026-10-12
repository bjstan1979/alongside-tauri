#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {DatabaseSync}=require('node:sqlite');
const {catalog}=require('../alongside-bookshelves');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE bookshelves(user TEXT,bookshelf_uid TEXT,title TEXT,updated_at TEXT); CREATE TABLE bookshelf_profiles(user TEXT,bookshelf_uid TEXT,name TEXT); CREATE TABLE notes(id INTEGER PRIMARY KEY,note_uid TEXT,bookshelf_uid TEXT,title TEXT,icon TEXT,session TEXT,words INTEGER,created_at TEXT,updated_at TEXT,user TEXT); CREATE TABLE note_pages(user TEXT,note_uid TEXT,words INTEGER);`);
const n=Number(process.env.CATALOG_NOTES||100000),s=Number(process.env.CATALOG_SHELVES||10000);
const shelf=db.prepare('INSERT INTO bookshelves VALUES(?,?,?,?)'),note=db.prepare('INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?,?)');
db.exec('BEGIN');
for(let i=0;i<s;i++)shelf.run('owner',`s${i}`,`Shelf ${i}`,'2026-01-01');
for(let i=0;i<n;i++)note.run(i,`n${i}`,`s${i%s}`,`Note ${i}`,'notebook','session',1,'2026-01-01','2026-01-01','owner');
db.exec('COMMIT');
const began=performance.now(),result=catalog(db,'owner'),elapsed=performance.now()-began;
assert.equal(result.reduce((total,item)=>total+item.notes.length,0),n);
// Remove-the-optimization control: same notes and shelves, previous grouping.
const flattened=result.flatMap(item=>item.notes);
const controlStart=performance.now();
const old=result.map(item=>flattened.filter(row=>row.bookshelf_uid===item.bookshelf_uid));
const controlMs=performance.now()-controlStart;
assert.equal(old.reduce((total,items)=>total+items.length,0),n);
console.log(JSON.stringify({shelves:s,notes:n,catalogSqlAndGroupingMs:elapsed,oldGroupingOnlyMs:controlMs}));
db.close();
