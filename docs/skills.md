# 技能库与通用命令

侧栏顺序为 **资料库｜任务｜技能库｜命令工具**。技能文件共用，每篇笔记的陪伴者分别保存启用列表、运行环境和命令执行方式。技能默认不启用；默认命令执行方式为「运行前由我确认」。

## 使用

1. 把完整技能文件夹放入 `~/.agents/skills/<目录名>/`，入口是 `SKILL.md`。技能库可搜索、查看说明、勾选并保存。
2. 让陪伴者使用已启用技能。它可以按需读说明、脚本、参考文件，检查程序依赖，再执行命令。
3. 待确认命令显示在技能库顶部。核对程序、参数、工作目录、标准输入和超时后确认，也可以取消。运行中的命令可停止，结果可刷新查看。
4. 「来路 → 工具经历」可以搜索本陪伴者的命令和输出。技能经历不会自动成为长期记忆；陪伴者可按任务需要回看、提炼有来源的记忆。

Windows 桌面版可选「本机」或「WSL」。WSL 使用默认发行版的用户目录和现有命令环境；你的 Linux 技能放在该环境的 `~/.agents/skills`。本机使用 Windows 用户目录。切换运行环境后重新勾选并保存技能。凭据由技能按自身约定读取，应用不内置站点或账号适配器。

## 工具契约

- `list_skills`：列出技能元数据、启用状态、环境和路径。
- `read_skill`：读取已启用技能内的说明/文本资源，支持分页；拒绝越界路径和越界符号链接。
- `check_skill`：检查所需程序是否在所选环境可用。
- `run_skill_command`：通用 `program`、`args`、`stdin`、`cwd`（skill/workspace）、`timeout_ms`（1秒到5分钟）。shell 语法需显式调用 bash、PowerShell 等程序。
- `skill_command_status`：状态、退出码和输出分页；可等待最多10秒。
- `cancel_skill_command`：取消未执行命令，或停止运行中的进程树。
- `recall_skill_runs`：搜索当前陪伴者的执行记录，再用状态工具读取详情。

只读讨论模式不开放执行/取消工具。后台任务调度器目前不运行技能命令；此功能接入交互陪伴者工具循环。

## 权限和运行边界

这是设备所有者的本地执行能力：命令具有当前系统用户权限，可以访问文件、网络和现有凭据。只启用可信技能。独立工作目录用于整理文件，**不是系统沙箱**。成员账号不开放主机命令能力。

每位陪伴者最多一个运行命令，全局最多四个；每条标准输出/错误最多保存64000字符，超量明确标记。待确认命令保存配置版本和入口文档哈希，配置/文档变化后拒绝旧确认；重复确认不会重复执行。服务重启把未完成记录标记为中断，不自动重跑。外部写操作中断后需要核对真实服务结果，不能据本地状态推断未发生副作用。

Linux 通过独立进程组、Windows 通过进程树、WSL 通过 Linux 进程组与独立超时回收一般子进程；刻意脱离进程组的守护程序不属于沙箱保证。工作目录和记录保留在原设备，技能、运行依赖和外部凭据不随笔记自动迁移。

## 验证

- `node --test test/unit/skills.test.js && node scripts/run-tests.cjs browser/tasks:skills,skills-offline,voice-player`：真实子进程的参数/标准输入、两种无关技能、确认幂等、跨陪伴者隔离、配置变化、依赖、失败、超时/取消、输出截断；真实 Chrome 中侧栏选择、模型工具循环、确认和输出、来路查询、纸白/夜读与窄屏。
- `node test/windows/skills.cjs <serverDir>`：用打包后的 Electron 以 `ELECTRON_RUN_AS_NODE=1` 运行；临时数据及临时 Windows 技能目录，验证 Windows 原生命令和 WSL。要求默认 WSL 已有 `moltbook-interact` 及其凭据，仅调用其只读 `test` 命令，绝不发布内容。

### 2026-09-27 验收与发布

248 项单元测试通过；技能库 Chrome 回归、任务侧栏回归、来路界面回归、17 项工具续轮回归、依赖边界检查通过。Windows 打包 Electron 的原生命令、WSL 参数/输出/超时及现有 Moltbook 凭据的只读调用通过。WSL 启动器使用 `setsid --wait`，避免父启动器提前退出丢失输出。

1.1.0 安装版与 portable 位于 `desktop-dist/alongside-1.1.0-skills/`；从两份 EXE 提取核心前后端文件，与源文件逐字节一致。未覆盖用户正在使用的 Windows 安装。WSL 服务已在数据库备份后重启，线上技能目录读取成功，默认未给陪伴者启用任何技能。


## 独立命令工具（2026-09-27）

“命令工具”与技能库并列，直接配置 CLI，不要求 SKILL.md。每位陪伴者独立保存名称、编号、程序路径、用途/参数示例、运行环境、执行方式（禁用/确认/自动）。应用不会替你安装 CLI。

- `list_command_tools` 查看配置和权限；`run_command_tool` 只接受 tool_id、args、stdin、timeout_ms，执行器从用户配置取程序路径，拒绝调用者覆盖 program/cwd。默认使用陪伴者工作目录。
- `command_status`、`cancel_command`、`recall_command_runs` 共用技能执行器与持久化记录、并发上限、超时/进程树停止。配置变化后旧确认失效；服务重启不会自动重放。
- 只读讨论不开放运行/取消；交互陪伴者可用，后台任务执行器暂不接入。命令结果不自动变成长期记忆。
- 注册工具只固定入口，不限制该 CLI 的子命令，也不是系统沙箱。外部写入仍需符合用户当前授权。
- “加载 Bash 用户环境”用于 Linux/WSL 中通过 `.bashrc` 提供 PATH 或凭据的程序，调用 `/bin/bash -ic 'exec "$@"'`，程序与参数始终作为独立 argv。默认继承应用环境；Windows 本机不开放 Bash 选项。启动文件会按现有用户配置执行，凭据不存进本应用的工具配置。
- 可选工具模板位于本机 `~/.agents/commands.json`，JSON 数组，每项为 id/name/program/description/runtime/shell_env；点击“添加”后保存到当前陪伴者，默认运行前确认。文件只保存路径与说明，不保存凭据。Windows 模板可指定 runtime=wsl 和 Linux 程序路径。
- 新表 `companion_command_config` 保存按 user/note_uid 的配置及版本；`skill_runs.source_kind` 区分 skill/command，旧记录默认为 skill。“来路 → 工具经历”同时保留两类记录。

命令相关回归由 `node --test test/unit/skills.test.js && node scripts/run-tests.cjs browser/tasks:skills,skills-offline,voice-player`（test/unit/skills.test.js 单测）与 `npm test` 链尾的 `node scripts/run-tests.cjs browser/tasks:commands` 共同验证，覆盖独立配置与权限、程序固定、原始 argv/stdin、确认幂等、隔离、并发/超时/停止，以及 Chrome 工具注册、模拟模型发起工具调用、真实子进程输出和纸白/夜读/窄屏（旧别名 `test:commands` 已删，见 TASK-33）。`test/windows/commands.cjs <serverDir>` 在 Windows Electron 的 Node 模式下验证本机及 WSL CLI；设置 ALONGSIDE_LIVE_CLI=1 才执行 rdt/zhihu-cli 各一次只读公开搜索，使用现有凭据，不发布内容。

### 凭据执行边界（2026-10-12）

- 外部 `zhihu-cli` 在 Linux/WSL 使用 Bash 用户环境加载已有 `ZHIHU_ACCESS_SECRET`；新配置及执行时规范化这个来源，不复制密钥、不重建密钥链。托管 manifest 仍只使用账号加密凭据库。
- 技能库新增“命令环境”设置，依赖 `.bashrc` 凭据的可信技能可显式启用 Bash 用户环境；默认不读取或猜测技能的秘密文件。
- `list_command_tools` 返回凭据库状态或 external environment 来源及 `verified:false`；外部环境不被假称为已认证。
- worker 清除继承的应用私密变量，但允许可信服务端注入 `ALONGSIDE_RDT_CREDENTIAL` 和 `ELECTRON_RUN_AS_NODE`；rdt凭据不写入argv或模型上下文。
- 新增任意skill并不自动产生不存在的第三方账号凭据。需要凭据库解锁、首次导入或第三方续期时，必须明确报错；禁止用自动搜索密钥文件或跨账号复用来掩盖未就绪。

### 独立 CLI 验收

- 全单元267项通过；独立命令Chrome回归验证模型工具注册与模拟模型调用、真实子进程确认/输出、保存刷新和390px窄屏。原技能库与来路回归通过，依赖边界检查通过。
- 真实 Windows Electron → WSL：rdt 与 zhihu-cli 均成功完成一次公开搜索并返回 JSON。知乎初测 KEYCHAIN_UNAVAILABLE；原因是已有 ZHIHU_ACCESS_SECRET 在 Bash 用户环境中，直接 WSL exec 不继承。启用通用 shell_env 后复测成功，未复制或输出凭据。
- 两工具加入 WSL 和 Windows 的本机工具目录，且为两端当前陪伴者保存配置，默认运行前确认；Windows用WSL，知乎开启Bash用户环境。保存配置前分别进行了SQLite一致性备份。其他陪伴者从工具目录按需添加。
- WSL对应服务已重启并核对配置API及在线前端字节；Windows旧进程未替换。1.1.0双包原地更新于 desktop-dist/alongside-1.1.0-ferment-exploration，两包抽取后端、host JS/CSS及HTML均与源码一致；最终包的原生Windows命令与WSL两CLI帮助调用通过。


## 内置 CLI 与工具凭据库（2026-09-28）

rdt 0.4.1 与 zhihu-cli 0.6.0 按官方 wheel 锁定在 `search-tools/managed-tools.lock.json`（SHA-256），随应用分发，不要求用户另行安装。

- 构建机运行 `python3 scripts/prepare-managed-tools.py` 解包到 `.search-runtime/tool-packages/<工具>/`，含 vendor 依赖、入口脚本和 `alongside-tool.json` 清单（runtime/entry/args/auth/description）；`npm run predesktop:package` 会先校验逐文件清单。
- portable 首次启动把内置工具包种到 exe 同级 `cli/`（仅缺失时，不覆盖用户改动）；命令工具刷新发现后保存为 `portable:cli/rdt/alongside-tool.json` 这样的清单入口。执行时按清单选择运行时：Windows 用包内 Python，Linux 用系统 python3，runtime=wsl 时路径经 `wslpath` 转换。
- 启动前校验清单指纹并拒绝越出工具目录的入口与参数；`--secret/--api-key/--password` 一类认证参数和 `login/logout/init` 被拒绝，凭据只从凭据库注入。

### 工具凭据库

- 每个账号一把主密码（12–1024 字符），scrypt（N=32768）派生密钥，AES-256-GCM 加密每条凭据，AAD 绑定账号、工具与程序入口。新表 `tool_vaults`、`tool_credentials`；主密码不落盘，服务重启后锁定，闲置 15 分钟自动锁定。忘记主密码只能重置凭据库，不影响工具配置和笔记。
- 命令工具界面按工具验证并保存：知乎填 Access Secret，rdt 粘贴或导入 Cookie JSON（含 reddit_session）。验证即用该凭据跑一次只读状态命令，成功才替换已存凭据；失败保留旧凭据。退出登录删除该工具凭据。
- rdt 凭据经 `ALONGSIDE_RDT_CREDENTIAL` 注入，启动器只在内存中生效：不读其他浏览器登录，不写明文 cookie 文件；知乎凭据经环境变量传入（WSL 经 WSLENV）。凭据不发送给聊天模型；运行输出中的凭据值替换为 `[凭据已隐藏]`。
- 快照备份会剔除 `tool_vaults` 与 `tool_credentials` 两表，凭据不随备份外发。

`node --test test/unit/tool-manager.test.js && node scripts/run-tests.cjs browser/tools:tool-auth` 验证库加密与锁定、清单防篡改与 Cookie 结构校验（`test/unit/tool-manager.test.js`），以及 Chrome 回归：清单发现、创建/解锁/锁定、错误与有效凭据验证、Cookie 文件导入、输出脱敏、退出登录、重置与夜读/窄屏。`node scripts/verify-search-runtime.cjs` 覆盖运行时与工具包完整性。
