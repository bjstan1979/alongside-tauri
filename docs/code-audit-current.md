# Alongside 当前代码审计报告

> 测试入口迁移说明：下文命令已换为当前重跑入口；历史结果与证据仍只属于原记录，不表示新入口已重新执行。当前迁移验证见 [test-refactor-verification.md](test-refactor-verification.md)。

> 修复状态：报告中的 P0/P1/P2 可复现缺陷已于本轮修复；原始发现保留在下文作为问题溯源。新增隔离回归见 `test/regression-audit-fixes.js`。

## 结论摘要

本次审查覆盖 `alongside-bridge.js`、`alongside-notes.html`、`src/pm/editor.js`、构建产物、测试脚本与仓库配置。采用人工静态审查、三路独立复核、隔离桥接实例、真实 Firefox/Playwright 复现、构建与依赖审计。未修改产品代码。

当前最需要处理的是两条可直接利用的安全链：**静态服务器公开整个仓库目录**，以及**允许创建名为 `owner` 的普通用户并获得 owner 权限**。另外存在数个可导致正文丢失、跨笔记串写或编辑功能失败的高优先级缺陷。现有综合回归 16/16 通过，但没有覆盖这些路径。

## P0 / 严重

### 1. 未认证用户可下载令牌、数据库、长期记忆及 `.git` 文件

- **位置**：`alongside-bridge.js:238-250, 517-536`
- **原因**：鉴权只作用于 `/api/*`；静态路由允许读取项目根目录内任意文件，服务又监听 `0.0.0.0`。CORS 对任意 HTTP(S) Origin 原样回显。
- **已复现**：无令牌请求 `/.alongside-token` 和 `/alongside.db` 均返回 200；恶意 Origin 能读取响应，`Access-Control-Allow-Origin` 等于攻击者 Origin。
- **影响**：攻击者取得 owner token 后可读取/修改全部笔记、消息、记忆与用户令牌；数据库和 `memory*.md` 甚至无需 token 即可直接下载。
- **修复**：静态资源放入独立 `public/` 或使用严格白名单，只开放 HTML、构建 JS/CSS 和 `/images/`；拒绝点文件、数据库、记忆、源码、`.git`；CORS 改为精确 allowlist；默认监听 `127.0.0.1`，需要局域网时显式配置；修复后立即轮换现有 token。

### 2. 创建用户名 `owner` 会产生第二个管理员令牌

- **位置**：`alongside-bridge.js:42-46, 420-434`
- **原因**：用户创建接口允许名称 `owner`；`authUser()` 只返回用户名字符串，权限检查又以 `USER === "owner"` 判断管理员。
- **已复现**：owner 创建 `{"name":"owner"}` 后，新 token 可成功调用 owner-only 的 `GET /api/users`。
- **影响**：该 token 可读取真正 owner 的笔记、消息、会话和 `memory.md`，还能列出所有用户 token、继续创建用户。
- **修复**：将 `owner` 设为保留名；认证结果改为 `{id, name, role}`，权限基于不可伪造的 role/user id；数据库为用户名增加唯一约束。

## P1 / 高

### 3. 表格组件 Markdown 往返会吞掉其后的正文

- **位置**：`alongside-notes.html:2838-2868`，序列化入口 `src/pm/editor.js:486-517`
- **原因**：解析 `[!ALONGSIDE]` 组件时一直读到下一个组件标记，而不是在组件结束处停止；表格分支只使用 `tableLines`，忽略被一起吞入 `body` 的普通正文。
- **已复现**：`标题 → 表格组件 → “组件后的正文”` 导出再导入后，文档只剩标题和表格，后续正文消失。
- **影响**：保存、切换笔记或刷新后发生永久数据丢失。思维导图、故事、待办也有吸收后续内容、类型变化或解析异常的同源风险。
- **修复**：为组件定义明确可解析的结束边界；更稳妥的是将组件保存为结构化 JSON/独立 fenced block，而不是靠“读到下一个组件”推断边界。补“每种组件后紧跟普通段落”的往返测试。

### 4. 局部 AI 编辑错误地使用完整文档转换器

- **位置**：`src/pm/editor.js:193-212, 526-532, 572-640, 653-657`；注入点 `alongside-notes.html:3585-3589`
- **原因**：Markdown 片段经 `htmlToDoc()` 转换后返回整个 `doc.content`；该函数必定补充或提升一个 `title`。
- **已复现**：普通插入会附带额外空 title，随后被降级为空段；`prepend` 后真正标题变成空标题，原标题降级为正文。
- **影响**：AI 的 insert/replace/append/prepend 会制造空块、破坏标题语义；片段中的 `##` 还可能被误当作文档标题。
- **修复**：新增专用 `markdownFragmentToPM()`，禁止生成 title；只有全量导入时才执行标题提升。对 11 种 op 分别断言 title 唯一且始终位于首块。

### 5. 切换、新建或导入后 Ctrl+Z 可穿越回上一份文档

- **位置**：`alongside-notes.html:1037-1043, 3003-3013, 3400-3425, 3458-3486`
- **原因**：`setEditorHTML()` 的全量替换进入 ProseMirror history，调用方未统一重置历史。
- **已复现**：切换到“文档B”后执行一次 undo，编辑器恢复“文档A”。
- **影响**：旧笔记内容可能在新 session 中复活并被自动保存，造成跨笔记串写。
- **修复**：跨文档载入用新 `EditorState` 或明确 `addToHistory=false` 后 `resetHistory()`；为加载、新建、导入、冲突切换分别加回归。

### 6. 保存失败后仍继续加载/新建，可能丢失当前草稿

- **位置**：`alongside-notes.html:3406-3418, 3464-3479`
- **原因**：`toolSaveNote()` 用字符串表示失败，但调用方无条件继续；新会话请求异常也被空 `catch` 吞掉。
- **影响**：当前草稿未落库却被新内容覆盖；新笔记还可能沿用旧 session，之后覆盖错误记录。
- **修复**：让保存函数返回结构化 `{ok,error}` 或失败时抛错；保存/建会话未成功则停止 destructive navigation，并向用户提供“重试/仍然继续/导出备份”。

### 7. 旧 `content_html` / localStorage 表格可形成持久化 XSS

- **位置**：`src/pm/editor.js:98, 152-154`；旧 HTML 载入路径 `alongside-notes.html:3410-3414`
- **原因**：解析时保存表格 `outerHTML`，渲染时未经属性白名单直接赋给 `innerHTML`。
- **已复现**：表格单元格中的 `onclick` 被完整保留并在点击时执行；同时产生 `window.innerBox` 全局变量泄漏。
- **影响**：旧数据库、迁移数据或被污染的 localStorage 可执行脚本；当前 Markdown 导入路径较安全，但 HTML 兜底绕过该防线。
- **修复**：表格保存为行列数据并用 `createElement/textContent` 渲染；若必须接受 HTML，执行元素与属性级白名单净化，并在 PM link 层再次限制协议。

### 8. 多用户日志未隔离

- **位置**：`alongside-bridge.js:70-76, 438-455`
- **原因**：`events` 无 `user` 字段，所有日志接口共享整张表。
- **已复现**：普通用户 token 能读取 owner 写入的日志。
- **影响**：日志中可能含模型错误响应、输入片段和笔记标题；任意用户还能清空全部日志。
- **修复**：增加 `user NOT NULL` 与索引；读写删除全部按 user 过滤；全局清理仅 owner 可用。

### 9. 彩色高亮对非空选区必然抛错

- **位置**：`src/pm/editor.js:902-906`
- **原因**：`Node.nodesBetween()` 返回 `void`，代码却调用 `.some(Boolean)`。
- **已复现**：选中文字并选择绿色高亮，Firefox 报 `nodesBetween(...) is undefined`。
- **修复**：在遍历回调中维护 `hasSame` 布尔值；覆盖四色的添加、替换与取消测试。

### 10. README 宣称的双击 HTML 模式实际无法启动编辑器

- **位置**：`alongside-notes.html:3581`
- **原因**：脚本地址硬编码为绝对路径 `/alongside-pm.js`。
- **已复现**：通过 `file://` 打开时 `window.pmView` 不存在。
- **修复**：改为相对地址 `./alongside-pm.js`，同时处理纯静态模式下桥接 API 的快速降级。

### 11. ProseMirror 基础 CSS 构建成功但页面未引用

- **位置**：`alongside-pm.css`；`alongside-notes.html:1-12`
- **已复现**：真实页面的 `document.styleSheets` 中没有 `alongside-pm.css`。
- **影响**：缺少 ProseMirror 的空白处理、选区隐藏、拖拽节点和选中态基础规则，浏览器交互可能不一致。
- **修复**：在页面中引用 `./alongside-pm.css`，并在构建/CI 中检查 JS 与 CSS 两个产物都已加载。

### 12. 响应头到达后流中断会永久锁住 UI

- **位置**：`alongside-notes.html:2117-2131, 2747-2749`
- **原因**：收到响应头立即清除超时；随后 `reader.read()` 没有 idle timeout 或取消入口。
- **影响**：SSE 连接半开时 `state.generating` 长期不复位，输入、刷新和主动评论全部被锁。
- **修复**：整个请求共享 AbortController；对每次流读取设置空闲超时；提供“停止生成”按钮；finally 中统一复位状态。

## P2 / 中

1. **并发保存静默覆盖**：`alongside-bridge.js:342-358` 无版本/CAS；两个标签页均返回 200，最后写入者覆盖前者。复用 memory API 的 `expected_content` 思路或引入 version。
2. **负数 limit 绕过上限**：`alongside-bridge.js:296-297, 365, 450`；已复现 `limit=-1` 返回 1006 条日志。应同时做上下界 clamp。
3. **标题和引用块的行内格式丢失**：`src/pm/editor.js:479-484` 使用 `textContent` 而非 `inlineToMD()`，保存/重载后粗体、链接、高亮等消失。
4. **`replace_text` 不能删除文本**：`src/pm/editor.js:604` 对空替换调用 `schema.text("")` 并抛错；空替换应使用 `tr.delete()`。
5. **组件复制按钮报错**：事件处理用单个 art 构造 `doc`，违反 `doc: title block+`；已复现 `Invalid content for node doc: <art>`。
6. **刷新请求可与发送并发**：`alongside-notes.html:1311-1340` 只检查 `state.generating`，未在刷新期间设为 true，共享状态可能互相覆盖。
7. **IME 回车误发送**：`alongside-notes.html:1818-1823` 未检查 `event.isComposing`。
8. **冷却配置无效**：`COOLDOWN` 定义于 `alongside-notes.html:982`，`maybeComment():1924-1943` 未读取；产品承诺的防打扰间隔未实现。
9. **AnySearch 错误被伪装为成功**：`alongside-bridge.js:174-180` 在非零退出/超时但已有 stdout 时仍 resolve，可能把截断结果按 200 返回。
10. **错误分类不正确**：非法 JSON 统一落入顶层 500；超大 body 先 destroy 连接，客户端常得不到明确 413。
11. **运行时隐私文件已进入 Git**：`.gitignore` 只忽略 `memory.md`，但服务创建 `memory-${uid}.md`；`memory-alice.md` 已被跟踪。应忽略 `memory-*.md`，移出索引并检查历史泄露。

## 性能与工程优化

1. **每次键入存在多次 O(n) 全文工作**：`onTransaction` 调用 `ensurePMBlockIds()` 全文扫描、`updateWatch()` 全文读取、`saveAll()` 全量 HTML 序列化并同步写 localStorage；wikilink decorations 也会全量重算。长文档会出现输入延迟。建议只在结构变化时补 ID，持久化做短防抖/idle flush，装饰器增量映射。
2. **搜索使用 `%LIKE%` 全表扫描**：笔记和消息增长后应迁移 SQLite FTS5，并保留 user/session 过滤。
3. **遗留索引与死代码**：多用户迁移后旧 `idx_notes_session`、`idx_messages_session` 可评估删除；HTML 中旧 `newBlockId`、`tableHTML/mindmapHTML/todoHTML` 等无调用代码应清理。
4. **单文件过大**：`alongside-notes.html` 超过 3700 行，混合 UI、存储、模型协议和 Markdown 解析；建议按模块拆分后仍用 esbuild 输出单文件发行版。
5. **缺少自动门禁**：`package.json` 只有 `build`；应加入 `test`、`start`、统一隔离测试和 CI，并重点覆盖敏感静态路径、租户隔离、组件后正文、跨文档 undo、四色高亮、file 模式和慢流超时。
6. **文档与实现不一致**：README 声称 token 为计时安全比较，实际使用普通 `===`；应修正文档或实现常量时间校验及 token 哈希存储。
7. **可访问性**：悬浮球/缩放手柄缺键盘操作，消息区缺 `aria-live`，设置/日志面板缺 dialog 语义和焦点管理；应补 `prefers-reduced-motion` 与窄屏适配。

## 验证结果

- `npm run build`：通过，构建前后 `alongside-pm.js` / `alongside-pm.css` 哈希一致。
- `node scripts/run-tests.cjs browser/security:2026-09`：16/16 通过。
- `node --check alongside-bridge.js`、`node --check alongside-pm.js`、`git diff --check`：通过。
- `npm audit --json`：0 个已知依赖漏洞。
- 额外隔离测试：复现静态秘密泄露、数据库下载、owner 提权、日志越权、负 limit、彩色高亮异常、prepend 标题破坏、组件后正文丢失、跨文档 undo、组件复制异常、表格事件属性执行、缺少 PM CSS、file 模式启动失败。

## 建议修复顺序

1. 立即封闭静态文件范围、收紧 CORS、轮换 token。
2. 禁止 `owner` 保留名并重构身份/角色模型；隔离日志与运行时文件。
3. 修复组件序列化边界与局部 Markdown 转换，先阻止数据丢失。
4. 隔离跨文档 history，并让保存/建会话失败阻断破坏性操作。
5. 修复 XSS 渲染、高亮、慢流取消、file/CSS 加载。
6. 将本次额外复现加入统一 `npm test` 与 CI，再处理性能和可维护性优化。
