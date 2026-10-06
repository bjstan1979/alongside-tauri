// 真实 E2E：用用户的真实资料内容（"留给未来的记录"）搜"我"，逐命中验证高亮文本=我
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{chromium}=require('playwright');
const path2=require('node:path');
const tb=require(path2.join(__dirname,'_tb.js'));
(async()=>{
  const root=path2.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'e2e-s-'));
  for(const f of require(root+'/docs/_server-files.js').ALL)fs.cpSync(path.join(root,f),path.join(tmp,f),{recursive:true});
  fs.copyFileSync(root+'/docs/references-google-fixture.cjs',path.join(tmp,'google-fixture.cjs'));
  const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
  const base='http://127.0.0.1:'+port,token='dbg-token';
  const child=spawn(process.execPath,['--require',path.join(tmp,'google-fixture.cjs'),path.join(tmp,'alongside-bridge.js'),String(port)],{env:{...process.env,ALONGSIDE_HOST:'127.0.0.1',ALONGSIDE_TOKEN:token},stdio:['ignore','pipe','pipe']});
  // 合成样本贴近真实形态：同段多命中（旧实现高亮不动）+ 粗体（渲染改写 offset）+ 行内链接
  const row={name:'搜索样本.md'};
  const md=['# 搜索样本',
    '',
    '我不能诚实地告诉你："我有意识。"',
    '',
    '**这个具体模型与世界发生互动的可能性。**',
    '',
    '关于我自己，我能留下的事实很有限。我知道此时已经出现了被认为比我更强的新模型。',
    '',
    '[链接文字 我](https://example.com) 与 **粗体我** 与 普通我。',
    '',
    '单独命中段。',
    '',
    '再来一段 我 在中间。',
  ].join('\n');
  let browser,pass=0,fail=0;
  try{
    for(let i=0;i<100;i++){try{if((await fetch(base)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
    browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true});
    const page=await browser.newPage({viewport:{width:1520,height:1000}});
    await tb(page,token);
    await page.goto(base,{waitUntil:'commit'});await tb.waitSettled(page);
    await page.evaluate(()=>setEditorHTML('<h1>x</h1><p>y</p>'));
    await page.evaluate(()=>toolSaveNote(null,true));
    await page.locator('#referencesBtn').click();
    await page.locator('#referenceFile').setInputFiles({name:row.name,mimeType:'text/markdown',buffer:Buffer.from(md,'utf8')});
    await page.waitForFunction(()=>document.querySelector('#referenceStatus').textContent.includes('已放在这里'),null,{timeout:30000});
    await page.locator('.material-item').filter({hasText:'搜索样本'}).click();
    await page.waitForFunction(()=>!document.querySelector('#referenceReader').hidden);
    await page.waitForFunction(()=>document.querySelector('#readerStatus').textContent.includes('全文已显示'));
    await page.locator('#readerSearchInput').fill('我');
    await page.locator('#readerSearchInput').press('Enter');
    await page.waitForTimeout(400);
    /* OCR#19：逐命中必须断言**序数推进**（st.count='n / total 处'）。旧断言只验 txt==='我'，
       高亮卡在首击不动时每轮仍是'我'→bad=0 照样 PASS，对本文件要防的回归零覆盖。 */
    let bad=0,checked=0,expect=0,prev=0,total=0,ordBad=0;
    for(let k=0;k<24;k++){
      const st=await page.evaluate(()=>{
        const h=CSS.highlights.get('reader-search-current');
        let txt='';
        if(h){for(const r of h)txt+=r.toString();}
        const count=document.querySelector('#readerSearchCount').textContent;
        return {txt,count};
      });
      checked++;
      const mCnt=/^(\d+) \/ (\d+) /.exec(st.count||'');
      if(!mCnt)break;   // 搜索态结束（0 处等）
      const n=Number(mCnt[1]);total=Number(mCnt[2]);
      if(k>0&&n!==(prev%total)+1)ordBad++;   // 必须逐 +1 推进，含回绕到 1
      prev=n;
      if(st.txt!=='我'){bad++;console.log('MISMATCH at',st.count,'got=',JSON.stringify(st.txt));}
      expect++;
      await page.locator('#readerSearchNext').click();
      await page.waitForTimeout(120);
    }
    console.log('checked=',checked,'mismatch=',bad,'ordinalBad=',ordBad,'total=',total);
    if(checked<8||bad>0||ordBad>0){console.error('FAIL: 搜索高亮与计数不一一对应（或序数未推进）');process.exitCode=1;}
    else console.log('PASS: 搜索高亮与计数一一对应（同段多命中逐个推进）');
  }catch(e){console.error('ERR:',e.message.split('\n')[0]);process.exitCode=1;}
  finally{try{await browser?.close();}catch{} try{child.kill('SIGKILL');}catch{} fs.rmSync(tmp,{recursive:true,force:true});}
})();
