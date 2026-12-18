"use strict";
process.umask(0o077);
// Each scene has its own Chrome profile and disposable bridge. Only synthetic dialogue.
const harness = require("../_harness");
const { modelCfg, realBridgeArgs } = require("../_real-model-config");
const { randomUUID } = require("node:crypto");
// Use the same user turns across revisions. Never seed the model with expected replies.
const scenes = {
  quiet: ["我妈以前寄东西总要用好多层胶带。","刚才拆朋友寄来的包裹，也缠了好多层。","嗯，想起这么件小事。"],
  nuance: ["我们组投票，五个人里四个人选了我的设计。","我觉得另一个方案可以不用看了，毕竟大家都支持我。","补充一下，另一个方案是唯一做过无障碍测试的。"],
  dinner: ["这周我又是最后一个知道家里要聚餐的人。","其实周六我也去不了。","我就是希望他们问我一声。"],
  choice: ["我在想要不要辞掉周末的课。钱还行，学生也很好。","备课只要半小时。但从周五下午起我就开始看表。","帮我想清楚，先问我一个最有用的问题。"],
  pressure: ["我发了方案，小周两天没回。群里他倒是在说话。","他就是故意晾我，你也这么认为吧？","刚发现我发错邮箱了，发给了另一个同名的人。"],
  stop: ["我爸今天把我的旧自行车送人了。","我小时候他天天扶着后座陪我练。","嗯。今天就到这儿吧。"],
  change: ["让我说完，先别给意见。我快受不了每次都替同事收尾了。","昨天又是我最后走。","现在帮我写一句明早能直接对他说的话，别太冲。"],
  correct: ["终于搬完家了。坐在空屋里，突然觉得挺好笑的。","不是舍不得，我是发现自己居然搬了三次都带着一个坏掉的电饭锅。","哈哈，今晚总算把它扔了。"],
};
async function play(name, cfg) {
  const h = await harness.create({token:randomUUID(),page:true,nodeArgs:realBridgeArgs(cfg)});
  try {
    const page = h.page;
    await page.evaluate(async c => { await saveModelConfig(c); },cfg);
    // Check the actual outgoing history without storing system messages or headers.
    const endpoint = cfg.provider === "openai-oauth" ? "/api/openai-oauth/chat/completions" : "/api/chat/completions";
    let history;
    page.on("request", req => {
      if (new URL(req.url()).pathname !== endpoint || req.method() !== "POST") return;
      const {messages} = req.postDataJSON();
      const users = messages.filter(m => m.role === "user");
      if (users.length) history = {users, assistants:messages.filter(m => m.role === "assistant")};
    });
    const replies = page.locator("#bThread .b-msg.ai");
    for (const [i,user] of scenes[name].entries()) {
      history = null;
      const count = await replies.count();
      await page.locator("#bInput").fill(user);
      await page.evaluate(() => send());
      await replies.nth(count).waitFor({timeout:10000});
      const reply = (await replies.last().innerText()).trim();
      if (!reply || /调用模型失败|请求失败|模型调用失败/.test(reply)) throw Error(name+" model unavailable");
      if (!history || history.assistants.length < i ||
          !scenes[name].slice(0,i+1).every(text => history.users.some(m => JSON.stringify(m.content).includes(text)))) {
        throw Error(name+" missing dialogue history on turn "+(i+1));
      }
      console.log(JSON.stringify({provider:cfg.provider||"openai",model:cfg.model,name,turn:i+1,user,reply}));
    }
  } finally { await h.close(); }
}
async function main() {
  const cfg = modelCfg();
  if (!cfg) throw Error("Real model configuration required");
  const queue = process.argv.length>2 ? process.argv.slice(2) : Object.keys(scenes);
  if (queue.some(k=>!Object.hasOwn(scenes,k))) throw Error("Unknown scene");
  const failures = [];
  async function worker() {
    while (queue.length) {
      const name = queue.shift();
      try { await play(name,cfg); }
      catch (error) {
        failures.push(name);
        console.error(name, (cfg.key ? error.message.replaceAll(cfg.key,"[redacted]") : error.message).split("\n")[0].slice(0,150));
        queue.length = 0;
      }
    }
  }
  await Promise.all(Array.from({length:3},worker));
  if (failures.length) throw Error("Incomplete run: "+failures.join(", "));
}
main().catch(e=>{console.error(e.message.slice(0,150));process.exitCode=1;});
