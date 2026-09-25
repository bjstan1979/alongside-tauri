'use strict';
/* 多设备迁移包（P2-8）：显式「全部导出 / 全部导入」，复用 alongside-backup-data 的
   快照与校验实现——迁移包就是一个经过完整校验的快照目录（alongside.db + images/ +
   manifest.json，逐文件 sha256 + 指纹 + 记录数核对）。
   导出：管理员指定目录（默认 <数据目录>/migrate-export），在线备份不阻塞写入；
         成员令牌按既有策略排除（users 表剥离），换机后成员需同名重建账号、令牌重发。
   导入：两步——先 verify 出报告不动任何数据；确认后整包暂存到 <数据目录>/.migrate-pending；
         桥接重启时 adoptPending() 在打开数据库之前收编（旧库与图片先整体挪进
         .pre-migrate-<时间戳> 备份，校验失败则保持现状并留证，绝不带病覆盖）。
   边界：桥接侧部署配置（NAS/TLS/令牌文件）不随包迁移；浏览器侧设置（模型/主题）在
   浏览器 localStorage。迁移前应停掉旧实例，避免任务双跑；包内计划任务保持原状态。 */
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
function installMigrate({ route, readBody, json, root, backupDataPath, log }){
  const backupData = require(backupDataPath);
  const owner = crypto.createHash('sha256').update(fs.realpathSync(root)).digest('hex');
  const pendingDir = () => path.join(root, '.migrate-pending');
  const markerPath = () => path.join(root, '.migrate-pending.json');
  const admin = ctx => { if(ctx.USER !== 'owner'){ json(ctx.res, 403, { error: '迁移包仅管理员可用' }); return false; } return true; };
  const cleanPath = v => {
    const s = String(v || '').trim().slice(0, 500);
    if(!s || /[\x00-\x1f\x7f]/.test(s)) throw Error('路径无效');
    return path.resolve(s);
  };
  const bytesOf = m => m.files.reduce((a, f) => a + f.size, 0);
  route('POST', '/api/migrate/export', async ctx => {
    if(!admin(ctx)) return;
    const b = JSON.parse(await readBody(ctx.req, 2048));
    let dir;
    try{ dir = b.dir ? cleanPath(b.dir) : path.join(root, 'migrate-export'); }catch(e){ return json(ctx.res, 400, { error: e.message }); }
    try{
      const record = await backupData.snapshot({ localDir: dir, owner, db: path.join(root, 'alongside.db'), images: path.join(root, 'images'), platform: process.platform });
      const m = backupData.verify(path.join(dir, record.name));
      log('迁移包导出:', record.name, JSON.stringify(m.counts));
      json(ctx.res, 200, { ok: true, dir, name: record.name, path: path.join(dir, record.name), counts: m.counts, files: m.files.length, mb: +(bytesOf(m) / 1048576).toFixed(1), credentials: m.credentials });
    }catch(e){ json(ctx.res, 500, { error: '导出失败：' + e.message }); }
  });
  route('POST', '/api/migrate/import', async ctx => {
    if(!admin(ctx)) return;
    const b = JSON.parse(await readBody(ctx.req, 2048));
    let src, m;
    try{
      src = cleanPath(b.path);
      m = backupData.verify(src);
    }catch(e){ return json(ctx.res, 400, { error: '迁移包校验失败：' + e.message }); }
    const report = { path: src, createdAt: m.createdAt, counts: m.counts, files: m.files.length, mb: +(bytesOf(m) / 1048576).toFixed(1), credentials: m.credentials };
    if(!b.confirm) return json(ctx.res, 200, { staged: false, report, next: '核对以上内容后再次调用（confirm:true）暂存；重启桥接时自动收编，旧数据将先备份' });
    try{
      const pending = pendingDir();
      fs.rmSync(pending, { recursive: true, force: true });
      fs.mkdirSync(pending, { mode: 0o700 });
      for(const f of m.files){
        fs.mkdirSync(path.dirname(path.join(pending, f.path)), { mode: 0o700, recursive: true });
        fs.copyFileSync(path.join(src, f.path), path.join(pending, f.path), fs.constants.COPYFILE_EXCL);
      }
      fs.copyFileSync(path.join(src, 'manifest.json'), path.join(pending, 'manifest.json'));
      backupData.verify(pending);   /* 暂存后自检：收编前最后一道门 */
      fs.writeFileSync(markerPath(), JSON.stringify({ stagedAt: Date.now(), source: src, counts: m.counts }), { mode: 0o600 });
      log('迁移包已暂存:', src, '——重启后收编');
      json(ctx.res, 200, { staged: true, report, next: '重启桥接后自动收编；旧库与图片将先备份到 .pre-migrate-<时间戳>/' });
    }catch(e){
      try{ fs.rmSync(pendingDir(), { recursive: true, force: true }); }catch(_){}
      json(ctx.res, 500, { error: '暂存失败：' + e.message });
    }
  });
  route('GET', '/api/migrate/pending', ctx => {
    if(!admin(ctx)) return;
    let marker = null;
    try{ marker = JSON.parse(fs.readFileSync(markerPath(), 'utf8')); }catch{ return json(ctx.res, 200, { pending: false }); }
    json(ctx.res, 200, { pending: true, ...marker });
  });
}
/* 启动收编：必须在桥接打开数据库之前调用。任何异常都不允许阻断正常启动。 */
function adoptPending(root, log){
  const markerPath = path.join(root, '.migrate-pending.json'), pending = path.join(root, '.migrate-pending');
  if(!fs.existsSync(markerPath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = name => { const p = path.join(root, name); if(fs.existsSync(p)) fs.renameSync(p, path.join(root, '.pre-migrate-' + stamp, name)); };
  let marker;
  try{ marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')); }catch(e){ log('[迁移] 标记文件损坏，忽略收编：', e.message); return { adopted: false }; }
  try{
    const backupData = require(path.join(__dirname, 'alongside-backup-data.js'));
    backupData.verify(pending);   /* 收编前重新整包校验 */
    fs.mkdirSync(path.join(root, '.pre-migrate-' + stamp), { mode: 0o700 });
    for(const n of ['alongside.db', 'alongside.db-wal', 'alongside.db-shm', 'images']) backup(n);
    fs.renameSync(path.join(pending, 'alongside.db'), path.join(root, 'alongside.db'));
    if(fs.existsSync(path.join(pending, 'images'))) fs.renameSync(path.join(pending, 'images'), path.join(root, 'images'));
    fs.rmSync(pending, { recursive: true, force: true });
    fs.rmSync(markerPath);
    log('[迁移] 已收编迁移包（来源 ' + (marker.source || '未知') + '），旧数据备份于 .pre-migrate-' + stamp);
    return { adopted: true, stamp, source: marker.source };
  }catch(e){
    /* 校验失败或收编中断：保留现状与现场，绝不带病覆盖现有数据 */
    try{ if(fs.existsSync(pending)) fs.renameSync(pending, path.join(root, '.migrate-corrupt-' + stamp)); }catch(_){}
    try{ fs.rmSync(markerPath); }catch(_){}
    log('[迁移] 收编失败，已保持现有数据不动，现场保留在 .migrate-corrupt-' + stamp + '：', e.message);
    return { adopted: false, error: e.message };
  }
}
module.exports = { installMigrate, adoptPending };
