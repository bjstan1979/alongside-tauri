'use strict';
/* 数据库结构的唯一物理归属地：所有 CREATE TABLE / ALTER TABLE 语句集中在本文件。
   功能模块只保留自己的数据迁移、回填与索引/触发器维护，启动时按组调用 ensureSchema()。
   设计约束：
   - 所有建表语句幂等（IF NOT EXISTS），列迁移用 schema probe 判重，兼容任意旧库。
   - 分组只为“测试/独立安装模块”保留最小副作用；生产由 openBridgeDatabase 一次装全。
   - 迁移顺序（回填、去重、重建）仍在原模块，语句顺序不是数据契约的一部分。 */
const { createSchemaProbe } = require('./alongside-schema-probe.js');

const TABLES = {
  core: `
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session TEXT NOT NULL,
      role TEXT NOT NULL,
      quote TEXT,
      text TEXT NOT NULL DEFAULT '',
      meta TEXT,
      turn_id TEXT,
      request_id TEXT,
      tool_call_id TEXT,
      tool_name TEXT,
      tool_calls_json TEXT,
      status TEXT,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user TEXT NOT NULL DEFAULT 'owner',
      level TEXT NOT NULL,
      tag TEXT NOT NULL,
      detail TEXT,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );
    CREATE TABLE IF NOT EXISTS state (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      note_uid TEXT,
      session TEXT NOT NULL,
      title TEXT NOT NULL,
      content_md TEXT NOT NULL,
      content_html TEXT,
      words INTEGER DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS note_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user TEXT NOT NULL,
      note_uid TEXT NOT NULL,
      seq INTEGER NOT NULL,
      origin TEXT NOT NULL,
      actor TEXT NOT NULL,
      turn_id TEXT,
      request_id TEXT,
      tool_name TEXT,
      summary TEXT,
      content_md TEXT NOT NULL,
      content_len INTEGER,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      UNIQUE(user, note_uid, seq)
    );
    CREATE TABLE IF NOT EXISTS memories (
      user TEXT PRIMARY KEY,
      content TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS companion_profiles (
      user TEXT NOT NULL,
      note_uid TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      persona TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(user, note_uid)
    );
    CREATE TABLE IF NOT EXISTS companion_memories (
      user TEXT NOT NULL,
      note_uid TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(user, note_uid)
    );
    CREATE TABLE IF NOT EXISTS note_agreements (
      user TEXT NOT NULL,
      note_uid TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT '',
      intent TEXT NOT NULL DEFAULT '',
      preserve TEXT NOT NULL DEFAULT '',
      next_step TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY(user, note_uid)
    );
    CREATE TABLE IF NOT EXISTS model_configs (
      user TEXT PRIMARY KEY, config TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS users (
      token TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS image_owners(name TEXT PRIMARY KEY,user TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS image_migrations(version INTEGER PRIMARY KEY);
  `,
  bookshelves: `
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
  `,
  companion: `
    CREATE TABLE IF NOT EXISTS note_inbox(
      id INTEGER PRIMARY KEY AUTOINCREMENT,user TEXT NOT NULL,text TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'web',status TEXT NOT NULL DEFAULT 'new',
      created_at INTEGER NOT NULL,archived_at INTEGER);
    CREATE TABLE IF NOT EXISTS user_preferences (
      user TEXT PRIMARY KEY, preferences TEXT NOT NULL
    );
  `,
  context: `
    CREATE TABLE IF NOT EXISTS context_archives(id TEXT PRIMARY KEY,user TEXT NOT NULL,note_uid TEXT NOT NULL,scope TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS context_views(user TEXT NOT NULL,note_uid TEXT NOT NULL,session TEXT NOT NULL,version INTEGER NOT NULL,last_id INTEGER NOT NULL,messages TEXT NOT NULL,PRIMARY KEY(user,note_uid,session));
    CREATE TABLE IF NOT EXISTS context_bindings(user TEXT NOT NULL,session TEXT NOT NULL,note_uid TEXT NOT NULL,PRIMARY KEY(user,session));
    CREATE TABLE IF NOT EXISTS context_excluded_turns(user TEXT NOT NULL,note_uid TEXT NOT NULL,session TEXT NOT NULL,turn_id TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(user,note_uid,session,turn_id));
    CREATE TABLE IF NOT EXISTS context_turn_controls(user TEXT NOT NULL,note_uid TEXT NOT NULL,session TEXT NOT NULL,turn_id TEXT NOT NULL,withdrawn INTEGER NOT NULL DEFAULT 0,blocked INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL,PRIMARY KEY(user,note_uid,session,turn_id));
    CREATE TABLE IF NOT EXISTS context_archive_epochs(user TEXT NOT NULL,note_uid TEXT NOT NULL,scope TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(user,note_uid,scope));
    CREATE TABLE IF NOT EXISTS context_revoked_archives(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS context_paging_roots(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS context_scope_bindings(user TEXT NOT NULL,session TEXT NOT NULL,bookshelf_uid TEXT NOT NULL,PRIMARY KEY(user,session));
  `,
  embed: `
    CREATE TABLE IF NOT EXISTS note_embed_chunks(
      user TEXT NOT NULL,note_uid TEXT NOT NULL,page_id TEXT NOT NULL,
      block_id TEXT NOT NULL,ord INTEGER NOT NULL,
      text TEXT NOT NULL,hash TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',vec BLOB,dim INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user,note_uid,page_id,block_id,ord));
    CREATE TABLE IF NOT EXISTS note_embed_meta(
      user TEXT NOT NULL,note_uid TEXT NOT NULL,indexed_at INTEGER NOT NULL,
      model TEXT NOT NULL DEFAULT '',chunks INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',last_seq INTEGER NOT NULL DEFAULT 0,
      updated_mark TEXT NOT NULL DEFAULT '',PRIMARY KEY(user,note_uid));
    CREATE TABLE IF NOT EXISTS ref_embed_chunks(
      user TEXT NOT NULL,reference_id TEXT NOT NULL,chapter INTEGER NOT NULL,
      block INTEGER NOT NULL,ord INTEGER NOT NULL,
      text TEXT NOT NULL,hash TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',vec BLOB,dim INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user,reference_id,chapter,block,ord));
    CREATE TABLE IF NOT EXISTS ref_embed_meta(
      user TEXT NOT NULL,reference_id TEXT NOT NULL,indexed_at INTEGER NOT NULL,
      model TEXT NOT NULL DEFAULT '',chunks INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',PRIMARY KEY(user,reference_id));
    CREATE TABLE IF NOT EXISTS embed_cache_revisions(
      kind TEXT NOT NULL,user TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(kind,user));
    CREATE TABLE IF NOT EXISTS message_semantic_preferences(
      user TEXT NOT NULL,bookshelf_uid TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user,bookshelf_uid));
    CREATE TABLE IF NOT EXISTS message_embed_chunks(
      user TEXT NOT NULL,bookshelf_uid TEXT NOT NULL,message_id INTEGER NOT NULL,
      session TEXT NOT NULL,turn_id TEXT,created_at TEXT,text TEXT NOT NULL,
      ord INTEGER NOT NULL,hash TEXT NOT NULL,model TEXT NOT NULL,vec BLOB,dim INTEGER NOT NULL,
      PRIMARY KEY(user,bookshelf_uid,message_id,ord));
    CREATE TABLE IF NOT EXISTS message_embed_meta(
      user TEXT NOT NULL,bookshelf_uid TEXT NOT NULL,message_id INTEGER NOT NULL,
      hash TEXT NOT NULL,model TEXT NOT NULL,indexed_at INTEGER NOT NULL,chunks INTEGER NOT NULL,
      PRIMARY KEY(user,bookshelf_uid,message_id));
    CREATE TABLE IF NOT EXISTS index_jobs(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,user TEXT NOT NULL,key TEXT NOT NULL,reason TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL DEFAULT 0,lease_owner TEXT,lease_until INTEGER,
      error TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
      UNIQUE(kind,user,key));
  `,
  debate: `
    CREATE TABLE IF NOT EXISTS note_debates(
      id TEXT PRIMARY KEY,user TEXT NOT NULL,note_uid TEXT NOT NULL,page_id TEXT NOT NULL,
      selection_text TEXT NOT NULL,selection_ids_json TEXT NOT NULL DEFAULT '[]',
      page_version INTEGER NOT NULL DEFAULT 0,page_hash TEXT NOT NULL DEFAULT '',
      crux TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'running',
      rounds INTEGER NOT NULL DEFAULT 1,model TEXT NOT NULL DEFAULT '',
      verdict_json TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS note_debate_turns(
      id INTEGER PRIMARY KEY AUTOINCREMENT,debate_id TEXT NOT NULL,user TEXT NOT NULL,
      seq INTEGER NOT NULL,round INTEGER NOT NULL DEFAULT 0,seat TEXT NOT NULL,
      phase TEXT NOT NULL DEFAULT '',content TEXT NOT NULL DEFAULT '',
      meta_json TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,
      UNIQUE(debate_id,seq));
    CREATE INDEX IF NOT EXISTS note_debates_page ON note_debates(user,note_uid,page_id,created_at);
    CREATE INDEX IF NOT EXISTS note_debate_turns_debate ON note_debate_turns(user,debate_id,seq);
  `,
  ferment: `
    CREATE TABLE IF NOT EXISTS note_ferment_config (
      user TEXT NOT NULL,note_uid TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,
      interval_hours INTEGER NOT NULL DEFAULT 6,web INTEGER NOT NULL DEFAULT 1,
      model TEXT NOT NULL DEFAULT '',effort TEXT NOT NULL DEFAULT '',
      trace TEXT NOT NULL DEFAULT '',last_cycle_at INTEGER,cycles_day TEXT NOT NULL DEFAULT '',
      cycles_count INTEGER NOT NULL DEFAULT 0,fail_count INTEGER NOT NULL DEFAULT 0,
      last_publish_at INTEGER,slice_cursor INTEGER NOT NULL DEFAULT 0,evidence_cursor TEXT NOT NULL DEFAULT '',evidence_windows INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid));
    CREATE TABLE IF NOT EXISTS note_ferment (
      id TEXT PRIMARY KEY,user TEXT NOT NULL,note_uid TEXT NOT NULL,created_at INTEGER NOT NULL,
      title TEXT NOT NULL,body TEXT NOT NULL,old_quote TEXT NOT NULL DEFAULT '',
      new_title TEXT NOT NULL DEFAULT '',new_url TEXT NOT NULL DEFAULT '',
      trace TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'queued',delivered_at INTEGER,fingerprint TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'association',tracked_task_id TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS note_ferment_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,user TEXT NOT NULL,note_uid TEXT NOT NULL,
      started_at INTEGER NOT NULL,finished_at INTEGER NOT NULL,outcome TEXT NOT NULL);
  `,
  pages: `
    CREATE TABLE IF NOT EXISTS note_pages(user TEXT NOT NULL,note_uid TEXT NOT NULL,page_id TEXT NOT NULL,position INTEGER NOT NULL,title TEXT NOT NULL,content_md TEXT NOT NULL,content_html TEXT,content_json TEXT,words INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid,page_id),UNIQUE(user,note_uid,position));
  `,
  proposals: `
    CREATE TABLE IF NOT EXISTS note_proposals(
      user TEXT NOT NULL,note_uid TEXT NOT NULL,page_id TEXT NOT NULL,
      proposal_id TEXT NOT NULL,proposal_version INTEGER NOT NULL,
      base_json TEXT NOT NULL,draft_json TEXT NOT NULL,metadata_json TEXT NOT NULL,
      PRIMARY KEY(user,note_uid,page_id),UNIQUE(proposal_id));
    CREATE TRIGGER IF NOT EXISTS note_proposals_delete_note AFTER DELETE ON notes BEGIN
      DELETE FROM note_proposals WHERE user=OLD.user AND note_uid=OLD.note_uid;
    END;
    CREATE TRIGGER IF NOT EXISTS note_proposals_delete_page AFTER DELETE ON note_pages BEGIN
      DELETE FROM note_proposals WHERE user=OLD.user AND note_uid=OLD.note_uid AND page_id=OLD.page_id;
    END;
  `,
  protection: `
    CREATE TABLE IF NOT EXISTS user_guides (user TEXT PRIMARY KEY, welcomed INTEGER NOT NULL DEFAULT 0, practice_uid TEXT, step INTEGER NOT NULL DEFAULT 0);
  `,
  references: `
    CREATE TABLE IF NOT EXISTS reference_assets (
      id TEXT PRIMARY KEY,user TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,mime TEXT NOT NULL,
      size INTEGER NOT NULL,original BLOB NOT NULL,document TEXT,created_at TEXT DEFAULT (datetime('now','localtime')));
    CREATE TABLE IF NOT EXISTS note_references (
      user TEXT NOT NULL,note_uid TEXT NOT NULL,bookshelf_uid TEXT,reference_id TEXT NOT NULL,shared INTEGER NOT NULL DEFAULT 0,
      chapter INTEGER NOT NULL DEFAULT 0,block INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user,note_uid,reference_id));
  `,
  skills: `
    CREATE TABLE IF NOT EXISTS companion_skill_config(user TEXT NOT NULL,note_uid TEXT NOT NULL,enabled TEXT NOT NULL DEFAULT '[]',runtime TEXT NOT NULL DEFAULT 'native',policy TEXT NOT NULL DEFAULT 'ask',version INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid));
    CREATE TABLE IF NOT EXISTS skill_runs(id TEXT PRIMARY KEY,user TEXT NOT NULL,note_uid TEXT NOT NULL,skill_id TEXT NOT NULL,runtime TEXT NOT NULL,command TEXT NOT NULL,status TEXT NOT NULL,stdout TEXT NOT NULL DEFAULT '',stderr TEXT NOT NULL DEFAULT '',exit_code INTEGER,truncated INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,finished_at INTEGER,config_version INTEGER NOT NULL,skill_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS companion_command_config(user TEXT NOT NULL,note_uid TEXT NOT NULL,tools TEXT NOT NULL DEFAULT '[]',version INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid));
  `,
  taskSession: `
    CREATE TABLE IF NOT EXISTS task_preferences(user TEXT NOT NULL,note_uid TEXT NOT NULL,allow_ai_wake INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user,note_uid));
    CREATE TABLE IF NOT EXISTS task_notifications(run_id TEXT PRIMARY KEY,user TEXT NOT NULL,note_uid TEXT NOT NULL,session TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL,delivered INTEGER NOT NULL DEFAULT 0,wake_run_id TEXT);
  `,
  tasks: `
    CREATE TABLE IF NOT EXISTS planned_tasks (
      id TEXT PRIMARY KEY,user TEXT NOT NULL,note_uid TEXT NOT NULL,title TEXT NOT NULL,instruction TEXT NOT NULL,
      reference_ids TEXT NOT NULL,model TEXT NOT NULL,effort TEXT NOT NULL,web INTEGER NOT NULL,created_at INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS task_runs (
      id TEXT PRIMARY KEY,task_id TEXT NOT NULL,user TEXT NOT NULL,note_uid TEXT NOT NULL,status TEXT NOT NULL,due_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,started_at INTEGER,finished_at INTEGER,snapshot TEXT,snapshot_meta TEXT,report TEXT NOT NULL DEFAULT '',events TEXT NOT NULL DEFAULT '[]',error TEXT NOT NULL DEFAULT '',reference_id TEXT,seen INTEGER NOT NULL DEFAULT 0);
  `,
};

const COLUMNS = {
  core: {
    note_agreements: [
      ['writing_now', "TEXT NOT NULL DEFAULT ''"],
      ['writing_intent', "TEXT NOT NULL DEFAULT ''"],
      ['companion_role', "TEXT NOT NULL DEFAULT ''"],
    ],
    messages: [
      ['turn_id', 'TEXT'], ['request_id', 'TEXT'], ['tool_call_id', 'TEXT'],
      ['tool_name', 'TEXT'], ['tool_calls_json', 'TEXT'], ['status', 'TEXT'],
      ['client_id', 'TEXT'], ['user', 'TEXT'],
    ],
    notes: [
      ['version', 'INTEGER NOT NULL DEFAULT 1'], ['updated_at', 'TEXT'],
      ['content_json', 'TEXT'], ['note_uid', 'TEXT'], ['user', 'TEXT'],
    ],
    note_revisions: [
      ['content_json', 'TEXT'], ['blocks_json', 'TEXT'], ['session', 'TEXT'],
      ['source_message_id', 'INTEGER'], ['restored_from', 'INTEGER'], ['turn_id', 'TEXT'],
    ],
    users: [
      ['member_id', 'TEXT'], ['disabled', 'INTEGER NOT NULL DEFAULT 0'],
      ['version', 'INTEGER NOT NULL DEFAULT 1'], ['token_sealed', 'TEXT'],
      ['token_algo', "TEXT NOT NULL DEFAULT 'plain'"],
    ],
    events: [['user', 'TEXT']],
  },
  bookshelves: {
    notes: [['bookshelf_uid', 'TEXT'], ['icon', "TEXT NOT NULL DEFAULT 'notebook'"]],
    bookshelves: [['session', 'TEXT']],
  },
  debate: {
    note_debates: [
      ['applied_kind', "TEXT NOT NULL DEFAULT ''"],
      ['proposal_id', "TEXT NOT NULL DEFAULT ''"],
      ['applied_at', 'INTEGER'],
      ['evidence_json', "TEXT NOT NULL DEFAULT '[]'"],
    ],
  },
  embed: {
    note_embed_meta: [['last_seq', 'INTEGER NOT NULL DEFAULT 0'], ['updated_mark', "TEXT NOT NULL DEFAULT ''"]],
    note_embed_chunks: [['model', "TEXT NOT NULL DEFAULT ''"]],
    ref_embed_chunks: [['model', "TEXT NOT NULL DEFAULT ''"]],
  },
  ferment: {
    note_ferment_config: [
      ['slice_cursor', 'INTEGER NOT NULL DEFAULT 0'],
      ['evidence_cursor', "TEXT NOT NULL DEFAULT ''"],
      ['evidence_windows', 'INTEGER NOT NULL DEFAULT 0'],
    ],
    note_ferment: [
      ['source_role', "TEXT NOT NULL DEFAULT ''"], ['source_ref', "TEXT NOT NULL DEFAULT ''"],
      ['origin_session', "TEXT NOT NULL DEFAULT ''"], ['fingerprint', "TEXT NOT NULL DEFAULT ''"],
      ['kind', "TEXT NOT NULL DEFAULT 'association'"], ['tracked_task_id', "TEXT NOT NULL DEFAULT ''"],
    ],
  },
  pages: {
    notes: [
      ['current_page_id', "TEXT NOT NULL DEFAULT 'page-1'"], ['wake_page_id', 'TEXT'],
      ['wake_base_version', 'INTEGER NOT NULL DEFAULT 0'], ['wake_version', 'INTEGER NOT NULL DEFAULT 0'],
    ],
    note_revisions: [['page_id', "TEXT NOT NULL DEFAULT 'page-1'"]],
  },
  references: {
    reference_assets: [
      ['origin_task_run', 'TEXT'], ['retained', 'INTEGER NOT NULL DEFAULT 0'],
      ['source_url', 'TEXT'], ['original_path', 'TEXT'],
    ],
    note_references: [['bookshelf_uid', 'TEXT']],
  },
  skills: {
    companion_skill_config: [['shell_env', 'INTEGER NOT NULL DEFAULT 0']],
    skill_runs: [['source_kind', "TEXT NOT NULL DEFAULT 'skill'"], ['audio', "TEXT NOT NULL DEFAULT ''"]],
  },
  tasks: {
    planned_tasks: [
      ['version', 'INTEGER NOT NULL DEFAULT 1'],
      ['schedule', `TEXT NOT NULL DEFAULT '{"kind":"once","missed":"skip"}'`],
      ['paused', 'INTEGER NOT NULL DEFAULT 0'], ['pause_reason', "TEXT NOT NULL DEFAULT ''"],
      ['next_due', 'INTEGER'], ['parent_run_id', 'TEXT'],
      ['budget_ms', 'INTEGER NOT NULL DEFAULT 600000'], ['max_rounds', 'INTEGER NOT NULL DEFAULT 9'],
      ['max_tools', 'INTEGER NOT NULL DEFAULT 16'], ['max_output_tokens', 'INTEGER NOT NULL DEFAULT 16384'],
      ['execution_mode', "TEXT NOT NULL DEFAULT 'background'"], ['notify', 'INTEGER NOT NULL DEFAULT 0'],
      ['origin_session', "TEXT NOT NULL DEFAULT ''"], ['created_by', "TEXT NOT NULL DEFAULT 'user'"],
      ['wake_by', "TEXT NOT NULL DEFAULT 'user'"],
    ],
    task_runs: [
      ['task_config', 'TEXT'], ['checkpoint', 'TEXT'], ['checkpoint_at', 'INTEGER'],
      ['phase', "TEXT NOT NULL DEFAULT ''"], ['round_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['tool_count', 'INTEGER NOT NULL DEFAULT 0'], ['retry_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['elapsed_ms', 'INTEGER NOT NULL DEFAULT 0'], ['previous_run_id', 'TEXT'],
      ['schedule_due', 'INTEGER'], ['dispatch_actor', "TEXT NOT NULL DEFAULT 'user'"],
      ['lease_owner', 'TEXT'], ['lease_until', 'INTEGER'], ['heartbeat_at', 'INTEGER'],
    ],
  },
};

/* 索引统一在列迁移之后建立；需要可选表/列的索引单独守卫。 */
const INDEXES = {
  core: `
    CREATE INDEX IF NOT EXISTS idx_rev_note ON note_revisions(user, note_uid, seq);
    CREATE INDEX IF NOT EXISTS idx_rev_turn ON note_revisions(user, turn_id);
    CREATE INDEX IF NOT EXISTS idx_notes_user_title ON notes(user, title, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_user_session ON notes(user, session, id);
    CREATE INDEX IF NOT EXISTS idx_messages_user_session ON messages(user, session, id);
    CREATE INDEX IF NOT EXISTS idx_events_user_id ON events(user, id DESC);
    CREATE INDEX IF NOT EXISTS idx_users_name_nocase ON users(name COLLATE NOCASE);
  `,
  bookshelves: `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bookshelves_uid ON bookshelves(bookshelf_uid);
    CREATE INDEX IF NOT EXISTS idx_bookshelves_user ON bookshelves(user,updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_bookshelf ON notes(user,bookshelf_uid,updated_at DESC);
    DROP TRIGGER IF EXISTS notes_bookshelf_uid_immutable;
  `,
  context: `CREATE INDEX IF NOT EXISTS context_archive_owner ON context_archives(user,note_uid,scope);`,
  ferment: `
    CREATE INDEX IF NOT EXISTS note_ferment_runs_owner ON note_ferment_runs(user,note_uid,id);
    CREATE INDEX IF NOT EXISTS note_ferment_fingerprint_owner ON note_ferment(user,note_uid,fingerprint);
  `,
  references: `CREATE INDEX IF NOT EXISTS reference_owner ON reference_assets(user,id);`,
  skills: `CREATE INDEX IF NOT EXISTS skill_runs_owner ON skill_runs(user,note_uid,created_at);`,
  tasks: `
    CREATE INDEX IF NOT EXISTS task_run_due ON task_runs(status,due_at);
    CREATE INDEX IF NOT EXISTS task_run_owner ON task_runs(user,note_uid,created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS task_schedule_slot ON task_runs(task_id,schedule_due) WHERE schedule_due IS NOT NULL;
  `,
};

const CONDITIONAL_INDEXES = [
  ['messages', ['session', 'turn_id'], 'CREATE INDEX IF NOT EXISTS idx_messages_turn ON messages(session, turn_id, id)'],
  ['messages', ['user'], 'CREATE INDEX IF NOT EXISTS note_ferment_messages_window ON messages(user,session,id)'],
];

const GROUPS = Object.keys(TABLES);

function ensureSchema(db, groups = GROUPS) {
  const probe = createSchemaProbe(db);
  const list = groups || GROUPS;
  for (const group of list) {
    if (!TABLES[group]) throw new Error('未知的 schema 分组：' + group);
    db.exec(TABLES[group]);
    for (const [table, columns] of Object.entries(COLUMNS[group] || {})) {
      if (!probe.hasTable(table)) continue;
      for (const [name, definition] of columns) {
        if (!probe.hasColumn(table, name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
      }
    }
    if (INDEXES[group]) db.exec(INDEXES[group]);
  }
  for (const [table, columns, sql] of CONDITIONAL_INDEXES) {
    if (!probe.hasTable(table) || !columns.every(c => probe.hasColumn(table, c))) continue;
    db.exec(sql);
  }
}

/* 旧库的 companion_profiles 曾是用户级 (user PRIMARY KEY)，启动时无损展开为
   笔记级副本。重建语句同样归属本文件；调用方只负责决定何时迁移。 */
function migrateLegacyCompanionProfiles(db, log = () => {}) {
  const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='companion_profiles'").get();
  if (!ddl || !/user\s+TEXT\s+PRIMARY\s+KEY/i.test(ddl.sql)) return false;
  db.exec('BEGIN');
  try {
    db.exec('DROP TABLE IF EXISTS companion_profiles_note');
    db.exec(`CREATE TABLE companion_profiles_note(user TEXT NOT NULL, note_uid TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '', persona TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(user, note_uid))`);
    db.exec(`INSERT INTO companion_profiles_note SELECT n.user,n.note_uid,p.name,p.persona,1
      FROM companion_profiles p JOIN notes n ON n.user=p.user AND n.note_uid IS NOT NULL`);
    db.exec('DROP TABLE companion_profiles');
    db.exec('ALTER TABLE companion_profiles_note RENAME TO companion_profiles');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  log('陪伴人格已按笔记迁移：每篇笔记获得独立的名字与语气副本');
  return true;
}

module.exports = { ensureSchema, migrateLegacyCompanionProfiles, GROUPS, TABLES, COLUMNS };
