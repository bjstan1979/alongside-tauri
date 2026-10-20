# 依赖与升级策略

## 为什么精确锁定

编辑器内核链是 **alongside → BlockNote(0.x) → tiptap v3** 两层上游，而 BlockNote 尚未到 1.0，
minor 版本即可能有破坏性变更（实例：BN 0.54 中 `deleteBlocks` 不存在、正确 API 是 `removeBlocks`，
此类漂移只有真跑一遍才能发现）。因此：

- `package.json` 中全部依赖写**精确版本**（无 `^`/`~`），升级是显式决策而非被动漂移；
- `package-lock.json` 入库，任何环境 `npm ci` 可复现同一依赖树；
- 测试链（`npm test`：构建 → 单元 → 基础 → 审计 → 操作覆盖，共 159+ 项）是升级的唯一门禁。

## 升级步骤（以 BlockNote 为例）

1. `npm view @blocknote/core versions` 确认目标版本，读其 release note 重点看 breaking changes；
2. `package.json` 改精确版本 → `npm install`；
3. `npm test` 全量跑绿——任何失败先怀疑上游 API 漂移，优先在 `src/bn/island.jsx` 兼容层适配，
   而不是改动宿主页与测试；
4. 实机抽检：启动桥接，浏览器里过一遍斜杠菜单插入 / mermaid / 表格 / 撤销；
5. 提交时在 commit message 里写明升级前后版本号。

## 何时重新评估技术栈

出现以下任一情况再评估，否则维持现状：

- BlockNote 停止维护，或长期不跟进 tiptap v3 新特性；
- 需要协作/多设备同步这类 BN 不会提供的底层能力；
- BN 升级的适配成本连续两次超过重写成本。

---

## 运行可靠性与诊断门禁

生产日志已包含启动、数据库就绪、错误和关闭信息；schema 初始化还会记录 `[startup] schema.*` 阶段耗时。禁止在日志中写入令牌、API key、用户正文或图片内容。

推荐门禁：

- `npm run test:bridge-soak`：平台无关包装器运行 chaos soak（默认 300 秒；可用 `npm run test:bridge-soak -- 1800` 传秒数，或设置 `BRIDGE_LONGRUN_SECONDS`）。
- `npm run test:bridge-soak -- 1800`：30 分钟 chaos soak，包含强制崩溃、在途取消、代理断链、逐条内容 hash、关联表完整性和 WAL checkpoint 校验。
- `npm run bench:migrate`：隔离临时库的 1k/10k/50k/100k 启动基准，不接入默认测试链。
- `node test/e2e/real-review-stream.js`：可选真实 provider 发布前 smoke；凭据只从测试环境读取，不进入仓库。

## `window.__alongsidePM` 兼容契约（contractVersion = 5）

宿主页（alongside-notes.html）与编辑器岛（src/bn/island.jsx）之间的唯一接缝。
**方法增删/语义变更必须递增 `contractVersion` 并同步本清单**；宿主可用
`__alongsidePM.supports(name)` 做能力探测降级。

### 成员清单（v5）

契约常量集中定义于 `src/runtime-contract.js`；宿主启动时通过
`editorAdapter.validateContract()` 校验版本和必需方法。兼容全局仍保留，但新增跨运行时成员必须先登记于该文件，并同步本节。

| 成员 | 语义 |
| --- | --- |
| `createPMEditor(host, seedHtml, {onTransaction, onReplaced})` | 挂载编辑器岛，同步返回 shell（shell 即 window.pmView 兼容壳） |
| `setEditorHTML(html)` | 全量替换：硬重挂岛（新撤销栈）；同步返回 true，落地异步 |
| `settle()` | 等待播种/替换真正落地；保存/切笔记/撤销前必须 await |
| `getTitleText()` / `setTitleText(view, text)` / `pmCurrentParaText()` | 首块标题读/写（set_title 工具在用）/ 光标所在块纯文本 |
| `docToMarkdown()` / `docToHTML()` | 文档导出（markdown 为 AI 可读词汇版） |
| `pmSelectionText()` / `pmHasSelection()` | 选区文本 / 是否有选区 |
| `pmSetFocus(view, on)` / `pmMoveCursorToEnd()` | 聚焦（不重置已有光标）/ 光标到文末 |
| `pmGetAnchors()` | 读锚点 `{a, b}`（设锚走岛内 Ctrl+点击，不经本面） |
| `pmCalcImageAnchor(anchorPos, paraText)` | insert_image 定位：锚点序号或文本片段 → 块 id |
| `pmFocusTrailing()` | 尾段续写：文末追加空段并聚焦 |
| `resetHistory()` / `ensurePMBlockIds()` | no-op（撤销栈隔离由硬重挂覆盖 / BN 自带稳定 id），保留供宿主旧调用点 |
| `applyWorkspaceOps(view, ops)` | edit_workspace 11 操作管线；失败整体回滚并返回带块索引的错误 |
| `pmToggleMark(view, mark, param)` / `pmToggleBulletList()` / `pmApplyHeading(view, cls)` | 格式工具条 |
| `pmFlashByQuote(view, q)` | 引用定位闪现 |
| `TextSelection` | null 占位（旧 PM 构造器，宿主划选路径保留判空） |
| `htmlToDoc(html)` | 旧管线适配：内部走 setEditorHTML，返回空伪 doc |
| `contractVersion` / `supports(name)` | 契约版本 / 能力探测 |

### v1 → v2 删除的成员（2026-09，零引用死代码）

`schema`、`workspaceHTMLAlias`、`pmSetAnchor`、`pmClearAnchors`、`currentPMBlock`、
`setMdToPMConverter`、`htmlToFragment`。

设锚/清锚已内化为岛内 Ctrl+点击（`bindAnchorEvents`，切换语义：再点已下锚的块=取消该锚），
不再暴露命令式入口；历史脚本（docs/audit-full-verify.js、docs/bughunt2-anchor-race.js）引用的
`__alongsidePM.anchorKey` 属旧 PM 内核插件 key，随 `src/pm/editor.js` 一并消亡。

### v2 → v3（2026-09-22，锚点位置化）

- 新增 `pmGetAnchorsDetail()`：`{ a: { id, text } | null, b: … }`——锚点处起 24 字符片段，
  系统提示据此告知 agent 用户指的是哪一句（`pmGetAnchors` 仍返回块 id，宿主快照
  anchor1/anchor2 标记逻辑不变）
- 锚点语义升级：锚值从"块 id"变为 `{ 块id, 精确文本位置 }`——徽章渲染在 Ctrl+点击处
  （`posAtCoords`），随编辑经 transaction mapping 保位（此前徽章固定挂块内容末尾，
  点在哪个字都飘到块尾，即用户报告的"锚点漂移"）；所在块删除时锚随之失效
- 切换语义不变：再点已下锚的块（按块判定）= 取消该锚

> 收缩方法论：判定成员生死须同时核对三种访问形态——全名 `__alongsidePM.X`、
> 别名 `const PM = window.__alongsidePM; PM.X`、解构 `const { X } = window.__alongsidePM`。
> 本轮 `setTitleText` 就是从解构点被找回的（set_title 工具在用）。
