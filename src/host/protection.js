import {apiFetch} from './bridge.js';
import {locale,t} from './i18n.js';
import {$,esc,showToast} from './dom.js';
let dialog,timer,loading=false,nasPrefill=false;
const date=at=>at?new Date(at).toLocaleString(locale()):t('尚无成功副本');
async function call(path='',body){const r=await apiFetch('/api/backups'+path,body?{method:'POST',body:JSON.stringify(body)}:{});const d=await r.json();if(!r.ok)throw Error(d.error||'备份操作失败');return d;}
async function mcall(path='',body){const r=await apiFetch('/api/migrate'+path,body?{method:'POST',body:JSON.stringify(body)}:{});const d=await r.json();if(!r.ok)throw Error(d.error||'迁移操作失败');return d;}
async function refresh(){
  if(loading||!dialog.open)return;loading=true;
  try{
    const d=await call();if(!dialog.open)return;
    $('#backupToggle').textContent=d.enabled?t('自动备份：已开启'):t('开启自动备份');$('#backupToggle').setAttribute('aria-pressed',String(d.enabled));
    $('#backupRun').disabled=d.running;$('#backupRun').textContent=d.running?t('备份与校验中…'):t('立即备份');
    $('#backupSummary').innerHTML='<section class="backup-status"><strong>'+t('本机副本')+'</strong><p>'+esc(date(d.local?.createdAt))+'</p><p>最近检查：'+esc(date(d.checkedAt))+(d.local?.unchanged?' · '+t('内容未变，沿用已校验副本'):'')+'</p><p>'+esc(d.localDir)+'</p>'+(d.error?'<p class="backup-error">'+esc(d.error)+'</p>':'')+'</section><section class="backup-status"><strong>'+t('NAS 副本')+'</strong><p>'+esc(d.nasConfigured?date(d.nas?.createdAt):t('尚未配置，在下方“NAS 副本设置”填写挂载路径'))+'</p>'+(d.nasDir?'<p>'+esc(d.nasDir)+'</p>':'')+(d.nasError?'<p class="backup-error">'+esc(d.nasError)+t('（本机副本不受影响）')+'</p>':'')+'</section>';
    /* NAS 输入框只在打开对话框/保存成功后回填一次，周期刷新绝不覆盖（避免打断输入） */
    if(nasPrefill){
      nasPrefill=false;
      $('#nasDirInput').value=d.nasDir||'';
      $('#nasMountInput').value=d.nasMount||'';
      $('#nasSourceInput').value=d.nasSource||'';
    }
    const staleBridge=d.nasEnvLocked===undefined; /* 旧版桥接的 GET 响应没有该字段 */
    $('#backupNasSave').disabled=staleBridge;
    $('#nasHint').textContent=staleBridge?t('检测到桥接服务为旧版本，请完全退出并肩（托盘图标 → 退出）并重新打开后再配置 NAS。'):d.nasEnvLocked?t('NAS 路径已由服务端环境变量指定，此处配置不生效。'):t('Windows：先在文件资源管理器把 NAS 映射为网络驱动器（映射时勾选“登录时重新连接”），再填上面的盘符。三个字段留空即不启用 NAS 副本；服务器部署可用环境变量覆盖（届时此处只读）。');
    if(d.stateError)$('#backupSummary').insertAdjacentHTML('beforeend','<p class="backup-error">'+esc(d.stateError)+'</p>');
    $('#backupRecords').innerHTML=(d.records||[]).map(r=>'<li>'+esc(date(r.createdAt))+' · '+esc(String(r.counts?.notes??'?'))+' 篇笔记<br><code>'+esc(r.name)+'</code></li>').join('')||'<li>'+t('还没有自动备份记录。立即备份即可创建第一份。')+'</li>';
  }catch(e){if(dialog.open)$('#backupSummary').textContent=e.message;}finally{loading=false;}
}
export function openBackups(){
  $('#settings').classList.remove('open');
  nasPrefill=true;
  if(!dialog.open)dialog.showModal();refresh();clearInterval(timer);timer=setInterval(refresh,2500);
  /* 迁移包暂存状态只在打开时查一次（不参与周期刷新） */
  mcall('/pending').then(d=>{
    if(d.pending)$('#migrateOut').innerHTML='有一个已暂存的迁移包（'+esc(date(d.stagedAt))+'，来源 '+esc(d.source||'未知')+'）等待收编：完全退出并重新打开并肩后生效。';
  }).catch(()=>{});
}
export function bindProtection(){
  document.body.insertAdjacentHTML('beforeend',`<dialog class="learning-dialog" id="backupDialog" aria-labelledby="backupTitle"><header><div><p class="learning-kicker" data-i18n="让每一次保存多一份保障">让每一次保存多一份保障</p><h2 id="backupTitle" data-i18n="数据与备份">数据与备份</h2></div><button id="backupClose" aria-label="关闭数据与备份" data-i18n-aria="关闭数据与备份">×</button></header>
    <button id="backupAdminBack" data-i18n="← 返回管理员入口">← 返回管理员入口</button><p class="learning-muted" data-i18n="仅管理员可用，包含所有用户的数据库、对话、来路、参考资料、任务与生成图片。未同步的浏览器草稿、模型设置、访问令牌、Google 授权和 TLS 密钥不包含在内。副本未加密，请保护备份磁盘与 NAS 权限。">仅管理员可用，包含所有用户的数据库、对话、来路、参考资料、任务与生成图片。未同步的浏览器草稿、模型设置、访问令牌、Google 授权和 TLS 密钥不包含在内。副本未加密，请保护备份磁盘与 NAS 权限。</p>
    <div class="learning-actions"><button id="backupRun" data-i18n="立即备份">立即备份</button><button id="backupToggle" aria-pressed="false" data-i18n="读取中…">读取中…</button></div>
    <p class="learning-muted" data-i18n="开启后每小时检查，内容变化才创建本机快照，保留最近 24 份；每天同步 NAS，保留最近 7 份及 4 周代表副本。服务恢复后补检查一次。电脑、WSL 与服务须运行。">开启后每小时检查，内容变化才创建本机快照，保留最近 24 份；每天同步 NAS，保留最近 7 份及 4 周代表副本。服务恢复后补检查一次。电脑、WSL 与服务须运行。</p>
    <div id="backupSummary" role="status" data-i18n="读取备份状态…">读取备份状态…</div>
    <details id="backupNasBox"><summary data-i18n="NAS 副本设置">NAS 副本设置</summary>
      <label class="nas-field"><span data-i18n="备份目录（须在挂载盘符内）">备份目录（须在挂载盘符内）</span><input id="nasDirInput" placeholder="例如 Z:\\alongside-backups" autocomplete="off" spellcheck="false"></label>
      <label class="nas-field"><span data-i18n="挂载点（Windows 为盘符根）">挂载点（Windows 为盘符根）</span><input id="nasMountInput" placeholder="例如 Z:\\" autocomplete="off" spellcheck="false"></label>
      <label class="nas-field"><span data-i18n="网络来源">网络来源</span><input id="nasSourceInput" placeholder="例如 \\\\192.168.0.203\\Files" autocomplete="off" spellcheck="false"></label>
      <div class="learning-actions"><button id="backupNasSave" data-i18n="保存 NAS 设置">保存 NAS 设置</button></div>
      <p class="learning-muted" id="nasHint" data-i18n="Windows：先在文件资源管理器把 NAS 映射为网络驱动器（映射时勾选“登录时重新连接”），再填上面的盘符。三个字段留空即不启用 NAS 副本；服务器部署可用环境变量覆盖（届时此处只读）。">Windows：先在文件资源管理器把 NAS 映射为网络驱动器（映射时勾选“登录时重新连接”），再填上面的盘符。三个字段留空即不启用 NAS 副本；服务器部署可用环境变量覆盖（届时此处只读）。</p>
    </details>
    <details id="migrateBox"><summary data-i18n="迁移到另一台设备（导出 / 导入整包）">迁移到另一台设备（导出 / 导入整包）</summary>
      <p class="learning-muted" data-i18n="导出 = 当前全部数据（所有用户的笔记、对话、来路、资料、任务与图片）打包为一份已校验快照，成员令牌不随包（换机后同名重建账号并重发）。导入 = 先校验出报告不动数据，确认后暂存，重启桥接时自动收编；收编前旧库与图片会整体备份。迁移前先停掉旧设备上的并肩，避免任务双跑。NAS/TLS 等部署配置与浏览器里的模型设置不随包迁移。">导出 = 当前全部数据（所有用户的笔记、对话、来路、资料、任务与图片）打包为一份已校验快照，成员令牌不随包（换机后同名重建账号并重发）。导入 = 先校验出报告不动数据，确认后暂存，重启桥接时自动收编；收编前旧库与图片会整体备份。迁移前先停掉旧设备上的并肩，避免任务双跑。NAS/TLS 等部署配置与浏览器里的模型设置不随包迁移。</p>
      <div class="learning-actions"><button id="migrateExport" data-i18n="导出迁移包">导出迁移包</button></div>
      <p class="learning-muted" id="migrateExportOut" data-i18n="默认导出到数据目录的 migrate-export 文件夹。">默认导出到数据目录的 migrate-export 文件夹。</p>
      <label class="nas-field"><span data-i18n="迁移包目录（快照文件夹路径，含 manifest.json）">迁移包目录（快照文件夹路径，含 manifest.json）</span><input id="migrateImportInput" placeholder="把导出的快照文件夹拷到本机后填它的路径" autocomplete="off" spellcheck="false"></label>
      <div class="learning-actions"><button id="migrateVerify" data-i18n="校验并出报告">校验并出报告</button><button id="migrateImport" disabled data-i18n="确认暂存（重启后收编）">确认暂存（重启后收编）</button></div>
      <p class="learning-muted" id="migrateOut"></p>
    </details>
    <details><summary data-i18n="本机备份记录">本机备份记录</summary><ol id="backupRecords" class="backup-records"></ol></details>
    <details><summary data-i18n="如何安全恢复">如何安全恢复</summary><p class="learning-muted" data-i18n="先校验快照，再准备一个全新的隔离目录；这一步不会启动服务，也不会覆盖当前数据。恢复副本的任务全部暂停，成员访问令牌需要重新发放。">先校验快照，再准备一个全新的隔离目录；这一步不会启动服务，也不会覆盖当前数据。恢复副本的任务全部暂停，成员访问令牌需要重新发放。</p><p class="learning-muted"><span data-i18n="在项目目录执行（路径需加引号）：">在项目目录执行（路径需加引号）：</span><br><code>node scripts/backup-data.js verify "快照目录"</code><br><code>node scripts/backup-data.js prepare "快照目录" "全新的恢复目录"</code></p><p class="learning-muted"><span data-i18n="核对后先备份现状、停止服务，将原数据库、WAL 和图片整体移到安全目录，再安装恢复副本。不要向运行中的数据库覆盖文件。">核对后先备份现状、停止服务，将原数据库、WAL 和图片整体移到安全目录，再安装恢复副本。不要向运行中的数据库覆盖文件。</span>完整操作和限制见项目文档 <code>docs/data-protection.md</code>。</p></details></dialog>`);
  dialog=$('#backupDialog');
  document.addEventListener('alongside:locale',refresh);
  $('#backupAdminBack').onclick=()=>{dialog.close();window.dispatchEvent(new Event('alongside:admin-back'));};
  $('#backupClose').onclick=()=>dialog.close();dialog.addEventListener('close',()=>clearInterval(timer));
  $('#backupRun').onclick=async()=>{try{await call('/run',{});await refresh();}catch(e){showToast(e.message);}};
  $('#backupToggle').onclick=async()=>{const b=$('#backupToggle');b.disabled=true;try{await call('/config',{enabled:b.getAttribute('aria-pressed')!=='true'});await refresh();}catch(e){showToast(e.message);}finally{b.disabled=false;}};
  $('#backupNasSave').onclick=async()=>{
    const b=$('#backupNasSave');b.disabled=true;
    try{
      await call('/config',{enabled:$('#backupToggle').getAttribute('aria-pressed')==='true',
        nasDir:$('#nasDirInput').value.trim(),nasMount:$('#nasMountInput').value.trim(),nasSource:$('#nasSourceInput').value.trim()});
      nasPrefill=true; /* 保存成功后下一帧回填服务器确认值 */
      showToast(t('NAS 设置已保存'));
    }catch(e){showToast('保存失败：'+e.message+'（输入内容已保留）');}
    finally{b.disabled=false;}
    await refresh();
  };
  $('#migrateExport').onclick=async()=>{
    const b=$('#migrateExport');b.disabled=true;$('#migrateExportOut').textContent=t('导出中（含校验）…');
    try{
      const d=await mcall('/export',{});
      $('#migrateExportOut').innerHTML='已导出 <code>'+esc(d.path)+'</code>（'+d.files+' 个文件，'+d.mb+'MB，笔记 '+esc(String(d.counts?.notes??'?'))+' 篇）。把整个文件夹拷到目标设备，在那边用下方导入。';
    }catch(e){$('#migrateExportOut').textContent='导出失败：'+e.message;}
    finally{b.disabled=false;}
  };
  const LABELS={notes:'笔记',bookshelves:'书架','bookshelf_profiles':'书架角色','bookshelf_session_owners':'书架会话归属','bookshelf_title_markers':'书架标题标记',messages:'对话消息',note_revisions:'修订',reference_assets:'资料','note_references':'资料关联',companion_profiles:'旧陪伴人格',note_agreements:'笔记约定',planned_tasks:'计划任务',task_runs:'执行记录',note_pages:'笔记页'};
  $('#migrateVerify').onclick=async()=>{
    const p=$('#migrateImportInput').value.trim();if(!p)return showToast(t('先填迁移包目录路径'));
    const b=$('#migrateVerify');b.disabled=true;$('#migrateOut').textContent=t('校验中…');$('#migrateImport').disabled=true;
    try{
      const d=await mcall('/import',{path:p,confirm:false});
      const counts=Object.entries(d.report.counts||{}).map(([k,v])=>(LABELS[k]||k)+' '+v).join(' · ');
      $('#migrateOut').innerHTML='校验通过：'+esc(counts)+'（'+d.report.files+' 个文件，'+d.report.mb+'MB，导出于 '+esc(date(d.report.createdAt))+'）。确认无误后点「确认暂存」——不会立即改动现有数据，重启桥接时才收编。';
      $('#migrateImport').disabled=false;$('#migrateImport').dataset.path=d.report.path;
    }catch(e){$('#migrateOut').textContent=e.message;}
    finally{b.disabled=false;}
  };
  $('#migrateImport').onclick=async()=>{
    const p=$('#migrateImport').dataset.path;if(!p)return;
    const b=$('#migrateImport');b.disabled=true;
    try{
      const d=await mcall('/import',{path:p,confirm:true});
      $('#migrateOut').textContent=t('已暂存。完全退出并肩（托盘 → 退出）并重新打开后自动收编，旧数据备份在数据目录 .pre-migrate-* 文件夹。');
    }catch(e){$('#migrateOut').textContent='暂存失败：'+e.message;$('#migrateImport').disabled=false;}
  };
  $('#settingsBtn').addEventListener('click',async()=>{
    if($('#adminSettings').hidden)return;
    try{const d=await call(),attention=!!(d.error||d.nasError||d.stateError);$('#adminSettings').title=attention?t('管理员入口 · 备份需要检查，写作不受影响'):t('成员令牌 · 数据与备份');$('#adminOpenBackups').title=attention?t('备份需要检查'):d.enabled?t('自动备份已开启'):t('自动备份尚未开启');}catch{}
  });
}
