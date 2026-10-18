'use strict';
/* 静态资源：上游白名单 + 本地路径边界；异步读盘/压缩，按表示协商缓存。 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const gzip = promisify(require('node:zlib').gzip);
const crypto = require('node:crypto');
module.exports = function createStatic({ ROOT }){
  const rootAbs = path.resolve(ROOT);
  const TEXT_MIME = new Set(['text/html; charset=utf-8', 'text/javascript; charset=utf-8', 'text/css; charset=utf-8']);
  const staticCache = new Map();
  const MAX_STATIC_CACHE_ENTRIES = 32, MAX_TEXT_BYTES = 8 * 1024 * 1024;
  function mimeByExt(p){
    return { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.wasm':'application/wasm', '.css':'text/css; charset=utf-8',
      '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp',
      '.woff':'font/woff', '.woff2':'font/woff2' }[path.extname(p).toLowerCase()] || 'application/octet-stream';
  }
  async function serveStatic(req, res, file){
    const full = path.resolve(rootAbs, file);
    if(path.relative(rootAbs, full).split(path.sep).includes('..') || path.isAbsolute(path.relative(rootAbs, full))){
      res.writeHead(403, {'Cache-Control':'no-store'}); return res.end('forbidden');
    }
    try{
      // Descriptor metadata and bytes refer to the same file even if the path is replaced.
      const handle = await fs.open(full, 'r');
      let entry, st;
      try{
        st = await handle.stat();
        if(!st.isFile()){
          res.writeHead(404, {'Cache-Control':'no-store'}); return res.end('not found');
        }
        entry = staticCache.get(full);
        if(!entry || entry.mtimeMs !== st.mtimeMs || entry.ctimeMs !== st.ctimeMs || entry.size !== st.size || entry.ino !== st.ino){
          const raw = await handle.readFile();
          const after = await handle.stat();
          entry = {mtimeMs:st.mtimeMs, ctimeMs:st.ctimeMs, size:st.size, ino:st.ino, raw,
            gz:TEXT_MIME.has(mimeByExt(full)) && raw.length <= MAX_TEXT_BYTES ? await gzip(raw) : null,
            etag:crypto.createHash('sha256').update(raw).digest('hex')};
          // Never label bytes read during an in-place write with the later metadata.
          /* 二进制（字体/wasm）没有 gz 表示，但也应缓存；否则 10MB 字体每次请求
             都重新读盘+SHA-256。缓存条件只看元数据是否在读取期间变化。 */
          if(st.mtimeMs === after.mtimeMs && st.ctimeMs === after.ctimeMs && st.size === after.size){
            staticCache.delete(full);
            if(staticCache.size >= MAX_STATIC_CACHE_ENTRIES)staticCache.delete(staticCache.keys().next().value);
            staticCache.set(full, entry);
          }else staticCache.delete(full);
        }else{
          staticCache.delete(full); staticCache.set(full, entry);
        }
      }finally{ await handle.close(); }
      const acceptsGzip = String(req.headers['accept-encoding'] || '').split(',').some(part=>{
        const [encoding,...params] = part.trim().toLowerCase().split(';');
        const q = params.find(p=>p.trim().startsWith('q='));
        return encoding === 'gzip' && (!q || Number(q.split('=')[1]) > 0);
      });
      const canGzip = !!entry.gz && acceptsGzip;
      const etag = 'W/"' + entry.etag + (canGzip ? '-gz' : '') + '"';
      const headers = {'Content-Type':mimeByExt(full), 'ETag':etag, 'Cache-Control':'no-cache', 'X-Content-Type-Options':'nosniff', 'Vary':'Accept-Encoding'};
      if(canGzip)headers['Content-Encoding'] = 'gzip';
      const inm = req.headers['if-none-match'];
      if(inm && String(inm).split(',').some(t=>t.trim() === '*' || t.trim().replace(/^W\//,'') === etag.replace(/^W\//,''))){
        res.writeHead(304, headers); return res.end();
      }
      res.writeHead(200, headers);
      return res.end(req.method === 'HEAD' ? undefined : (canGzip ? entry.gz : entry.raw));
    }catch(e){
      let status = 500;
      if(e.code === 'ENOENT' || e.code === 'ENOTDIR')status = 404;
      else if(e.code === 'EACCES' || e.code === 'EPERM')status = 403;
      if(status !== 404)console.error('[static] read failed:', full, e);
      res.writeHead(status, {'Cache-Control':'no-store'});
      return res.end(status === 404 ? 'not found' : 'error');
    }
  }
  return { serveStatic, mimeByExt, staticCache };
};