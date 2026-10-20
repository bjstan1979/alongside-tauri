# 书架角色与长期记忆

## 产品边界

一个 bookshelf 对应一个 agent 角色；书架下可以有多篇主题笔记，每篇笔记可有多页。名字、性格与精炼长期记忆属于 `(user, bookshelf_uid)`，同一书架的笔记和页面共用；「这篇的约定」、修订账本、资料与会话仍按 `note_uid` 隔离。打开另一篇笔记会切换当前可见工作区和会话，但不清空同一角色的身份与记忆。

顶栏书架按钮显示当前角色的笔记网格（图标、标题、页数与更新时间），点击卡片进入现有 pages 工作区。顶栏文档菜单的“在当前笔记新建页”只新增当前笔记的一页；新主题笔记在书架视图创建，设置中的“创建新书架角色”才会开启新角色。

## 存储与迁移

- **书架**：`bookshelves`，保存标题、图标和版本。
- **角色身份**：`bookshelf_profiles`，保存名字与人格，带版本 CAS。
- **精炼长期记忆**：`bookshelf_memories`，最多 16000 字符，带版本与更新时间。
- **记忆账本**：`bookshelf_memory_revisions`，按书架保存最近 100 个成功写入版本，含完整内容、用量、来源（用户 / 陪伴者 / 系统）、工具名、摘要、回合与请求 ID。旧库升级时只为当时已有记忆补一条系统基线，不虚构更早历史。
- **归属**：`notes.bookshelf_uid`。该列有不可变触发器；旧客户端不能把笔记改挂到其他书架。
- **兼容 API**：`/api/companion-profile` 与 `/api/companion-memory` 仍接收当前 `note_uid`，服务端通过该笔记解析书架，不允许调用方直接猜书架身份。
- `/api/companion-memory` 的 GET、400 与 409 响应携带 `current_length` 与 `limit`；系统提示同样显示当前用量，接近 16000 字时模型须先整理再提交。409 工具错误会带回最新完整记忆，供模型合并后重试，不能盲目覆盖。
- `/api/companion-memory/revisions` 只读返回最近版本；`/api/companion-memory/restore` 以当前版本 CAS 把指定历史内容写成新版本，来源记为用户并追加“恢复记忆版本 N”账本，不删除任何历史。

升级时每篇旧笔记先独立成一个书架，并复制原 `companion_profiles` / `companion_memories` 到书架级表；不按名字、人格文本或标题自动合并角色。旧表和旧数据保留作为回滚与迁移见证，新链路不再写入。书架视图可把笔记移动到另一个书架；移动会切换该笔记使用的 agent 角色，移回原书架可恢复原角色资料。没有笔记的空书架可连同其名字、人格与记忆删除。

删除一篇笔记会删除该笔记的正文、页面、修订、约定、资料关联与任务数据，但不删除书架、角色身份或精炼长期记忆；空书架仍可在书架视图中新建主题笔记。原始对话继续按既有会话与绑定策略保留。

设置 → 长期记忆显示当前 `X/16000` 用量和最近修订。用户可展开一条查看摘要与开头预览，再显式确认恢复；恢复会替换当前编辑草稿并追加新修订。账本保留最近 100 版，更早版本由整库备份保护。

后台发酵队列中的「沉淀到记忆」只生成带来源的可编辑草稿，不直接写库。用户保存后，记忆条目保留 ferment_id、原文说话者、摘录和可选新材料链接，并明确区分陪伴者推断与用户确认。

## 相处来路

相处原话仍复用 `messages`，不复制第二份聊天存储。`recall_companion` 按当前笔记的会话及 `context_bindings` 回查，跨笔记共享的是角色记忆，不是把其他笔记的聊天自动当作当前上下文。旧全局 `memories` 仍只是人工档案，不自动注入模型请求。

模型可用 `read_bookshelf` 获取同书架笔记目录，用 `read_note` 只读其他主题笔记；要修改另一篇笔记，必须先 `load_note` 把它变成用户当前可见工作区，再 `read_workspace` / `edit_workspace`。隐藏笔记不会被后台直接改写。

## 验证

`node --test test/integration/bookshelves.test.js && node scripts/run-tests.cjs browser/data:bookshelves` 覆盖旧笔记级角色迁移、重启幂等、同书架新建主题、角色与记忆共享、笔记移动、空书架删除、图标白名单和越权书架拒绝；真实 Chrome 部分覆盖书架网格、当前笔记返回、主题切换、图标元数据、角色共享、整理操作、桌面与手机布局。`node scripts/run-tests.cjs browser/companion:companion-memory`、`node scripts/run-tests.cjs browser/security:identity`、`node scripts/run-tests.cjs browser/pages:note-pages,foreign-envelope,draft-base,cross-note,load-midturn,timeout-retry && node scripts/run-tests.cjs browser/media:review-staged-save,note-audio,media-review,media-guard,image-paste,file-paste,table-paste,media-menu && node scripts/run-tests.cjs browser/pages:title-xss,session-switch,outbox-window,multipage-proposals`、`node scripts/run-tests.cjs browser/data:persistence`、`node scripts/run-tests.cjs browser/pages:session-continuity`、`node scripts/run-tests.cjs browser/tasks:tasks,wake-voice`、`node --test test/unit/ferment.test.js && node scripts/run-tests.cjs browser/companion:ferment` 验证旧身份、页面、会话、后台唤醒和发酵链路。
