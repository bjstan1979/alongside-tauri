# 全面代码审核报告（2026-09）

审核范围：`alongside-notes.html`（3324 行）、`alongside-bridge.js`（415 行）、`src/pm/editor.js`（901 行）、`alongside-pm.js` 构建产物、`docs/` 全部脚本、仓库卫生。
方法：人工逐行审查 + Playwright 级静态交叉验证；所有高危结论均经独立复核（schema 在内存 SQLite 实测、构建产物 md5 比对、git 跟踪状态核实）。行号以当前 HEAD 为准。

---

## 一、高危 Bug（建议立即修）

### H1. 桥接服务全新部署必崩 —— schema 缺逗号
`alongside-bridge.js:40` 附近，`messages` 建表语句 `status TEXT` 与 `created_at` 之间缺逗号。内存 SQLite 实测：新库上 `db.exec` 抛
`default value of column [status] is not constant` —— **首次启动即崩溃**。现有机器能跑只因 `alongside.db` 已存在（`IF NOT EXISTS` 跳过校验），且老库真实列顺序（`status` 在最后）与代码不一致。
**修复**：补逗号；建议顺带在启动时做一次 `PRAGMA table_info` 自检。

### H2. 转义函数不转义引号 → 属性注入 XSS（两处独立）
- `esc`（HTML L2074）与 `escT`（L2586）逐字相同，都只转义 `& < >`。
- 反链面板：`data-target="' + esc(t) + '"`（L1078-1080）—— 标题含 `x" onmouseover="alert(1)` 即逃逸（标题可经 `set_title`/导入 MD 写入）。
- Markdown 链接/图片：URL 捕获组 `[^)\s]+` 允许 `"`，`[x](http://a"onerror="alert(1))` 可过协议白名单，拼进 `<img src="…">` 即触发（L2597、L2634）。入口：导入 .md、库内 `content_md`、AI 产出（AI 又接触 `web_extract` 的不可信网页，提示注入链现实存在）。
**修复**：两个函数补 `"` → `&quot;`、`'` → `&#39;`（一行修复）。

### H3. 锚点插图片静默失效 —— `$pos` 未定义
`src/pm/editor.js:820`（构建产物 L13525 同步存在）：
```js
const $p = view.state.doc.resolve(...);
try { return { ok: true, pos: $pos.after(1) }; } catch (e) {}
```
解析结果存 `$p`，使用 `$pos` → ReferenceError 被 `catch{}` 吞掉 → AI 指定「锚点1/锚点2」插图片时定位静默降级到文本匹配或文末，且仍返回 `ok:true`。
**修复**：`$pos` → `$p`；catch 至少记日志。

### H4. 旧版 Markdown 升级正则笔误 → 整个功能永不生效
`alongside-notes.html:946`：`/(^|[>\\n])(#{1,4}\s|…)/` —— 正则字面量里 `[>\\n]` 是 `{ >, \, 字母n }` 而非换行。`upgradeLegacyMarkdown` 对真实输入几乎恒 false，连带 L957 toast 永不出现。
**修复**：`[>\n]`；或按死代码处理直接删除该函数（见 D2）。

---

## 二、中危 Bug

| # | 位置 | 问题 |
|---|---|---|
| M1 | HTML L1586 等 15+ 处 | **全部 fetch 无超时/无 AbortController**。桥接或模型 API 挂起 → `state.generating` 永为 true → 气泡输入框永久锁死，只能刷新。`friendlyError` 里写了 `/abort|timeout/` 文案却不存在任何超时机制。建议封装 `fetchWithTimeout` 统一替换 |
| M2 | HTML L2515-2531 | SSE 剥 `<think>` 不处理跨 chunk 边界：`<thi`+`nk>` 切开时思考内容泄漏给用户；`</think>` 切开时 `inThink` 永不闭合 → 整条回复被吞、显示「（模型返回为空）」。需保留跨 chunk 标签后缀缓冲 |
| M3 | HTML L2618+2643 | `mdToNoteHTML` 图片块分支内层 while 已停在下一块 `> [!ALONGSIDE]` 头部，末尾多余的 `i++` 把下一块头部吞掉 → 「图片块后紧跟表格/导图」导出再导入时下一块解析错乱。删一行 `i++` 即修 |
| M4 | HTML L1066 vs L886/2750/3050 | 标题后缀归一化不一致：`/ · 草$/`（错）vs `/ · 草稿$/` —— 默认笔记「… · 草稿」的反链永远查不到。一字之差 |
| M5 | HTML L2448 | `fetchHistory` 重组消息序列时，user 消息可直接插在 `assistant(tool_calls)` 与 `tool` 之间（tool 消息落库失败时）→ 违反 OpenAI 协议 → 该会话此后每轮 400 |
| M6 | HTML L955 | `loadNote`：localStorage 存档不含 `<p` 子串时**无提示替换为示例 SEED**，随后 `saveAll` 把 SEED 写回，原内容不可逆丢失 |
| M7 | HTML L2982-2999 | `toolSearchNotes` 不检查 `res.ok`：桥接 5xx 被报告为「没找到相关内容」，把服务故障当事实转述给模型 |
| M8 | HTML L2386-2390 + L2648/2674 | 表格 MD 往返不保真：单元格含 `\|` 导出/导入均硬切错位；`| a \| b`（无尾竖线，合法 CommonMark）最后一列被丢 |
| M9 | HTML L1200 | 刷新阅读落库 `replace(/\d{2}:\d{2}$/,"")` 会把模型正文中恰以 HH:MM 结尾的句子截尾（L3310 同型） |
| M10 | bridge 整体 | 无鉴权 + CORS 反射任意 Origin + 0.0.0.0 监听：局域网内任何人、以及本机浏览器里任意网页都可读写/删除全部笔记、改写 memory.md、触发生图。若局域网共享是有意设计，建议至少加共享 token |

## 三、低危 / 健壮性

- `showToast`（L1025）连续调用时旧定时器不取消，后一个 toast 被提前隐藏；同型：`selectionchange` 防抖（L1843）不 `clearTimeout`，拖选期间定时器堆叠全量执行。
- bridge `readBody`（L60）超限时 `req.destroy()` 但 promise 永不 settle，请求挂死。
- bridge `notes` 表缺 `(session,title)` 唯一索引，并发保存可产生重复笔记；`idx_events_id` 是冗余索引（rowid 主键已覆盖）。
- `update_memory`（L1610）不校验 `args.content` 类型，模型漏传时把 TypeError 原文回给模型。
- `weaveIn`（L1383）无 `window.pmView` 空指针防护；`findParaByQuote` 空视图时把 undefined 传进 `pmFlashByQuote`。
- `startupGreeting`（L3300）延迟 1.1s 启动但不查 `generating`，与用户首条消息竞态并发写同一对话流；且忽略返回的 `toolCalls`。
- `loadMDFile`（L2755）直接覆盖工作区无确认，`FileReader` 无 `onerror`。
- 孤立 `|` 行被静默丢弃（L2670-2682）；`replace_all` 之外 `mdToPMNode` 对空 md 抛错（good），但 blockquote 多段落导出 HTML 被压扁为单 `<p>`（pm/editor.js docToHTML），往返失真。
- `handleToolCalls` 深度超限 `if(depth>5) return` 无提示（L1639）；工具成功判定依赖中文前缀字符串（L1688-1696），文案改动即破坏控制流。
- `send()` 后引用条 placeholder 残留（L1731）；`selBtn` 无左边界钳制（L1866/1899/1953）；orb 拖拽缺 `pointercancel` 清理（L1124）。
- Node 版本要求（node:sqlite 需 ≥22.5）未在 README 注明。

## 四、死代码 / 冗余

### alongside-notes.html
| 位置 | 内容 |
|---|---|
| L905 | `ensureBlockIds()` 空函数体，L934/L1986/L3217/L3223 仍在调用 |
| L941 | `upgradeLegacyArtBlocks(){ return 0; }` 注释自述已移除，残骸 |
| L944-951 | `upgradeLegacyMarkdown`（= H4，永不触发的死功能，二者取一：修正或删除） |
| L2018-2040 | `noteLines`/`emptyTableHTML`/`mindmapFromNoteHTML`/`todoFromNoteHTML`/`imagePlaceholderHTML` 全部零调用 |
| L1985-1991 | `setAnchor` 零调用（PM `anchorInteract` 已接管）；`state.anchors` 槽位恒 null 空转 |
| L843/1852/1880 | `state.savedSel` 两写零读 |
| L3265 | `state.restoredFromReload` 只写不读 |
| L2972-2979 | `placeCaretEnd` 零调用 |
| L2904 | `_origSetPlaceholder` 取完描述符从未使用 |
| L2603-2604 | `pushArt`/`pendingArt` 定义后未用 |
| L2375/2377 | `buildSystemPrompt` 的 `bodyOffset` 赋值后未读 |
| L1532-1536 | `beforeTexts` 收集后从未读取（白做每轮全文扫描） |
| L2725 | `while(stack.length && … ){ }` 空循环体且条件永假 |
| L1637/1666 | `handleToolCalls` 形参 `originalUserText` 透传但从不使用 |
| L1144 | orb `_downAt` 只写不读，整个 capture 监听器冗余 |
| L2074 vs L2586 | `esc`/`escT` 双份逐字相同实现 |
| L647-710/1289 | 吉祥物 SVG 三份完整拷贝 |
| L607 | `.ai-status #aiStatusText` 死 CSS；L232 的 `calc(12px*var(--bs))` 被 L234 覆盖 |
| L3155-3172 / L3267-3282 | 「库/本地版本冲突」询问 UI 两份近似重复实现 |

### src/pm/editor.js / 构建产物
- `pmCalcImagePos` 的 `$pos`（= H3）；`withinPara` 首参从未使用；`htmlToDoc` 头部注释重复两遍。
- `entry-pm.js` 暴露 26 个 API，其中 `undo`/`redo`/`schema`/`buildBlockSnapshot` 产品代码零使用（仅个别测试脚本引用）——页面「撤销修改」走 lastSnapshot 机制，编辑器内 Ctrl+Z 走 keymap。可收缩导出面。

### alongside-bridge.js
- `state` 表只用了 `current_session` 一个 key；`/api/logs` 循环插入未包事务。

### docs/（57 个 .js，~200KB，71 文件被 git 跟踪）
- **34 个一次性调试/过时脚本（~67KB）**：12 个名字含 debug/probe；4 个断言已删除的 `#editor` DOM 必然失败（`ff-*`、`firefox-heading-test`）；10 个依赖已不存在的 `?pm=1` 双编辑器时代；2 个硬编码本机 Chrome 路径；多个纯 console dump 残件。
- `audit-verify.js` 依赖的 5 个页面函数（`applyEdits` 等）在 HTML 中已 0 次出现，必然失败。
- README「文档索引」声称的回归脚本至少 14 个已失效，与现状不符。
- 23 个真正的回归/审计脚本值得保留（自清理、有退出码约定）。

## 五、可优化点（性能/结构）

1. **O(n²) 热点**：`buildSystemPrompt` 截断循环每轮 `blocks.join` 全量重算（L2416）；SSE `feed` 逐字符循环内反复 `search` 全缓冲（L2518）；`updateWatch` 每个 PM 事务两次全文扫描+正则（L1049）；`updateFmtBtnState` 的 `nodesBetween` 不提前终止（L2962）。均可常数化或短路。
2. 日志面板（L797）`textContent` 前插重建、从不裁剪，长会话 DOM 无限增长——与「最近200条」标题不符，建议数组 + `slice(-200)`。
3. `edit_workspace` 前后两轮全文档扫描（L1532-1543）——删死代码 `beforeTexts` 即省一半。
4. 封装 `fetchWithTimeout`（AbortSignal.timeout）替换全部 15+ 处裸 fetch，同时修 M1。
5. 工具返回结构化 `{ok, summary}`，消灭中文前缀字符串判定。
6. `refreshBacklinks` async + 2s 防抖存在乱序竞态，可带序号丢弃过期响应。
7. `package.json` 无 `name`/`version`/`scripts` —— 构建命令只活在 README 里，建议加 `"build": "esbuild src/entry-pm.js --bundle --format=iife --outfile=alongside-pm.js"`。
8. `alongside-pm.css` 是 esbuild 孤儿产物：`src/pm/editor.js:11` 的 css import 必然生成它，但 HTML 从未 `<link>`，页面缺 `.ProseMirror` 基础样式（目前靠页面自身 CSS 侥幸工作）。要么加 link，要么停用该 import。
9. API Key 明文存 localStorage（单机可接受，建议文档注明）。

## 六、仓库卫生

| 问题 | 处置建议 |
|---|---|
| `memory.md` 含个人信息（姓名/年龄/职业）且已提交 | `git rm --cached memory.md` + 加入 .gitignore（与库内「对话正文切勿提交」精神一致；历史如需可 filter-repo） |
| `docs/audit-snapshots/`（612KB）在 ignore 规则之前已提交，规则形同虚设 | `git rm -r --cached docs/audit-snapshots` |
| `docs/bughunt-ai-snaps/`（272KB 截图）无任何 ignore 规则且已提交 | 同上处理或显式保留 |
| `package-lock.json` 被 ignore | 移出 ignore，提交 lockfile 保证可复现构建 |
| 构建产物验证 | ✅ 重建 md5 与已提交 `alongside-pm.js` 完全一致，无漂移 |

## 七、建议修复顺序

1. **一行修复三连**：bridge 缺逗号（H1）、`$pos`→`$p`（H3）、`esc`/`escT` 补引号转义（H2）
2. `i++` 删一行（M3）+「草」→「草稿」（M4）+ `[>\n]` 正则（H4）
3. `fetchWithTimeout` 统一接入（M1）+ SSE 跨 chunk 缓冲（M2）
4. 死代码清理批次（第四节清单，纯删除零风险）+ docs/ 残件归档
5. git 卫生批次（第六节）
6. 其余中危按需排期

---

## 八、修复记录（2026-09 同日完成）

| 批次 | 内容 | 状态 |
|---|---|---|
| 1 | H1（bridge 缺逗号）、H2（esc/escT 补引号转义）、H3（$pos→$p 含重建）、H4（[>\n] 正则）、M3（图片分支 i++）、M4（草→草稿） | ✅ 已修，commit 5917bd1 |
| 2 | M1：24 处 fetch 接入 apiFetch 超时封装（图片 260s/搜索提取 100s/chat 180s，响应头到达即停表）；M2：SSE 剥 <think> 重写为跨 chunk 安全状态机 + EOF 解码 flush（8 个单测用例全过） | ✅ 已修，commit 5917bd1 |
| 3 | 第四节死代码清单全部删除（HTML 18 项 + PM withinPara 死参/重复注释 + bridge /api/logs 事务化）；构建产物同步重建；未动的重复项：冲突询问 UI 双份、吉祥物 SVG 三份（属重构，非纯删除） | ✅ 已修，commit 5917bd1 |
| 4 | 35 个一次性脚本归档 docs/archive/；memory.md、audit-snapshots、bughunt-ai-snaps 取消跟踪入 ignore；package-lock.json 入库；package.json 补 scripts.build；README 索引同步 | ✅ 已修，commit 84b9388 |
| 5 | 桥接 token 验证：首启自动生成 .alongside-token（0600，ALONGSIDE_TOKEN 可覆盖），/api/* 计时安全比较（header 或 ?token=），静态资源不设防；前端 apiFetch 自动带令牌、401 弹登录框、localStorage 长期保存，sendBeacon/同步 XHR 兼容 | ✅ 已修 |

**真实验收**（agent-browser + 隔离全新库）：新库首启成功（H1 实证）；无 token 弹框→错 token 重弹→正确 token 登录→刷新免登录；编辑器启动、mock AI 对话回合、generating 复位、对话落库 SQLite、esc/escT 转义、裸 fetch 401/apiFetch 200 —— 全部通过。

*未修（按需排期）：M5（fetchHistory 协议缺口）、M6（loadNote 静默换 SEED）、M7（toolSearchNotes 不查 res.ok）、M8（表格 \| 往返）、M9（HH:MM 截尾）、M10 剩余项（限流等）及第三节低危清单。*
