const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const root = path.resolve(__dirname, '..');

test('host HTML contains markup and external entrypoints, not application code or styles', () => {
  const html = fs.readFileSync(path.join(root, 'alongside-notes.html'), 'utf8');
  assert.doesNotMatch(html, /<style[\s>]|<script\s*>/i);
  assert.match(html, /<script src="\.\/alongside-host\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/alongside-host\.css">/);
  assert.ok(html.split('\n').length < 400);
});

test('tracked host artifacts reproduce from module sources, with no external module requests', () => {
  const build = buildSync({ absWorkingDir: root, entryPoints: ['src/entry-host.js'], bundle: true,
    format: 'iife', outfile: 'alongside-host.js', write: false, metafile: true });
  assert.deepEqual(build.warnings, []);
  for (const output of build.outputFiles) {
    assert.equal(output.text, fs.readFileSync(output.path, 'utf8'), path.basename(output.path));
  }
  for (const output of Object.values(build.metafile.outputs)) assert.deepEqual(output.imports, []);
  assert.ok(Object.keys(build.metafile.inputs).filter(f => f.startsWith('src/host/')).length > 20);
});
