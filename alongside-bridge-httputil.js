'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* HTTP 请求体读取（双超时模型）、CAS 未命中标记、通用 JSON 响应与查询工具。
   readBody 的 abortedBody-连接销毁协议（teardownAfterAbort）与 JSON 解析校验保持原样。 */
const { codeForStatus } = require('./alongside-contracts.js');
module.exports = function createHttpUtil(){
class HttpError extends Error {
  constructor(status, message, fields){ super(message); this.status = status; if(fields) Object.assign(this, fields); this.code = fields?.code || codeForStatus(status); }
}
/* CAS 未命中的内部标记：必须在事务回滚后才升级成带 version 的 409。 */
const CAS_MISS = Symbol('cas-miss');
/* H3：请求体读取的两道时间上限。
   BODY_DEADLINE_MS 为 0 时按 body 上限等比推算（见 readBody）：/api/upload_image
   允许到 140MB，固定时限会打断慢速但合法的上传，限速与超时都与合法大包冲突。
   BODY_IDLE_MS 独立于总时限，专抓“发了一个字节就挂住”的最恶劣慢速连接。 */
const BODY_DEADLINE_MS = Math.max(0, parseInt(process.env.ALONGSIDE_BODY_DEADLINE_MS || "0", 10) || 0);
const BODY_IDLE_MS = Math.max(1000, parseInt(process.env.ALONGSIDE_BODY_IDLE_MS || "30000", 10) || 30000);
/* 上限的错误提示不能一律写成 MB：4KB/8KB 这类小上限会显示成“0MB 上限”，
   对着错误信息排查的人完全看不出是哪个上限。 */
function humanBytes(n){
  if(n >= 1024 * 1024) return Math.round(n / 1024 / 1024) + "MB";
  if(n >= 1024) return Math.round(n / 1024) + "KB";
  return n + "B";
}
function readBody(req, limit = 8 * 1024 * 1024, { json = false } = {}){
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0, settled = false, totalTimer, idleTimer;
    /* 放弃后先冻结字节计数：移除 data 监听，剩余上传流不再被吞进内存。 */
    const stop = () => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      clearTimeout(totalTimer); clearTimeout(idleTimer);
    };
    const finish = (err, raw) => {
      if(settled) return;
      settled = true; stop();
      if(err) return reject(err);
      resolve(raw);
    };
    const onData = c => {
      if(settled) return;
      clearTimeout(idleTimer);
      bytes += c.length;
      if(bytes > limit){
        // 超限：标记 aborted 让中央错误处理器发 413 + Connection: close 并销毁连接。
        // 不能只是 reject——请求流还在，服务端会继续为一个永远不接受的请求占着连接。
        req.abortedBody = true;
        return finish(new HttpError(413, "请求体超过 " + humanBytes(limit) + " 上限"));
      }
      chunks.push(c);   // 收 Buffer，结束时一次性解码：多字节 UTF-8 字符跨 chunk 不再损坏
      idleTimer = setTimeout(() => {
        // 空闲超时：收到了部分数据但长时间断流，客户端要么死了要么在无限期占用一个连接。
        req.abortedBody = true;
        finish(new HttpError(408, "请求体读取超时"));
      }, BODY_IDLE_MS);
    };
    const onEnd = () => {
      if(settled)return;
      const raw=Buffer.concat(chunks).toString('utf8');
      try{
        if(raw.trim()){
          const value=JSON.parse(raw),allowArray=new URL(req.url,'http://local').pathname==='/api/logs';
          if(!value || typeof value!=='object' || Array.isArray(value)&&!allowArray)throw new HttpError(400,'请求体必须是 JSON 对象');
          if(allowArray&&Array.isArray(value)&&value.some(x=>!x||typeof x!=='object'||Array.isArray(x)))throw new HttpError(400,'日志条目必须是 JSON 对象');
          /* json 模式直接返回已解析值：大 body（上传/长上下文代理可达数十 MB）
             免去调用方对同一字符串的第二次全量 JSON.parse（事件循环双倍阻塞）。 */
          finish(null, json ? value : raw);
        }else finish(null, json ? null : raw);
      }catch(e){finish(e);}
    };
    const onError = err => finish(err);
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    totalTimer = setTimeout(() => {
      // 发送总时限：无论进度如何，只给 limit 这么多次缓冲的窗口。
      req.abortedBody = true;
      finish(new HttpError(408, "请求体发送超时"));
    }, BODY_DEADLINE_MS || Math.max(60000, Math.ceil(limit / (1024*1024)) * 1000));
  });
}
/* 收到 413/408 时：请求体已被服务器主动放弃，剩下的上传流必须连 socket 一起收掉，
   否则客户端能靠一条永不排空的 keep-alive 连接持续占用内存。响应带 Content-Length，
   并在 flush 完成回调里才 destroy —— 探针实测这是客户端还能完整读到状态码与响应体的前提。 */
function teardownAfterAbort(res, code, obj){
  const body = JSON.stringify(obj && obj.error && !obj.code ? { ...obj, code: codeForStatus(code) } : obj);
  res.writeHead(code, {
    "Content-Type":"application/json; charset=utf-8",
    "Content-Length":String(Buffer.byteLength(body)),
    "Connection":"close",
    "Cache-Control":"no-store",
    "X-Content-Type-Options":"nosniff",
  });
  res.end(body, () => { try{ res.req?.destroy(); }catch(e){} try{ res.socket?.destroy(); }catch(e){} });
}
function literalLike(value){ return '%'+String(value).replace(/[\\%_]/g,'\\$&')+'%'; }
function clampLimit(value, fallback, max){
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(1, Math.min(n, max)) : fallback;
}
function json(res, code, obj){
  /* 统一错误码：业务路由仍可只写 {error}，响应层补 code；不改变既有字段。 */
  const body = code >= 400 && obj && typeof obj === 'object' && !Array.isArray(obj) && obj.error && !obj.code
    ? { ...obj, code: codeForStatus(code) } : obj;
  res.writeHead(code, {"Content-Type": "application/json; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"});
  res.end(JSON.stringify(body));
}
  return { HttpError, CAS_MISS, BODY_DEADLINE_MS, BODY_IDLE_MS, humanBytes, readBody, teardownAfterAbort, json, literalLike, clampLimit };
};
