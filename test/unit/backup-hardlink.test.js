'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {snapshot,verify}=require('../../alongside-backup-data.js');

function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'alongside-hardlink-'));
  const cfg={owner:'fixture-owner',localDir:path.join(root,'snapshots'),db:path.join(root,'alongside.db'),images:path.join(root,'images')};
  fs.mkdirSync(cfg.images);
  const db=new DatabaseSync(cfg.db);
  db.exec('CREATE TABLE notes(user TEXT,note_uid TEXT,content TEXT); INSERT INTO notes VALUES (\'owner\',\'n1\',\'fixture\');');
  db.close();
  return {root,cfg,close(){fs.rmSync(root,{recursive:true,force:true});}};
}

function manifest(dir){return JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));}
function mediaEntry(dir){return manifest(dir).files.find(file=>file.path==='images/media.bin');}

 test('reuses media only after digest match when same-size source has restored mtime',async()=>{
  const f=fixture();
  try{
    const media=path.join(f.cfg.images,'media.bin');
    fs.writeFileSync(media,Buffer.from('original-content'));
    const first=await snapshot(f.cfg);
    const firstDir=path.join(f.cfg.localDir,first.name);
    const firstMedia=path.join(firstDir,'images/media.bin');
    const stat=fs.statSync(media);
    fs.writeFileSync(media,Buffer.from('modified-content'));
    fs.utimesSync(media,stat.atime,stat.mtime);
    const second=await snapshot(f.cfg);
    const secondDir=path.join(f.cfg.localDir,second.name);
    assert.notEqual(second.name,first.name);
    assert.equal(fs.readFileSync(path.join(secondDir,'images/media.bin'),'utf8'),'modified-content');
    assert.notEqual(fs.statSync(firstMedia).ino,fs.statSync(path.join(secondDir,'images/media.bin')).ino);
    verify(secondDir);
  }finally{f.close();}
});

test('a damaged previous snapshot is never reused and remains available',async()=>{
  const f=fixture();
  try{
    const media=path.join(f.cfg.images,'media.bin');
    fs.writeFileSync(media,'verified-content');
    const first=await snapshot(f.cfg);
    const firstDir=path.join(f.cfg.localDir,first.name);
    fs.writeFileSync(path.join(firstDir,'images/media.bin'),'damaged-content');
    const second=await snapshot(f.cfg);
    const secondDir=path.join(f.cfg.localDir,second.name);
    assert.notEqual(second.name,first.name);
    assert.equal(fs.readFileSync(path.join(secondDir,'images/media.bin'),'utf8'),'verified-content');
    assert.throws(()=>verify(firstDir),/校验/);
    verify(secondDir);
  }finally{f.close();}
});

test('accepts schema version 0 and rejects future versions',async()=>{
  const f=fixture();
  try{
    fs.writeFileSync(path.join(f.cfg.images,'media.bin'),'schema-fixture');
    const result=await snapshot(f.cfg);
    const dir=path.join(f.cfg.localDir,result.name);
    const current=manifest(dir);
    current.schemaVersion=0;
    current.fingerprint=require('../../alongside-backup-data.js').hash(JSON.stringify(current.files));
    fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(current)+'\n');
    assert.equal(verify(dir).schemaVersion,0);
    current.schemaVersion=2;
    fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(current)+'\n');
    assert.throws(()=>verify(dir),/更新版本/);
  }finally{f.close();}
});
