'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* 静态资源服务：ETag 协商缓存 + 文本资产内存缓存（原始+gzip 两份）。
   白名单 publicFiles 在主文件 handleRequest 中（与 /images//bn-assets 等动态分支在一起）。 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
module.exports = function createStatic({ ROOT }){
/* ---------- 静态资源：白名单 + gzip + ETag 协商缓存 ----------
   策略：Cache-Control: no-cache（每次都协商，ETag 命中即 304 空体，绝不陈旧）；
   文本资产（html/js/css，≤8MB）内存缓存原始与 gzip 两份，避免每请求重压；
   字体/图片体积小或已压缩：不 gzip、不驻内存，每次读盘但 304 可免传输。 */
const TEXT_MIME = new Set(["text/html; charset=utf-8", "text/javascript; charset=utf-8", "text/css; charset=utf-8"]);
const staticCache = new Map();   // file -> { mtimeMs, size, raw, gz }
function mimeByExt(p){
  return { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".mjs":"text/javascript; charset=utf-8", ".wasm":"application/wasm", ".css":"text/css; charset=utf-8",
    ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".gif":"image/gif", ".webp":"image/webp",
    ".woff":"font/woff", ".woff2":"font/woff2" }[path.extname(p).toLowerCase()] || "application/octet-stream";
}
function serveStatic(req, res, file){
  const full = path.join(ROOT, file);
  let st;
  try{ st = fs.statSync(full); }
  catch(e){ res.writeHead(404, {"Cache-Control":"no-store"}); return res.end("not found"); }
  const etag = 'W/"' + st.size.toString(36) + "-" + Math.ceil(st.mtimeMs).toString(36) + '"';
  const baseHeaders = { "Content-Type": mimeByExt(full), "ETag": etag, "Cache-Control": "no-cache", "X-Content-Type-Options":"nosniff", "Vary":"Accept-Encoding" };
  const inm = req.headers["if-none-match"];
  if(inm && String(inm).split(",").map(s => s.trim()).some(t => t === etag || t === "*")){
    res.writeHead(304, baseHeaders);
    return res.end();
  }
  if(TEXT_MIME.has(mimeByExt(full)) && st.size <= 8 * 1024 * 1024){
    let entry = staticCache.get(file);
    if(!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size){
      const raw = fs.readFileSync(full);
      entry = { mtimeMs: st.mtimeMs, size: st.size, raw, gz: TEXT_MIME.has(mimeByExt(full)) ? zlib.gzipSync(raw) : null };
      staticCache.set(file, entry);
    }
    const canGzip = entry.gz && String(req.headers["accept-encoding"] || "").includes("gzip");
    if(canGzip) baseHeaders["Content-Encoding"] = "gzip";
    res.writeHead(200, baseHeaders);
    return res.end(req.method === "HEAD" ? undefined : (canGzip ? entry.gz : entry.raw));
  }
  fs.readFile(full, (err, buf) => {
    if(err){ res.writeHead(404, {"Cache-Control":"no-store"}); return res.end("not found"); }
    res.writeHead(200, baseHeaders);
    res.end(req.method === "HEAD" ? undefined : buf);
  });
}
  return { serveStatic, mimeByExt, staticCache };
};
