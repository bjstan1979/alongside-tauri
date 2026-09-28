# 更新日志（CHANGELOG）

格式参考 Keep a Changelog；版本号语义化。条目按用户可感知的变化组织，
工程细节见对应 git 提交与 docs/。

## [1.2.2] — 2026-09-28

### 聊天修复

- 中文标点不再吞掉加粗：新增 markdown-it-cjk-friendly，「**《书》**」「**“重点”**」等
  紧贴书名号/引号的强调标记正常渲染（单测 + 回归覆盖）。
- 上滑回读历史后发送消息：聊天自动回到底部并恢复流式跟随。
- 设置「界面语言」两个选项在窄面板/大字号下不再上下堆叠。

## [1.2.1] — 2026-09-28

### i18n 全量迁移合入

- 三批并行迁移合入：设置与静态页（含 HTML 全量 data-i18n*）、笔记与来路、对话与资料；
  目录扩充至 903 键，主界面（顶栏/设置/历史笔记/资料侧栏/来路/对话动作/确认框）完成中英文切换。
- 新增 data-i18n-placeholder 机制并迁移 19 处输入框占位提示。
- i18n 重构为零依赖叶子模块（locale 由入口注入），Node 单测链不再受宿主模块顶层副作用影响。
- 修复迁移过程中的三处回归：errors.js 底座依赖违规（架构门禁拦截后回退）、
  notes.js/notes-list.js 局部变量 t 遮蔽导致的 new_note 工具与笔记列表渲染故障。
- 迁移规范更新：底座模块（state/dom/errors/bridge）列入不迁移清单，见 docs/i18n.md。

## [1.2.0] — 2026-09-28

### i18n 基础设施（中文/English 可切换）

- 界面语言抽象落地：**中文为源语言与键**，English 走目录、查不到回退中文，增量迁移不破版
  （规范与术语表见 `docs/i18n.md`）。
- 设置面板新增「界面语言」行（中文 / English），按用户持久化（`locale` 偏好，服务端白名单校验）。
- 试点迁移面：顶栏全部按钮的 title/aria/文本、翻页导航（含动态 title）；切换即时生效
  （广播 `alongside:locale`）、刷新保持、可往返切回。
- 时间本地化：用户可见时间戳不再硬编码时区/locale（服务端「醒来后留下的想法」页戳
  从 `Asia/Shanghai` 改为设备本地时区）。
- 测试：`test/i18n.test.js`（目录完整性与回退）+ `docs/regression-i18n.js`（浏览器端
  切换/持久化/往返，9 项断言），已并入 `npm test` 链（`test:i18n`）。

## [1.1.2] — 2026-09-28

### 商业化与合规基础

- 闭源商业许可落地：根目录 `LICENSE`、最终用户许可协议草案（`docs/eula.zh.md`）、
  隐私声明草案（`docs/privacy.zh.md`）。
- 第三方组件许可汇总 `THIRD-PARTY-NOTICES.md`（vendored 7 项 + npm 生产/开发依赖 +
  Electron 运行时，含完整许可文本；`scripts/collect-third-party-licenses.cjs` 随打包自动刷新），
  并随 Windows 安装包/便携版一同分发。
- 发布流程：git tag、本 CHANGELOG、发布产物 SHA256 校验清单
  （`npm run release:hash` → `SHA256SUMS.txt`）。
- package.json 门禁（`npm run test:manifest`，test 链第一段）：防止清单被误改/抹掉
  （2026-09-28 曾发生 scripts 字段被本地未提交编辑整体删除、CI 与打包入口全断的事故）。

### 安全加固

- 成员令牌校验改为 timing-safe 比较（与主令牌一致）。
- 服务器形态启动日志不再每次全量打印访问令牌：仅首次生成时展示一次供保存，
  之后只显示前 8 位；完整令牌始终在 `.alongside-token`（0600）。
- 桌面版 `bridge.log` 增加轮转（5MB 滚动，保留 2 份历史）。

### 修复

- **翻页后整页布局崩坏**：翻页的 `scrollIntoView` 会级联滚动 `overflow:hidden` 的文档
  （反链区在视口高的正文区之后形成隐藏溢出），把顶栏滚出视口、反链区滚入屏内且无法滚回。
  改为只滚动正文区自身并重置文档滚动。
- **翻页箭头定位**：布局系统为箭头预留右侧轨道（箭头宽 + 8px + 滚动条位），
  箭头稳定落在纸面与滚动条之间，不再压正文或滚动条。
- **审阅开关竞态**（15002a0 回归）：关闭审阅后立即发起的修改不再因偏好持久化网络往返
  而误入提案路径；偏好保存改为乐观生效、失败回滚提示。
- 工具凭据库主密码最短长度 12 → 8 位。

### 已随 1.1.1 发布之后合入的功能（本版一并交付桌面安装包）

- 加密工具凭据库与内置 CLI 工具管理（9077fc8）、便携同级技能/CLI 发现（4366870）、
  本地 tvly 与 AnySearch 捆绑（b1d1ce7）、对话轮次撤回与恢复（9a77906）、
  右键插入双向页面链接（e0905b6）、陪伴基础的情感温度（bc5d7a1）、
  OAuth 压缩模型目录选择（edd762d）、压缩与聊天模型失败区分（3cac35a）等。

## [1.1.1] — 2026-09-27

首个 Windows 桌面发布版（NSIS 安装包 + 便携版 exe，Electron 外壳 + 内嵌桥接服务，
数据落 `%APPDATA%\alongside`，便携版落 exe 旁 `alongside-data\`）。此前以
服务器/WSL 形态分发。要点：

- Windows 桌面化：托盘、单实例、开机自启、令牌自动注入免粘贴、
  WSL 一键迁移既有数据（`docs/desktop-windows.md`）。
- 每用户持久化模型设置与界面偏好（15002a0）、独立压缩模型配置（cf9ec8a）。
- 桌面/移动文本选择菜单简化（0b9428b）、原生复制粘贴右键菜单（06f61c5）、
  确认对话框跟随阅读主题（6269307）。

## [1.1.0 及更早]

多 agent 并行开发期，未单独发版。功能面与设计决策见
[README](README.md)、[docs/product-narrative.md](docs/product-narrative.md) 与
[docs/project-assessment-2026-09.md](docs/project-assessment-2026-09.md)；
完整提交历史见 `git log`。
