'use strict';
/* Static guard: editor globals belong only to the adapter (and the PM publishing contract). */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const host = path.join(root, 'src', 'host');
const migrated = ['workspace','workspace-editor','workspace-draft','workspace-persistence','workspace-controller','notes','note-pages','selection','word','export','formatting','proposals','appearance','insights','tools','generation','prompts','guide','revisions','backlinks','boot','messages'];
const globalAccess = /window\.(?:__alongsidePM|__alongsideBN|pmView)\b/;
for (const name of migrated) {
  const file = path.join(host, name + '.js');
  assert.equal(fs.existsSync(file), true, `${name} module must exist`);
  const source = fs.readFileSync(file, 'utf8');
  assert.match(source, /editor-adapter\.js/, `${name} must use editor-adapter`);
  assert.equal(globalAccess.test(source), false, `${name} directly accesses an editor global`);
}
const adapter = fs.readFileSync(path.join(host, 'editor-adapter.js'), 'utf8');
for (const method of ['ready','getView','getBN','getPM','getDocument','getTitle','docToHTML','docToMarkdown','replaceDocument','setEditorHTML','settle','focus','undo','resetHistory','captureSelection']) {
  assert.match(adapter, new RegExp(`export function ${method}\\b`), `adapter missing ${method}`);
}
const island = fs.readFileSync(path.join(root, 'src', 'bn', 'island.jsx'), 'utf8');
assert.match(island, /window\.__alongsidePM/);
assert.match(island, /window\.__alongsideBN/);
console.log('PASS: editor globals are confined to the adapter and island publishing contract');
