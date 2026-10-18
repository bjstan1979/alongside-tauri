'use strict';
// 由 alongside-bridge.js 拆分而来（2026-10-08，项目评估 P2-9 唯一遗留结构项）。
// 行为与拆分前逐行等价；归属调整说明见各模块头注释与主文件。
/* Tavily CLI 网络搜索与网页正文提取（/api/search、/api/extract 与任务/发酵搜索共用）。 */
const { execFile } = require("child_process");
module.exports = function createWebSearch({ db, ROOT, secrets }){
/* ---------- Tavily CLI 网络搜索与网页正文提取 ---------- */
const {buildArgs,boundedResult,searchError}=require('./alongside-web.js');
const {tvlyCommand,searchEnvironment}=require('./alongside-skills.js');
async function runTvly(kind, input, signal, user='owner'){
  const saved=secrets?secrets.openConfig(JSON.parse(db.prepare('SELECT config FROM model_configs WHERE user=?').get(user)?.config||'{}')):JSON.parse(db.prepare('SELECT config FROM model_configs WHERE user=?').get(user)?.config||'{}');
  const args=buildArgs(kind,input),command=tvlyCommand();
  if(user!=='owner'&&!saved.tavilyKey)throw Object.assign(new Error('请在设置中配置当前账号的 Tavily API Key。'),{code:'SEARCH_AUTH',status:400});
  return new Promise((resolve, reject) => {
    execFile(command.program, [...command.args,...args],
      /* Windows 上 Python 子进程管道默认按系统 ANSI 代码页（GBK）输出，中文结果会
         被 UTF-8 解码弄坏；PYTHONUTF8=1 强制 UTF-8，对 Linux（本就 UTF-8）无影响 */
      { timeout:90000, maxBuffer:16*1024*1024, signal, cwd:ROOT, windowsHide:true, env:searchEnvironment(saved,user) },
      (err, stdout, stderr) => {
        if(err)return reject(signal?.aborted?signal.reason:searchError(err,stderr,stdout));
        try{const data=JSON.parse(stdout);if(data.error)throw searchError(null,'',JSON.stringify(data.error));const result=boundedResult(data);const raw=JSON.stringify(result);if(Buffer.byteLength(raw)>900000)throw Object.assign(new Error('搜索结果编码后过大，请分批读取。'),{code:'SEARCH_RESULT_TOO_LARGE'});resolve(raw);}
        catch(e){reject(e.code?e:searchError(e));}
      });
  });
}
function webSearch(query, maxResults = 5, signal, user){
  return runTvly('search',typeof query==='object'?query:{query,max_results:maxResults},signal,user);
}
function webExtract(input,signal,user){
  return runTvly('extract',typeof input==='string'?{url:input}:input,signal,user);
}
  return { runTvly, webSearch, webExtract };
};
