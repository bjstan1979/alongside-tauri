#!/usr/bin/env node
"use strict";
/* E2E 可编程 mock 模型：按用户消息标记返回真实 tool_calls（SSE 流式）。
   行为对齐真实 agent：读系统提示快照里的 block id，用 insert_after 定位插入。 */
const http = require("http");
const PORT = Number(process.argv[2] || 22777);

const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const PAYLOADS = {
  "清单": "- [ ] 买牛奶\n- [x] 交初稿",
  "表格": "| 方案 | 工时 |\n| --- | --- |\n| 甲 | 3天 |\n| 乙 | 5天 |",
  "导图": "> [!ALONGSIDE] 导图\n> - 中心主题\n> - 分支一\n>   - 子项甲\n> - 分支二",
  "提示块": "> [!warn] 注意\n> 周四前要发出通知",
  "故事": "从前有个测试员。\n他写了一个E2E。",
  "图片": "> [!ALONGSIDE] 图片\n![](" + TINY_PNG + ")\n<!-- alongside-img-alt: 一像素测试图 -->\n<!-- /ALONGSIDE -->",
};

const server = http.createServer((req, res) => {
  const origin = req.headers.origin || "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if(req.method === "OPTIONS"){ res.writeHead(204); return res.end(); }
  let raw = "";
  req.on("data", c => raw += c);
  req.on("end", () => {
    let body = {};
    try{ body = JSON.parse(raw || "{}"); }catch(e){}
    const msgs = body.messages || [];
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const send = obj => res.write("data: " + JSON.stringify(obj) + "\n\n");
    const last = msgs[msgs.length - 1];
    const userMsg = [...msgs].reverse().find(m => m.role === "user");
    const userText = userMsg?.content || "";
    let kind = null;
    for(const k of Object.keys(PAYLOADS)) if(userText.includes("插入" + k)) kind = k;
    if(kind && last?.role !== "tool"){
      const sys = (msgs.find(m => m.role === "system")?.content) || "";
      const m = sys.match(/\[block id="([^"]+)"/);
      const target = m ? m[1] : null;
      const op = target
        ? { op: "insert_after", target_id: target, markdown: PAYLOADS[kind] }
        : { op: "append", markdown: PAYLOADS[kind] };
      const args = JSON.stringify({ operations: [op], reply: "已插入" + kind });
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_" + Date.now(), type: "function",
        function: { name: "edit_workspace", arguments: args } }] } }] });
      send({ choices: [{ delta: {}, finish_reason: "tool_calls" }] });
      console.log("[mock] tool_calls →", kind, "target:", target);
    } else {
      const text = kind ? "已插入" + kind + "，屏幕所见即笔记。" : "收到。";
      for(const ch of text) send({ choices: [{ delta: { content: ch } }] });
      send({ choices: [{ delta: {}, finish_reason: "stop" }] });
      console.log("[mock] text:", text.slice(0, 40));
    }
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
server.listen(PORT, "127.0.0.1", () => console.log("[mock-model] http://127.0.0.1:" + PORT));
