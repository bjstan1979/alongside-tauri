# Alongside 审计修复验收记录

## 修复范围

- 桥接安全：静态文件白名单、CORS allowlist、常量时间 owner token 比较、`owner` 保留名、日志租户隔离、请求上限和错误状态；按用户要求默认监听 `0.0.0.0`，可用 `ALONGSIDE_HOST` 收紧。
- 数据完整性：不可变 `note_uid`（秒级时间 + 随机码）、UID + version CAS、同标题同内容共存、保存快照单飞队列、破坏性导航失败阻断、跨文档 history 隔离。
- 上下文一致性：本地身份/HTML/session/version 原子信封；可见标题是保存标题的唯一来源；`load_note` / `new_note` 后的 continuation 重新读取当前 UID、标题和正文，不再沿用来源 session。
- 编辑器：Markdown 片段不再注入 title；表格/待办/导图/故事/图片组件边界与多行往返；空串 replace_text；四色高亮；组件复制/删除；标题与引用 marks。
- 注入防护：旧表格 HTML 转为结构化纯文本行列，链接协议二次校验，不再回放事件属性或任意 HTML。
- 运行可靠性：PM CSS 与相对脚本路径、`file://` 模式、SSE 尾包、流空闲超时与停止、刷新互斥、IME、主动评论冷却、基础可访问性与窄屏处理。
- 仓库卫生：`memory-*.md` 已忽略，已跟踪的 `memory-alice.md` 从 Git 索引移除但保留本地文件。

## 自动验收

执行：

```bash
npm test
npm audit --json
node --check alongside-bridge.js
git diff --check
```

结果：

- 基础隔离回归：17/17 通过。
- 审计修复隔离回归：34/34 通过。
- npm audit：0 个已知漏洞。
- Node 语法检查与 diff 空白检查通过。

`test/regression-audit-fixes.js` 使用临时目录、随机端口、全新 SQLite、真实 Firefox 和本地假 SSE 服务，覆盖敏感文件、CORS、owner 提权、日志隔离、多用户重启迁移、UID/CAS、同会话同标题同内容共存、save 参数隔离、new/load 后续上下文同步、组件往返、XSS、高亮、history、保存队列、SSE、CSS 与 file 模式。

## 真实环境验收

使用 `~/.config/alongside/test.env` 中已配置的真实 OpenAI 兼容提供方，在临时桥接实例和隔离浏览器会话中走正常 UI 发送链路：

- ProseMirror 正常启动；
- 浏览器通过真实 provider 完成流式回复；
- 真实模型调用 `new_note` 后，可见标题、系统提示 `note_uid` 与 SQLite 记录完全一致；
- 回复非空且无 `<think>` 泄漏；
- 页面无未处理异常；
- 测试会话、数据库和 token 均位于临时目录，未污染真实工作区数据。

结果：通过（17/17 基础回归含真实 provider 工具链路；34/34 审计回归）。

## 专注模式与美化空回复修复（2026-09-19）

- 专注模式无效：设置面板根节点对 click 做了 `stopPropagation`，而专注开关依赖 document 委托，事件永远到不了；顶栏 `#focusBtn` 转发的合成点击同样被吞。改为直接绑定 `#focusToggle`，顶栏/面板两个入口均生效，光标外块与标题均降透明。
- “排好看”返回空：推理模型在 `<think>` 内部就把 `max_tokens:4000` 用完，`finish=length`，可见内容为空却被报告成“模型返回为空”。修复：默认 `max_tokens` 提到 16384（`alongside.cfg` 可用 `max_tokens` 覆盖）；流式与非流式路径都区分 `finish=length`，明确提示截断并建议重试/拆短笔记。
- 验证：隔离 Playwright 复现两问题 → 修复后 24 段长文美化在真实 provider 下完成完整重排（标题/表格/提示块/高亮）；基础回归 17/17，审计回归 37/37（含专注模式、`finish=length` 文案、`max_tokens` 默认值三项新回归），`npm audit` 0 漏洞。

## 表格容错与人类友好（2026-09-20）

- 现象：模型输出的表格行间夹空行（`| a | b |`␣␣空行␣␣`|---|---|`…），裸表格分支要求管道行连续，整表被拆成孤立行按正文段落渲染（用户见到的 `|   |   |   |` 文本）；且空单元格数据行与分隔行同形，旧的分隔行过滤把空表整表滤空导致崩溃。
- 修复：① 管道行之间的空行不再拆表（后面还有 | 行则继续收集）；② 分隔行只认紧跟表头的第 2 行且必须含 -/:；③ 人类友好层：空表头自动起名（列1/列2…）、数据行列数与表头对齐（不足补/多余截）、**空数据行保留**（用户点名要 N×M 表格时模型给的就是空占位，用户要自己填——表格可编辑；曾有过度清理把空行全删只剩一行 — 占位，已纠正为仅"完全没有数据行"时才补 — 占位）；裸表格与 [!ALONGSIDE] 包装两条路径同享；④ 系统提示明确要求：表头起有意义的名字、单元格写实际内容、行间不夹空行。
- 验证：四场景（空行分隔空表/空行分隔有数据表/包装表/仅表头）全部产出正确 table 节点；审计回归 +4（57→61），基础 14/14。

## 文末续写修复：清单收尾点击下方空白（2026-09-20）

- 现象：行动清单是最后一个块时，点击其下方空白打字，内容被挤进清单末条目，无法在清单下方续写。
- 根因：非文本块收尾的文档，PM posAtCoords 把文末空白点击解析到块内末位置。
- 修复：① trailingParaPlugin——文档以非段落块收尾时自动补空尾段（addToHistory=false，不进撤销栈）；② 点击最后一块下方的编辑器空白（target=编辑器容器且 y 超过最后块底部）时光标落尾段并接管事件；③ 空清单条目退出时复用已有空尾段，避免双空段；④ 导出 markdown 空段不产出内容、系统提示快照跳过文末空段（模型无噪音）。
- 验证：复现脚本（点击卡片下方+打字，修复前进条目、修复后进尾段）→ 审计回归 +1（56→57）；agent-browser 真实浏览器：agent 插入清单后点击下方续写，文本落清单后段落、条目无污染。

## browser-agent 真实端到端测试：全部内容类型插入+可编辑（2026-09-20）

- 环境：agent-browser（CDP 真浏览器）+ 隔离桥接/DB + 可编程 SSE mock 模型（读系统提示快照取 block id，发真实 tool_calls），全程真实链路：UI 输入 → 流式 → tool_calls → applyWorkspaceOps → PM doc → DOM → 5s 防抖落库。
- 六种类型（清单/表格/导图/提示块/故事/图片）经真实 agent 链路插入，内容全部正确（勾选态、表头、嵌套、tone、图注、data:URL 白名单加载）；全部可直接编辑（真实键盘/鼠标：条目输入、Enter 拆分、圆圈勾选+徽章同步、单元格输入、Tab 补行、导图 Tab/Shift+Tab 升降级、提示块输入）。
- E2E 抓出并修复两个真 bug：① list_item content 表达式不允许嵌套 bullet_list，Tab 缩进时 PM 强行 fit 导致整段内容丢失（数据丢失级，回归套件未覆盖）；② Shift+Tab 升级的层级判定方向错误且残留空嵌套壳。修复后审计回归 +2（54→56），基础 14/14。
- 一致性验收：系统提示快照与屏幕一致（各类型恰一份，无重复份）；DB content_md 含全部类型且 markdown 形态规范（- [ ]/-[x]、管道表、[!ALONGSIDE] 导图/图片包装、> [!warn]）。
- E2E 工具沉淀：test/e2e/mock-model.js（可编程模型）+ env.sh（隔离环境编排），可重复执行。

## 统一架构：组件降级为标准文档节点（2026-09-20）

- 动机：用户要求"除图片外，任何 agent 插入的内容都必须可编辑；不要为每类内容单独适配"。带 payload 的 art atom 与 PM 编辑模型冲突（前次丢块事故的根因），且每类组件要在解析/导出/快照/编辑四处重复适配。
- 方案：删除 art 节点类型。清单→checklist/check_item（勾选=属性，文本=inline 内容，Enter/Backspace 走 PM 默认 textblock 行为，空条目退出清单）；导图/普通列表→bullet_list/list_item（嵌套，Tab 升降级）；表格→table/table_row/th/td（单元格 inline 可编辑，Tab 导航末格自动补行）；提示块→blockquote+tone 属性；图片→唯一原子 image 节点。卡片质感（圆角、徽章、配色）全部由 CSS 承担，计数徽章由 toDOM 实时计算+勾选时手动同步。
- 兼容：mdToNoteHTML 产出的旧 art DOM 保留为传输语法，htmlToDoc 加载解析时自动迁移为标准节点（旧笔记零迁移脚本）；docToMarkdown/blockMD（快照与工具回显）对标准节点产出与旧版相同的 markdown 形态，agent 契约不变；单块 replace 保留原 blockId，块身份跨操作连续。
- 键位插件：空清单条目 Enter/Backspace 退出、列表条目 Tab/Shift+Tab 升降级与空条目退出、表格 Tab/Shift+Tab 单元格导航与末格补行、Enter 下一行（末行软换行）。
- 验证：审计回归重写组件往返断言（art payload → 标准节点）并新增 4 项交互回归（Enter 拆分/退格合并/表格 Tab 补行/agent replace 身份保持），50→54 全过；基础回归 14/14；docToMarkdown↔mdToNoteHTML 全形态闭环（清单勾选态、导图嵌套与 [!ALONGSIDE] 包装、图片 alt、提示块 tone、含竖线表格）。

## 清单编辑不稳定与工具异常卡死修复（2026-09-20）

- 现象：双击编辑行动清单时按 Enter，清单块消失/内容丢失；后续 agent 回合“开始思考后停止回应”。
- 根因一：手工 contenteditable 塞在 atom 节点 DOM 内部，PM 的 capture 阶段按键处理与 DOMObserver 重解析会摧毁编辑框、丢字并向文档注入多余段落（隔离 Firefox 真实键盘复现）。修复：编辑改为挂在 body 下的 textarea 遮罩（#todoEditOverlay，PM 完全不可见），提交时按 blockId 重新查最新位置再写事务；普通 Enter 就是换行。
- 根因二：handleToolCalls 调 executeToolCall 无 try/catch，工具实现抛异常会中断整个回合且 finishGenerating 不再执行（spinner 卡死）。修复：工具异常转 {ok:false} tool result（协议保持合法、后续请求照发），外层再兜底保证生成状态总能复位。
- 遗留决策：atom 方案与 PM 编辑模型天生打架（生态标准做法是 list item + checkbox，如 Tiptap TaskItem）。当前以遮罩止血，结构性重构为可编辑 todo_list/todo_item 节点待专项实施。
- 验证：审计回归新增 3 项（编辑中 Enter 块不丢/文档不污染、含换行提交、工具抛异常不卡回合），47→50；基础回归 14/14。

## 锚点误取消、行动清单可编辑与 agent 工作区一致性（2026-09-20）

- 锚点误取消：`anchorInteract` 曾用“点击落在锚点同段落”判定取消，同段任意位置下新锚都会误杀旧锚。改为只认精确位置命中或点中锚点徽章本身；同段其它位置照常填空槽（锚点1/2）或重置锚点1。
- 行动清单不可编辑：art 节点是 atom，只能点勾选。新增双击就地编辑：组件内容换成 contenteditable 的 ☐/☑ 原文区，Ctrl+Enter/失焦提交（无前缀行自动补 ☐，保留手动改的 ☑），Esc 取消；双击首击的单击 toggle 会先被还原。修复 htmlToDoc 的 art 分支丢 data-block-id 问题。
- agent 视图不一致：笔记里只有一份清单，但对话历史回放着模型自己的 tool_calls 参数 + atom 节点空 textContent 的回显 + 当前快照，模型把历史参数误读为“笔记里已有一份一模一样的”。修复：抽 blockMD 助手，快照与 edit_workspace 回显共用同一套组件结构化渲染（art 展开真实内容而非空文本），回显按 op 圈出受影响块（含新块 id），并在快照头部声明唯一权威视图。
- 验证：真实 Firefox 隔离回归新增 8 项（同段双锚/点徽章取消、双击进入/失焦提交/Esc 取消、插入后笔记与快照各一份、回显含真实内容与唯一性声明），审计回归 50/50，基础回归 14/14（另 3 项需真实模型配置）。工具链路用 executeToolCall 直测；真实提供方多轮对话验收待有 key 环境补跑。

## 导出精美 HTML 双标题修复（2026-09-20）

- 现象：点“导出为精美 HTML”后导出的笔记出现两个相同标题。根因：schema 规定每篇笔记必有 title 节点，`docToHTML` 已把它导出为 `p.note-title`，而导出处理器又手动拼了一个，正常笔记必然双标题。
- 修复：去掉手动拼接，仅在文档标题为空（`docToHTML` 跳过空标题）时补 NOTE_NAME 兑底；正常情况直接用文档标题，行内格式（如加粗）随之保留。
- 验证：隔离 Firefox 劫持 `URL.createObjectURL` 捕获导出件：带格式标题恰好 1 个且格式保留、正文保留；空标题兑底恰好 1 个；基础回归 14/14（另 3 项需真实模型配置），审计回归 39/39。

## 测试超时复盘与防复发

曾出现外层 `npm test && npm audit ...` 等满 360 秒的现象。实际首先失败的是 Playwright `page.goto()`：页面关闭时的 `beforeunload` 保存与下一次导航叠加，而测试使用 `networkidle` / `domcontentloaded` 作为就绪条件；导航在 30 秒时报错后，未关闭的 Firefox 或临时服务继续占用事件循环，最终才触发外层 360 秒超时。没有证据显示正常产品链路发生桥接死锁。

后续测试必须遵守：

1. 页面导航使用 `waitUntil: "commit"`，再显式等待 `window.pmView` 与业务状态，不使用 `networkidle`。
2. 构造旧 localStorage、刷新或关闭页面的用例，应先处理 `beforeunload` 保存，避免测试夹具被新版信封重新写回。
3. 浏览器、bridge、假模型服务均在 `finally` 中强制关闭；单项失败不得留下活动句柄。
4. 基础回归、审计回归、依赖审计和真实模型验收分开执行并分别记录结果。
5. Playwright 作为确定性回归主链；`agent-browser` 作为真实 UI 冒烟补充，不互相替代。
