# 并肩 · Alongside

陪伴式 AI 笔记工作区。一个单文件 HTML 应用 + 一个本地桥接服务：你写笔记，AI 在旁边陪着——不打断心流、不弹窗、不索取回应，但随时能聊、能改、能画。

## 它是什么样的

左侧（或整页）是纯净的笔记工作区，AI 住在一个**可拖动、可缩放、可收起的悬浮气泡**里。气泡上住着小家伙「阿伴」，会根据状态变化表情：在听、在想、说话时挥手张嘴、打盹时轻轻呼吸（纯 SVG+CSS，跟随主题色）。

核心交互全部围绕"主动权在用户"：

- **停顿即评论**：写完一段停 2 秒，AI 才开口，且有冷却时间防话痨
- **划选即谈**：选中文字 → 「聊聊这句」→ 引用条挂在气泡输入框上方，等你补一句话一起发送
- **Ctrl+点击下锚点**：在任意段落标记「锚点1」「锚点2」，然后对 AI 说"补上两个锚点之间的剧情"——模型流式写作，文字实时长在正文里
- **结构化插入**：一句话多指令，"在锚点1插入思维导图，在锚点2生成一张图片，锚点之间做个表格"
- **工作区编辑协议**：AI 通过 `edit_workspace` 工具返回原子操作（按稳定 block ID 定位：局部改字 / 整块替换 / 插入 / 删除 / 调序 / 文首文末），页面在克隆 DOM 上整批事务执行——任一步失败工作区分毫不动，成功后可一键撤销
- **MD 存取**：一键导出/导入 Markdown，表格、导图、图片块用保真标注块往返存储；外部 MD 导入时标签全转义、链接与图片源走协议白名单，防注入

## 运行

### 方式一：纯静态（无图片生成）

双击 `alongside-notes.html` 即可。聊天、停顿评论、编辑指令全部可用。

### 方式二：带图片生成（推荐）

图片生成需要调用本机 mmx CLI，浏览器无法直接执行命令，所以需要启动本地桥接：

```bash
node alongside-bridge.js        # 默认端口 8787
```

然后从 `http://localhost:8787/alongside-notes.html` 打开页面。桥接服务同时提供 AnySearch 网络搜索和网页正文提取能力：模型可先调用 `web_search` 找到网页，再调用 `web_extract` 读取相关页面全文。跨会话长期记忆保存在项目根目录的 `memory.md`，可在右上角设置中的“长期记忆”查看和编辑；模型也可在用户明确要求记住、纠正长期偏好或形成稳定约定时更新它。会话与诊断日志存本地 SQLite（`alongside.db`），刷新后自动恢复。

## 配置模型

右上角设置面板，填入 OpenAI 兼容接口：

| 字段 | 说明 |
|---|---|
| 接口地址 | 任意 OpenAI 兼容接口，如 `https://api.minimax.cn/v1`、`https://api.deepseek.com/v1` |
| API Key | 本机浏览器 localStorage 保存，不上传 |
| 模型 | 如 `MiniMax-M3`、`deepseek-chat`（推理模型的 `<think>` 已自动剥离） |

不填则无法调用模型（应用其余功能仍可用）。

图片生成走本机 `mmx image generate`（MiniMax image-01），需要 mmx CLI 已登录。

## 技术说明

- **单文件应用**：`alongside-notes.html`，零构建、零依赖（图标库 CDN 一项）
- **流式输出**：SSE，边收边渲染，气泡回答与正文写作都实时可见
- **工具链**：模型可调用 `edit_workspace` / `search_notes` / `load_note` / `save_note` / `new_note` / `web_search` / `web_extract` / `update_memory` / `insert_image` 九个工具；只有工具成功执行才算数，禁止"声称改完"
- **编辑指令引擎**：操作按稳定 `data-block-id` 定位，在克隆 DOM 上整批原子执行，任一步抛错整批拒绝、工作区保持原样——模型不可能改错地方。已在真实模型下完成端到端验收（见 `docs/context-integrity.md`）
- **撤销**：AI 修改前自动快照 HTML，一键回退
- **字体调节**：工作区与气泡各自独立记忆字号偏好，AI 插入的内容自动继承

## 隐私与安全

- 笔记内容只存在本机 localStorage 与导出的 .md 文件；会话数据存本地 SQLite（`alongside.db`）
- `alongside.db*` 与 API Key 相关文件均已加入 `.gitignore`，不入版本库
- API Key 存本机，直连模型服务商（适合个人使用；若要分发，key 必须改为服务端中转）
- 桥接服务只监听 127.0.0.1、只放行本地来源
- 导入 MD 的 label 全转义、链接与图片源走协议白名单，防 XSS

## 验证

```bash
node docs/fix-verify.js      # MD 往返 / XSS / 导出映射，19 项断言
```

## 文件

```
alongside-notes.html   主应用（单文件）
alongside-bridge.js    本地桥接服务（SQLite + 图片落盘 + 搜索/提取）
docs/                  设计决策与审计文档
memory.md              跨会话长期记忆（用户可编辑）
```
