#!/usr/bin/env node
/* 并肩 · 本地桥接服务
   作用：让 alongside-notes.html（浏览器页面）能调用本机 mmx CLI 生成图片。
   用法：node alongside-bridge.js [端口]   （默认 8787）
   然后浏览器打开 http://localhost:8787/alongside-notes.html
   —— 页面必须从这个地址访问（file:// 打开则无法调用本机命令）。 */
"use strict";
const http = require("http");
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const PORT = parseInt(process.argv[2]) || 8787;
const ROOT = __dirname;

function log(...a){ console.log(new Date().toLocaleTimeString(), ...a); }

function generateImage(prompt, cb){
  const out = path.join(os.tmpdir(), "alongside-img-" + Date.now() + "-" + Math.round(Math.random()*1e6) + ".png");
  const args = ["image", "generate", "--prompt", prompt, "--out", out, "--quiet", "--non-interactive", "--timeout", "240"];
  log("mmx:", args.join(" ").slice(0, 120) + "…");
  execFile("mmx", args, { timeout: 250000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
    if(err){
      return cb(err.message + (stderr ? "\n" + stderr.slice(0, 300) : ""));
    }
    fs.readFile(out, (e2, buf) => {
      fs.unlink(out, ()=>{});
      if(e2) return cb("生成成功但读取图片失败：" + e2.message);
      cb(null, "data:image/png;base64," + buf.toString("base64"));
    });
  });
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://localhost:" + PORT);

  // CORS：只放行本地来源
  res.setHeader("Access-Control-Allow-Origin", "http://localhost:" + PORT);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if(req.method === "OPTIONS"){ res.writeHead(204); return res.end(); }

  // API：生成图片
  if(u.pathname === "/api/image" && req.method === "POST"){
    let body = "";
    req.on("data", c => { body += c; if(body.length > 100000) req.destroy(); });
    req.on("end", () => {
      try{
        const { prompt } = JSON.parse(body);
        if(!prompt || typeof prompt !== "string") { res.writeHead(400); return res.end('{"error":"prompt required"}'); }
        generateImage(prompt.trim().slice(0, 2000), (err, dataUrl) => {
          if(err){ log("image FAIL:", err.slice(0, 200)); res.writeHead(500, {"Content-Type":"application/json"}); return res.end(JSON.stringify({ error: err })); }
          log("image OK:", prompt.slice(0, 60));
          res.writeHead(200, {"Content-Type":"application/json"});
          res.end(JSON.stringify({ dataUrl }));
        });
      }catch(e){ res.writeHead(400); res.end('{"error":"bad json"}'); }
    });
    return;
  }

  // 静态文件
  let file = u.pathname === "/" ? "/alongside-notes.html" : decodeURIComponent(u.pathname);
  file = path.normalize(file).replace(/^(\.\.[\/\\])+/, "");
  const full = path.join(ROOT, file);
  if(!full.startsWith(ROOT)){ res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, buf) => {
    if(err){ res.writeHead(404); return res.end("not found"); }
    const ext = path.extname(full).toLowerCase();
    const mime = { ".html":"text/html; charset=utf-8", ".js":"text/javascript", ".css":"text/css", ".png":"image/png", ".md":"text/markdown" }[ext] || "application/octet-stream";
    res.writeHead(200, {"Content-Type": mime});
    res.end(buf);
  });
});

server.listen(PORT, "127.0.0.1", () => {
  log("并肩桥接服务已启动: http://localhost:" + PORT + "/alongside-notes.html");
  log("请从上面的地址打开页面（不要用 file:// 直接开），图片生成才能工作。");
});
