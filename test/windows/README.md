# test/windows/ — 打包产物上的 Windows 验证

这一层**不进任何自动链**：被测对象是 `electron-builder` 打出来的产物，不是工作区源码，
所以只能在 Windows 上、对着已打包目录手动运行。`npm run test:windows` 只会打印本文件。

`npm test`、`test:fast`、`test:smoke` 和统一自动目标运行器均不会执行本层。发布记录必须注明实际 Windows 机器、打包目录、执行命令与结果，不能把打印本说明当作验证通过。

前四个 Node 模式脚本的 `process.argv[2]` 是**打包产物里的 `resources/server` 目录**，
例如 `dist\win-unpacked\resources\server`。脚本自带一次性数据目录与临时 HOME，不碰真实数据。

| 脚本 | 用什么跑 | 验证什么 |
| --- | --- | --- |
| `electron-context-menu.cjs` | **Electron 本体**（不是 Node） | 右键菜单与剪贴板：一次性窗口 + 夹具页面，不写任何用户数据 |

运行示例（PowerShell）：

```powershell
$exe    = "dist\win-unpacked\alongside.exe"
$server = "dist\win-unpacked\resources\server"

$env:ELECTRON_RUN_AS_NODE = 1

Remove-Item Env:\ELECTRON_RUN_AS_NODE
npx electron test\windows\electron-context-menu.cjs --context-menu-module="$((Resolve-Path "$server/electron/context-menu.js").Path)"
```

每个脚本都以非零退出码表示失败，失败信息直接打在 stderr。发版前跑一轮，结果记进发版清单。

历史提示：便携目录和搜索打包验证曾无入口引用（旧门禁只扫顶层 `.js`，看不见 `.cjs`）。
现在它们由本文件登记，`scripts/check-test-registry.cjs` 会检查这张表与目录是否一致。
