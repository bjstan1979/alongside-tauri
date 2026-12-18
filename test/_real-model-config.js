"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const DEFAULT_MODEL = "gpt-6.1-sol";
function invalid(message){ return Object.assign(new Error(message), { code: "ALONGSIDE_REAL_CONFIG_INVALID" }); }

// Test-only policy: never import this helper into product configuration code.
function validateConfig(cfg){
  if(!cfg || typeof cfg !== "object" || Array.isArray(cfg))
    throw invalid("Invalid real-test model configuration: expected a JSON object");
  for(const field of ["base", "key", "model"]){
    if(cfg[field] !== undefined && typeof cfg[field] !== "string")
      throw invalid(`Invalid real-test model configuration: ${field} must be a string`);
  }
  const model = (cfg.model || "").trim() || DEFAULT_MODEL;
  if(model.toLowerCase() === "glm-5.3-flash")
    throw Object.assign(new Error("Deprecated real-test model glm-5.3-flash is prohibited; use gpt-6.1-sol"), { code: "ALONGSIDE_REAL_MODEL_DEPRECATED" });
  if(cfg.provider === "openai-oauth"){
    if(cfg.base || cfg.key) throw invalid("ChatGPT OAuth cannot be combined with endpoint credentials");
    return {provider:"openai-oauth",model};
  }
  const base = (cfg.base || "").trim(), key = (cfg.key || "").trim();
  if(!base || !key)
    throw invalid("Invalid real-test model configuration: base and key are required");
  let url;
  try{ url = new URL(base); }catch{ /* Never include config values in errors. */ }
  if(!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || base.includes('?') || base.includes('#'))
    throw invalid("Invalid real-test model configuration: base must be an HTTP(S) URL without credentials, query, or fragment");
  return { ...cfg, base, key, model };
}

function resolveConfig(env){
  if(env.ALONGSIDE_TEST_MODEL && env.ALONGSIDE_TEST_MODEL.trim()){
    let cfg;
    try{ cfg = JSON.parse(env.ALONGSIDE_TEST_MODEL); }
    catch{ throw invalid("Invalid ALONGSIDE_TEST_MODEL: expected valid JSON (configuration values redacted)"); }
    return validateConfig(cfg);
  }
  if(env.ALONGSIDE_TEST_PROVIDER === "openai-oauth")
    return validateConfig({provider:"openai-oauth",model:env.ALONGSIDE_MODEL,base:env.ALONGSIDE_API_BASE,key:env.ALONGSIDE_API_KEY});
  const cfg = { base: env.ALONGSIDE_API_BASE, key: env.ALONGSIDE_API_KEY, model: env.ALONGSIDE_MODEL };
  // A stale prohibited model must fail even when credentials are incomplete.
  if(typeof cfg.model === "string" && cfg.model.trim().toLowerCase() === "glm-5.3-flash")
    return validateConfig(cfg);
  if(!cfg.base && !cfg.key) return null;
  return validateConfig(cfg);
}

function modelCfg(env = process.env, envFile = path.join(os.homedir(), ".config", "alongside", "test.env")){
  if(env.ALONGSIDE_TEST_MODEL?.trim() || env.ALONGSIDE_API_BASE || env.ALONGSIDE_API_KEY || env.ALONGSIDE_TEST_PROVIDER)
    return resolveConfig(env);
  const merged = { ...env };
  let text;
  try{ text = fs.readFileSync(envFile, "utf8"); }
  catch(e){ if(e.code === "ENOENT") return resolveConfig(merged); throw invalid("Cannot read real-test environment file"); }
  // Deliberately not a shell evaluator. Accept export NAME=value and quoted values;
  // double-quoted JSON strings also decode escaped quotes safely.
  for(const line of text.split(/\r?\n/)){
    const m = /^\s*export\s+([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if(!m || merged[m[1]]) continue;
    let value = m[2];
    if(value.startsWith('"') && value.endsWith('"')){
      try{ value = JSON.parse(value); }catch{ value = value.slice(1, -1); }
    }else if(value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    merged[m[1]] = value;
  }
  return resolveConfig(merged);
}
function realBridgeArgs(cfg){
  return cfg?.provider === "openai-oauth" ? ["--require", require.resolve("./_codex-oauth")] : [];
}
module.exports = { realBridgeArgs, DEFAULT_MODEL, validateConfig, resolveConfig, modelCfg };
