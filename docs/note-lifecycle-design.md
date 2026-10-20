# 笔记生命周期管理：修订账本设计（diff · 归因 · 对话关联）

> 状态：v2 定稿，待施工。2026-09-21 调研定稿 + 同日 v2 简化（上下文推→拉）。
> 施工以本文为准；实施中的偏差先改文档再改代码。
>
> **v2 核心简化**：agent 不再每轮被推送文档快照；改为常驻微状态（身份+锚点+统计）
> + 按需拉取（read_workspace / note_history 两个查询工具）。闲聊轮省整篇快照，
> 编辑轮先读后改（id 永远新鲜，从根上消灭过期 id 类事故）。

## 1. 背景与目标

一次真实事故促成本设计：agent 重生成思维导图后页面重载，坏信封覆盖好内容，
事后无法回答"这份内容是谁、在哪次请求下改的"。目标：

1. **单文件 diff**：任意两次修改之间可见内容差异；
2. **请求-修改绑定**：用户请求 → agent 工具调用 → 文档修改，全链路可追溯；
3. **归因**：每次修改可判定是 用户手动编辑 / agent 修改 / 系统替换（加载、撤销、恢复）；
4. **对话关联**：查看修订时可还原当时的对话上下文（触发回合 + 前后近三条消息）。

## 2. 方案选型（调研结论）

| 方案 | 结论 | 理由 |
|---|---|---|
| **全量快照账本**（MediaWiki/HackMD 范式） | ✅ 采用 | 笔记 KB 级，SQLite 存几千版无压力；不重放操作日志，schema 升级免疫；实现最简 |
| PM Steps 操作日志 | ❌ | 步骤基于文档位置，跨 BN/schema 升级重放脆；快照已覆盖诉求 |
| CRDT/Yjs 改造 | ❌ | 逐字符归属需整体换 CRDT 存储；单机单用户无协作需求 |
| 每键入存一版 | ❌ | 噪音；用户编辑按空闲间隙合并 |

diff 库选 **jsdiff**（`diff` npm 包，精确锁定版本）：字/词/行粒度，中文散文友好；
备选 diff-match-patch（更快但字符级噪音大）。

## 3. 架构：三层

```
┌─ 捕获归因层（island + 宿主页）────────────────────┐
│ 所有变更过 PM 事务单一咽喉 → 按 meta 分类打标      │
│ user / agent{turn_id,request_id,tool} / system    │
└──────────────┬───────────────────────────────────┘
               ▼ 三个写入时机
┌─ 修订账本（桥接 SQLite）──────────────────────────┐
│ note_revisions：全量 content_md 快照 + 归因外键    │
│ turn_id ↔ messages 表 join → 对话上下文           │
└──────────────┬───────────────────────────────────┘
               ▼
┌─ 历史 UI（宿主页面板）────────────────────────────┐
│ 时间线（身份徽章/工具/摘要）→ diff 视图 → 一键恢复 │
└───────────────────────────────────────────────────┘
```

### 3.1 捕获归因层

**分类规则**（island 在事务回调处判定，结果传宿主）：

| 事务特征 | origin | 说明 |
|---|---|---|
| `tr.getMeta("alongside-agent")` | `agent` | 工具路径派发前由我们注入（含 turn_id/request_id/tool_name） |
| `tr.getMeta("alongside-remote")` | `system` | setEditorHTML 全量替换链路已有此 meta（load/new/恢复/冲突切换） |
| history 插件 undo/redo meta | `system` | summary 记"撤销/重做" |
| 其余 | `user` | DOM 键入、粘贴、格式按钮 |

**实施要点**：
- 工具执行入口（executeToolCall 分发前）设置 `state.pendingAttribution =
  {turn_id: state.activeTurn, request_id: state.activeRequest, tool_name}`；
  island 在 applyWorkspaceOps / `__alongsideBN` 各写路径的 `editor.dispatch`/
  BN 高层 API 调用窗口内读取并写入事务 meta。BN 高层 API（updateBlock 等）
  内部自行派发——需验证是否可前置 tr meta；不行则在 island 侧用
  "执行窗口内产生的变更一律归 agent"的会话式归因（进入工具执行设旗、
  执行完清旗，窗口内事务即 agent）。
- **写入时机（三个）**：
  1. **agent**：executeToolCall 返回 ok 后立即写一条（与 logExchange 工具结果
     同一流程，绑定天然成立）；同回合多个工具各自成条。
  2. **user**：用户 origin 变更后 800ms 无后续同类变更且内容确有差异 → 合并
     写一条（与自动保存的停顿观察共用节奏，summary 记编辑统计，如"改动 3 处，+42/-15"）。
  3. **system**：setEditorHTML 各调用点完成 settle 后写一条，summary 记原因
     （加载笔记/新建/撤销/恢复到修订#N/冲突切换）。
- 快照取 `docToMarkdown()`（```mermaid 围栏词汇，自定义块无损——见 9505d5f）。

### 3.2 修订账本（数据层）

```sql
CREATE TABLE note_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  note_uid TEXT NOT NULL,
  seq INTEGER NOT NULL,              -- 每篇笔记内自增（服务端原子分配）
  origin TEXT NOT NULL,              -- user | agent | system
  actor TEXT NOT NULL,               -- 你 | 并肩 | 系统
  turn_id TEXT,                      -- agent 修订绑定的回合（messages 外键）
  request_id TEXT,
  tool_name TEXT,
  summary TEXT,                      -- 人读摘要：操作描述 / 编辑统计 / 系统原因
  content_md TEXT NOT NULL,          -- 全量快照
  content_len INTEGER,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(user, note_uid, seq)
);
CREATE INDEX idx_rev_note ON note_revisions(user, note_uid, seq);
CREATE INDEX idx_rev_turn ON note_revisions(user, turn_id);
```

- **去重**：写入时与该笔记最新修订 content_md 相同则跳过（系统替换/空转）。
- **保留策略**：每篇笔记保留最近 500 条，超限修剪最旧（agent/恢复类修订
  优先保留，修剪只动 user 连续编辑类）。总量预估：500×5KB×笔记数，MB 级。
- **删除笔记**：级联删除修订（与 notes 现行硬删策略一致）。
- notes 表 version CAS **不动**（保存粒度），账本是细粒度补充。

### 3.3 API

| 端点 | 用途 |
|---|---|
| `POST /api/note-revisions` | 页面写入 `{note_uid, origin, actor, turn_id?, request_id?, tool_name?, summary, content_md}`；服务端分配 seq、去重 |
| `GET /api/note-revisions?note_uid=…&limit=50&before_seq=…` | 列表（不带 content_md），按 seq 倒序 |
| `GET /api/note-revisions/get?id=…&context=3` | 单条详情：content_md + **context 块** + 前一版 content_md（供 diff） |

**context 块（对话关联，服务端 join messages 拼装）**：

- agent 修订：`turn` = `messages WHERE turn_id = 修订.turn_id` 全组
  （用户请求原文 → 工具调用参数 → 工具结果 → 最终回复）；
  另附 `before` / `after` = 同 session 相邻消息各 ≤3 条。
- user / system 修订：无回合，按 created_at 取同 session 前后各 ≤3 条。
- 直读 messages 全量，**不走 fetchHistory 的过滤逻辑**（历史面板要原始上下文）。

token 鉴权与现有 /api/* 一致。

### 3.4 历史 UI（二期）

- 顶栏新按钮（`ph-clock-counter-clockwise`）：当前笔记修订时间线。
- 行：时间 · 身份徽章（你=蓝/并肩=橙/系统=灰）· 工具名或摘要 · ±统计。
- 点开修订 → 上：与前版的 **diff**（jsdiff 词级，+绿/-红，行级折叠长段）；
  下："当时的对话"折叠区，聊天气泡样式渲染 context（用户右/并肩左/工具紧凑条）。
- **恢复到此版本**：mdToNoteHTMLSafe(快照) → setEditorHTML → 保存 →
  自动产生一条 system 修订"恢复到修订 #seq"。恢复是纯客户端流程，无服务端端点。
- 现有单级"撤销修改"按钮保留（快捷入口），恢复面板是超集。

### 3.5 Agent 侧取数：拉取式上下文（v2）

**变更前**：每轮请求重建系统提示并内嵌全文档快照（block id 索引）——闲聊轮浪费，
大笔记挤压回复空间，且快照新鲜度依赖 docEpoch 消毒兜底。

**变更后**：

- 系统提示常驻 = 身份（note_uid/标题）+ 微状态（锚点 a/b、字数、修订数、
  最近修订时间）+ 人格段 + 操作纪律段。约二百字级。
- 新工具 `read_workspace`：返回当前文档权威快照（同今日系统提示的 block 段）。
  编辑类请求的模型流程变为：read_workspace → edit_workspace（同轮内 id 最新）。
- 新工具 `note_history`：账本查询。入参 {note_uid?, action: list|detail, seq?}；
  list 返回时间/归因/工具/摘要/±统计，detail 返回 diff + 当时对话 context 块。
- edit_workspace 错误内嵌当前索引的自愈机制保留（第二道保险）。
- docEpoch 消毒机制保留不动（历史回喂场景仍存在）。

**衔接点（施工必读）**：

1. 陪伴流（翻篇/开场白"读一遍笔记感受写的人"）：这两个一次性流程改为在
   **用户消息内联**快照（罕见且显式，不违背拉取原则）；停顿评论不再默认
   读全文——闲聊不必知道文档状态（用户定位）。
2. 操作纪律段改写："改前必调 read_workspace 取最新快照与块 id"；
   工具描述同步。prompt 词汇变更须过全量回归。
3. 锚点 a/b 留在常驻微状态（用户显式定位意图，体积小）；insert_image
   锚点流程不受影响。
4. read_workspace / note_history 均为只读工具，返回走 tool result 协议，
   不占系统提示；fetchHistory 上下文消毒规则照旧适用于其历史副本。

**触发机制（拉的前提是模型知道"该拉了"，三层信号）**：

1. **微状态新鲜度信号**：常驻微状态带两个数——当前修订号 N（账本 seq）与
   agent 上次读取号 M（页面在 read_workspace 被调时记录当时修订号），
   渲染为人话："工作区：修订 #42；自你上次读取后有 3 次修改（用户 2 次、
   并肩 1 次）"。每轮可见"变没变/变了几次"，决策看数字不看感觉。
2. **工具描述教场景**：read_workspace——"本轮要修改/整理/引用笔记内容前必调；
   微状态显示有新修改且本轮涉及文档时必调"；note_history——"用户问之前改了
   什么/原来写的是什么/这是谁改的时调用"。schema 每轮随请求下发，最可靠的教练场。
3. **纪律硬规则 + 自愈兜底**：纪律段加"任何 edit_workspace 前必须同轮先
   read_workspace"；即使跳读用了过期 id，edit_workspace 错误内嵌当前索引，
   当轮重试即成功（C2 机制保留）。错了有救，最好别错。

副作用红利：M 值使"agent 是否掌握当前状态"成为可观测事实而非猜测。

**token 账**：编辑轮 +一次工具往返（数百字），闲聊轮 −整篇快照（KB 级起）；
笔记越大净赚越多。开场白/翻篇两处内联快照为一次性成本。

## 4. 边界情况

| 情况 | 处理 |
|---|---|
| `file://` 模式 | 账本 API 不可达 → 降级：仅内存缓冲，随保存降级策略 |
| 工具执行失败 | 不写修订（回滚后内容与上一修订一致，去重规则兜底） |
| 大笔记 | 快照照存（罕见 >100KB）；列表接口不带 content_md 控制载荷 |
| docEpoch 换代 | 无需入账本——修订按时间序自然分段；system 修订的 summary 已记原因 |
| 隐私 | content_md 全量入账本，与 notes 同库同令牌保护，无新增暴露面 |

## 5. 分期与验收（一期已于 2026-09-21 完工）

**一期：捕获 + 账本（数据先行，UI 缺位）**
- [x] island 事务分类 + agent 执行窗口归因（最终实现：归因挂 executeToolCall 分发层，未走事务 meta，规避 BN 高层 API 不可预置 meta 的坑）
- [x] 三写入时机接线（agent=工具分发层；user=onTransaction+800ms 合并+熔断旗；system=setEditorHTML settle 后 / commitWorkspace 身份落地后 / 新建笔记落库后）
- [x] 表 + 三个 API + 去重/保留策略（含防孤儿校验：笔记不存在不入账）
- [x] （v2）read_workspace / note_history 两只读工具 + 操作纪律段改写（"改前必读"）
      + 系统提示瘦身（常驻微状态：修订号 N/读取号 M/锚点带块 id）+ 开场白/翻篇内联快照
- [x] 回归：ops-coverage E 组（E1 回合绑定回查请求原文 / E2 键入合并 / E3 微状态与 read_workspace / E4 note_history）+ 审计两用例 v2 化；一期随附 CLI 抽查面 scripts/revisions-recent.js
- 验收：`curl GET /api/note-revisions?note_uid=…` 能还原今日任一次修改的来龙去脉

**二期：历史面板 + diff + 恢复**
- [ ] 顶栏入口 + 时间线 + 身份徽章
- [ ] jsdiff 词级 diff 视图（依赖精确锁定新增 `diff` 包）
- [ ] "当时的对话"上下文区（气泡样式）
- [ ] 恢复到此版本 + 恢复入账
- [ ] 回归：面板端到端（改→开面板→见归因→看 diff→看上下文→恢复→内容一致且多一条 system 修订）
- 验收：用户口头场景"这笔是谁改的、当时聊了什么"全流程可答

### 5.1 一期半：块级绑定 + 块级 diff + 块传记（2026-09-21 已完工）

- 账本 note_revisions 新增 blocks_json：{改:[{id,type,before,after}], 增:[{id,type,after}], 删:[{id,type,before}]}
  ——块 id（哪个块）+ 类型（表格/图片/…）+ 前后文本（具体改了什么），即块级 diff 原料
- 写入时与上次入账签名比对（blocksSignature 全形状兼容：数组/表格对象/字符串源码——
  表格 content 是对象不是数组，实测坑）；system 全量替换记 null（代际切换无块级意义）
- note_history 三 action：list 行带块摘要（"改段落(8f3a24b1)、增表格(b7c2…)"）；
  detail 带每块改前/改后文本；**block=块传记**（一个块 id 的增→改→删全程，支持前缀查询）
- 微状态升级：未读信号从"有 X 次修改"到"未读块变更：表格 8f3a24b1(改·并肩) · 图片 b7c2…(删·你)"
- 回归：ops-coverage E8-E10（块绑定/列表详情渲染/块传记）；真实模型 E2E 9/9 复验

## 6. 风险与对策（施工前必读）

按失败概率排序。本功能是法证性的：**一笔错账比十笔漏账更毁信任**，对策一律围绕
"宁可保守，不可错判"。

1. **归因错判（最大技术风险）**：agent 执行窗口是异步的（mdToBlocks 有 await），
   窗口期间用户键入会被误判为 agent。对策：
   - **归因默认反转（铁律）**：未分类事务一律 user；agent 只在铁证下打标
     （显式执行窗口 + 同步派发路径）。
   - **用户输入熔断**：agent 窗口内收到 user-origin 事务，立即切分——先 flush
     一条 user 修订，agent 窗口继续；绝不把用户键入吞进 agent 修订。
   - **note_uid 竞态**：user 修订合并 flush 时必须用**变更发生时刻**捕获的
     note_uid（捕获时快照），不得读 flush 时的 state.noteUid——0.5 秒内切笔记
     会记错账本（新笔记竞态的变种，本项目已踩过）。
2. **快照时机/序列化层错**（本周已两次同型事故：坏信封、mermaid HTML junk）。
   对策：所有写入路径 await settle 后再取 docToMarkdown；**自定义块快照往返
   单测**（快照→setEditorHTML→块一致）列入回归，新增块类型时此关必过。
3. **一期无 UI → 账本静默劣化**。对策：一期随附最小可抽查面——日志面板加
   "修订账本最近 20 条"只读视图（或 CLI 抽查脚本），账本从第一天可验证；
   验收标准里加"抽查连续三天的账本与实际操作回忆一致"。
4. **覆盖面遗漏**（撤销按钮/冲突切换/协议面直调/未来新工具/其他会话）。
   对策：铁律 1 的默认归 user 兜底所有未知入口；每接入新工具时同步检查
   executeToolCall 分发点即自动覆盖（归因挂在分发层，不挂在各工具内部）。
5. **jsdiff 中文粒度**：diffWords 对无空格中文退化为字符级，噪音大。
   对策：渲染层对中文用行级+段级折叠，字符级高亮只用于短变更。

## 7. 明确不做

- CRDT / 多人协作归属（无需求）
- PM Steps 重放式历史（脆，快照已覆盖）
- 跨笔记的修改时间线聚合（先单笔记）
- 对话气泡反向挂"本次对话改了哪里"入口（设计已预留 turn_id 双向可查，实施留待需要时）
