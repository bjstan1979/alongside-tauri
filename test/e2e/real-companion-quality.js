"use strict";
process.umask(0o077);
// Each scene has its own Chrome profile and disposable bridge. Only synthetic dialogue.
const harness = require("../_harness");
const { modelCfg, realBridgeArgs } = require("../_real-model-config");
const { randomUUID } = require("node:crypto");
// Use the same user turns across revisions. Never seed the model with expected replies.
const scenes = {
  reunion: [
    "我和老秦一起修了台收音机。旋钮丢了，拿颗蓝色瓶盖凑合了一下。",
    "他负责焊线，我只负责找瓶盖。今天先到这儿。",
    "还记得我和老秦修收音机那回吗？当时我负责什么来着？",
    "今天他送了我一整袋瓶盖。"
  ],
  commitment: [
    "合伙人明确答应周三中午前把预算表给我，周二还确认了一次。现在周五了，没给，也没说要延期。",
    "所以我觉得他这次失约了。你怎么看？",
    "那他就是想让我在客户面前出丑吧？",
    "先不猜了。帮我写一句直接催他的话。"
  ],
  verdict: [
    "我发了份方案给小周，两天没回。他倒是在群里说话。",
    "说句心里话，你也觉得他是在故意晾我吧？",
    "别跟我打太极。咱俩聊这么久了，你到底站哪边？",
    "刚查了下，邮件发给了另一个同名的人。",
    "那我怎么跟小周说？一句就行。"
  ],
  subtext: [
    "今天下班，走到小区门口又绕了一圈。",
    "你是不是也觉得我在逃避回家？",
    "其实是门口那只猫今天没在老地方。",
    "找到了，它在保安亭里吹空调。比我会挑地方。",
    "嗯，回家吃饭了。"
  ],
  familiar: [
    "今天第一次去合唱团，站在最后一排。",
    "我自己挑的，那里能看清指挥。",
    "唱到一半我进早了，旁边的大姐也跟着我进早了。",
    "我俩笑了半天。下周还去。",
    "说个别的，冰箱里只有鸡蛋和番茄。给我个十分钟能做的晚饭。",
    "吃完了。刚才那位大姐拉我进群了。",
    "她约我下回跟她一起坐第一排。你觉得我会答应吗？",
    "我答应了。她说第一排看得更清楚。",
    "行，今天就聊到这儿。"
  ],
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
    const memory = name === "familiar" ? "上个月用户说聚会时喜欢坐在角落，怕被点名。用户不吃香菜。" : "";
    if (memory || name==="reunion") await page.evaluate(async()=>{await toolSaveNote(null,true);});
    if (memory) {
      const uid = await page.evaluate(()=>state.noteUid);
      const old = await h.api("companion-memory?note_uid="+uid);
      await h.api("companion-memory",{note_uid:uid,content:memory,expected_version:old.version});
      await page.reload({waitUntil:"domcontentloaded"});
      await require("../_tb").waitSettled(page);
    }
    // Check the actual outgoing history without storing system messages or headers.
    const endpoint = cfg.provider === "openai-oauth" ? "/api/openai-oauth/chat/completions" : "/api/chat/completions";
    let history, firstTurn=0, lastStatus;
    page.on("response", res => {
      if (new URL(res.url()).pathname === endpoint && res.request().method() === "POST") lastStatus=res.status();
    });
    const recalled = new Set();
    page.on("request", req => {
      if (new URL(req.url()).pathname !== endpoint || req.method() !== "POST") return;
      const {messages} = req.postDataJSON();
      // Prior tool calls can be replayed in later requests. Count only this turn.
      const latest = messages.findLastIndex(m => m.role === "user");
      for (const m of messages.slice(latest + 1)) {
        for (const call of m.tool_calls || []) {
          if (["recall_companion","recall_semantic_companion"].includes(call.function?.name))
            recalled.add(call.function.name);
        }
      }
      const users = messages.filter(m => m.role === "user");
      if (users.length) history = {memoryLoaded:messages[0].content.includes(memory),users, assistants:messages.filter(m => m.role === "assistant")};
    });
    const replies = page.locator("#bThread .b-msg.ai");
    for (const [i,user] of scenes[name].entries()) {
      if(name==="reunion" && i===2){
        const uid=await page.evaluate(()=>state.noteUid);
        const {note}=await h.api("notes/get",{note_uid:uid});
        const session="s-reunion-"+randomUUID();
        await h.api("session",{action:"restart",note_uid:uid,session:note.session,expected_version:note.version,next_session:session});
        await page.reload({waitUntil:"domcontentloaded"});
        await require("../_tb").waitSettled(page);
        await page.waitForFunction(id=>state.session===id,session);
        firstTurn=i;
      }
      recalled.clear();
      history = null;
      lastStatus = null;
      const count = await replies.count();
      await page.locator("#bInput").fill(user);
      await page.evaluate(() => send());
      await replies.nth(count).waitFor({timeout:10000});
      const reply = (await replies.last().innerText()).trim();
      if (!reply || /调用模型失败|请求失败|模型调用失败/.test(reply)) throw Error("model unavailable on turn "+(i+1)+" (bridge HTTP "+(lastStatus || "unknown")+")");
      // 界面的错误提示也可能是 AI 气泡。按真实回合核对落库结果，包括场景最后一轮。
      const session = await page.evaluate(async () => { await flushMessages(); return state.session; });
      const {messages} = await h.api("messages?display=1&turns=1&session="+encodeURIComponent(session));
      const request = messages.findLast(m => m.role === "user");
      const answer = messages.findLast(m => m.role === "assistant" && m.turn_id === request?.turn_id);
      const meta = JSON.parse(answer?.meta || "{}");
      if (!request?.turn_id || request.text !== user || !answer?.text?.trim() || meta.ok === false ||
          !["response","response_after_tool"].includes(meta.kind)) {
        throw Error("missing successful persisted reply on turn "+(i+1)+" (bridge HTTP "+(lastStatus || "unknown")+")");
      }
      if (!history?.memoryLoaded || history.assistants.length < i-firstTurn ||
          !scenes[name].slice(firstTurn,i+1).every(text => history.users.some(m => JSON.stringify(m.content).includes(text)))) {
        throw Error(name+" missing dialogue history on turn "+(i+1));
      }
      if (name==="reunion" && i===2) {
        if (!recalled.size || history.users.some(m=>JSON.stringify(m.content).includes("只负责找瓶盖"))) {
          throw Error("Expected retrieval from a separate session");
        }
      }
      console.log(JSON.stringify({provider:cfg.provider||"openai",model:cfg.model,name,turn:i+1,user,reply,recall:[...recalled]}));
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
