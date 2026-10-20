'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const root = path.resolve(HERE, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('AI projection preserves nested ids and rejects registered unmapped types', async () => {
  const { bnBlockToProto, protoBlockToBN, registerBlock } = await import('../../src/bn/ai-protocol.js');
  const b = { id:'root', type:'bulletListItem', content:[{text:'parent'}], children:[{id:'child', type:'heading', props:{level:2}, content:[{text:'child'}], children:[{id:'leaf',type:'paragraph',content:[{text:'leaf'}]}]}] };
  const out = protoBlockToBN(bnBlockToProto(b), b.id);
  assert.equal(out.children[0].id, 'child');
  assert.equal(out.children[0].children[0].id, 'leaf');
  assert.equal(out.children[0].children[0].content, 'leaf');
  for(const type of ['chart', 'callout']) assert.throws(() => protoBlockToBN({type,data:{text:'x'}}), /未实现反投影/);
  registerBlock({type:'ocrCustom',editable:true});
  assert.throws(() => protoBlockToBN({type:'ocrCustom'}), /未实现反投影/);
});

test('archive image module imports through an encoded filesystem URL', async () => {
  const { pathToFileURL, fileURLToPath } = require('node:url');
  const dir = fs.mkdtempSync(path.join(root, '.ocr path #'));
  try{
    fs.cpSync(path.join(root,'src','host'), path.join(dir,'src','host'), {recursive:true});
    const source = read('alongside-references.js');
    assert.ok(source.includes("import(pathToFileURL(path.join(__dirname,'src','host','reference-zip.js')).href)"));
    const url = pathToFileURL(path.join(dir,'src','host','reference-zip.js')).href;
    assert.match(url, /%20/); assert.match(url, /%23/);
    assert.equal(fileURLToPath(url),path.join(dir,'src','host','reference-zip.js'));
    assert.equal(typeof (await import(url)).zipImageDataUrl,'function');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('pinned BlockNote provides the slash-menu API (#79)', async () => {
  const core = await import('@blocknote/core');
  assert.equal(typeof core.insertOrUpdateBlockForSlashMenu, 'function');
});

function mainHarness(){
  const listeners = {}, external = [];
  const app = {on:(name,fn)=>{listeners[name]=fn;}, commandLine:{appendSwitch(){}}, setName(){}, requestSingleInstanceLock:()=>false, quit(){}};
  const electron = {app, ipcMain:{handle(){}}, shell:{openExternal:url=>{external.push(url);return Promise.resolve();}}, dialog:{showErrorBox(){}}, session:{defaultSession:{downloadURL(){}}}};
  const context = {require:name=> name === 'electron' ? electron : name === './server-runner.js' ? {} : name === './context-menu.js' ? {installContextMenu(){}} : name === './image-fetch.js' ? require(path.join(root,'electron','image-fetch.js')) : require(name), module:{exports:{}}, __dirname:path.join(root,'electron'), process:{env:{}}, URL, console};
  vm.createContext(context);
  vm.runInContext(read('electron/main.js'),context);
  return {context,listeners,external,adopt:context.module.exports.adoptImportedData};
}

test('SQLite import rolls back the file family on each rename failure and retries', () => {
  for(const failName of ['alongside.db-wal','alongside.db-shm','alongside.db']){
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ocr-import-'));
    fs.mkdirSync(path.join(dir,'import'));
    const names = ['alongside.db','alongside.db-wal','alongside.db-shm'];
    for(const name of names) fs.writeFileSync(path.join(dir,'import',name), name);
    const h = mainHarness(), rename = fs.renameSync;
    try{
      fs.renameSync = (from,to) => { if(path.basename(from) === failName && path.dirname(from) === path.join(dir,'import')) throw new Error('locked'); return rename(from,to); };
      assert.doesNotThrow(()=>h.adopt(dir));
      assert.ok(fs.existsSync(path.join(dir,'import')) || fs.existsSync(path.join(dir,'alongside.db')), failName + ' import attempt remains observable');
    }finally{fs.renameSync=rename;}
    fs.renameSync = rename;
    if(!fs.existsSync(path.join(dir,'alongside.db'))) assert.equal(h.adopt(dir),true);
    for(const name of names) assert.equal(fs.readFileSync(path.join(dir,name),'utf8'),name);
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('every webContents including grandchildren receives the external-open guard', () => {
  const h = mainHarness();
  vm.runInContext("ready = {base:'http://127.0.0.1:8789',token:'test'}",h.context);
  for(let i=0;i<3;i++){
    let handler;
    h.listeners['web-contents-created']({}, {on(){},setWindowOpenHandler:fn=>{handler=fn;}});
    assert.equal(handler({url:'https://evil.example/'}).action,'deny');
    assert.equal(handler({url:'http://127.0.0.1:8789/images/pic.png'}).action,'allow');
    assert.equal(handler({url:'http://127.0.0.1:8789@evil.example/'}).action,'deny');
  }
  assert.equal(h.external.length,6);
});

test('image export degrades resolution, decoding and byte-read failures to paragraphs', async () => {
  const source = read('src/bn/docx-export.js');
  const start = source.indexOf('async function imageBlockToDocx('), end = source.indexOf('\n/* 构建导出器',start);
  const fn = new Function('createImageBitmap','docx',source.slice(start,end).replaceAll('await import("docx")','docx')+';return imageBlockToDocx;');
  class Paragraph{constructor(options){this.options=options;}}
  class TextRun{constructor(options){this.options=options;}}
  const docx={Paragraph,TextRun};
  for(const stage of ['resolve','decode','bytes']){
    const image = fn(async()=>{if(stage==='decode')throw new Error(stage);return {width:10,height:10,close(){}};},docx);
    const out=await image({props:{url:'https://example.invalid/bad.png'}},{resolveFile:async()=>{if(stage==='resolve')throw new Error(stage);return {arrayBuffer:async()=>{throw new Error(stage);}};}});
    assert.match(out[0].options.children[0].options.text,new RegExp(stage));
    assert.match(out[0].options.children[0].options.text,/example.invalid/);
  }
});
