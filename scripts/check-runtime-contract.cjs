#!/usr/bin/env node
'use strict';
/* Static guard for the browser cross-runtime seam. */
const fs=require('node:fs'), path=require('node:path');
const root=path.resolve(__dirname,'..');
const contract=fs.readFileSync(path.join(root,'src/runtime-contract.js'),'utf8');
const island=fs.readFileSync(path.join(root,'src/bn/island.jsx'),'utf8');
const adapter=fs.readFileSync(path.join(root,'src/host/editor-adapter.js'),'utf8');
const docs=fs.readFileSync(path.join(root,'docs/upgrade-policy.md'),'utf8');
const version=Number(contract.match(/EDITOR_CONTRACT_VERSION\s*=\s*(\d+)/)?.[1]);
const islandVersion=Number(island.match(/api\.contractVersion\s*=\s*(\d+)/)?.[1]);
const docsVersion=Number(docs.match(/兼容契约（contractVersion\s*=\s*(\d+)）/)?.[1]);
if(!Number.isInteger(version)||version!==islandVersion||version!==docsVersion) throw new Error(`contract version mismatch: source=${version}, island=${islandVersion}, docs=${docsVersion}`);
for(const method of ['createPMEditor','setEditorHTML','settle','getTitleText','setTitleText','docToMarkdown','docToHTML','supports']){
  if(!contract.includes(`'${method}'`) || !island.includes(`${method}`)) throw new Error(`editor contract method missing: ${method}`);
}
if(!adapter.includes('validateContract') || !adapter.includes('EDITOR_CONTRACT_VERSION')) throw new Error('editor-adapter is not wired to the centralized contract');
console.log(`runtime contract v${version}: source, island, adapter and docs agree`);
