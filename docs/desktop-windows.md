# Windows 桌面应用（Electron）

并肩提供 Windows 桌面形态：Electron 窗口 + 内嵌桥接服务子进程。内核与服务器部署完全同一套代码（`alongside-bridge.js` 原样运行在 Electron 自带的 Node 上；当前 Electron 44.4.5 内置 Node 24.21.0，提供 `node:sqlite`），无原生模块、无独立数据库。

## 形态要点

| 维度 | 桌面版行为 |
| --- | --- |
| 程序目录 | `%LOCALAPPDATA%\Programs\alongside`（只读使用，NSIS 用户级安装，无需管理员） |
| 数据目录 | `%APPDATA%\alongside`（`alongside.db`、`.alongside-token`、`images\`、`.alongside-backups\`、`bridge.log`） |
| 监听地址 | `127.0.0.1`，端口优先 8789（避开 WSL 服务的 8787：WSL2 mirrored 网络下 WSL 内监听 8787 会“影子”占据 Windows 侧同端口，导致桌面端口随 WSL 启停漂移、localStorage 按端口分裂），被占用则顺延至 8790–8796（保持在浏览器伴随探测范围内），仍冲突交给系统分配（不触发 Windows 防火墙弹窗）。选定端口绑定失败时进程直接报错退出（严格端口模式），不再静默漂移 |
| 令牌 | 首启自动生成于数据目录，经 preload 自动写入页面 localStorage，另有请求头兜底注入——无需手动粘贴 |
| 单实例 | 重复启动会聚焦已有窗口 |
| 卸载/升级 | 只动程序目录，数据目录永不删除（`deleteAppDataOnUninstall: false`） |

页面右键提供剪切、复制、粘贴、粘贴为纯文本和全选。菜单根据选区与可编辑状态启用：笔记正文、聊天输入框和设置输入框可粘贴，助手回复等只读文字可选中复制；同源子窗口也支持。正文选区的“聊聊这句／说不清这里”也在右键菜单里，不再显示下方浮层；切换笔记或改变选区后，旧菜单不能引用之前的句子。操作使用 Electron 原生编辑命令，保留编辑器的剪贴板处理。

菜单（Alt 呼出）：打开数据目录、复制访问令牌、重新加载、开发者工具、退出。

## 构建

在仓库目录（Windows 或 WSL 均可，Linux 可交叉产出 Windows 安装包）：

```bash
npm ci
node scripts/make-icon.cjs   # 生成 build/icon.ico；无 Chrome 环境可跳过并删去 electron-builder.yml 的 win.icon
npm run desktop:package      # 产物在 desktop-dist/：alongside Setup <版本>.exe
```

`desktop:package` 会先运行 `scripts/stage-voice-runtime.cjs`，把语音运行依赖
（transcribe-cpp + edge-tts-universal 的依赖闭包，约 40 包/70MB）从仓库根
node_modules 按依赖闭包拷到 `.voice-runtime/node_modules`，再作为 extraResources
装入 `resources/server/node_modules`。语音模型（qwen3-asr-0.6b GGUF，约 850MB）
**不进安装包**：首次使用麦克风时由桥接后台从 hf-mirror 下载到
`%APPDATA%/alongside/voice-models/`，也可用 `ALONGSIDE_VOICE_MODEL_DIR` 指向共享目录。
Windows 上 ASR 自动走 Vulkan（RDNA4 显卡实测 215ms/11s 音频）；无 GPU 时自动回退 CPU。

### 复用 Handy 已下载的模型（可选）

与 Handy 听录（handy-computer org）同一 transcribe-cpp/ggml 生态，模型文件可直接互换：
设 `ALONGSIDE_VOICE_MODEL_FILE=Qwen3-ASR-1.7B-Q5_K_M.gguf`，
`ALONGSIDE_VOICE_MODEL_DIR` 指向 `%LOCALAPPDATA%` 下 Handy 的 HF 缓存
（或把文件拷进 voice-models 目录）。实测 0.2.4 可加载 1.7B Q5_K_M 并正确转写。
注意：
- 自定义文件名且未配 `ALONGSIDE_VOICE_MODEL_URL` 时，自动下载**禁用**（fail-closed，
  防止把 0.6B 的 URL 下载到 1.7B 文件名下），文件已存在即可直接用；
- VRAM 不跨进程共享：Handy 与并肩各自加载一份（1.7B Q5_K_M ≈ 1.9GB/进程）；
  并肩侧 ASR 闲置 5 分钟自动卸载，不常驻。听录精度需求不高时用默认 0.6B
  （850MB/进程，实测已足够快且准）更省显存。

升级 Electron 时还要运行完整 `npm test` 与 `npm audit`，并核对 NSIS、portable 两个 exe
中 `resources/server/` 的代码与本次源码一致。`node scripts/run-tests.cjs integration/services:desktop` 用普通 Node
检查启动器和数据目录契约；主版本升级还需用候选 Windows `alongside.exe` 的
`ELECTRON_RUN_AS_NODE=1` 模式，在隔离数据目录实际拉起打包后的桥接服务，验证鉴权接口。
窗口与安装/卸载操作应在原生 Windows 环境另行验收。
右键菜单可用 `npx electron test/windows/electron-context-menu.cjs` 验收（需要桌面会话）；它在临时配置和测试页面中实际触发右键、原生菜单及剪贴板命令，覆盖编辑区、只读文本、密码框和子窗口。

开发调试用 `npm run desktop`，直接以仓库为服务端目录、数据照常落用户数据目录。

## 热补丁：不重装升级已安装实例

服务端与页面文件全部在 `resources\server\`（asar 外的纯文件），Electron 主进程代码在
`resources\app.asar`。只改 `alongside-*.js/css` 与 `alongside-notes.html` 的版本可以不重装热补：

1. 确认应用未运行（任务管理器无 `alongside.exe`；若在运行先退出，避免备份 worker 读到新旧混合代码）。
2. 备份：把 `resources\server\` 下将被替换的文件拷到 `desktop-dist\patch-backup-<时间戳>\`。
3. 同步：把仓库里同名文件（构建产物须先 `npm run build`）拷入 `resources\server\`；`vendor\`、`bn-assets\` 一般不变。
4. 校验：对每个替换文件做 `md5sum` 比对，避免 9P 文件系统拷贝截断。
5. 启动应用，看 `%APPDATA%\alongside\bridge.log` 的启动行，并 `curl http://127.0.0.1:8789/alongside-notes.html`（端口被占时应用顺延 8790–8796）验证新页面已下发。

热补丁不更新「关于」里的版本号（它在 asar 内）；之后任何时候运行新版 Setup 都会无损升级并校正版本。

## 从 WSL/服务器迁移既有数据

1. 停掉旧实例（WSL：`systemctl --user stop alongside`），避免两个进程挂同一个库。
2. 把旧数据目录的 `alongside.db`（连同 `-wal`/`-shm`，若有）、`.alongside-token`、`images\` 整体拷入
   `%APPDATA%\alongside\import\`（资源管理器地址栏可直接输入 `\\wsl$\<发行版>\home\<用户>\alongside`）。
3. 首次启动桌面应用时自动把 `import\` 收编进数据目录根并清空 `import\`。
   数据目录已有数据库时不会执行迁移；也可以直接把文件放到 `%APPDATA%\alongside` 根。

注意：不要让 WSL 服务与桌面版同时打开同一份数据库文件（跨 9P 文件系统的 WAL 不安全）。

## 与服务器部署的差异

- 只监听本机回环，不再对外提供局域网访问；多设备共享请继续用服务器/WSL 形态。
- 网络搜索内置官方 `tvly` CLI 0.1.8 与独立 Windows Python 3.13.15；不需要安装系统 Python、Node 或 WSL。设置 → 模型中填写 Tavily API Key。
- AnySearch 3.1.1 技能随包提供，在技能库中勾选并按现有策略确认执行；`runtime.conf` 指向内置 Electron Node 运行时。设置 → 模型中单独填写 AnySearch Key，匿名额度由服务方决定。两组 Key 按用户保存在 SQLite 中，不放入命令参数。技能执行仍遵守设备所有者权限。
- 环境变量沿用服务端约定（`ALONGSIDE_TOKEN`、`ALONGSIDE_TVLY_BIN` 等，经 Windows 用户环境变量设置后重启生效）；桌面端口可用 `ALONGSIDE_DESKTOP_PORT` 指定首选值。
- 自动备份（设置 → 数据与备份）照常可用，快照落在数据目录 `.alongside-backups\`。NAS 副本可在该界面直接配置：先把 NAS 映射为网络驱动器（如 `Z:\`，映射时勾选"登录时重新连接"），再填备份目录（`Z:\alongside-backups`）、挂载点（`Z:\`）和网络来源（`\\192.168.x.x\共享名`）；界面保存即持久化到数据目录的 `.alongside-backup.json`。

## 排障

- 桥接服务 stdout/stderr 全量写入 `%APPDATA%\alongside\bridge.log`。
- 启动失败会弹窗并给出日志路径；常见原因是端口被占用（应用会自动顺延，无需处理）或杀毒软件拦截未签名 exe。
- 安装包未做代码签名，SmartScreen 首次运行会提示“仍要运行”；介意的话自行用自签证书对 `desktop-dist/` 产物签名。
- 回归测试：`node scripts/run-tests.cjs integration/services:desktop`（纯 Node，验证数据目录分离、旧行为不回归、备份 worker 路径、启动器握手）。
- **打开旧笔记且保存 404（“笔记页不存在”）**：历史上由端口漂移引起——同一浏览器/桌面曾在另一份桥接库（另一端口或 WSL 侧实例）打开笔记，本地草稿信封指向那份库的 note_uid。现已双保险：默认端口 8789 + 严格端口模式消除漂移；启动检测到信封指向的笔记/页不在当前库时自动丢弃外来草稿、改开库内最近笔记并修复会话指针（会弹提示“本地草稿指向的笔记不在此工作区…”）。保存阶段如再退到 404，也会提示刷新自愈而非静默失败。回归：`node scripts/run-tests.cjs browser/pages:note-pages,foreign-envelope,draft-base,cross-note,load-midturn,timeout-retry && node scripts/run-tests.cjs browser/media:review-staged-save,note-audio,media-review,media-guard,image-paste,file-paste,table-paste,media-menu && node scripts/run-tests.cjs browser/pages:title-xss,session-switch,outbox-window,multipage-proposals`（test/regression-foreign-envelope.js）。
- **技能库无法加载（WSL 已停）**：若技能运行环境此前设为 WSL，WSL 停止后 `/api/skills` 不再整体失败；面板会显示环境错误，同时保留“运行环境”下拉，可切回“本机”重新读取。回归：`node --test test/unit/skills.test.js && node scripts/run-tests.cjs browser/tasks:skills,skills-offline,voice-player`（test/regression-skills-offline.js）。


## 搜索运行时构建与新机检查（2026-09-28，历史记录）

> 历史验收：以下小节记录 2026-09-28 的打包资源检查；当时的接入还是旧 Google OAuth。
> 1.6.2 的双目标 Windows 包已在 `desktop-dist/alongside-1.6.2-openai-oauth/` 构建并做了包内文本比对，
> 但不含真实 ChatGPT 账号的模型、额度或生图能力验收。

构建机先运行 `python3 scripts/prepare-search-runtime.py`，按 `search-tools/windows-runtime.lock.json` 中的官方 URL 和 SHA-256 生成 `.search-runtime/win32-x64`。这是构建步骤，最终用户不用运行。`npm run desktop:package` 会先校验生成清单及 AnySearch 官方脚本校验和，随后将运行时一起装入 NSIS 与 portable。不要只复制开发机的 Linux tvly 入口。

构建机还需运行 `python3 scripts/prepare-managed-tools.py`，按 `search-tools/managed-tools.lock.json` 锁定的官方 wheel 与 SHA-256解包 rdt 0.4.1、zhihu-cli 0.6.0 到 `.search-runtime/tool-packages`，含 vendor 依赖与 `alongside-tool.json` 清单；同一前置校验会核对逐文件清单，electron-builder 把工具包装入 `server/search-tools/builtin-cli`。

设置 → 模型 → 检查功能可用性检查当前程序资源及已保存配置；这不是供应商连通性或额度验证。

| 功能 | 新机器需求 |
| --- | --- |
| SQLite、编辑器、Markdown、PDF/EPUB/Word、导出 | 程序内置 Node、资源和依赖 |
| Tavily 搜索与提取 | 内置 CLI + Python；配置 Key，能访问 Tavily |
| 内置 rdt / zhihu-cli 搜索 | 内置工具包；在命令工具中设主密码、导入凭据并验证，能访问 Reddit/知乎 |
| AnySearch 搜索、领域发现、批量与提取 | 内置 skill + Electron Node；启用技能，能访问 AnySearch |
| 聊天、压缩、生图、后台研究 | 相应服务凭据／Sign in with ChatGPT（OpenAI OAuth）、网络、模型权限和额度；目录列出不等于账号有权限 |
| 自定义技能、独立 CLI、WSL 命令 | 可选扩展；用户指定的外部程序/WSL 仍需自行配置 |
| NAS 备份 | 当前 Windows 可访问的共享和映射，不沿用旧机不可用盘符 |
| portable 数据 | exe 所在目录可写；不可写时明确报错 |

已验证 Windows 打包资源在空 PATH、全新 HOME 下通过真实子进程调用 tvly 与 AnySearch，并向本地模拟服务完成请求及 Key 传递。这不代表在用户 VMware 内验证了外网、防火墙或服务方额度。没有替换正在运行的已安装应用。

## Portable 自带的 skills 与 cli 目录

portable 启动时会在 exe 同级创建 `skills` 和 `cli`，同时保留用户目录的读取：

```text
Alongside/
├─ alongside 1.1.1.exe
├─ alongside-data/          # 数据库、启用状态和命令配置
├─ skills/
│  └─ my-skill/
│     ├─ SKILL.md
│     └─ scripts/
└─ cli/
   └─ my-tool/
      ├─ my-tool.exe
      └─ 其他配套文件
```

- 技能库选择“本机”，刷新、勾选并保存。同名技能优先使用便携目录，其次 `%USERPROFILE%\.agents\skills`；内置 AnySearch 保留自己的实现。界面显示来源和两个技能目录。
- 命令工具刷新后，“发现的本机工具”显示便携 `cli` 内的 exe（支持往下三层子目录）。点击添加，补充用途后保存；默认运行前确认。原有绝对路径、PATH 名称及 `%USERPROFILE%\.agents\commands.json` 模板仍然可用。
- 通过发现入口加入的工具保存为 `portable:cli/my-tool/my-tool.exe`。执行时以当前 portable 所在目录解析；整体移动 exe、alongside-data、skills、cli 后，配置继续可用。
- 本机技能调用 CLI 名称时也会查便携 cli；同名 exe 有多个时必须使用完整 `portable:cli/...` 路径。子进程 PATH 包含便携 cli 与已发现工具目录，不改系统 PATH。
- 放入 Windows 可执行 CLI 的完整发行目录；外部 CLI 的依赖仍须随工具带上或安装。`.py/.js/.cmd/.bat` 不作为独立 exe 自动发现，需要配置对应运行程序。这里不扫描 WSL 中的 Windows 便携目录。
- 原来手工填写的绝对路径保持原样；希望随目录移动的工具，请从便携发现入口重新加入。
- 内置 rdt / zhihu-cli 工具包在 portable 首次启动时种入 `cli/`（仅缺失时，不覆盖你放的同名目录）；它们的凭据保存在加密工具凭据库中，随 alongside-data 数据库走，不写入 cli 目录。
