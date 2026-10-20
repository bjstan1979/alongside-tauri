'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { GROUPS, TABLES } = require('../../alongside-db-schema.js');

/* 建表/加列的唯一归属地：功能模块只保留数据迁移与查询。
   新增功能表时把 CREATE TABLE 加进 alongside-db-schema.js，并在这里登记表名。 */
const MODULES = [
  'alongside-bookshelves.js', 'alongside-bridge-routes-companion.js', 'alongside-bridge-schema.js',
  'alongside-context-store.js', 'alongside-debate.js', 'alongside-embed.js', 'alongside-ferment.js', 'alongside-index-queue.js', 'alongside-pages.js',
  'alongside-proposals.js', 'alongside-protection.js', 'alongside-references.js', 'alongside-skills.js',
  'alongside-task-session.js', 'alongside-tasks.js',
];
const EXPECTED_TABLES = [
  'messages', 'events', 'state', 'notes', 'note_revisions', 'memories', 'companion_profiles',
  'companion_memories', 'note_agreements', 'model_configs', 'users', 'image_owners', 'image_migrations',
  'bookshelves', 'bookshelf_profiles', 'bookshelf_memories', 'bookshelf_memory_revisions', 'bookshelf_cares',
  'bookshelf_care_versions', 'bookshelf_session_owners', 'bookshelf_title_markers',
  'note_inbox', 'user_preferences',
  'context_archives', 'context_views', 'context_bindings', 'context_excluded_turns', 'context_turn_controls',
  'context_archive_epochs', 'context_revoked_archives', 'context_paging_roots', 'context_scope_bindings',
  'note_embed_chunks', 'note_embed_meta', 'ref_embed_chunks', 'ref_embed_meta', 'embed_cache_revisions',
  'message_semantic_preferences', 'message_embed_chunks', 'message_embed_meta', 'index_jobs',
  'note_debates', 'note_debate_turns',
  'note_ferment_config', 'note_ferment', 'note_ferment_runs',
  'note_pages', 'note_proposals', 'user_guides', 'reference_assets', 'note_references',
  'companion_skill_config', 'skill_runs', 'companion_command_config',
  'task_preferences', 'task_notifications', 'planned_tasks', 'task_runs',
];

test('功能模块不再直接建表/加列，语句集中在 alongside-db-schema.js', () => {
  const root = path.join(HERE, '..');
  for (const file of MODULES) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, /\bCREATE\s+TABLE\b/i, `${file} 仍包含 CREATE TABLE`);
    assert.doesNotMatch(source, /\bALTER\s+TABLE\b/i, `${file} 仍包含 ALTER TABLE`);
  }
  const central = fs.readFileSync(path.join(root, 'alongside-db-schema.js'), 'utf8');
  assert.match(central, /\bCREATE TABLE\b/);
  assert.match(central, /\bALTER TABLE\b/);
});

test('schema 分组登记全部功能表，且每组都可独立安装', () => {
  const all = GROUPS.map(group => TABLES[group]).join('\n');
  for (const table of EXPECTED_TABLES) {
    assert.match(all, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`), `缺少建表语句：${table}`);
  }
  assert.ok(GROUPS.includes('core'));
  for (const group of GROUPS) assert.ok(TABLES[group].trim().length > 0, `空分组：${group}`);
});
