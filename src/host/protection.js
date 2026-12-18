import {apiFetch} from './bridge.js';
import {locale,t} from './i18n.js';
import {$,esc,showToast} from './dom.js';

let dialog,timer,loading=false,lastLocalDir='',lastExportPath='';
const desktop=()=>window.alongsideDesktop||null;
const hasDesktopFiles=()=>typeof desktop()?.pickFolder==='function'&&typeof desktop()?.openFolder==='function';
const date=at=>at?new Date(at).toLocaleString(locale()):t('尚无备份');

async function call(path='',body){
  const r=await apiFetch('/api/backups'+path,body?{method:'POST',body:JSON.stringify(body)}:{});
  const d=await r.json();
  if(!r.ok)throw Error(d.error||t('备份操作失败'));
  return d;
}

async function mcall(path='',body){
  const r=await apiFetch('/api/migrate'+path,body?{method:'POST',body:JSON.stringify(body)}:{});
  const d=await r.json();
  if(!r.ok)throw Error(d.error||t('数据操作失败'));
  return d;
}

const LABELS={
  notes:'笔记',bookshelves:'书架',messages:'对话',note_revisions:'修订',
  reference_assets:'资料',note_pages:'页面',planned_tasks:'任务'
};

function summarizeCounts(counts){
  if(!counts)return '';
  const keys=['notes','bookshelves','messages','reference_assets','note_pages'];
  const parts=keys.filter(k=>counts[k]!=null).map(k=>(LABELS[k]||k)+' '+counts[k]);
  return parts.length?parts.join(' · '):Object.entries(counts).slice(0,5).map(([k,v])=>(LABELS[k]||k)+' '+v).join(' · ');
}

function showPendingBanner(info){
  const banner=$('#migratePendingBanner'),text=$('#migratePendingText'),relaunch=$('#migrateRelaunch');
  if(!banner)return;
  if(!info){banner.hidden=true;return;}
  text.textContent=info;
  relaunch.hidden=typeof desktop()?.relaunch!=='function';
  banner.hidden=false;
}

async function refresh(){
  if(loading||!dialog?.open)return;
  loading=true;
  try{
    const d=await call();
    if(!dialog.open)return;
    lastLocalDir=d.localDir||'';
    const enabled=!!d.enabled;
    const badge=$('#backupAutoBadge');
    badge.textContent=enabled?t('自动备份已开启'):t('自动备份未开启');
    badge.classList.toggle('is-on',enabled);
    const toggle=$('#backupToggle');
    toggle.textContent=enabled?t('关闭自动备份'):t('开启自动备份');
    toggle.setAttribute('aria-pressed',String(enabled));
    const runBtn=$('#backupRun');
    runBtn.disabled=!!d.running;
    runBtn.textContent=d.running?t('备份中…'):t('立即备份');

    const latest=d.local;
    const notesCount=latest?.counts?.notes;
    const line1=latest?.createdAt
      ? t('最近备份：')+date(latest.createdAt)+(notesCount!=null?' · '+notesCount+' '+t('篇笔记'):'')+(latest.unchanged?'（'+t('内容无变化')+'）':'')
      : t('尚未创建本机备份，点击「立即备份」即可生成第一份。');
    const errText=d.error||d.stateError||'';
    $('#backupSummary').innerHTML=
      '<p class="backup-status-main">'+esc(line1)+'</p>'+
      (d.localDir?'<div class="backup-path-row"><code class="backup-path-code" title="'+esc(d.localDir)+'">'+esc(d.localDir)+'</code>'+(hasDesktopFiles()?'<button type="button" class="backup-link-btn" id="backupOpenDir">'+esc(t('打开文件夹'))+'</button>':'')+'</div>':'')+
      (errText?'<p class="backup-error">'+esc(errText)+'</p>':'');
    const openDirBtn=$('#backupOpenDir');
    if(openDirBtn)openDirBtn.onclick=()=>desktop()?.openFolder?.(lastLocalDir);

    const records=d.records||[];
    $('#backupRecordsCount').textContent=records.length?'（'+records.length+'）':'';
    $('#backupRecords').innerHTML=records.map(r=>
      '<li><span>'+esc(date(r.createdAt))+' · '+esc(String(r.counts?.notes??'?'))+' '+esc(t('篇笔记'))+'</span><code>'+esc(r.name)+'</code></li>'
    ).join('')||'<li>'+esc(t('还没有备份记录。'))+'</li>';
  }catch(e){
    if(dialog?.open)$('#backupSummary').innerHTML='<p class="backup-error">'+esc(e.message)+'</p>';
  }finally{
    loading=false;
  }
}

async function runVerify(dirPath){
  const p=(dirPath??$('#migrateImportInput').value).trim();
  if(!p){showToast(t('请先选择或填写备份文件夹路径'));return;}
  const vBtn=$('#migrateVerify'),iBtn=$('#migrateImport'),out=$('#migrateOut');
  vBtn.disabled=true;
  iBtn.disabled=true;
  delete iBtn.dataset.path;
  out.className='backup-feedback';
  out.textContent=t('正在校验备份完整性…');
  try{
    const d=await mcall('/import',{path:p,confirm:false});
    const summary=summarizeCounts(d.report?.counts);
    out.className='backup-feedback is-ok';
    out.innerHTML='<strong>'+esc(t('校验通过'))+'</strong>：'+esc(summary)+'（'+esc(String(d.report.mb))+' MB，导出于 '+esc(date(d.report.createdAt))+'）。确认无误后点击「确认导入」。';
    iBtn.disabled=false;
    iBtn.dataset.path=d.report.path;
  }catch(e){
    out.className='backup-feedback is-error';
    out.textContent=e.message;
  }finally{
    vBtn.disabled=false;
  }
}

export function openBackups(){
  $('#settings')?.classList.remove('open');
  if(!dialog.open)dialog.showModal();
  refresh();
  clearInterval(timer);
  timer=setInterval(refresh,3000);
  mcall('/pending').then(d=>{
    if(d.pending){
      showPendingBanner(t('已准备好待导入的数据（')+date(d.stagedAt)+t('），重启并肩后立即生效；原数据会自动备份保留。'));
    }else{
      showPendingBanner('');
    }
  }).catch(()=>{});
}

export function bindProtection(){
  const adminBtn=$('#adminSettings');
  if(adminBtn)adminBtn.onclick=openBackups;
  const isDesktop=hasDesktopFiles();
  document.body.insertAdjacentHTML('beforeend',`<dialog class="learning-dialog backup-dialog" id="backupDialog" aria-labelledby="backupTitle">
    <header class="backup-header">
      <div>
        <p class="learning-kicker" data-i18n="本地优先 · 安全可控">本地优先 · 安全可控</p>
        <h2 id="backupTitle" data-i18n="数据与备份">数据与备份</h2>
      </div>
      <button id="backupClose" type="button" aria-label="关闭数据与备份" data-i18n-aria="关闭数据与备份">×</button>
    </header>

    <section class="backup-card">
      <div class="backup-card-head">
        <h3 data-i18n="本机备份">本机备份</h3>
        <span id="backupAutoBadge" class="backup-pill" data-i18n="读取中…">读取中…</span>
      </div>
      <p class="backup-desc" data-i18n="备份你的全部笔记、书架、对话、来路、参考资料与图片。开启自动备份后，内容有变化时每小时自动留存一份（最多保留 24 份）。">备份你的全部笔记、书架、对话、来路、参考资料与图片。开启自动备份后，内容有变化时每小时自动留存一份（最多保留 24 份）。</p>
      <div id="backupSummary" class="backup-summary" role="status" data-i18n="读取备份状态…">读取备份状态…</div>
      <div class="learning-actions">
        <button id="backupRun" class="learning-primary" type="button" data-i18n="立即备份">立即备份</button>
        <button id="backupToggle" type="button" aria-pressed="false" data-i18n="读取中…">读取中…</button>
      </div>
      <details class="backup-records-box">
        <summary><span data-i18n="查看本机备份记录">查看本机备份记录</span><span id="backupRecordsCount"></span></summary>
        <ol id="backupRecords" class="backup-records"></ol>
      </details>
    </section>

    <section class="backup-card">
      <div class="backup-card-head">
        <h3 data-i18n="导出全部数据">导出全部数据</h3>
      </div>
      <p class="backup-desc" data-i18n="将全部数据打包为一个完整备份文件夹，方便换电脑、拷贝到 U 盘或网盘留存。">将全部数据打包为一个完整备份文件夹，方便换电脑、拷贝到 U 盘或网盘留存。</p>
      <div class="learning-actions">
        <button id="migrateExport" class="learning-primary" type="button" data-i18n="${isDesktop?'选择位置并导出':'导出备份包'}">${isDesktop?'选择位置并导出':'导出备份包'}</button>
        <button id="migrateOpenExport" type="button" hidden data-i18n="打开导出文件夹">打开导出文件夹</button>
      </div>
      <div id="migrateExportOut" class="backup-feedback"></div>
    </section>

    <section class="backup-card">
      <div class="backup-card-head">
        <h3 data-i18n="导入数据">导入数据</h3>
      </div>
      <p class="backup-desc" data-i18n="选择之前导出的备份文件夹恢复数据。导入前会自动校验完整性，并先备份当前数据，不会覆盖丢失。">选择之前导出的备份文件夹恢复数据。导入前会自动校验完整性，并先备份当前数据，不会覆盖丢失。</p>
      <div id="migratePendingBanner" class="backup-pending-banner" hidden>
        <p id="migratePendingText"></p>
        <button id="migrateRelaunch" class="learning-primary" type="button" hidden data-i18n="立即重启生效">立即重启生效</button>
      </div>
      <div class="backup-import-row">
        <button id="migratePickBtn" class="learning-primary" type="button"${isDesktop?'':' hidden'} data-i18n="选择备份文件夹">选择备份文件夹</button>
        <input id="migrateImportInput" type="text" placeholder="${isDesktop?'点击左侧按钮选择，或粘贴备份文件夹路径':'粘贴导出的备份文件夹路径'}" autocomplete="off" spellcheck="false">
        <button id="migrateVerify" type="button" data-i18n="校验">校验</button>
      </div>
      <div id="migrateOut" class="backup-feedback"></div>
      <div class="learning-actions">
        <button id="migrateImport" class="learning-primary" type="button" disabled data-i18n="确认导入">确认导入</button>
      </div>
    </section>
  </dialog>`);

  dialog=$('#backupDialog');
  document.addEventListener('alongside:locale',refresh);
  $('#backupClose').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>clearInterval(timer));

  $('#backupRun').onclick=async()=>{
    const b=$('#backupRun');
    b.disabled=true;
    try{await call('/run',{});await refresh();}
    catch(e){showToast(e.message);}
  };

  $('#backupToggle').onclick=async()=>{
    const b=$('#backupToggle');
    b.disabled=true;
    try{
      await call('/config',{enabled:b.getAttribute('aria-pressed')!=='true'});
      await refresh();
    }catch(e){showToast(e.message);}
    finally{b.disabled=false;}
  };

  $('#migrateExport').onclick=async()=>{
    const b=$('#migrateExport'),out=$('#migrateExportOut'),openBtn=$('#migrateOpenExport');
    let dir;
    if(hasDesktopFiles()){
      dir=await desktop().pickFolder(t('选择导出保存位置'));
      if(!dir)return;
    }
    b.disabled=true;
    openBtn.hidden=true;
    out.className='backup-feedback';
    out.textContent=t('正在打包并校验数据…');
    try{
      const d=await mcall('/export',dir?{dir}:{});
      lastExportPath=d.path||'';
      out.className='backup-feedback is-ok';
      out.innerHTML='<strong>'+esc(t('导出成功'))+'</strong>：'+esc(String(d.counts?.notes??'?'))+' '+esc(t('篇笔记'))+'，'+esc(String(d.files))+' '+esc(t('个文件'))+'（'+esc(String(d.mb))+' MB）<br><code class="backup-path-code">'+esc(d.path)+'</code>';
      if(hasDesktopFiles()&&lastExportPath)openBtn.hidden=false;
    }catch(e){
      out.className='backup-feedback is-error';
      out.textContent=t('导出失败：')+e.message;
    }finally{
      b.disabled=false;
    }
  };

  $('#migrateOpenExport').onclick=()=>{if(lastExportPath)desktop()?.openFolder?.(lastExportPath);};

  $('#migratePickBtn').onclick=async()=>{
    if(!hasDesktopFiles())return;
    const picked=await desktop().pickFolder(t('选择要导入的备份文件夹'));
    if(!picked)return;
    $('#migrateImportInput').value=picked;
    await runVerify(picked);
  };

  $('#migrateVerify').onclick=()=>runVerify();

  $('#migrateImportInput').addEventListener('input',()=>{
    $('#migrateImport').disabled=true;
    delete $('#migrateImport').dataset.path;
  });

  $('#migrateImport').onclick=async()=>{
    const p=$('#migrateImport').dataset.path;
    if(!p)return;
    const b=$('#migrateImport'),out=$('#migrateOut');
    b.disabled=true;
    try{
      await mcall('/import',{path:p,confirm:true});
      out.className='backup-feedback is-ok';
      if(typeof desktop()?.relaunch==='function'){
        out.textContent=t('导入已就绪。重启并肩后立即生效，当前数据会自动备份保留。');
        showPendingBanner(t('导入包已就绪，点击右侧按钮立即重启并生效（当前数据会自动备份）。'));
      }else{
        out.textContent=t('已暂存。完全退出并重新打开并肩后自动生效，原数据会自动备份保留。');
      }
    }catch(e){
      out.className='backup-feedback is-error';
      out.textContent=t('导入准备失败：')+e.message;
      b.disabled=false;
    }
  };

  $('#migrateRelaunch').onclick=async()=>{
    const b=$('#migrateRelaunch');
    b.disabled=true;
    b.textContent=t('正在重启…');
    try{await desktop()?.relaunch?.();}
    catch(e){showToast(e.message||String(e));b.disabled=false;b.textContent=t('立即重启生效');}
  };

  $('#settingsBtn').addEventListener('click',async()=>{
    if($('#adminSettings').hidden)return;
    try{
      const d=await call(),attention=!!(d.error||d.stateError);
      $('#adminSettings').title=attention?t('备份需要检查'):d.enabled?t('自动备份已开启'):t('自动备份尚未开启');
    }catch{}
  });
}
