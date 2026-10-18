'use strict';

const ICONS = Object.freeze(['books','notebook','book','book-bookmark','book-open','book-open-text','lightbulb','compass','chart-bar','code','flask','heart','star','globe','brain','map-trifold','images']);
const BOOKSHELF_UID = /^bs-\d{8}-\d{6}-[a-f0-9]{8}$/;

function pad(n){ return String(n).padStart(2,'0'); }

function createBookshelfUid(dateValue){
  const d=dateValue?new Date(String(dateValue).replace(' ','T')):new Date();
  const safe=Number.isNaN(d.getTime())?new Date():d;
  const stamp=safe.getFullYear()+pad(safe.getMonth()+1)+pad(safe.getDate())+'-'+pad(safe.getHours())+pad(safe.getMinutes())+pad(safe.getSeconds());
  return 'bs-'+stamp+'-'+require('node:crypto').randomBytes(4).toString('hex');
}

function createSessionId(){
  return 's-'+Date.now()+'-'+require('node:crypto').randomBytes(3).toString('hex');
}

const {createSchemaProbe}=require('./alongside-schema-probe.js');
const probes=new WeakMap();
const probeFor=db=>{let p=probes.get(db);if(!p){p=createSchemaProbe(db);probes.set(db,p);}return p;};
function hasColumn(db,table,column){return probeFor(db).hasColumn(table,column);}
function hasTable(db,table){return probeFor(db).hasTable(table);}

function ensureBookshelves(db,log=()=>{}){
  db.exec(`
    CREATE TABLE IF NOT EXISTS bookshelves (
      user TEXT NOT NULL,
      bookshelf_uid TEXT NOT NULL,
      title TEXT NOT NULL,
      icon TEXT NOT NULL DEFAULT 'books',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(user,bookshelf_uid)
    );
    CREATE TABLE IF NOT EXISTS bookshelf_profiles (
      user TEXT NOT NULL,
      bookshelf_uid TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      persona TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(user,bookshelf_uid)
    );
    CREATE TABLE IF NOT EXISTS bookshelf_memories (
      user TEXT NOT NULL,
      bookshelf_uid TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(user,bookshelf_uid)
    );
    CREATE TABLE IF NOT EXISTS bookshelf_memory_revisions (
      user TEXT NOT NULL,
      bookshelf_uid TEXT NOT NULL,
      version INTEGER NOT NULL,
      origin TEXT NOT NULL CHECK(origin IN ('user','agent','system')),
      actor TEXT NOT NULL,
      tool_name TEXT,
      summary TEXT,
      turn_id TEXT,
      request_id TEXT,
      content TEXT NOT NULL,
      content_len INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(user,bookshelf_uid,version)
    );
    CREATE TABLE IF NOT EXISTS bookshelf_cares (
      care_uid TEXT NOT NULL,
      user TEXT NOT NULL,
      bookshelf_uid TEXT NOT NULL,
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
      description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=2000),
      next_step TEXT NOT NULL DEFAULT '' CHECK(length(next_step)<=1000),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','resolved')),
      source_message_id INTEGER,
      last_mentioned_at TEXT,
      confirmed_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(user,bookshelf_uid,care_uid)
    );
    /* This shelf ledger survives individual deletes: version zero must never
       become reusable after removing the last private care. No content history. */
    CREATE TABLE IF NOT EXISTS bookshelf_care_versions (
      user TEXT NOT NULL,
      bookshelf_uid TEXT NOT NULL,
      version INTEGER NOT NULL CHECK(version>=0),
      PRIMARY KEY(user,bookshelf_uid)
    );
    CREATE TABLE IF NOT EXISTS bookshelf_session_owners (
      user TEXT NOT NULL,
      bookshelf_uid TEXT NOT NULL,
      canonical_session TEXT NOT NULL,
      chosen_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(user,bookshelf_uid)
    );
    CREATE TABLE IF NOT EXISTS bookshelf_title_markers (
      user TEXT NOT NULL,
      bookshelf_uid TEXT NOT NULL,
      marked_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(user,bookshelf_uid)
    );
  `);
  for(const [column,definition] of [['bookshelf_uid','TEXT'],['icon',"TEXT NOT NULL DEFAULT 'notebook'"]]){
    if(!hasColumn(db,'notes',column))db.exec(`ALTER TABLE notes ADD COLUMN ${column} ${definition}`);
  }
  if(!hasColumn(db,'bookshelves','session'))db.exec('ALTER TABLE bookshelves ADD COLUMN session TEXT');
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bookshelves_uid ON bookshelves(bookshelf_uid);
    CREATE INDEX IF NOT EXISTS idx_bookshelves_user ON bookshelves(user,updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_bookshelf ON notes(user,bookshelf_uid,updated_at DESC);
    /* Moves are restricted to the authenticated organize API. A SQL trigger
       would block that server-side reassignment after legacy migration. */
    DROP TRIGGER IF EXISTS notes_bookshelf_uid_immutable;
  `);
  // Preserve the incumbent memory as the first recoverable snapshot. Existing
  // databases start their ledger at the current version; no fictional history is invented.
  db.prepare(`INSERT OR IGNORE INTO bookshelf_memory_revisions
    (user,bookshelf_uid,version,origin,actor,summary,content,content_len,created_at)
    SELECT user,bookshelf_uid,version,'system','系统','记忆账本启用时的现有版本',content,length(content),updated_at
    FROM bookshelf_memories`).run();

  const rows=db.prepare(`
    SELECT n.user,n.note_uid,n.title,n.created_at FROM notes n
    LEFT JOIN bookshelves b ON b.user=n.user AND b.bookshelf_uid=n.bookshelf_uid
    WHERE n.user IS NOT NULL AND n.note_uid IS NOT NULL AND (n.bookshelf_uid IS NULL OR n.bookshelf_uid='' OR b.bookshelf_uid IS NULL)
    ORDER BY n.id
  `).all();
  if(!rows.length)return;
  db.exec('BEGIN IMMEDIATE');
  try{
    const insert=db.prepare('INSERT INTO bookshelves(user,bookshelf_uid,title,icon) VALUES (?,?,?,?)');
    const insertProfile=db.prepare('INSERT INTO bookshelf_profiles(user,bookshelf_uid,name,persona,version) VALUES (?,?,?,?,?)');
    const insertMemory=db.prepare('INSERT INTO bookshelf_memories(user,bookshelf_uid,content,version,updated_at) VALUES (?,?,?,?,datetime(\'now\',\'localtime\'))');
    const bind=db.prepare('UPDATE notes SET bookshelf_uid=? WHERE user=? AND note_uid=?');
    for(const note of rows){
      let uid;
      do{uid=createBookshelfUid(note.created_at)}while(db.prepare('SELECT 1 FROM bookshelves WHERE bookshelf_uid=?').get(uid));
      const profile=db.prepare('SELECT name,persona,version FROM companion_profiles WHERE user=? AND note_uid=?').get(note.user,note.note_uid);
      const shelfTitle=(profile?.name||'').trim()||note.title.slice(0,300);
      insert.run(note.user,uid,shelfTitle,'books');
      if(profile)insertProfile.run(note.user,uid,profile.name,profile.persona,profile.version||1);
      const memory=db.prepare('SELECT content,version,updated_at FROM companion_memories WHERE user=? AND note_uid=?').get(note.user,note.note_uid);
      if(memory)insertMemory.run(note.user,uid,memory.content,memory.version||1);
      if(memory)db.prepare(`INSERT OR IGNORE INTO bookshelf_memory_revisions
        (user,bookshelf_uid,version,origin,actor,summary,content,content_len,created_at)
        VALUES (?,?,?,'system','系统','旧笔记角色迁移的现有记忆',?,?,datetime('now','localtime'))`)
        .run(note.user,uid,memory.version||1,memory.content,memory.content.length);
      bind.run(uid,note.user,note.note_uid);
    }
    db.exec('COMMIT');
    log(`书架迁移完成：${rows.length} 篇旧笔记各自保留独立角色`);
  }catch(e){
    db.exec('ROLLBACK');throw e;
  }
}

function recordShelfSession(db,user,bookshelfUid,session){
  if(!session)return;
  db.prepare(`INSERT INTO bookshelf_session_owners(user,bookshelf_uid,canonical_session,chosen_at)
    VALUES(?,?,?,datetime('now','localtime'))
    ON CONFLICT(user,bookshelf_uid) DO UPDATE SET canonical_session=excluded.canonical_session,chosen_at=datetime('now','localtime')`)
    .run(user,bookshelfUid,session);
}

function markBookshelfTitle(db,user,bookshelfUid){
  db.prepare('INSERT OR IGNORE INTO bookshelf_title_markers(user,bookshelf_uid,marked_at) VALUES(?,?,datetime(\'now\',\'localtime\'))')
    .run(user,bookshelfUid);
}

/* The companion's live conversation belongs to the shelf. Legacy message rows
   keep their original sessions, while every note pointer converges on one
   canonical shelf session. The first choice preserves the richest live
   conversation, not the most recently edited topical note. Once recorded, a
   restart cannot silently replace the user's chosen live session. */
function ensureBookshelfSessions(db,log=()=>{}){
  const shelves=db.prepare('SELECT user,bookshelf_uid,session FROM bookshelves ORDER BY user,bookshelf_uid').all();
  const owner=db.prepare('SELECT canonical_session FROM bookshelf_session_owners WHERE user=? AND bookshelf_uid=?');
  const insertOwner=db.prepare(`INSERT INTO bookshelf_session_owners(user,bookshelf_uid,canonical_session,chosen_at)
    VALUES(?,?,?,datetime('now','localtime'))
    ON CONFLICT(user,bookshelf_uid) DO UPDATE SET canonical_session=excluded.canonical_session,chosen_at=excluded.chosen_at`);
  for(const shelf of shelves){
    let canonical=shelf.session;
    const recorded=owner.get(shelf.user,shelf.bookshelf_uid)?.canonical_session||'';
    // After the first convergence the live shelf field is authoritative; this
    // also repairs a restart whose acknowledgement was lost before recording.
    if(recorded&&canonical){
      // A fully converged shelf is stable; avoid reopening a transaction and
      // rescanning its messages on every bridge restart.
      if(canonical===shelf.session){
        const pending=db.prepare('SELECT 1 FROM notes WHERE user=? AND bookshelf_uid=? AND (session IS NULL OR session<>?) LIMIT 1').get(shelf.user,shelf.bookshelf_uid,canonical);
        if(!pending)continue;
      }
    }else if(!recorded){
      const candidates=new Set(db.prepare(`SELECT session FROM notes
        WHERE user=? AND bookshelf_uid=? AND session IS NOT NULL AND session<>''`)
        .all(shelf.user,shelf.bookshelf_uid).map(row=>row.session));
      if(hasTable(db,'context_scope_bindings'))for(const session of db.prepare(
        'SELECT session FROM context_scope_bindings WHERE user=? AND bookshelf_uid=?'
      ).all(shelf.user,shelf.bookshelf_uid).map(row=>row.session).filter(Boolean))candidates.add(session);
      if(hasTable(db,'context_bindings'))for(const session of db.prepare(`SELECT b.session
        FROM context_bindings b JOIN notes n ON n.user=b.user AND n.note_uid=b.note_uid
        WHERE b.user=? AND n.bookshelf_uid=?`).all(shelf.user,shelf.bookshelf_uid)
        .map(row=>row.session).filter(Boolean))candidates.add(session);
      if(candidates.size&&hasTable(db,'messages')){
        const sessions=[...candidates].filter(session=>typeof session==='string'&&session);
        const marks=sessions.map(()=>'?').join(',');
        const ranked=db.prepare(`SELECT session,count(*) n,max(id) last_id
          FROM messages WHERE user=? AND session IN (${marks})
          GROUP BY session ORDER BY n DESC,last_id DESC LIMIT 1`
        ).get(shelf.user,...sessions);
        if(ranked)canonical=ranked.session;
      }
      if(!canonical)canonical=db.prepare(`SELECT session FROM notes
        WHERE user=? AND bookshelf_uid=? AND session IS NOT NULL AND session<>''
        ORDER BY datetime(updated_at) DESC,id DESC LIMIT 1`
      ).get(shelf.user,shelf.bookshelf_uid)?.session||'';
      if(!canonical)canonical=recorded;
    }
    if(!canonical)continue;
    db.exec('BEGIN IMMEDIATE');
    try{
      if(hasTable(db,'context_scope_bindings'))db.prepare('INSERT OR IGNORE INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)').run(shelf.user,canonical,shelf.bookshelf_uid);
      if(shelf.session!==canonical)db.prepare('UPDATE bookshelves SET session=?,updated_at=updated_at WHERE user=? AND bookshelf_uid=?').run(canonical,shelf.user,shelf.bookshelf_uid);
      const changed=db.prepare("UPDATE notes SET session=?,version=version+1 WHERE user=? AND bookshelf_uid=? AND (session IS NULL OR session<>?)").run(canonical,shelf.user,shelf.bookshelf_uid,canonical);
      // Messages written while the bad convergence was live belong to the same
      // agent thread. Preserve ids/content while restoring their shelf session.
      if(!recorded&&hasTable(db,'messages')){
        /* Before the owner row existed, only sessions explicitly attached to
           this shelf's notes are eligible for migration; do not rewrite every
           message whose session merely happens to be present in the database. */
        const legacySessions=db.prepare(`SELECT DISTINCT session FROM notes
          WHERE user=? AND bookshelf_uid=? AND session IS NOT NULL AND session<>?`).all(shelf.user,shelf.bookshelf_uid,canonical);
        if(shelf.session&&shelf.session!==canonical)legacySessions.push({session:shelf.session});
        for(const row of legacySessions)db.prepare('UPDATE messages SET session=? WHERE user=? AND session=?').run(canonical,shelf.user,row.session);
      }
      if(recorded!==canonical)insertOwner.run(shelf.user,shelf.bookshelf_uid,canonical);
      db.exec('COMMIT');
      if(changed.changes)log(`书架会话已收敛：${shelf.bookshelf_uid} 使用 ${canonical}`);
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
}

/* A legacy migration initially named each shelf after its only note. Once a
   second topic joins that shelf, the visible shelf name must become the agent
   name rather than impersonating one topical note. */
function normalizeBookshelfTitles(db,log=()=>{}){
  const rows=db.prepare(`SELECT b.user,b.bookshelf_uid,p.name
    FROM bookshelves b
    JOIN bookshelf_profiles p ON p.user=b.user AND p.bookshelf_uid=b.bookshelf_uid
    WHERE trim(p.name)<>''
      AND b.title<>trim(p.name)
      AND (SELECT count(*) FROM notes n WHERE n.user=b.user AND n.bookshelf_uid=b.bookshelf_uid)>1
      AND EXISTS(SELECT 1 FROM notes n WHERE n.user=b.user AND n.bookshelf_uid=b.bookshelf_uid AND n.title=b.title)
      AND NOT EXISTS(SELECT 1 FROM bookshelf_title_markers m WHERE m.user=b.user AND m.bookshelf_uid=b.bookshelf_uid)
  `).all();
  if(!rows.length)return;
  db.exec('BEGIN IMMEDIATE');
  try{
    const update=db.prepare('UPDATE bookshelves SET title=?,version=version+1,updated_at=datetime(\'now\',\'localtime\') WHERE user=? AND bookshelf_uid=?');
    const mark=db.prepare('INSERT INTO bookshelf_title_markers(user,bookshelf_uid,marked_at) VALUES(?,?,datetime(\'now\',\'localtime\'))');
    for(const row of rows){
      update.run(row.name.trim(),row.user,row.bookshelf_uid);
      mark.run(row.user,row.bookshelf_uid);
      log(`书架标题已从迁移笔记名改为角色名：${row.bookshelf_uid}`);
    }
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
}

function shelfSession(db,user,bookshelfUid){
  const shelf=db.prepare('SELECT session FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(user,bookshelfUid);
  if(!shelf)return null;
  if(shelf.session)return shelf.session;
  const created=createSessionId();
  db.prepare('UPDATE bookshelves SET session=?,updated_at=datetime(\'now\',\'localtime\') WHERE user=? AND bookshelf_uid=?').run(created,user,bookshelfUid);
  recordShelfSession(db,user,bookshelfUid,created);
  return created;
}

function catalog(db,user){
  /* 列表不带 persona/profile_version（每架至多 6000 字，前端只用 agent_name；
     人格全文由身份/设置端点按需提供）；页数/字数一次聚合，免每篇两个关联子查询。 */
  const shelves=db.prepare(`
    SELECT b.*,p.name agent_name
    FROM bookshelves b LEFT JOIN bookshelf_profiles p ON p.user=b.user AND p.bookshelf_uid=b.bookshelf_uid
    WHERE b.user=? ORDER BY b.updated_at DESC,b.bookshelf_uid
  `).all(user);
  const notes=db.prepare(`
    SELECT n.note_uid,n.bookshelf_uid,n.title,n.icon,n.session,n.words,n.created_at,n.updated_at,
      n.words+coalesce(pg.words,0) total_words,
      1+coalesce(pg.pages,0) page_count
    FROM notes n LEFT JOIN (
      SELECT user,note_uid,sum(words) words,count(*) pages FROM note_pages WHERE user=? GROUP BY note_uid
    ) pg ON pg.user=n.user AND pg.note_uid=n.note_uid
    WHERE n.user=? ORDER BY n.updated_at DESC,n.id DESC
  `).all(user,user);
  // Preserve SQL order within each shelf without rescanning all notes per shelf.
  const byShelf=new Map();
  for(const note of notes){
    const uid=note.bookshelf_uid;
    let group=byShelf.get(uid);
    if(!group){ group=[]; byShelf.set(uid,group); }
    group.push(note);
  }
  return shelves.map(shelf=>({...shelf,notes:byShelf.get(shelf.bookshelf_uid)||[]}));
}

function listShelfSessions(db,user,bookshelfUid){
  const shelf=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(user,bookshelfUid);
  if(!shelf)return null;
  const candidates=new Map();
  const add=(session,source)=>{
    if(typeof session!=='string'||!session)return;
    const sources=candidates.get(session)||new Set();
    sources.add(source);
    candidates.set(session,sources);
  };
  add(shelf.session,'current');
  for(const row of db.prepare(`SELECT session FROM notes WHERE user=? AND bookshelf_uid=? AND session IS NOT NULL AND session<>''`).all(user,bookshelfUid))add(row.session,'note');
  if(hasTable(db,'context_scope_bindings'))for(const row of db.prepare('SELECT session FROM context_scope_bindings WHERE user=? AND bookshelf_uid=?').all(user,bookshelfUid))add(row.session,'scope');
  if(hasTable(db,'context_bindings'))for(const row of db.prepare(`SELECT b.session,n.note_uid
    FROM context_bindings b JOIN notes n ON n.user=b.user AND n.note_uid=b.note_uid
    WHERE b.user=? AND n.bookshelf_uid=?`).all(user,bookshelfUid))add(row.session,row.note_uid);
  const sessions=[...candidates].map(([session])=>{
    const stats=hasTable(db,'messages')?db.prepare(`SELECT count(*) message_count,max(id) last_message_id,
      (SELECT role FROM messages visible WHERE visible.user=messages.user AND visible.session=messages.session
        AND visible.role IN ('user','assistant') AND visible.text<>'' AND visible.tool_calls_json IS NULL
        ORDER BY visible.id DESC LIMIT 1) preview_role,
      (SELECT substr(visible.text,1,180) FROM messages visible WHERE visible.user=messages.user AND visible.session=messages.session
        AND visible.role IN ('user','assistant') AND visible.text<>'' AND visible.tool_calls_json IS NULL
        ORDER BY visible.id DESC LIMIT 1) preview,
      (SELECT visible.created_at FROM messages visible WHERE visible.user=messages.user AND visible.session=messages.session
        AND visible.role IN ('user','assistant') AND visible.text<>'' AND visible.tool_calls_json IS NULL
        ORDER BY visible.id DESC LIMIT 1) last_activity
      FROM messages WHERE user=? AND session=? AND role IN ('user','assistant') AND text<>'' AND tool_calls_json IS NULL`
    ).get(user,session):{message_count:0,last_message_id:null,preview_role:null,preview:null,last_activity:null};
    return {session,current:session===shelf.session,message_count:stats.message_count||0,
      preview_role:stats.preview_role||null,preview:stats.preview||null,last_activity:stats.last_activity||null};
  }).sort((a,b)=>(b.current-a.current)||((b.last_message_id||0)-(a.last_message_id||0))).slice(0,100);
  return {bookshelf:shelf,sessions};
}

function deleteShelfSession(db,user,bookshelfUid,session,expectedVersion){
  const candidates=listShelfSessions(db,user,bookshelfUid);
  const target=candidates?.sessions.find(row=>row.session===session);
  if(!target)throw Object.assign(new Error('会话不属于这个书架'),{status:409});
  db.exec('BEGIN IMMEDIATE');
  try{
    const shelf=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(user,bookshelfUid);
    if(!shelf)throw Object.assign(new Error('书架不存在'),{status:404});
    if(shelf.version!==expectedVersion)throw Object.assign(new Error('书架已在其他窗口更新，请重新读取'),{status:409,bookshelf:shelf});
    if(shelf.session===session)throw Object.assign(new Error('当前会话不能删除；先切换到另一个会话'),{status:409});
    if(db.prepare('SELECT 1 FROM notes WHERE user=? AND bookshelf_uid=? AND session=? LIMIT 1').get(user,bookshelfUid,session))
      throw Object.assign(new Error('这个会话仍被笔记使用，先切换会话后删除'),{status:409});
    if(hasTable(db,'planned_tasks')&&hasColumn(db,'planned_tasks','origin_session')
      &&db.prepare('SELECT 1 FROM planned_tasks WHERE user=? AND origin_session=? AND archived=0 LIMIT 1').get(user,session))
      throw Object.assign(new Error('这个会话还有未归档任务，请先处理任务'),{status:409});

    const scopedArchive=alias=>`${alias}.user=? AND ${alias}.scope=? AND (${alias}.note_uid=? OR EXISTS (
      SELECT 1 FROM notes owned WHERE owned.user=${alias}.user AND owned.bookshelf_uid=? AND owned.note_uid=${alias}.note_uid))`;
    if(hasTable(db,'context_archives')){
      db.prepare(`DELETE FROM context_revoked_archives WHERE id IN (
        SELECT id FROM context_archives ca WHERE ${scopedArchive('ca')})`).run(user,'chat:'+session,bookshelfUid,bookshelfUid);
      db.prepare(`DELETE FROM context_archives AS ca WHERE ${scopedArchive('ca')}`).run(user,'chat:'+session,bookshelfUid,bookshelfUid);
    }
    if(hasTable(db,'context_archive_epochs'))
      db.prepare(`DELETE FROM context_archive_epochs AS ea WHERE ${scopedArchive('ea')}`).run(user,'chat:'+session,bookshelfUid,bookshelfUid);
    for(const table of ['context_views','context_excluded_turns','context_turn_controls','context_bindings','context_scope_bindings']){
      if(hasTable(db,table))db.prepare(`DELETE FROM ${table} WHERE user=? AND session=?`).run(user,session);
    }
    if(hasTable(db,'task_notifications'))db.prepare('DELETE FROM task_notifications WHERE user=? AND session=?').run(user,session);
    if(hasTable(db,'note_ferment')&&hasColumn(db,'note_ferment','origin_session'))
      db.prepare("DELETE FROM note_ferment WHERE user=? AND origin_session=? AND status='queued'").run(user,session);
    const messages=db.prepare('DELETE FROM messages WHERE user=? AND session=?').run(user,session);
    db.exec('COMMIT');
    return {deleted:messages.changes,bookshelf:shelf,sessions:listShelfSessions(db,user,bookshelfUid).sessions};
  }catch(e){
    db.exec('ROLLBACK');
    throw e;
  }
}

function installBookshelves({db,route,readBody,json,root=null}){
  const {removeOriginal}=require('./alongside-reference-files.js');
  const bad=(res,status,error)=>json(res,status,{error});
  route('GET','/api/bookshelves',({res,USER})=>json(res,200,{bookshelves:catalog(db,USER)}));
  route('GET','/api/bookshelves/sessions',({res,USER,u})=>{
    res.setHeader('Cache-Control','no-store');
    const uid=u.searchParams.get('bookshelf_uid')||'';
    if(!BOOKSHELF_UID.test(uid))return bad(res,400,'有效书架必填');
    const result=listShelfSessions(db,USER,uid);
    if(!result)return bad(res,404,'书架不存在');
    return json(res,200,result);
  });

  route('POST','/api/bookshelves',async({req,res,USER})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    const title=String(b?.title||'').trim().slice(0,300);
    const icon=ICONS.includes(b?.icon)?b.icon:'books';
    if(!title)return bad(res,400,'书架标题不能为空');
    let uid=createBookshelfUid();
    while(db.prepare('SELECT 1 FROM bookshelves WHERE bookshelf_uid=?').get(uid))uid=createBookshelfUid();
    const session=createSessionId();
    db.prepare('INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session) VALUES (?,?,?,?,?)').run(USER,uid,title,icon,session);
    recordShelfSession(db,USER,uid,session);
    markBookshelfTitle(db,USER,uid);
    return json(res,200,{ok:true,bookshelf:{...db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,uid),notes:[]}});
  });

  route('POST','/api/bookshelves/update',async({req,res,USER})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    if(!BOOKSHELF_UID.test(String(b?.bookshelf_uid||''))||!Number.isSafeInteger(b?.expected_version)||b.expected_version<1)return bad(res,400,'有效书架与版本号必填');
    const row=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,b.bookshelf_uid);
    if(!row)return bad(res,404,'书架不存在');
    if(row.version!==b.expected_version)return bad(res,409,{error:'书架已在其他窗口更新，请重新读取',bookshelf:row});
    const next={title:b.title===undefined?row.title:String(b.title).trim().slice(0,300),icon:b.icon===undefined?row.icon:b.icon};
    if(!next.title)return bad(res,400,'书架标题不能为空');
    if(!ICONS.includes(next.icon))return bad(res,400,'无效的书架图标');
    if(next.title===row.title&&next.icon===row.icon)return json(res,200,{ok:true,bookshelf:row});
    const changed=db.prepare("UPDATE bookshelves SET title=?,icon=?,version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND bookshelf_uid=? AND version=?").run(next.title,next.icon,USER,b.bookshelf_uid,b.expected_version);
    if(!changed.changes)return bad(res,409,{error:'书架已在其他窗口更新，请重新读取',bookshelf:db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,b.bookshelf_uid)});
    if(next.title!==row.title)markBookshelfTitle(db,USER,b.bookshelf_uid);
    return json(res,200,{ok:true,bookshelf:db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,b.bookshelf_uid)});
  });

  route('POST','/api/bookshelves/note-icon',async({req,res,USER})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(String(b?.note_uid||''))||!ICONS.includes(b?.icon))return bad(res,400,'有效笔记与图标必填');
    const changed=db.prepare('UPDATE notes SET icon=?,updated_at=updated_at WHERE user=? AND note_uid=?').run(b.icon,USER,b.note_uid);
    if(!changed.changes)return bad(res,404,'笔记不存在');
    const note=db.prepare('SELECT note_uid,bookshelf_uid,title,icon,updated_at FROM notes WHERE user=? AND note_uid=?').get(USER,b.note_uid);
    return json(res,200,{ok:true,note});
  });

  route('POST','/api/bookshelves/session',async({req,res,USER})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    const uid=String(b?.bookshelf_uid||''),session=String(b?.session||'');
    if(!BOOKSHELF_UID.test(uid)||!Number.isSafeInteger(b?.expected_version)||b.expected_version<1)return bad(res,400,'有效书架、会话与版本号必填');
    const shelf=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,uid);
    if(!shelf)return bad(res,404,'书架不存在');
    if(shelf.version!==b.expected_version)return bad(res,409,{error:'书架已在其他窗口更新，请重新读取',bookshelf:shelf});
    const candidates=listShelfSessions(db,USER,uid);
    if(!candidates?.sessions.some(row=>row.session===session))return bad(res,409,'会话不属于这个书架');
    if(shelf.session===session)return json(res,200,{ok:true,unchanged:true,bookshelf:shelf,notes:db.prepare('SELECT note_uid,title,session,version FROM notes WHERE user=? AND bookshelf_uid=?').all(USER,uid)});
    db.exec('BEGIN IMMEDIATE');
    try{
      if(hasTable(db,'context_scope_bindings'))db.prepare('INSERT OR IGNORE INTO context_scope_bindings(user,session,bookshelf_uid) VALUES(?,?,?)').run(USER,session,uid);
      const changed=db.prepare("UPDATE bookshelves SET session=?,version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND bookshelf_uid=? AND version=?").run(session,USER,uid,b.expected_version);
      if(!changed.changes)throw Object.assign(new Error('书架已在其他窗口更新，请重新读取'),{status:409});
      db.prepare("UPDATE notes SET session=?,version=version+1,updated_at=updated_at WHERE user=? AND bookshelf_uid=?").run(session,USER,uid);
      recordShelfSession(db,USER,uid,session);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    return json(res,200,{ok:true,bookshelf:db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,uid),notes:db.prepare('SELECT note_uid,title,session,version FROM notes WHERE user=? AND bookshelf_uid=?').all(USER,uid)});
  });

  route('POST','/api/bookshelves/session/delete',async({req,res,USER})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    const uid=String(b?.bookshelf_uid||''),session=String(b?.session||'');
    if(!BOOKSHELF_UID.test(uid)||!session||!Number.isSafeInteger(b?.expected_version)||b.expected_version<1)
      return bad(res,400,'有效书架、会话与版本号必填');
    try{
      return json(res,200,{ok:true,...deleteShelfSession(db,USER,uid,session,b.expected_version)});
    }catch(e){
      return bad(res,e.status||500,e.status?e.message:'删除会话失败，请重试');
    }
  });

  route('POST','/api/bookshelves/move-note',async({req,res,USER})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    const uid=String(b?.note_uid||''),target=String(b?.target_bookshelf_uid||'');
    if(!/^n-\d{8}-\d{6}-[a-f0-9]{8}$/.test(uid)||!BOOKSHELF_UID.test(target))return bad(res,400,'有效笔记与目标书架必填');
    const note=db.prepare('SELECT note_uid,bookshelf_uid FROM notes WHERE user=? AND note_uid=?').get(USER,uid);
    if(!note)return bad(res,404,'笔记不存在');
    const shelf=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,target);
    if(!shelf)return bad(res,404,'目标书架不存在');
    if(note.bookshelf_uid===target)return json(res,200,{ok:true,unchanged:true,note});
    db.exec('BEGIN IMMEDIATE');
    try{
      const session=shelfSession(db,USER,target);
      if(!session)throw Object.assign(new Error('目标书架不存在'),{status:404});
      recordShelfSession(db,USER,target,session);
      db.prepare("UPDATE notes SET bookshelf_uid=?,session=?,version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND note_uid=?").run(target,session,USER,uid);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    return json(res,200,{ok:true,note:db.prepare('SELECT note_uid,bookshelf_uid,session,version,title,icon,updated_at FROM notes WHERE user=? AND note_uid=?').get(USER,uid)});
  });

  route('POST','/api/bookshelves/delete',async({req,res,USER})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    if(!BOOKSHELF_UID.test(String(b?.bookshelf_uid||''))||!Number.isSafeInteger(b?.expected_version)||b.expected_version<1)return bad(res,400,'有效书架与版本号必填');
    const row=db.prepare('SELECT * FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(USER,b.bookshelf_uid);
    if(!row)return bad(res,404,'书架不存在');
    if(db.prepare('SELECT 1 FROM notes WHERE user=? AND bookshelf_uid=? LIMIT 1').get(USER,b.bookshelf_uid))return bad(res,409,'书架下仍有笔记，先移动全部笔记');
    if(row.version!==b.expected_version)return bad(res,409,{error:'书架已在其他窗口更新，请重新读取',bookshelf:row});
    db.exec('BEGIN IMMEDIATE');
    try{
      const disposable=db.prepare(`SELECT n.reference_id FROM note_references n
        LEFT JOIN reference_assets a ON a.id=n.reference_id AND a.user=n.user
        WHERE n.user=? AND n.bookshelf_uid=? AND n.shared=0 AND coalesce(a.retained,0)=0 AND a.origin_task_run IS NULL`).all(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelf_profiles WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelf_memories WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelf_memory_revisions WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelf_cares WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelf_care_versions WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM note_references WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelf_session_owners WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelf_title_markers WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      const removed=db.prepare('DELETE FROM bookshelves WHERE user=? AND bookshelf_uid=? AND version=?').run(USER,b.bookshelf_uid,b.expected_version);
      if(!removed.changes)throw Object.assign(new Error('书架已在其他窗口更新，请重新读取'),{status:409});
      const removedRefs=[];
      for(const {reference_id} of disposable){const removedRef=db.prepare('DELETE FROM reference_assets WHERE id=? AND user=? AND NOT EXISTS (SELECT 1 FROM note_references WHERE reference_id=reference_assets.id AND user=?)').run(reference_id,USER,USER);if(removedRef.changes)removedRefs.push(reference_id);}
      db.exec('COMMIT');
      for(const id of removedRefs)removeOriginal(root,id);
      return json(res,200,{ok:true});
    }catch(e){db.exec('ROLLBACK');throw e;}
  });
}

module.exports={BOOKSHELF_UID,ICONS,createBookshelfUid,createSessionId,ensureBookshelves,ensureBookshelfSessions,normalizeBookshelfTitles,recordShelfSession,markBookshelfTitle,shelfSession,installBookshelves,catalog};
