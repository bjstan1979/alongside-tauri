'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* base64 媒体/附件落盘：img-/audio-/vid-/file- 前缀 + MIME 白名单（可渲染类型拒收防 XSS）。 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
module.exports = function createMedia({ db, IMG_DIR }){
/* ---------- base64 媒体/附件落盘（P1-3：避免 dataUrl 撑爆 localStorage） ----------
   2026-10-02 扩展：除图片/音频外接受视频与常见文档附件（xlsx/docx/pdf/zip/csv…）。
   安全面排除：text/html、image/svg+xml、xml/xhtml 等可在本源渲染的类型一律拒收，
   防 XSS；file- 前缀附件在 GET /images 时强制 octet-stream + attachment（见下载头）。 */
function saveDataUrlImage(dataUrl,user){
  return new Promise((resolve, reject) => {
    const m = /^data:(image\/(?:png|jpe?g|gif|webp|avif|bmp)|audio\/(?:wav|x-wav|mpeg|mp3|ogg|mp4|m4a|aac|flac|opus|webm)|video\/(?:mp4|quicktime|x-msvideo|ogg)|application\/(?:pdf|zip|x-zip-compressed|json|rtf|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.openxmlformats-officedocument\.wordprocessingml\.document|vnd\.openxmlformats-officedocument\.presentationml\.presentation|octet-stream)|text\/(?:csv|plain|markdown|tab-separated-values));base64,(.+)$/i.exec(String(dataUrl || ""));
    if(!m) return reject(new Error("不支持的媒体类型"));
    const mime = m[1].toLowerCase();
    const isAudio = mime.startsWith('audio/');
    const isVideo = mime.startsWith('video/');
    const isImage = mime.startsWith('image/');
    const ext = ({ 'image/jpeg':'jpg','image/bmp':'bmp','audio/mpeg':'mp3','audio/mp3':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/mp4':'m4a','video/ogg':'ogv',   /* video/ogg 与 audio/ogg 同落 .ogg 会互撞（OCR#27）；tiff 不在受理名单，死条目删除（OCR#29） */
      'video/quicktime':'mov','video/x-msvideo':'avi',
      'application/pdf':'pdf','application/zip':'zip','application/x-zip-compressed':'zip','application/rtf':'rtf','application/msword':'doc',
      'application/vnd.ms-excel':'xls','application/vnd.ms-powerpoint':'ppt',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation':'pptx',
      'text/csv':'csv','text/plain':'txt','text/markdown':'md','text/tab-separated-values':'tsv' }[mime]
      || mime.split('/')[1]).toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,12) || 'bin';
    let buf;
    try{ buf = Buffer.from(m[2], "base64"); }catch(e){ return reject(e); }
    if(!buf || !buf.length) return reject(new Error("空媒体数据"));
    if(buf.length > 100*1024*1024) return reject(new Error("文件过大（超过100MB）"));
    let prefix; if(isAudio) prefix='audio-'; else if(isVideo) prefix='vid-'; else if(isImage) prefix='img-'; else prefix='file-';
    const name = prefix + crypto.randomUUID() + '.' + ext;
    fs.mkdir(IMG_DIR, { recursive: true }, (e1) => {
      if(e1) return reject(e1);
      fs.writeFile(path.join(IMG_DIR, name), buf, {flag:'wx',mode:0o600}, (e2) => {
        if(e2) return reject(e2);
        try{db.prepare('INSERT INTO image_owners VALUES(?,?)').run(name,user);}catch(e){fs.unlink(path.join(IMG_DIR, name), () => {});return reject(e);}
        resolve("/images/" + name);
      });
    });
  });
}

  return { saveDataUrlImage };
};
