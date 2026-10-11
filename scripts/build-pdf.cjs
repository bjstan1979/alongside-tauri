'use strict';
// Publish an explicit PDF.js runtime asset set, never its JavaScript sandbox.
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const WASM = ['jbig2_nowasm_fallback.js', 'jbig2.wasm', 'LICENSE_JBIG2', 'LICENSE_OPENJPEG',
  'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG', 'LICENSE_PDFJS_QCMS', 'LICENSE_QCMS',
  'openjpeg_nowasm_fallback.js', 'openjpeg.wasm', 'qcms_bg.wasm'];
function build(base = root) {
  const pkg = path.join(base, 'node_modules/pdfjs-dist'), out = path.join(base, 'vendor/pdfjs');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(out), '.pdfjs-stage-'));
  const backup = staging + '-old';
  let moved = false, published = false;
  try {
    for(const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) fs.copyFileSync(path.join(pkg, 'build', file), path.join(staging, file));
    fs.copyFileSync(path.join(pkg, 'LICENSE'), path.join(staging, 'LICENSE'));
    for(const dir of ['cmaps', 'standard_fonts', 'iccs']) fs.cpSync(path.join(pkg, dir), path.join(staging, dir), { recursive: true });
    const known = new Set([...WASM, 'quickjs-eval.js', 'quickjs-eval.wasm']);
    for(const file of fs.readdirSync(path.join(pkg, 'wasm')))
      if(!known.has(file)) throw Error('Unknown PDF.js asset; review before publishing: ' + file);
    fs.mkdirSync(path.join(staging, 'wasm'));
    for(const file of WASM) fs.copyFileSync(path.join(pkg, 'wasm', file), path.join(staging, 'wasm', file));
    if(fs.existsSync(out)) { fs.renameSync(out, backup); moved = true; }
    try { fs.renameSync(staging, out); published = true; }
    catch(e) { if(moved) fs.renameSync(backup, out); throw e; }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    // If restoration itself failed, preserve the backup for recovery.
    if(published) fs.rmSync(backup, { recursive: true, force: true });
  }
}
module.exports = { build, WASM };
if(require.main === module) {
  try { build(); } catch(e) { console.error('PDF runtime build failed: ' + e.message); process.exitCode = 1; }
}
