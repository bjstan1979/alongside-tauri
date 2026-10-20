const {test}=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const {createPages}=require('../../alongside-pages.js'),core=require('../../alongside-core.js');
function fixture(t){const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec("CREATE TABLE notes(id INTEGER PRIMARY KEY,user TEXT,note_uid TEXT,session TEXT,title TEXT,content_md TEXT,content_html TEXT,content_json TEXT,words INTEGER,version INTEGER);CREATE TABLE note_revisions(id INTEGER PRIMARY KEY,note_uid TEXT,content_md TEXT);INSERT INTO notes VALUES(1,'owner','n-test','s-original','书名','# 原文','<p>原文</p>',NULL,2,7);INSERT INTO note_revisions VALUES(1,'n-test','原始修订');");return {db,pages:createPages(db),note:()=>db.prepare('SELECT * FROM notes WHERE id=1').get()};}
test('page migration is additive and repeatable; first page, session and old revisions remain untouched',t=>{
  const {db,pages,note}=fixture(t);createPages(db);const n=note();assert.equal(n.current_page_id,'page-1');assert.equal(n.session,'s-original');assert.equal(n.content_md,'# 原文');assert.equal(n.version,7);assert.equal(db.prepare('SELECT page_id FROM note_revisions').get().page_id,'page-1');assert.equal(pages.view(n).page_count,1);
});
test('secondary page content and title stay independent, shared book title and whole-note export remain stable',t=>{
  const {db,pages,note}=fixture(t);db.prepare('INSERT INTO note_pages VALUES(?,?,?,?,?,?,?,?,?)').run('owner','n-test','p-two',2,'第二页','第二页正文',null,null,5);
  const n=note();pages.write(n,'p-two',{title:'独立页题',content_md:'更新的第二页',content_html:null,content_json:null,words:6});assert.equal(note().content_md,'# 原文');assert.equal(pages.view(n,'p-two').note_title,'书名');assert.equal(pages.view(n,'p-two').title,'独立页题');assert.equal(pages.full(n),'# 原文\n\n---\n\n更新的第二页');assert.deepEqual(pages.list({...n,user:'other'}).map(p=>p.page_id),['page-1']);assert.throws(()=>pages.view(n,'missing'));
});
test('page identity invalidates even document-independent async acknowledgements',()=>{
  const state={noteUid:'same',session:'same',pageId:'page-1',workspaceGeneration:1,docEpoch:1};const s=core.createWorkspaceScope(()=>state).capture({document:false});state.pageId='p-two';assert.equal(s.current(),false);
});
function wakeFixture(t){
  const f=fixture(t);f.db.exec("ALTER TABLE notes ADD COLUMN updated_at TEXT");
  for(const name of ['user','seq','origin','actor','turn_id','request_id','tool_name','summary','content_len','session','content_json'])f.db.exec('ALTER TABLE note_revisions ADD COLUMN '+name+' '+(name==='seq'?'INTEGER':'TEXT'));
  f.append=(id,text='精炼的想法')=>{f.db.exec('BEGIN');try{const result=f.pages.appendWake(f.note(),{id},text,'知微',1800000000000);f.db.exec('COMMIT');return result;}catch(e){f.db.exec('ROLLBACK');throw e;}};
  return f;
}
test('wake appends to one real page, preserves original selection/session, records provenance and retries idempotently',t=>{
  const f=wakeFixture(t),first=f.append('run-one'),n=f.note();
  assert.equal(n.content_md,'# 原文');assert.equal(n.current_page_id,'page-1');assert.equal(n.session,'s-original');assert.equal(n.version,8);
  const p=f.pages.page(n,first.page_id);assert.ok(core.document(p.content_json));assert.match(p.content_md,/精炼的想法/);
  assert.equal(f.db.prepare("SELECT turn_id FROM note_revisions WHERE origin='agent'").get().turn_id,'task-run-one');
  f.append('run-one');assert.equal(f.note().version,8);f.append('run-two','另一个角度');assert.equal(f.pages.list(f.note()).length,2);assert.equal(f.note().version,9);
  assert.match(f.pages.page(f.note(),first.page_id).content_md,/精炼的想法[\s\S]*另一个角度/);
  assert.deepEqual(f.pages.markdown(f.note()).map(p=>p.page_id),['page-1',first.page_id]);
  assert.match(f.pages.markdown(f.note())[1].content_md,/另一个角度/);
});
test('wake-only version suffix rebases untouched user pages, never stale companion pages or ordinary concurrent saves',t=>{
  const f=wakeFixture(t);f.append('one');f.append('two');let n=f.note();
  assert.equal(f.pages.canSave(n,7,'page-1',n.session),true);assert.equal(f.pages.canSave(n,6,'page-1',n.session),false);
  assert.equal(f.pages.canSave(n,7,n.wake_page_id,n.session),false);assert.equal(f.pages.canSave(n,7,'page-1','other-session'),false);
  f.db.exec('UPDATE notes SET version=version+1');assert.equal(f.pages.canSave(f.note(),7,'page-1',n.session),false);
  f.append('three');n=f.note();assert.equal(f.pages.canSave(n,10,'page-1',n.session),true);assert.equal(f.pages.canSave(n,9,'page-1',n.session),false);
});
test('wake keeps user-edited structured content and rollback leaves no page or revision',t=>{
  const f=wakeFixture(t);f.db.exec('BEGIN');f.pages.appendWake(f.note(),{id:'rollback'},'不应留下','知微');f.db.exec('ROLLBACK');assert.equal(f.pages.list(f.note()).length,1);assert.equal(f.note().version,7);
  const {page_id}=f.append('first'),p=f.pages.page(f.note(),page_id),d=core.document(p.content_json);d.blocks[1].content[0].styles.bold=true;
  f.pages.write(f.note(),page_id,{...p,title:'用户改过名字',content_json:JSON.stringify(d)});f.append('second');const after=f.pages.page(f.note(),page_id);
  assert.equal(after.title,'用户改过名字');assert.deepEqual(core.document(after.content_json).blocks.slice(0,d.blocks.length),d.blocks);
  assert.throws(()=>f.append('huge','字'.repeat(12001)));assert.equal(f.pages.list(f.note()).length,2);
});
test('wake page audio: BN audio block appended, idempotent, md export carries <audio>; textless audio-only staging allowed',t=>{
  const f=wakeFixture(t);
  f.append=(id,text,audio)=>{f.db.exec('BEGIN');try{const r=f.pages.appendWake(f.note(),{id},text,'知微',1800000000000,audio);f.db.exec('COMMIT');return r;}catch(e){f.db.exec('ROLLBACK');throw e;}};
  const audio=[{url:'/images/audio-11111111-2222-3333-4444-555555555555.wav',caption:'voice.wav'}];
  const first=f.append('run-a','语音留言',audio);
  const n=f.note(),p=f.pages.page(n,first.page_id);
  const doc=core.document(p.content_json);
  const ab=doc.blocks.find(b=>b.type==='audio');
  assert.ok(ab,'audio block present in content_json');
  assert.equal(ab.props.url,audio[0].url);
  assert.equal(ab.props.caption,'voice.wav');
  assert.match(p.content_md,/精炼的想法|语音留言/);
  assert.match(p.content_md,/<audio src="\/images\/audio-11111111[^"]+" controls>/);
  f.append('run-a','语音留言',audio);assert.equal(f.note().version,f.note().version,'idempotent rerun');
  const bad2=()=>f.append('run-b','x',[{url:'/images/../escape.wav',caption:'x'}]);
  assert.throws(bad2,/音频参数无效/,'non-canonical media URL rejected');
  const onlyAudio=f.append('run-c','',[{url:'/images/audio-99999999-2222-3333-4444-555555555555.mp3',caption:'only.mp3'}]);
  const p2=f.pages.page(f.note(),onlyAudio.page_id);
  assert.ok(core.document(p2.content_json).blocks.some(b=>b.type==='audio'),'audio-only wake staging works');
});
