'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const backupData=require('../alongside-backup-data.js');
const {adoptPending}=require('../alongside-migrate.js');

function makeRoot(prefix){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),prefix+'-'));
  return {root,close(){fs.rmSync(root,{recursive:true,force:true});}};
}
function writeDatabase(file,content){
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE notes(user TEXT,note_uid TEXT,content TEXT)');
  db.prepare('INSERT INTO notes VALUES(?,?,?)').run('owner','n-'+content,content);
  db.close();
}
async function makePackage(label){
  const source=makeRoot('alongside-migrate-package-source');
  const db=path.join(source.root,'alongside.db'),images=path.join(source.root,'images');
  fs.mkdirSync(images);fs.writeFileSync(path.join(images,'package.png'),'package-image');
  writeDatabase(db,label);
  const localDir=path.join(source.root,'snapshots');
  const record=await backupData.snapshot({owner:'migrate-owner',localDir,db,images,platform:process.platform});
  return {...source,package:path.join(localDir,record.name)};
}
function stageTarget(label){
  const target=makeRoot('alongside-migrate-adopt-target');
  writeDatabase(path.join(target.root,'alongside.db'),label);
  fs.mkdirSync(path.join(target.root,'images'));
  fs.writeFileSync(path.join(target.root,'images','old.png'),'old-image');
  return target;
}

test('migration snapshots carry a schema version and reject newer packages clearly',async()=>{
  const source=await makePackage('schema-version'),target=stageTarget('schema-old');
  try{
    const manifestPath=path.join(source.package,'manifest.json');
    const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
    assert.equal(manifest.schemaVersion,backupData.SCHEMA_VERSION);
    assert.equal(backupData.verify(source.package).schemaVersion,backupData.SCHEMA_VERSION);
    manifest.schemaVersion=backupData.SCHEMA_VERSION+1;
    fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
    assert.throws(()=>backupData.verify(source.package),/请先升级本机应用/);
    delete manifest.schemaVersion;
    fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
    assert.equal(backupData.verify(source.package).schemaVersion,undefined,'legacy packages remain importable');
    manifest.schemaVersion=backupData.SCHEMA_VERSION+1;
    fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
    fs.cpSync(source.package,path.join(target.root,'.migrate-pending'),{recursive:true});
    fs.writeFileSync(path.join(target.root,'.migrate-pending.json'),JSON.stringify({source:source.package}));
    const result=adoptPending(target.root,()=>{});
    assert.equal(result.adopted,false);assert.match(result.error,/请先升级本机应用/);
    const db=new DatabaseSync(path.join(target.root,'alongside.db'),{readOnly:true});
    assert.equal(db.prepare('SELECT content FROM notes').get().content,'schema-old');db.close();
  }finally{source.close();target.close();}
});

test('an adoption failure after legacy rename rolls back old database and images',async()=>{
  const source=await makePackage('new-package'),target=stageTarget('old-data');
  const originalRename=fs.renameSync;let calls=0;
  try{
    fs.cpSync(source.package,path.join(target.root,'.migrate-pending'),{recursive:true});
    fs.writeFileSync(path.join(target.root,'.migrate-pending.json'),JSON.stringify({source:source.package}));
    fs.renameSync=(from,to)=>{
      if(++calls===4){const e=new Error('injected image EBUSY');e.code='EBUSY';throw e;}
      return originalRename.call(fs,from,to);
    };
    const messages=[];const result=adoptPending(target.root,message=>messages.push(String(message)));
    assert.equal(result.adopted,false);assert.equal(result.retriable,true);assert.match(result.error,/injected image EBUSY/);
    assert.ok(fs.existsSync(path.join(target.root,'.migrate-pending.json')));
    assert.ok(fs.existsSync(path.join(target.root,'.migrate-pending','alongside.db')));
    assert.ok(fs.existsSync(path.join(target.root,'.migrate-pending','images','package.png')));
    const db=new DatabaseSync(path.join(target.root,'alongside.db'),{readOnly:true});
    assert.equal(db.prepare('SELECT content FROM notes').get().content,'old-data');db.close();
    assert.equal(fs.readFileSync(path.join(target.root,'images','old.png'),'utf8'),'old-image');
    assert.equal(fs.readdirSync(target.root).some(name=>name.startsWith('.pre-migrate-')),false);
    backupData.verify(path.join(target.root,'.migrate-pending'));
  }finally{
    fs.renameSync=originalRename;source.close();target.close();
  }
});

test('if rollback cannot finish, adoption fails closed instead of allowing an empty startup database',async()=>{
  const source=await makePackage('new-package'),target=stageTarget('old-data');
  const originalRename=fs.renameSync;let calls=0;
  try{
    fs.cpSync(source.package,path.join(target.root,'.migrate-pending'),{recursive:true});
    fs.writeFileSync(path.join(target.root,'.migrate-pending.json'),JSON.stringify({source:source.package}));
    fs.renameSync=(from,to)=>{
      calls++;
      if(calls===4||calls===5){const e=new Error('injected rename failure '+calls);e.code='EBUSY';throw e;}
      return originalRename.call(fs,from,to);
    };
    assert.throws(()=>adoptPending(target.root,()=>{}),/为避免创建空库已停止启动/);
    assert.ok(fs.existsSync(path.join(target.root,'.migrate-pending.json')));
    assert.equal(fs.readdirSync(target.root).filter(name=>name.startsWith('.pre-migrate-')).length,1);
    assert.ok(fs.readdirSync(target.root).some(name=>name.startsWith('.pre-migrate-')),'old database remains recoverable');
  }finally{
    fs.renameSync=originalRename;source.close();target.close();
  }
});

test('a crash-marked adoption recovers legacy data before retrying the package',async()=>{
  const source=await makePackage('crash-package'),target=stageTarget('crash-old');
  const crashStamp='crash-stamp';
  try{
    const pending=path.join(target.root,'.migrate-pending'),backup=path.join(target.root,'.pre-migrate-'+crashStamp);
    fs.cpSync(source.package,pending,{recursive:true});
    fs.mkdirSync(backup);
    fs.renameSync(path.join(target.root,'alongside.db'),path.join(backup,'alongside.db'));
    fs.renameSync(path.join(target.root,'images'),path.join(backup,'images'));
    fs.renameSync(path.join(pending,'alongside.db'),path.join(target.root,'alongside.db'));
    fs.renameSync(path.join(pending,'images'),path.join(target.root,'images'));
    fs.writeFileSync(path.join(target.root,'.migrate-pending.json'),JSON.stringify({source:source.package,adoptionStamp:crashStamp}));
    const result=adoptPending(target.root,()=>{});
    assert.equal(result.adopted,true);
    const db=new DatabaseSync(path.join(target.root,'alongside.db'),{readOnly:true});
    assert.equal(db.prepare('SELECT content FROM notes').get().content,'crash-package');db.close();
    assert.ok(fs.existsSync(path.join(target.root,'images','package.png')));
    assert.equal(fs.existsSync(path.join(target.root,'.migrate-pending.json')),false);
    const saved=fs.readdirSync(target.root).filter(name=>name.startsWith('.pre-migrate-')&&name!=='.pre-migrate-'+crashStamp);
    assert.equal(saved.length,1);
    assert.equal(fs.readFileSync(path.join(target.root,saved[0],'images','old.png'),'utf8'),'old-image');
    const savedDb=new DatabaseSync(path.join(target.root,saved[0],'alongside.db'),{readOnly:true});
    assert.equal(savedDb.prepare('SELECT content FROM notes').get().content,'crash-old');savedDb.close();
  }finally{source.close();target.close();}
});
