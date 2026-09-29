'use strict';

const ICONS = Object.freeze(['notebook','book','book-bookmark','book-open','book-open-text','lightbulb','compass','chart-bar','code','flask','heart','star','globe','brain','map-trifold','images']);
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

function hasColumn(db,table,column){
  return db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all().some(c=>c.name===column);
}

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
      insert.run(note.user,uid,note.title.slice(0,300),'books');
      const profile=db.prepare('SELECT name,persona,version FROM companion_profiles WHERE user=? AND note_uid=?').get(note.user,note.note_uid);
      if(profile)insertProfile.run(note.user,uid,profile.name,profile.persona,profile.version||1);
      const memory=db.prepare('SELECT content,version,updated_at FROM companion_memories WHERE user=? AND note_uid=?').get(note.user,note.note_uid);
      if(memory)insertMemory.run(note.user,uid,memory.content,memory.version||1);
      bind.run(uid,note.user,note.note_uid);
    }
    db.exec('COMMIT');
    log(`书架迁移完成：${rows.length} 篇旧笔记各自保留独立角色`);
  }catch(e){
    db.exec('ROLLBACK');throw e;
  }
}

/* The companion's live conversation belongs to the shelf. Legacy message rows
   keep their original sessions, while every note pointer converges on one
   canonical shelf session so opening another topic does not split the agent. */
function ensureBookshelfSessions(db,log=()=>{}){
  const shelves=db.prepare('SELECT user,bookshelf_uid,session FROM bookshelves ORDER BY user,bookshelf_uid').all();
  const changedNotes=db.prepare('UPDATE notes SET session=?,version=version+1 WHERE user=? AND bookshelf_uid=? AND (session IS NULL OR session<>?)');
  const changedNotesCount=db.prepare('SELECT count(*) n FROM notes WHERE user=? AND bookshelf_uid=? AND (session IS NULL OR session<>?)');
  for(const shelf of shelves){
    const latest=db.prepare(`
      SELECT session FROM notes
      WHERE user=? AND bookshelf_uid=? AND session IS NOT NULL AND session<>''
      ORDER BY datetime(updated_at) DESC,id DESC LIMIT 1
    `).get(shelf.user,shelf.bookshelf_uid)?.session||'';
    const canonical=shelf.session||latest;
    if(!canonical)continue;
    if(shelf.session!==canonical)db.prepare('UPDATE bookshelves SET session=?,updated_at=updated_at WHERE user=? AND bookshelf_uid=?').run(canonical,shelf.user,shelf.bookshelf_uid);
    if(changedNotesCount.get(shelf.user,shelf.bookshelf_uid,canonical).n){
      db.exec('BEGIN IMMEDIATE');
      try{
        changedNotes.run(canonical,shelf.user,shelf.bookshelf_uid,canonical);
        db.exec('COMMIT');
        log(`书架会话已收敛：${shelf.bookshelf_uid} 使用 ${canonical}`);
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
  }
}

function shelfSession(db,user,bookshelfUid){
  const shelf=db.prepare('SELECT session FROM bookshelves WHERE user=? AND bookshelf_uid=?').get(user,bookshelfUid);
  if(!shelf)return null;
  if(shelf.session)return shelf.session;
  const created=createSessionId();
  db.prepare('UPDATE bookshelves SET session=?,updated_at=datetime(\'now\',\'localtime\') WHERE user=? AND bookshelf_uid=?').run(created,user,bookshelfUid);
  return created;
}

function catalog(db,user){
  const shelves=db.prepare(`
    SELECT b.*,p.name agent_name,p.persona,p.version profile_version
    FROM bookshelves b LEFT JOIN bookshelf_profiles p ON p.user=b.user AND p.bookshelf_uid=b.bookshelf_uid
    WHERE b.user=? ORDER BY b.updated_at DESC,b.bookshelf_uid
  `).all(user);
  const notes=db.prepare(`
    SELECT n.note_uid,n.bookshelf_uid,n.title,n.icon,n.session,n.words,n.created_at,n.updated_at,
      n.words+coalesce((SELECT sum(p.words) FROM note_pages p WHERE p.user=n.user AND p.note_uid=n.note_uid),0) total_words,
      1+coalesce((SELECT count(*) FROM note_pages p WHERE p.user=n.user AND p.note_uid=n.note_uid),0) page_count
    FROM notes n WHERE n.user=? ORDER BY n.updated_at DESC,n.id DESC
  `).all(user);
  return shelves.map(shelf=>({...shelf,notes:notes.filter(n=>n.bookshelf_uid===shelf.bookshelf_uid)}));
}

function installBookshelves({db,route,readBody,json}){
  const bad=(res,status,error)=>json(res,status,{error});
  route('GET','/api/bookshelves',({res,USER})=>json(res,200,{bookshelves:catalog(db,USER)}));

  route('POST','/api/bookshelves',async({req,res,USER})=>{
    const b=JSON.parse(await readBody(req,16384)||'{}');
    const title=String(b?.title||'').trim().slice(0,300);
    const icon=ICONS.includes(b?.icon)?b.icon:'books';
    if(!title)return bad(res,400,'书架标题不能为空');
    let uid=createBookshelfUid();
    while(db.prepare('SELECT 1 FROM bookshelves WHERE bookshelf_uid=?').get(uid))uid=createBookshelfUid();
    const session=createSessionId();
    db.prepare('INSERT INTO bookshelves(user,bookshelf_uid,title,icon,session) VALUES (?,?,?,?,?)').run(USER,uid,title,icon,session);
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
    db.prepare("UPDATE bookshelves SET title=?,icon=?,version=version+1,updated_at=datetime('now','localtime') WHERE user=? AND bookshelf_uid=? AND version=?").run(next.title,next.icon,USER,b.bookshelf_uid,b.expected_version);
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
      db.prepare('DELETE FROM bookshelf_profiles WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelf_memories WHERE user=? AND bookshelf_uid=?').run(USER,b.bookshelf_uid);
      db.prepare('DELETE FROM bookshelves WHERE user=? AND bookshelf_uid=? AND version=?').run(USER,b.bookshelf_uid,b.expected_version);
      db.exec('COMMIT');
      return json(res,200,{ok:true});
    }catch(e){db.exec('ROLLBACK');throw e;}
  });
}

module.exports={BOOKSHELF_UID,ICONS,createBookshelfUid,createSessionId,ensureBookshelves,ensureBookshelfSessions,shelfSession,installBookshelves,catalog};
