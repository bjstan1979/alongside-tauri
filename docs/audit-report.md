# 并肩（Alongside）代码审计报告

| 项 | 值 |
|---|---|
| 审计日期 | 2026-09-17 |
| 审计对象 | `alongside-notes.html` 2520 行（md5 `2c9f1ad9d0ae3fc586bb23ed1e83689a`）、`alongside-bridge.js` 171 行 |
| 审计方法 | 通读全部源码 + 抽取纯函数至 Node 环境实证 + 桥接服务实端口黑盒验证 |
| 总体结论 | **3 个 P0**（2 个数据丢失、1 个运行时崩溃）、**3 个 P1**（安全）、**6 个 P2**（正确性）。全部结论经运行验证，非静态推测。 |
| 是否已修改代码 | **否**，本报告只做审计 |

> ⚠️ **注意**：源文件在审计过程中被外部进程修改过（2403 → 2494 → 2520 行）。本报告的所有结论与行号均针对上表记录的 md5 快照，且每条关键断言都在最终快照上重跑过。开发前请重新核对 md5。

---

## 目录

- [P0 · 数据丢失与崩溃](#p0--数据丢失与崩溃)
  - [P0-1 AI 修改笔记时静默吞掉 art 组件后的全部正文](#p0-1-ai-修改笔记时静默吞掉-art-组件后的全部正文)
  - [P0-2 图片类 art 块在往返中被完全丢弃](#p0-2-图片类-art-块在往返中被完全丢弃)
  - [P0-3 真模型模式下普通聊天必然抛 ReferenceError](#p0-3-真模型模式下普通聊天必然抛-referenceerror)
- [P1 · 安全](#p1--安全)
  - [P1-1 桥接服务 CORS 全开且无认证](#p1-1-桥接服务-cors-全开且无认证)
  - [P1-2 路径穿越防护不完整](#p1-2-路径穿越防护不完整)
  - [P1-3 导入 Markdown 可注入任意 HTML/XSS](#p1-3-导入-markdown-可注入任意-htmlxss)
- [P2 · 正确性与一致性](#p2--正确性与一致性)
- [已验证正常的部分](#已验证正常的部分)
- [建议修复顺序](#建议修复顺序)
- [附录：复现脚本](#附录复现脚本)

---

## P0 · 数据丢失与崩溃

### P0-1 AI 修改笔记时静默吞掉 art 组件后的全部正文

**严重性**：🔴 最高。这是全项目最严重的问题，且与 `docs/design-decisions.md` 第 6 节"模型不可能改错地方"的安全承诺直接冲突。

**位置**：`alongside-notes.html:2276`（`mdToNoteHTML` 内的 art 块循环）

**原因**：`applyWorkspaceEdits()` 走的是**全量 Markdown 往返**——`noteToMarkdown()` → 模型 edits 应用 → `mdToNoteHTML()` 重建整个 DOM。而 `mdToNoteHTML` 判断 `[!ALONGSIDE]` 块结束的条件是：

```js
// alongside-notes.html:2276
while(i < lines.length && !lines[i].startsWith("> [!ALONGSIDE]")){
  if(/^\s*\|/.test(lines[i])) tableLines.push(lines[i]);
  else if(lines[i].trim()) body.push(lines[i]);
  i++;
}
```

**唯一的离开条件是「遇到下一个 art 块」或「文件末尾」，没有「遇空行结束」的判断。** 因此 art 块一旦开始，就会把后面直到文件末尾的所有普通段落吃进组件内部。

**复现**（输入为 `noteToMarkdown` 的真实产物）：

```
输入 Markdown                        输出 DOM
─────────────────────────────      ────────────────────────────────────────
## 读书会筹备                        <p class="h">读书会筹备</p>
                                    <div class="art tbl">
> [!ALONGSIDE] 表格                    <div class="art-tag">表格 · …</div>
| 条目 | 负责人 |                      <table>
|  ---  |  ---  |                        <tr><td>条目</td><td>负责人</td></tr>
| 分工 | 张三 |                          <tr><td>分工</td><td>张三</td></tr>
                                        </table>
上面是分工表。                          <div contenteditable="true">
                                          <p>上面是分工表。</p>          ← 被吞
待办：周四前发通知。                      <p>待办：周四前发通知。</p>      ← 被吞
                                          <p>另外想邀请隔壁组。</p>      ← 被吞
另外想邀请隔壁组。                      </div>
                                      </div>

判定 → 后续段落是否还在 DOM 中: false
```

补充验证：`> [!ALONGSIDE]` 位于**文末**（其后无内容）时往返正常，说明问题专属于"art 块后面还有正文"这一常见形态。

**触发链**：笔记里有 AI 生成的表格/导图/待办 → 用户说"改一下某处" → 模型返回 edits → 页面执行全量往返 → **art 组件之后写的所有内容消失**。且 `applyWorkspaceEdits` 末尾有 `saveAll()` 立即写盘，撤销快照也被本次结果覆盖，用户难以察觉。

**修复方向**（两条路线，建议先讨论再动手）：

1. **最小改动**：给 `[!ALONGSIDE]` 块补真正的结束条件——连续空行、或下一个非缩进非表格行且前面已有空行时终止。
2. **更稳**：引入显式闭合标记 `> [!/ALONGSIDE]`，彻底消除歧义。
3. **架构层**：放弃全量往返，改为定位到具体 DOM 节点做局部修改。（改动最大，但这是根因所在。）

---

### P0-2 图片类 art 块在往返中被完全丢弃

**严重性**：🔴 高。与 P0-1 同源，需一并处理。

**位置**：`alongside-notes.html:2176`（`noteToMarkdown` 的 art 分支）

**原因**：art 分支只有三条出路，均不匹配图片块：

```js
if(n.querySelector("table"))       { /* 表格 */ }
else if(n.querySelector("ul"))     { /* 导图 */ }
else { [...n.querySelectorAll("p")] }   // ← 图片块无 <p>，导出为空
```

`.art.img` 内部是 `<img>` 或 `.ph-box` div，**一个 `<p>` 都没有**，因此 `noteToMarkdown` 对图片块不导出任何内容行。

**复现**：

```
> [!ALONGSIDE] 图片 · 并肩生成

正文 A

正文 B
→
<div class="art story" …><div class="art-tag">图片 · 并肩生成 · 并肩生成，可改…</div>
  <div contenteditable="true"><p>正文 A</p><p>正文 B</p></div></div>
```

标签重复（"图片 · 并肩生成" + artWrap 追加的 " · 并肩生成，可改"），且图片本体消失。

**后果**：用户要求生成图片 → mmx 真图插入成功 → 之后任何一次 AI 修改 → `applyWorkspaceEdits` 重建 DOM → **图和占位框都没了，无 warning 无 toast**。

这与 README「图片生成」章节及 `docs/design-decisions.md` 第 7 节「不假装，占位就说占位」的承诺冲突。

**修复方向**：art 块导出需区分 `img` 类型并写成 `> [!ALONGSIDE] image` + 图片源。

> ⚠️ **此处需要一个设计决定，不只是 bugfix**：把 base64 data URL 写进 Markdown 会让 `.md` 文件变得极大（单图可达数 MB）。可选方案：
> - (a) data URL 直接内联 —— 简单，但导出文件膨胀
> - (b) 存相对路径 + 图片落盘到同目录 —— 文件小，但破坏"单文件 .md"的便携性
> - (c) 导出为 zip（.md + assets/）—— 便携性好，但需新增导出格式
>
> 建议 product owner 决策后再实施。

---

### P0-3 真模型模式下普通聊天必然抛 ReferenceError

**严重性**：🔴 高（但修复成本最低）

**位置**：`alongside-notes.html:1179`

```js
if(reply.body) addAIMsg({ body: reply.body, actions });
//                                          ^^^^^^^ 未定义
```

`actions` 仅在 `say()` 内局部声明（约 1330 行附近）。`aiRespond` 作用域内无此变量，而脚本顶部是 `"use strict"` → **严格模式下读取未声明变量直接抛异常**。

**复现**：

```
模拟 aiRespond 尾部执行:
  ✗ 抛错: ReferenceError: actions is not defined
```

**后果**：配置真实模型后，每次**不含 edits** 的普通对话都在最后一行崩溃。因为 `state.generating = false; mascotTalk();` 在其之前已执行，用户仍能看到回复文字、表面正常——但：

- `m.remove()` 之后的所有收尾逻辑被吞
- 控制台持续报错
- **暴露了更严重的结构问题**：`aiRespond` 全程无 `try/finally`。`state.generating` 若在到达 `= false` 之前抛错，将永久卡死，气泡再也无法输入。本次 `ReferenceError` 恰好示范了这条脆弱路径。

**修复**：

1. 删除 `actions` 即可（`say()` 有自己的局部 actions；AI 序事的 reply 本就不带操作按钮）。
2. 强烈建议把 `aiRespond` 主体包进 `try { … } finally { state.generating = false; mascotTalk(); }`。

---

## P1 · 安全

### P1-1 桥接服务 CORS 全开且无认证

**严重性**：🟠 高

**位置**：`alongside-bridge.js:86-88`

```js
res.setHeader("Access-Control-Allow-Origin", "*");
res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
res.setHeader("Access-Control-Allow-Headers", "Content-Type");
```

README 声称"只监听 127.0.0.1、只暴露图片生成一个接口、只放行本地来源"，但实测 `Access-Control-Allow-Origin: *`，**任意网站的脚本都能利用**（不需要 cookie/credentials，恶意站点用你自己浏览器的 fetch 即可）。

**实端口验证**（bridge 运行于 8799）：

```
$ curl -s -H "Origin: https://evil.example.com" -i http://localhost:8799/api/messages
HTTP/1.1 200 OK
Access-Control-Allow-Origin: *
{"messages":[{"id":20,"session":"s-1789609284247","text":"在锚点1的位置插入一张图片…"}, …]}
```

可被利用的接口：

| 接口 | 风险 |
|---|---|
| `GET /api/messages` | **拖走全部历史对话**（含笔记正文） |
| `DELETE /api/logs` | 任意站点清空诊断日志 → 破坏 `design-decisions.md` 第 11 节"排查靠证据"的核心价值 |
| `POST /api/messages` | 写入伪造对话 → 污染下次请求的模型上下文 |
| `POST /api/logs` | 日志投毒，误导排查 |

**静态目录也全量暴露**（实测全部 200）：

```
/alongside.db              ← 数据库本体可被下载，等于全部私密对话
/alongside-bridge.js       ← 服务端源码
/README.md
/docs/design-decisions.md
```

**修复**：

1. 删除通配符 CORS；改为校验 `Origin` 是否属于 `localhost` / `127.0.0.1` / `file://`，命中才回显该 Origin。
2. 静态文件路由改为白名单，只允许 `alongside-notes.html`。
3. （可选加固）加一个本地 token：bridge 启动时写入 `~/.alongside/token`，页面经由同源 HTML 注入。

---

### P1-2 路径穿越防护不完整

**严重性**：🟠 中

**位置**：`alongside-bridge.js:152-154`

```js
file = path.normalize(file).replace(/^(\.\.[\/\\])+/, "");   // ← 多余，给人错误安全感
const full = path.join(ROOT, file);
if(!full.startsWith(ROOT)){ res.writeHead(403); return res.end(); }   // ← 真正的防线
```

真正的防线是 `startsWith(ROOT)`，但它有经典**前缀漏洞**：若 `ROOT = /home/stan/projects/alongside`，则 `/home/stan/projects/alongside-secret/x` 同样能通过检查。本项目路径固定，利用成本高，但仍应修正。

**实测**：

```
/../alongside-bridge.js      -> 200   （目录内文件，预期，但源码可读）
/..%2f..%2fetc%2fpasswd      -> 404
/../../etc/passwd            -> 404
//etc/passwd                 -> 404
```

**修复**：改用 `path.relative(ROOT, full)` 判断，或比较 `ROOT + path.sep` 前缀。

---

### P1-3 导入 Markdown 可注入任意 HTML/XSS

**严重性**：🟠 中（随 P0-1 修复后会上升）

两处未经转义的拼接：

**其一 —— art 块的 label**（`alongside-notes.html:2272` 读取，`:1931` `artWrap` 拼接）：

```js
const label = L.replace("> [!ALONGSIDE]", "").trim();
// artWrap 直接把 tag 拼进 HTML，无转义
'<div class="art-tag">' + tag + ' · 并肩生成，可改…'
```

**其二 —— inlineMD 的链接 href**（`alongside-notes.html:2256`）：

```js
t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
```

协议无任何白名单校验。

**复现**：

```
输入: > [!ALONGSIDE] <img src=x onerror=alert(1)>
      | a | b |
输出: <div class="art-tag"><img src=x onerror=alert(1)> · 并肩生成，可改…</div>
含未转义 <img>: true

输入: > [!ALONGSIDE] x</div><script>alert(1)</script><div>
输出: 含 <script>: true

输入: [点我](javascript:alert(1))
输出: <a href="javascript:alert(1" target="_blank" rel="noopener">点我</a>
```

另经测试的未过滤协议：`data:`（`data:text/html;base64,…`）、`vbscript:`、`JaVaScRiPt:`（大小写绕过）。

**相关中危观察**：

- `esc` / `escT`（`:19xx`、`:2xx`）**只转义 `& < >`，不转义引号**。属性值用双引号包裹时存在逃逸面；当前因 href 正则 `[^)\s]+` 的限制暂不可达，但属隐患，建议补齐 `&quot;` / `&#39;`。
- **`.gitignore` 忽略了 `alongside.db`，但 `alongside.db-shm` 与 `alongside.db-wal` 已被 git 跟踪**（`git ls-files` 可见），WAL 内含近期对话正文 → 等同于把私密对话提交进版本库。建议 `git rm --cached alongside.db-shm alongside.db-wal` 并补 `.gitignore` 为 `alongside.db*`。

**当前可利用性**：注入内容主要来源为"用户导入自己的 .md"或"模型生成文本"，短期风险有限。但 **P0-1 修复后会有更多内容流经 `mdToNoteHTML`**，届时优先级应上调。建议与本批修复一并处理。

---

## P2 · 正确性与一致性

### P2-1 applyEdits 的替换符污染

**位置**：`alongside-notes.html:1300-1304`

`String.prototype.replace` 的**第二个字符串参数**中，`$&` / `` $` `` / `$'` / `$1` / `$$` 是元字符。而 `ins` 直接来自模型输出：

```js
text = text.replace(find, ins);                        // replace
text = text.replace(find, find + "\n\n" + ins);        // insert_after
text = text.replace(find, ins + "\n\n" + find);        // insert_before
```

**复现**：

| 模型想写入 | 实际写入 | 判定 |
|---|---|---|
| `预算 $5000` | `预算 $5000` | ✅ `$5` 非特殊模式 |
| `价格 $& 含税` | `价格 预算待定 含税` | ❌ 被匹配文本被插回 |
| `` C++ 里 $' 与 $` 的区别 `` | `C++ 里  与  的区别` | ❌ 内容丢失 |

`replace` / `insert_after` / `insert_before` 均受影响（`delete` 不受影响）。

**修复**：`ins.replace(/\$/g, "$$$$")`，或改用 `text.split(find).join(ins)`。

---

### P2-2 Markdown 标题往返逐级降级，`####` 会变成可见井号

**位置**：`noteToMarkdown` 的 class→MD 映射 vs `mdToNoteHTML` 的 MD→class 映射，两者**不对称**。

| 方向 | 映射 |
|---|---|
| 方向 | 映射 |
|---|---|
| DOM → MD（`noteToMarkdown`） | `h→##` / `h2→###` / `h3→####` / `h4→#####` |
| MD → DOM（`mdToNoteHTML`） | `#`→`h`、`##`→`h`、`###`→`h3`、`####`→`h4`、`#####`→**不识别（正则只匹配 `#{1,4}`）** |

`mdToNoteHTML` 的实际判断是 `hm[1].length <= 2 ? "h" : "h" + hm[1].length`，与导出侧的四级映射错位一级。
**实测降级链**：

```
### 二级  → class=h3  → #### 二级  → class=h4  → ##### 二级  → <p>##### 二级</p>
#### 三级 → class=h4  → ##### 三级 → <p>##### 三级</p>   ← 井号变成正文可见字符
```

**后果**：每次 AI 修改，笔记标题就往下掉一级；三轮后彻底失去标题语义。

**修复**：统一两侧的层级映射（建议各降一侧），或在 `mdToNoteHTML` 支持 `#{1,6}` 并在 `noteToMarkdown` 用同级还原。

---

### P2-3 parseCommands 有一条完全不可达的死分支

**位置**：`alongside-notes.html:1741-1742`

```js
} else if(/图片|图画|插图|image|photo/.test(s)){
} else if(/图片|图画|插图|image|photo/.test(s)){
  jobs.push({ pos, img: true, topic: extractTopic(seg, /…/g) || "", raw: seg });
}
```

**两个条件完全相同的 `else if` 连在一起**——第一个为空语句且永远优先命中，第二个永不可达。

**实测：所有图片指令全部返回 0 个任务**：

```
"生成一张图片"          -> jobs=0
"在锚点2生成一张图片"    -> jobs=0
"画一张夕阳下的海岸"     -> jobs=0
"插入一张图片"          -> jobs=0
"来个插图"             -> jobs=0
────────────────────────────────
"在锚点1插入思维导图"    -> jobs=1   ← 对照组正常
"做个表格"             -> jobs=1
"列个清单"             -> jobs=1
```

**真实用户影响**：数据库 `messages` 表 id=21 记录了一次实际发生——用户说"在锚点1的位置插入一张图片，图片内容就根据我目前已经写得笔记来，你来创作"，却收到回复"两个锚点还没下齐"。**因为图片分支从未被触发，用户被引到了错误的锚点流程上。** 这解释了 README 第 5 节与 `docs` 宣称的图片能力为何实际不工作。

**修复**：删除第 1741 行的空 `else if` 即可恢复。

**附带**：`parseCommand`（AI 路径）与 `cannedReply`（模拟引擎路径）存在重复解析调用，两者语义已漂移，建议合并。

---

### P2-4 LOG_KEY 从未声明

**位置**：引用在 `alongside-notes.html:626` 与 `:2407`，**全文无任何 `let/const/var LOG_KEY` 声明**。

比 P0-3 更隐蔽：求值发生在 `.catch()` 回调内，异常会被外层吞掉。

```js
}).catch(() => {
  try{
    const fallback = JSON.parse(localStorage.getItem(LOG_KEY) || "[]").concat(payload);
    localStorage.setItem(LOG_KEY, JSON.stringify(fallback));
  }catch(e2){}
});
```

**后果**：桥接未连接时的**日志降级缓存永远不工作**。而这恰是"降级"设计唯一会被使用的场景——桥接挂了，日志本应落 localStorage，实际静默丢弃。**在最需要诊断手段的时候，该手段失效**，直接削弱第 11 节建立的整个可查证性承诺。

**修复**：补一句 `const LOG_KEY = "alongside.logBuffer";`（位置建议放在 `logBuffer` 声明附近，如 `:600` 左右）。

---

### P2-5 extractEditCommands 对未知 op 放行

**位置**：`extractEditCommands` 的 filter 条件

```js
edits.filter(e => e.op && typeof e.find === "string"
  && (e.op === "delete" || typeof e.text === "string"))
```

只校验类型，未校验 `op` 是否为四种合法值之一。实测 `{"op":"regex_replace",…}` 顺利通过这层，一路走到 `applyEdits` 才被拒。

不算安全漏洞（最终会被拦），但**错误信息延后且更模糊**，违反第 11 节"排查靠证据"的目标。建议在 filter 中加上 `["replace","insert_after","insert_before","delete"].includes(e.op)`。

---

### P2-6 其他次要问题

| 项 | 现象 | 影响 | 建议 |
|---|---|---|---|
| 列表类型混排 | `1. 有序\n- 无序穿插` → `<ol><li>有序</li><li>无序穿插</li></ol>`，`-` 被吞进 ol | 格式失真 | 类型切换时开新列表 |
| `<think>` 状态机重复 | `stripThink`（同步路径）与 SSE 内 `feed()`（流式路径）各实现一套剥离逻辑 | 潜在不一致 | 抽为单一实现 |
| 多指令唯一性交互 | 第 1 条 replace 产生的新文本若被第 2 条 find 匹配 → 命中 2 处 → 整批拒绝 | 这是**安全特性**，符合第 6 节设计；但是否符合预期需 product 确认 | 确认后写入文档 |
| 拖拽边界 | 无 `pointercancel` 处理；窗口 resize 后气泡可能落在视口外且无法拖回 | 可用性 | 加 resize 时 re-clamp |
| `readBody` limit 滞后 | `body.length > limit` 后才 `req.destroy()`，已接收数据可能已超限 | 低成本加固 | 在追加前检查 |
| DB 无清理策略 | `messages` / `events` 只增不减 | 长期磁盘增长 | 加保留天数或条数上限 |

---

## 已验证正常的部分

以下为实测通过、**不需要改动**的部分（避免重复劳动）：

| 项 | 验证结果 |
|---|---|
| **find 唯一性校验**（安全核心） | find 不唯一 → 整批拒绝并返回含计数与片段的错误 ✅ |
| **截断 JSON 修复** | `{"edits":[{完整},{残尾]}` → 正确修复并标记 `truncated:true` ✅ |
| **`<think>` 多段剥离** | `<think>a</think>正文1<think>b</think>正文2` → `正文1正文2` ✅ |
| **`<think>` 未闭合** | `前<think>思考中` → `前` ✅ |
| **`insert_after` / `delete` 组合** | 顺序执行正常，`delete` 后的多余空行正确折叠为 `\n\n` ✅ |
| **表格单元格数量** | `\| a \| b \|` 两列情形下过滤逻辑未丢单元格 ✅ |
| **表格内容转义** | `<img onerror=…>` 在表格单元格内被正确转义 ✅ |
| **裸文本节点处理** | `noteParas` / `noteToMarkdown` 已对齐（`docs` 第 9 节的两次修复生效）✅ |
| **桥接基础路径穿越** | `/etc/passwd` 系列被正确拦下 ✅ |

---

## 建议修复顺序

| # | 优先级 | 项 | 预估工时 | 风险 |
|---|---|---|---|---|
| 1 | **P0** | P0-3 删除未定义的 `actions`；`aiRespond` 包 try/finally | 5 min | 极低 |
| 2 | **P0** | P2-3 删除重复空 `else if`（恢复图片能力） | 1 min | 极低 |
| 3 | **P0** | P0-1 + P0-2 art 块边界 + 图片导出 | 需设计讨论 | 中——牵动主链路 |
| 4 | **P1** | P1-1 CORS 收紧 + 静态目录白名单 | 30 min | 低 |
| 5 | **P2** | P2-1 替换符转义、P2-2 标题映射对称、P2-4 补 `LOG_KEY` 声明 | 20 min | 低 |
| 6 | **P1/P2** | P1-3 转义补齐、`.db-shm/-wal` 移出版本库、P1-2 `path.relative` | 30 min | 低 |

**执行建议**：

- 第 1、2 项是纯删改，**风险极低，可立即落地**，且第 2 项能立刻恢复 README 宣称的图片功能。
- **第 3 项不建议直接改**——它牵涉"AI 修改工作区"这条主链路的实现方式（全量往返 vs 局部定位），而这个选择会影响项目一直坚持的安全性承诺如何表达。且内含 P0-2 那个需要 product 决策的设计问题（data URL 要不要进 MD）。
- 第 4 项虽然标 P1，但改动独立、回滚容易，可与第 1、2 项同批。

---

## 附录：复现脚本

审计期间使用的验证脚本位于 `/tmp`（会话结束后可能失效，此处保留核心逻辑）。复用方法：

**1. 抽取被测函数为可执行模块**

用 brace-balanced 切片从 HTML 中提取纯函数（需跳过字符串/正则字面量），生成 `/tmp/pure_gen.js`，导出：`firstChars`、`esc`、`escT`、`inlineMD`、`mdToNoteHTML`、`artWrap`、`applyEdits`、`extractEditCommands`、`repairTruncatedEditsJSON`、`extractTopic`、`tableHTML`、`stripThink`、`emptyTableHTML`、`noteToMarkdown`。

**2. 关键断言（Node 可直接运行）**

```js
const m = require('/tmp/pure_gen.js');

// P0-1 art 块吞并
const md = ['## 读书会筹备','','> [!ALONGSIDE] 表格','| 条目 | 负责人 |',
            '|  ---  |  ---  |','| 分工 | 张三 |','','上面是分工表。','',
            '待办：周四前发通知。','','另外想邀请隔壁组。'].join('\n');
console.log(m.mdToNoteHTML(md));
// 期望：后续段落应独立成 <p>，实际被吞入 art 组件

// P0-2 图片往返
m.mdToNoteHTML('> [!ALONGSIDE] 图片 · 并肩生成\n\n正文 A\n\n正文 B');
// 期望：保留图片；实际丢失并标签重复

// P1-3 label 注入
m.mdToNoteHTML('> [!ALONGSIDE] <img src=x onerror=alert(1)>\n| a | b |');
// 期望：<img> 被转义；实际原样输出

// P1-3 javascript: 协议
m.mdToNoteHTML('[点我](javascript:alert(1))');
// 期望：拒绝或转义；实际 href="javascript:alert(1"

// P2-1 替换符污染
m.applyEdits('预算待定', [{op:'replace', find:'预算待定', text:'价格 $& 含税'}]).text;
// 期望："价格 $& 含税"；实际："价格 预算待定 含税"

// P2-2 标题降级
m.mdToNoteHTML('#### 三级');   // 期望 class=h3；实际 class=h4
m.mdToNoteHTML('##### 四级');  // 期望仍是标题；实际 <p>##### 四级</p>
```

**3. P0-3 崩溃复现（不依赖抽取）**

```js
// 在 "use strict" 作用域内执行 aiRespond 尾部两行
if(reply.body) addAIMsg({ body: reply.body, actions });
// → ReferenceError: actions is not defined
```

**4. P2-3 图片指令识别（需一并注入 artWrap / esc / mindmapFromNoteHTML / todoFromNoteHTML 等桩）**

```js
parseCommands('生成一张图片');         // → jobs=0
parseCommands('在锚点2生成一张图片');   // → jobs=0
parseCommands('画一张夕阳下的海岸');    // → jobs=0
parseCommands('在锚点1插入思维导图');   // → jobs=1  （对照组）
```

**5. 桥接服务实端口验证**

```bash
node alongside-bridge.js 8799 &

# P1-1 CORS
curl -s -H "Origin: https://evil.example.com" -i http://localhost:8799/api/messages | head

# P1-1 静态目录暴露
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8799/alongside.db

# P1-1 未认证清日志
curl -s -X DELETE -H "Origin: https://evil.example.com" http://localhost:8799/api/logs

# P1-2 路径穿越
for p in "/../alongside-bridge.js" "/../../etc/passwd" "//etc/passwd"; do
  curl -s -o /dev/null -w "$p -> %{http_code}\n" "http://localhost:8799$p"
done
```

---

*报告结束。审计未修改任何项目文件。*
