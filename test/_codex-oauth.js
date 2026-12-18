"use strict";
// Preloaded only by real-test bridge subprocesses. Never import into the product.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const adapter = require(path.join(path.dirname(process.argv[1]), "alongside-openai-oauth.js"));
const { ProviderError, buildRequest, collectResponses, catalog, resolveThinkingModel } = adapter;

function login() {
  try {
    const dir = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
    const {auth_mode, tokens} = JSON.parse(fs.readFileSync(path.join(dir,"auth.json"), "utf8"));
    if (auth_mode === "chatgpt" && tokens?.access_token && tokens.account_id) return tokens;
  } catch { /* Never print credentials or parsing errors. */ }
  throw new ProviderError("测试需要有效的 Codex ChatGPT 登录。", 401);
}

async function generate(user, body, {signal, onChunk} = {}) {
  if (user !== "owner") throw new ProviderError("测试仅允许本地用户。",403);
  const model = resolveThinkingModel(catalog(), body.model, body.reasoning_effort);
  if (!model) throw new ProviderError("无效的测试模型。",400);
  const payload = buildRequest(body, model);
  payload.stream = true;
  payload.instructions = "";
  const {access_token,account_id} = login();
  const timeout = AbortSignal.timeout(180000);
  const combined = signal ? AbortSignal.any([timeout,signal]) : timeout;
  const response = await fetch("https://chatgpt.com/backend-api/codex/responses", {
    method:"POST", redirect:"error", signal:combined,
    headers:{Authorization:"Bearer "+access_token, "ChatGPT-Account-Id":account_id,
      "Content-Type":"application/json",Accept:"text/event-stream"},
    body:JSON.stringify(payload),
  });
  if (!response.ok) {
    await response.body?.cancel();
    const reason = [401,403].includes(response.status) ? "请检查 Codex 登录和模型权限" :
      response.status === 429 ? "ChatGPT 额度不足或请求过快" : "ChatGPT 测试请求失败";
    throw new ProviderError(reason+" (HTTP "+response.status+")",response.status);
  }
  return collectResponses(response,{signal:combined,onChunk});
}

// Keep the bridge's real OAuth routes, tool conversion and streaming parser.
// Only the isolated process uses the Codex session and its Responses endpoint.
adapter.createOpenAIOAuth = () => ({
  status(){ login(); return {connected:true,needsLogin:false,pending:false}; },
  models(){ login(); return catalog(); },
  generate, close(){},
});
