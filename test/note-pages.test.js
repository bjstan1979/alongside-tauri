const {test}=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const {createPages}=require('../alongside-pages.js'),core=require('../alongside-core.js');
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
