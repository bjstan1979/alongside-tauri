#!/usr/bin/env node
'use strict';
/* 租户 SQL 审计：扫描 alongside-*.js 里的 db.prepare()，凡触及租户表却没有 user 条件的
   语句都记为债务。新代码不得增加债务（test/tenant-isolation.test.js），
   存量条目在 scripts/tenant-audit-baseline.json 中逐条清理。
   用法：node scripts/tenant-audit.cjs [--update] [--json] */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const BASELINE = path.join(__dirname, 'tenant-audit-baseline.json');
const TENANT_TABLES = new Set(`notes note_revisions messages note_pages note_proposals
bookshelves bookshelf_profiles bookshelf_memories bookshelf_memory_revisions bookshelf_cares
bookshelf_care_versions bookshelf_session_owners bookshelf_title_markers
context_archives context_views context_bindings context_excluded_turns context_turn_controls
context_archive_epochs context_revoked_archives context_paging_roots context_scope_bindings
note_embed_chunks note_embed_meta ref_embed_chunks ref_embed_meta embed_cache_revisions
message_semantic_preferences message_embed_chunks message_embed_meta
note_ferment_config note_ferment note_ferment_runs
reference_assets note_references planned_tasks task_runs task_preferences task_notifications
companion_profiles companion_memories companion_skill_config companion_command_config
note_agreements memories model_configs user_preferences note_inbox user_guides skill_runs`.split(/\s+/));

const normalize = sql => sql.replace(/\s+/g, ' ').trim();
const hash = (file, sql) => crypto.createHash('sha256').update(file + '\n' + normalize(sql)).digest('hex').slice(0, 20);

function statements(source) {
  const out = [];
  const re = /db\.prepare\(\s*(`[^`]*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
  let match;
  while ((match = re.exec(source))) {
    const raw = match[1].slice(1, -1);
    if (!/\b(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(raw)) continue;
    out.push({ sql: normalize(raw), line: source.slice(0, match.index).split('\n').length });
  }
  return out;
}

function tablesIn(sql) {
  const found = new Set();
  for (const match of sql.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+["`]?([a-z_][a-z0-9_]*)/gi))
    if (TENANT_TABLES.has(match[1].toLowerCase())) found.add(match[1].toLowerCase());
  return [...found];
}

function scan() {
  const violations = [];
  for (const file of fs.readdirSync(ROOT).filter(name => /^alongside-.*\.js$/.test(name)).sort()) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const item of statements(source)) {
      if (/\buser\b/i.test(item.sql)) continue;
      if (/\/\*\s*tenant:\s*system\s*\*\//i.test(item.sql)) continue;
      const tables = tablesIn(item.sql);
      if (!tables.length) continue;
      violations.push({ file, line: item.line, tables, sql: item.sql, hash: hash(file, item.sql) });
    }
  }
  return violations;
}

function loadBaseline() {
  try { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch { return { version: 1, entries: {} }; }
}

if (require.main === module) {
  const violations = scan();
  const args = new Set(process.argv.slice(2));
  if (args.has('--update')) {
    const entries = {};
    for (const item of violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) {
      entries[item.hash] = entries[item.hash] || { file: item.file, line: item.line, tables: item.tables, sql: item.sql, count: 0 };
      entries[item.hash].count++;
    }
    fs.writeFileSync(BASELINE, JSON.stringify({ version: 1, entries }, null, 2) + '\n');
    console.log(`已写入 ${Object.keys(entries).length} 条租户审计基线`);
  } else {
    const baseline = loadBaseline();
    const fresh = violations.filter(item => !baseline.entries[item.hash]);
    if (args.has('--json')) console.log(JSON.stringify({ fresh, total: violations.length }, null, 2));
    else {
      console.log(`租户 SQL 审计：当前 ${violations.length} 条，基线 ${Object.keys(baseline.entries).length} 条，新增 ${fresh.length} 条`);
      for (const item of fresh) console.log(`  ✗ ${item.file}:${item.line} [${item.tables.join(',')}] ${item.sql.slice(0, 160)}`);
    }
    if (fresh.length) process.exitCode = 1;
  }
}

module.exports = { scan, loadBaseline, TENANT_TABLES, hash };
