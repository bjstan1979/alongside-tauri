'use strict';
// Publish only PDF.js runtime assets, never its sandbox, examples or source maps.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),pkg=path.join(root,'node_modules/pdfjs-dist'),out=path.join(root,'vendor/pdfjs');
fs.mkdirSync(out,{recursive:true});
for(const file of ['pdf.min.mjs','pdf.worker.min.mjs'])fs.copyFileSync(path.join(pkg,'build',file),path.join(out,file));
fs.copyFileSync(path.join(pkg,'LICENSE'),path.join(out,'LICENSE'));
for(const dir of ['cmaps','standard_fonts','iccs'])fs.cpSync(path.join(pkg,dir),path.join(out,dir),{recursive:true});
fs.mkdirSync(path.join(out,'wasm'),{recursive:true});
for(const file of fs.readdirSync(path.join(pkg,'wasm'))){
  if(file.startsWith('quickjs'))continue; // no PDF JavaScript execution engine
  fs.copyFileSync(path.join(pkg,'wasm',file),path.join(out,'wasm',file));
}
