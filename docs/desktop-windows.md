# Windows 桌面应用（Electron）

并肩提供 Windows 桌面形态：Electron 窗口 + 内嵌桥接服务子进程。内核与服务器部署完全同一套代码（`alongside-bridge.js` 原样运行在 Electron 自带的 Node 上，`node:sqlite` 同为 22.x 内核），无原生模块、无独立数据库。

## 形态要点

| 维度 | 桌面版行为 |
| --- | --- |
| 程序目录 | `%LOCALAPPDATA%\Programs\alongside`（只读使用，NSIS 用户级安装，无需管理员） |
| 数据目录 | `%APPDATA%\alongside`（`alongside.db`、`.alongside-token`、`images\`、`.alongside-backups\`、`bridge.log`） |
| 监听地址 | `127.0.0.1`，端口优先 8787，被占用则顺延至 8788–8796，仍冲突交给系统分配（不触发 Windows 防火墙弹窗） |
| 令牌 | 首启自动生成于数据目录，经 preload 自动写入页面 localStorage，另有请求头兜底注入——无需手动粘贴 |
| 单实例 | 重复启动会聚焦已有窗口 |
| 卸载/升级 | 只动程序目录，数据目录永不删除（`deleteAppDataOnUninstall: false`） |

菜单（Alt 呼出）：打开数据目录、复制访问令牌、重新加载、开发者工具、退出。

## 构建

在仓库目录（Windows 或 WSL 均可，Linux 可交叉产出 Windows 安装包）：

```bash
npm ci
node scripts/make-icon.cjs   # 生成 build/icon.ico；无 Chrome 环境可跳过并删去 electron-builder.yml 的 win.icon
npm run desktop:package      # 产物在 desktop-dist/：alongside Setup <版本>.exe
```

开发调试用 `npm run desktop`，直接以仓库为服务端目录、数据照常落用户数据目录。

## 从 WSL/服务器迁移既有数据

1. 停掉旧实例（WSL：`systemctl --user stop alongside`），避免两个进程挂同一个库。
2. 把旧数据目录的 `alongside.db`（连同 `-wal`/`-shm`，若有）、`.alongside-token`、`images\` 整体拷入
   `%APPDATA%\alongside\import\`（资源管理器地址栏可直接输入 `\\wsl$\<发行版>\home\<用户>\alongside`）。
3. 首次启动桌面应用时自动把 `import\` 收编进数据目录根并清空 `import\`。
   数据目录已有数据库时不会执行迁移；也可以直接把文件放到 `%APPDATA%\alongside` 根。

注意：不要让 WSL 服务与桌面版同时打开同一份数据库文件（跨 9P 文件系统的 WAL 不安全）。

## 与服务器部署的差异

- 只监听本机回环，不再对外提供局域网访问；多设备共享请继续用服务器/WSL 形态。
- 网络搜索依赖 Tavily CLI：桌面机默认没有 `tvly`，聊天里的搜索/提取工具会返回不可用。安装后
  `setx ALONGSIDE_TVLY_BIN "C:\路径\tvly.exe"` 并重启应用即可启用。
- 环境变量沿用服务端约定（`ALONGSIDE_TOKEN`、`ALONGSIDE_TVLY_BIN` 等，经 Windows 用户环境变量设置后重启生效）；桌面端口可用 `ALONGSIDE_DESKTOP_PORT` 指定首选值。
- 自动备份（设置 → 管理员入口 → 数据与备份）照常可用，快照落在数据目录 `.alongside-backups\`。NAS 副本可在该界面直接配置：先把 NAS 映射为网络驱动器（如 `Z:\`，映射时勾选"登录时重新连接"），再填备份目录（`Z:\alongside-backups`）、挂载点（`Z:\`）和网络来源（`\\192.168.x.x\共享名`）；界面保存即持久化到数据目录的 `.alongside-backup.json`。

## 排障

- 桥接服务 stdout/stderr 全量写入 `%APPDATA%\alongside\bridge.log`。
- 启动失败会弹窗并给出日志路径；常见原因是端口被占用（应用会自动顺延，无需处理）或杀毒软件拦截未签名 exe。
- 安装包未做代码签名，SmartScreen 首次运行会提示“仍要运行”；介意的话自行用自签证书对 `desktop-dist/` 产物签名。
- 回归测试：`npm run test:desktop`（纯 Node，验证数据目录分离、旧行为不回归、备份 worker 路径、启动器握手）。
