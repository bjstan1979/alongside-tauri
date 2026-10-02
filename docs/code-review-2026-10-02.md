# 并肩（alongside）代码审查报告

- 日期：2026-10-02
- 范围：工作区全量源码（约 7 万行 JS），排除构建产物 `alongside-host.js` / `alongside-pm.js` / `alongside-md.js`
- 仓库状态：`master` 分支，工作区干净，无待审 PR → 本次为全量审查而非 diff 审查
- 方法：4 个独立子代理分片审查 + 4 轮验证子代理交叉核实，共 20 条候选，其中 14 条被判为误报而剔除
- 指令文件：仓库内无 AGENTS.md / CLAUDE.md，故无规范符合性项

---

## 高危（建议优先修）

### 1. wake 任务的 `writeWake` 未被 await —— 写入逃出事务 + 未处理 rejection 可致桥接进程退出

- 位置：`alongside-tasks.js:265`（调用处）、`alongside-bridge.js:826-846`（定义）、`alongside-pages.js:104-113`（实际写入）
- 触发条件：**仅当 wake 任务带音频**（`cp.wakeAudio` 非空）时触发；纯文本 wakeDraft 路径不受影响

`writeWake` 是 `async` 函数，函数体内有两处 await（`skills.wakeCommands.audio(...)`、`saveDataUrlImage(...)`），
末尾才调用 `pages.appendWake(...)`。而调用处既没有 `await` 也没有 `.catch()`：

```js
// alongside-tasks.js:263-268，位于 BEGIN 与 COMMIT 之间的同步 try 块内
db.exec('BEGIN'); try {
  ensure();
  const ref = t.execution_mode==='wake' ? null : artifact(t,r,report);
  if(t.execution_mode==='wake'){
    if(cp.wakeDraft||cp.wakeAudio?.length){ if(!writeWake) bad('专属页写入不可用。');
      writeWake(t,r,cp.wakeDraft||'',now(),cp.wakeAudio||[]); }   // ← 缺 await / catch
    companion.complete(t,r,report,cp.wakeLog||[]);
  } else companion.notify(t,r,report,ref);
  db.prepare("UPDATE task_runs SET status='completed',...").run(...);
  db.exec('COMMIT');
} catch(e){ db.exec('ROLLBACK'); throw e; }
```

两个后果：

1. **事务逃逸**：执行流不等 writeWake 就继续到 `COMMIT`。writeWake 从 await 处恢复后，`appendWake`
   内部的 `INSERT INTO note_pages`、`UPDATE notes SET wake_page_id=...`、`INSERT note_revisions`
   已经在事务之外以自动提交方式执行，直接违反 `alongside-pages.js:80` 自己声明的契约
   （"Caller owns the transaction with task completion and chat publication."）。
   中途失败会留下「专属页已建但 notes.wake_page_id 未更新」这类半写状态。
2. **进程退出风险**：`alongside-bridge.js:839` 在音频缺失时抛
   `throw Object.assign(new Error('音频文件不存在或已过期：'+a.name),{status:409})`，
   `alongside-pages.js:82-87` 的 `fail()` 同样抛错。这些 rejection 无人接收；
   而全仓（排除 vendor/ 与 docs/ 测试脚本）**没有注册 `process.on('unhandledRejection')` 或
   `uncaughtException` 兜底**，Node 22 默认行为下会让桥接服务进程退出。

修复方向：调用处补 `await`，并把整个 wake 写入纳入同一事务；为 bridge 进程补全局 rejection 兜底。

---

## 中危

### 2. `save_note` 把「笔记不存在」的 404 当成保存成功

- 位置：`src/host/tools.js:414`（判定）、`src/host/workspace.js:391`（404 文案）

```js
// tools.js:414
return { ok: !/^保存(?:失败|冲突)/.test(summary), tool:"save_note", summary };
```

该正则只匹配以「保存失败」/「保存冲突」开头的文案；而 404 分支返回的是

```js
// workspace.js:391
return fail(t("此笔记或此页已不在此工作区（可能来自另一份库，或已被删除）。刷新页面会自动改开库内笔记。"));
```

以「此笔记」开头 → 正则不匹配 → `ok` 被算成 `true`。模型会把失败的保存向用户汇报为成功。
建议：改为依据工具返回的成功/失败标志判定，或把正则扩到全部失败文案。

### 3. `insert_audio` 的错误分支必然抛错，服务端真实错误被吞掉

- 位置：`src/host/tools.js:436-440`

```js
const buf = await res.arrayBuffer();     // body 已消费
if(!res.ok){
  let msg = '生成失败';
  try{ msg = (await res.json()).error || msg; }catch(e){}
  throw new Error(msg);                  // 恒为通用文案
}
```

Fetch 的 body 只能读取一次，`res.arrayBuffer()` 之后 `res.json()` 必定 reject，并被空 `catch` 静默吞掉。
结果是调用方永远拿不到服务端给出的具体失败原因（如配额、鉴权、内容审核），排查困难。

### 4. 重试退避期的 `waitUI` 永不清理

- 位置：`src/host/tool-runner.js:215`、`226`；契约见 `src/host/messages.js:236-240`

```js
const waitUI = ctx.toolUI?.status('模型限流中，正在重试…') || null;   // status() 返回移除函数
```

`messages.js` 的 `status()` 返回 `() => s.remove()`，但这两处拿到返回值后再无调用；
而同函数内 199 行的 `clearWait` 在 207、236 行的成功/失败路径上都被调用了。
结果：429 重试成功后「模型限流中…」这一行永久残留在消息流里。

### 5. 退避等待被中止时漏调 `settleToolCallsStatus`，tool_calls 行永久 pending

- 位置：`src/host/tool-runner.js:217`、`228`

```js
} catch(abortErr){
  if(isGenerationStopped(abortErr)) throw abortErr;   // 未先 settle
  return;
}
```

同一文件的 138、208 行在中止前都显式调用了 `settleToolCallsStatus`。
用户在限流退避等待期间点「停止」，assistant 的 `tool_calls` 行会一直停在 `status=pending`，
刷新前无法恢复一致。

### 6. `update_memory` 在 `new_note` 之后必然失败

- 位置：`src/host/tools.js:561`、`src/host/companion-memory.js:7`、`23`；触发点 `src/host/notes.js:182`

```js
// tools.js:561
const expected = { ...currentMemory(), version: args.expected_version };
```

`currentMemory()` 在 snapshot 为空时返回 `{content:'',version:0}`，**不带 `owner` 字段**；
而 `companion-memory.js:23` 要求 `expected.owner === key`，否则抛
"请先读取当前陪伴者的记忆"。`toolNewNote` 成功路径会调 `invalidateCompanionMemory()` 清空 snapshot，
且 `TOOL_REGISTRY` 中没有任何能重新载入记忆的工具。因此同一工具循环回合内
`new_note` 之后再调 `update_memory` 必定抛错。

### 7. 令牌可被写入任意 origin 的 localStorage

- 位置：`electron/main.js:167`、`electron/preload.js:7-13`

```js
// main.js:167 —— did-finish-load 中无条件写入，未校验 URL
main.webContents.executeJavaScript(
  `try{localStorage.setItem('alongside_bridge_token', ${JSON.stringify(ready.token)})}catch(e){}`);
```

`electron/` 下没有任何 `will-navigate` 守卫，主页面也没有 CSP。一旦主框架被导航到外部站点，
令牌就会写入那个 origin 的 localStorage，而该站点可用普通 JS 读走——本地全量数据 API 的钥匙就泄漏了。
缓解因素：站内生成的站外链接均带 `target="_blank"` 且被 `setWindowOpenHandler` 拦住
（`src/host/chat-markdown.js:16-17`），所以常规路径触发不了；这是纵深防御缺口，非可直接利用路径。
建议：在 `did-finish-load` 里加 `url.startsWith(ready.base)` 前置判断，并补 `will-navigate` 守卫 + CSP。

### 8. `freePort` 端口探测可无限递归

- 位置：`electron/server-runner.js:19-21`

```js
const attempt = p => {
  const s = net.createServer(); let done = false;
  s.once('error', err => {
    if(done) return; done = true;
    if(err.code==='EADDRINUSE'){
      if(preferred && p >= preferred && p < preferred + 10 && p + 1 <= 8796) attempt(p+1);
      else if(preferred) attempt(0);        // ← p===0 时命中这里，用相同参数自递归
      else reject(err);
    } else reject(err);
  });
  ...
};
```

当 `p === 0` 且 `preferred` 为真时，第一个分支的 `p >= preferred` 恒为假，于是落到
`attempt(0)` 以完全相同的参数递归，没有终止条件：Promise 永不 settle，
且每个失败的 `net.Server` 都没被 `close()`，句柄持续泄漏。
桌面路径下 `preferred` 恒为 8789（`electron/main.js:97`），所以该分支在极端端口耗尽场景下可达。
建议：给递归加尝试次数上限，并保证每轮失败后 `s.close()`。

### 9. DOCX 导出：image 块路径把图片类型硬编码为 `gif`（低危，建议顺手修）

- 位置：[src/bn/docx-export.js:110](/home/stan/alongside/src/bn/docx-export.js:110)

同一个文件里，**diagram / mindmap 路径是对的**——第 67-68 行已从 dataUrl 解析出 mime，
第 76 行 `type: mime === "png" ? "png" : mime` 正确使用：

```js
// docx-export.js:67-68 / 76（diagram、mindmap 路径 —— 正确）
const m = dataUrl.match(/^data:image\/(\w+);base64,(.+)$/);
const mime = m ? m[1] : "png";
...
type: mime === "png" ? "png" : mime,
```

但 **image 块路径完全没有解析 mime**，直接硬编码：

```js
// docx-export.js:101-113（image 路径）
const out = [new Paragraph({ children: [new ImageRun({
  data: await file.arrayBuffer(),
  type: "gif",          // ← 无论真实格式一律声明为 gif
```

已确认 `type` 在 docx 库里确实是**格式声明**而非占位：
`node_modules/docx/dist/index.cjs:13165` 用它决定 media 文件名 `${hash}.${options.type}`，
`[Content_Types].xml` 里 `.gif` 被映射为 `image/gif`（15606 行 / 22704 行）。
所以 PNG 字节会被打包成 `word/media/xxx.gif` 且声明 `image/gif`。

严重性说明：Word 通常能靠魔数嗅探出 PNG 并正常渲染，因此这**未必**每次都表现为「图片不显示」；
上游 `@blocknote/xl-docx-exporter` 也确实同样硬编码 `"gif"`（作者注释里写的「沿用官方写法」即指此）。
定为低危的理由是：同一文件的姊妹路径已经做对了，这里属于不必要的自相矛盾，改成解析 mime 即可消除风险。
建议：从 `file.type` 或按扩展名/`await file.arrayBuffer()` 头部魔数判断出真实格式再传入。

---

## 已排查但判定为误报（供后续参考，避免重复劳动）

| 候选 | 位置 | 判定 |
| --- | --- | --- |
| 一次性任务 unpause 后 `next_due=null` 导致永不调度 | alongside-tasks.js:430 | 误报。`validate()` 在 407 行对 once 本就写 `next_due:null`，once 任务走 `enqueue`/`due_at` 路径，不依赖 next_due 调度，null 是正常值 |
| `/edit` 的 CAS UPDATE 未检查 `changes` | alongside-tasks.js:419 | 误报。node:sqlite `DatabaseSync` 是同步 API，415 行前置版本校验与 419 行 UPDATE 之间无 await，单线程下无法交错 |
| `appendWake` 的 UPDATE 无 version CAS | alongside-pages.js:113 | 误报。`canSave`（36 行）是配套 CAS 机制；且实际并发风险来自问题 1（未 await），非缺 CAS |
| `installContext` 中 isBusy 闭包 TDZ | alongside-bridge.js:823 | 误报。回调在 const 声明后才被调用 |
| `due_at` 校验接受无效日期字符串 | alongside-tasks.js:122 | 误报。ISO 正则已排除非法日期 |
| 无引号 LIKE 通配符注入导致误匹配 | alongside-bridge.js:759 | 误报。仅笔记标题模糊搜索的特性，不构成越权 |
| `skill-worker` cron 遇已删除技能返回 0 触发退避 | alongside-skill-worker.js | 误报。`reloadFromDisk` 与 tick 在同一把锁内串行，无竞态 |
| `docToHTML` 兜底分支未转义 → 存储型 XSS | src/bn/island.jsx:689 | 误报。未转义属实，但该分支只在 parts 全空时触发，而那要求文档仅剩「空白 mindmap / 无 rows 表格」，`blockToPlainText` 只能产出空白；且恢复链路的 innerHTML 落点是惰性片段（`template` 与 `createHTMLDocument`，无 browsing context），不执行脚本也不加载图片 |
| `pmInsertPageLink` 空 label 抛 RangeError | src/bn/island.jsx:734 | 误报。RangeError 事实成立（prosemirror-model 空文本节点），但全仓唯一真实调用点 src/host/backlinks.js:76 已用 `|| p.title || '未命名页'` 兜底，非空 |
| `move_before/after` 的 `updateBlock({id})` 无效 | src/bn/island.jsx:975 | 误报。id 由 `insertBlocks([{...target}])` 的 spread 保留（BN 仅在 `id===undefined` 时生成新 id），该行是无副作用空操作且被 try/catch 包裹，用户无可观测症状。死代码不是缺陷 |
| `applyWorkspaceOps` 的 replace 传 children 会丢子块 | src/bn/island.jsx:908 | 误报。`updateBlockTr` 三个分支都处理 children（blockContainer 分支、bnBlock 分支、重建节点分支）；既非 blockContent 又非 bnBlock 时是显式 `throw Error("impossible")`，非静默丢弃 |
| `fitImageBox` 除零产生 NaN | src/bn/docx-export.js:93 | 误报。`width` 来自 `createImageBitmap(file).width`，零尺寸/损坏图片会让 createImageBitmap 直接 reject（该路径无 try/catch，导出报错而非写出 NaN），width===0 不可达 |
| `mindmapOutlineToFlowchartLR` 正则反引号误判 | src/bn/advanced-blocks.js:124 | 误报。反引号在 JS 正则字面量中本非特殊字符、能正常字面匹配，不存在转义 bug；语义偏保守属设计取舍，且 advanced-blocks.js:202 有 UI 显式提示、stored source 不变，可切回放射预览 |
| flowchart 未传 tone 导致暗色主题连线浅 | src/bn/advanced-blocks.js:201 | 误报。`diagram-theme.js:112` 会以 `!important` 用正确 tone 覆写所有连线 stroke，且 light/dark 的 lines 调色板几乎同色（`#8aa68f` vs `#819e88`），视觉差异不可察 |

---

## 修复优先级建议

1. **问题 1**（高危，涉及数据一致性与进程可用性，建议单独开一次修复）
2. **问题 7**（安全纵深）+ **问题 8**（启动可靠性）
3. **问题 2、6**（模型行为正确性：把失败当成功、必然失败的工具路径）
4. **问题 3、4、5**（错误信息丢失与 UI 状态残留，改动小、可一并处理）
5. **问题 9**（DOCX 导出格式声明，改一行，顺手修）

---

## 修复记录（2026-10-02，另见 git dc41348 / f08955e）

| # | 状态 | 实现 |
| --- | --- | --- |
| 1 | ✅ 已修（dc41348） | 未按建议在事务内 await——那会让共享同步连接的其它请求写入混入未决事务。改为：调用方在 `BEGIN` 前 `await writeWake`（保留 `ensure()` 前置语义，停止/失效不落笔）；`writeWake` 内部对 `appendWake` 自持 BEGIN/COMMIT/ROLLBACK，以 request_id 幂等保证任务事务失败重试不重复追加。bridge 进程补 `unhandledRejection` 日志兼底。 |
| 2 | ✅ 已修（dc41348） | 404 文案补「保存失败：」前缀，与 409/HTTP 分支一致，`ok` 正则可命中。 |
| 3 | ✅ 已修（dc41348） | `res.clone()` 后再读 arrayBuffer，错误分支从克隆解析服务端 error。 |
| 4、5 | ✅ 已修（dc41348） | 限流/超时两处退避行用完即移除；中止路径先 `settleToolCallsStatus(ctx,"aborted")` 再重抛。 |
| 6 | ✅ 已修（dc41348） | `update_memory` 在快照无 owner 时自动 `readCompanionMemory()` 重建绑定；CAS 仍发送模型见过的 `expected_version`，不绕过并发保护。 |
| 7 | ✅ 已修（dc41348） | `did-finish-load` 加 `getURL().startsWith(ready.base)` 前置；补 `will-navigate` 守卫（站外导航 `preventDefault` + `openExternal`）。CSP 未加（改动面大，后续单开）。 |
| 8 | ✅ 已修（dc41348） | `p!==0` 终止条件 + 失败句柄 `s.close()`；port 0 实际不会 EADDRINUSE，防御性收口。 |
| 9 | ✅ 已修（f08955e） | `docxImageType()`：按嵌入字节魔数判定 png/jpg/gif/webp/bmp，`file.type` 后备，未知落 png。 |

另修复回归暴露的两个问题：
- **编辑器双份拖拽句柄**（产品缺陷，regression-formatting strict-mode 双命中暴露）：`BlockNoteView` 在 `sideMenu!==false` 时总渲染内建 SideMenuController，56cce34 又显式挂了一个。桌面分支改 `sideMenu:false`，移动端 `nativeTouchSelection` 保留内建（窄屏六点色盘依赖它）。
- **regression-zip flake**：`.reference-open` 是引用托盘 chip，顺序跟随资料列表排序（zip 异步处理更新 updated_at 与后传 docx 竞态，docx kind 同为 zip、meta 断言不设防）——测试改为按标题定位 flomo chip，产品行为未改。

验证：formatting/zip 连跑 ≥5 次全绿；unit 及全部编辑器/桌面/工具链相关套件在新 bundle 下复跑全绿（word、image-paste、media-menu、media-review、bubble-dock、note-audio、note-pages、page-rail、riso、selection、roundtrip、chat-markdown、theme-controls、diagrams、i18n、history-ui、outbox-window、session-switch、toolctx、controls、loop-smoke、companion、tasks、memory、desktop、pages、ferment、context、skills、session）。
