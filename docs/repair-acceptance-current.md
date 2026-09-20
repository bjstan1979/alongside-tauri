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

`docs/regression-audit-fixes.js` 使用临时目录、随机端口、全新 SQLite、真实 Firefox 和本地假 SSE 服务，覆盖敏感文件、CORS、owner 提权、日志隔离、多用户重启迁移、UID/CAS、同会话同标题同内容共存、save 参数隔离、new/load 后续上下文同步、组件往返、XSS、高亮、history、保存队列、SSE、CSS 与 file 模式。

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
