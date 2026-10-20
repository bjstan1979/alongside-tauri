'use strict';
const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
/* 笔记写作密度（2026-10-04，用户实测选定）。
   这套提示不是拍脑袋写的：四版对照实验（同一真实页面、同一模型 glm-5.3-flash）得出
   无约束 2326 字 / 形容词式 1485 / 操作式 1664 / 硬预算 1167，用户选定硬预算版。
   定稿在硬预算版基础上加了两条必要收紧，理由见 src/host/prompts.js 的注释：
   1) “不得因为要写短就重新分节”——硬预算版实测把原有五节重排成三节；
   2) 预算落在“整页”而非“每节”——按小节约束几乎无效（长页每节本来就不到 1200 字）。
   本测试锁住这几条不变量，防止后续改动把实测结论悄悄改回去。 */
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path');
const ROOT=path.resolve(HERE,'..');
const prompts=fs.readFileSync(path.join(ROOT,'src/host/prompts.js'),'utf8');
const tools=fs.readFileSync(path.join(ROOT,'src/host/tools.js'),'utf8');

/* 从源码里取 DENSITY_PROMPT 的每一条原文 */
function densityLines(){
  const block=prompts.match(/const DENSITY_PROMPT = \[([\s\S]*?)\];/);
  assert.ok(block,'prompts.js 必须保留 DENSITY_PROMPT 常量');
  return [...block[1].matchAll(/"([^"]+)"/g)].map(m=>m[1]);
}

test('写作密度规则进入系统提示，且预算落在整页而不是每小节',()=>{
  const lines=densityLines(),text=lines.join('\n');
  // 接入点：DENSITY_PROMPT 必须真的拼进 buildSystemPrompt，否则是个死常量
  assert.match(prompts,/OPS_PROMPT\.join\("\\n"\)\s*\+\s*"\\n"\s*\+\s*DENSITY_PROMPT\.join/, 'DENSITY_PROMPT 必须接入 buildSystemPrompt');
  // 整页约束（实测：按小节约束 2248 字几乎无效，整页 1200 字降到 1167）
  assert.match(text,/整页默认控制在 \d+ 字以内/, '必须有整页字数预算');
  assert.doesNotMatch(text,/每节默认控制在/, '不得退回按小节控制（实测无效）');
  assert.match(text,/含所有小节与标题/,'预算口径要写明覆盖标题与小节');
});

test('密度规则写明“砍什么/留什么”，而不是只喊“精炼”',()=>{
  const text=densityLines().join('\n');
  assert.match(text,/与事实无关的铺垫|气氛描写/,'必须写明砍与事实无关的铺垫与气氛描写');
  assert.match(text,/重复的?表达/,'必须写明合并重复表达');
  // 不得把删减变成“少说”：事实类内容必须保留
  assert.match(text,/必须保留/,'必须显式要求保留具体事实');
  assert.match(text,/人名|数字|日期/,'必须点名保留人名/数字/日期这类不可丢的内容');
  assert.match(text,/原句/,'必须保留最能说明问题的原句');
});

test('密度规则不得越权成对 agent 身份的裁剪（用户 2026-10-04 纠正）',()=>{
  const text=densityLines().join('\n');
  // 早期版本把“每节末尾的感想式点评”列为优先删项——那是在删陪伴者自己的声音。
  // 篇幅规则只管篇幅：点评、解读、关切都必须照写。
  assert.doesNotMatch(text,/妙处在于/, '不得点名要求删除感想式点评（那是 agent 的声音）');
  assert.doesNotMatch(text,/感想式点评/, '不得把点评列为删减对象');
  assert.match(text,/你的解读、看法、关切照写/, '必须显式声明解读与关切不因篇幅而删');
  assert.match(text,/你的声音，不是冗余/,'必须把点评与冗余区分开');
  // 并且要给出篇幅不够时该动什么，避免“不能删点评”被读成“不许缩短”
  assert.match(text,/篇幅不够时依次收紧/,'必须仍给出可执行的裁剪顺序');
});

test('明确禁止“为了写短就重新分节或搬动结构”',()=>{
  const text=densityLines().join('\n');
  // 实测：硬预算版把原有五节重排成三节，与既有约定“不因篇幅长自动切割、搬移旧页”冲突
  assert.match(text,/不得因为要写短就重新分节/,'必须禁止为省字数重排结构');
  assert.match(text,/合并或搬动/,'必须覆盖合并与搬动');
  // 与 new_page 描述里的既有约定保持同一口径
  assert.match(tools,/不能仅因篇幅长就自动切割、搬移或删减已有正文/,'new_page 描述应保留同口径约定');
});

test('只约束篇幅，不越权决定写不写、写哪一节',()=>{
  const text=densityLines().join('\n');
  // 越权会让密度规则变成对内容取舍的隐性否决——用户明确要求的展开必须仍能突破预算
  assert.match(text,/只约束篇幅/,'必须声明只管篇幅');
  assert.match(text,/用户本轮的要求|本篇写作约定/, '必须让用户要求与本篇约定优先');
  assert.match(text,/以那些为准|以用户要求为准/,'必须给用户要求留出覆盖空间');
  // “说多少自己的看法”也是 agent 的判断权，不属于篇幅管辖范围
  assert.match(text,/说多少自己的看法/,'必须把 agent 自己的判断权排除在篇幅规则之外');
});

test('edit_workspace 工具描述里也带一条密度指引（agent 写正文时真正会读的地方）',()=>{
  assert.match(tools,/笔记写作密度/,'edit_workspace 描述应引用密度规则');
  assert.match(tools,/保留具体事实/, '工具描述里要点明保留事实');
});

test('多页编辑提示包含明确的完成与停止条件，避免回到已完成页面循环',()=>{
  assert.match(prompts,/已经成功 edit_workspace 后就标记为已完成/);
  assert.match(prompts,/所有目标页都成功处理后立即停止调用工具/);
  assert.match(tools,/一页本轮成功edit_workspace后即标记完成/);
  assert.match(tools,/完成用户明确的全部目标页后立即停止工具/);
});

test('聊天语气里的“篇幅随需要”已被改写，避免与笔记密度规则冲突',()=>{
  // 原句“篇幅和表达形式随当前需要而定”对笔记写作没有任何约束，是冗长的许可证
  assert.doesNotMatch(prompts,/篇幅和表达形式随当前需要而定/, '旧的无约束措辞必须移除');
  assert.match(prompts,/聊天回复的篇幅随当前需要而定/, '应限定为聊天回复，笔记走密度规则');
});
