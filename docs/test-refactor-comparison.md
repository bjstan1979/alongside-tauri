# 93 套件新旧离线对照

基线：`48bc938`。初次比较每侧并发 2，100 秒套件上限。tool-continuation 的真实耗时约 120 秒，因此原版的 100 秒超时不可当作产品失败。后续重复验证预算为 330 秒。

| 套件 | 目标 | 原版首次 | 新版首次 | 归因/后续 |
|---|---|---|---|---|
| chat-grab | `browser/chat` | 通过 | 通过 | 一致通过 |
| chat-controls | `browser/chat` | 通过 | 通过 | 一致通过 |
| chat-tidy | `browser/chat` | 通过 | 通过 | 一致通过 |
| chat-markdown | `browser/chat` | 通过 | 通过 | 一致通过 |
| reply-actions | `browser/chat` | 通过 | 通过 | 一致通过 |
| writing-intent | `browser/chat` | 通过 | 通过 | 一致通过 |
| reply-readout | `browser/chat` | 通过 | 通过 | 一致通过 |
| generate-lock | `browser/chat` | 通过 | 通过 | 一致通过 |
| compression-picker | `browser/chat` | 通过 | 通过 | 一致通过 |
| companion | `browser/companion` | 通过 | 通过 | 一致通过 |
| turn-withdrawal | `browser/chat` | 通过 | 通过 | 一致通过 |
| companion-memory | `browser/companion` | 通过 | 通过 | 一致通过 |
| insights | `browser/companion` | 通过 | 通过 | 一致通过 |
| inbox | `browser/companion` | 通过 | 通过 | 一致通过 |
| ferment | `browser/companion` | 通过 | 通过 | 一致通过 |
| search-load-chain | `browser/companion` | 通过 | 通过 | 一致通过 |
| data-integrity | `browser/data` | 通过 | 通过 | 一致通过 |
| semantic-index | `browser/companion` | 通过 | 通过 | 一致通过 |
| persistence | `browser/data` | 通过 | 通过 | 一致通过 |
| model-config | `browser/data` | 通过 | 通过 | 一致通过 |
| antigravity | `browser/data` | 通过 | 通过 | 一致通过 |
| bookshelves | `browser/data` | 通过 | 通过 | 一致通过 |
| selection-ui | `browser/editor` | 通过 | 通过 | 一致通过 |
| formatting | `browser/editor` | 通过 | 通过 | 一致通过 |
| diagrams | `browser/editor` | 通过 | 通过 | 一致通过 |
| note-hand | `browser/editor` | 通过 | 通过 | 一致通过 |
| host-modules | `browser/editor` | 通过 | 通过 | 一致通过 |
| editor-adapter | `browser/editor` | 通过 | 通过 | 一致通过 |
| md-roundtrip | `browser/editor` | 通过 | 通过 | 一致通过 |
| history-ui | `browser/editor` | 通过 | 通过 | 一致通过 |
| note-audio | `browser/media` | 通过 | 通过 | 一致通过 |
| review-staged-save | `browser/media` | 通过 | 通过 | 一致通过 |
| media-review | `browser/media` | 通过 | 通过 | 一致通过 |
| media-guard | `browser/media` | 通过 | 通过 | 一致通过 |
| file-paste | `browser/media` | 通过 | 通过 | 一致通过 |
| table-paste | `browser/media` | 通过 | 通过 | 一致通过 |
| image-paste | `browser/media` | 通过 | 通过 | 一致通过 |
| ocr | `browser/media` | 通过 | 通过 | 一致通过 |
| media-menu | `browser/media` | 通过 | 通过 | 一致通过 |
| foreign-envelope | `browser/pages` | 通过 | 通过 | 一致通过 |
| draft-base | `browser/pages` | 通过 | 通过 | 一致通过 |
| note-pages | `browser/pages` | 通过 | 通过 | 一致通过 |
| cross-note | `browser/pages` | 通过 | 通过 | 一致通过 |
| load-midturn | `browser/pages` | 通过 | 通过 | 一致通过 |
| session-switch | `browser/pages` | 通过 | 通过 | 一致通过 |
| timeout-retry | `browser/pages` | 通过 | 通过 | 一致通过 |
| outbox-window | `browser/pages` | 通过 | 通过 | 一致通过 |
| title-xss | `browser/pages` | 通过 | 通过 | 一致通过 |
| page-move | `browser/pages` | 通过 | 通过 | 一致通过 |
| multipage-proposals | `browser/pages` | 通过 | 通过 | 一致通过 |
| session-continuity | `browser/pages` | 通过 | 通过 | 一致通过 |
| page-links | `browser/pages` | 通过 | 退出 1 | 首次新版时序失败；双方各两次重跑通过 |
| references-drag | `browser/references` | 通过 | 通过 | 一致通过 |
| reader-search | `browser/references` | 通过 | 通过 | 一致通过 |
| reader-images | `browser/references` | 通过 | 通过 | 一致通过 |
| zip-reference | `browser/references` | 通过 | 通过 | 一致通过 |
| pdf | `browser/references` | 通过 | 通过 | 一致通过 |
| references | `browser/references` | 通过 | 通过 | 一致通过 |
| word | `browser/references` | 通过 | 通过 | 一致通过 |
| epub | `browser/references` | 通过 | 通过 | 一致通过 |
| 2026-09 | `browser/security` | 通过 | 通过 | 一致通过 |
| vendor-import | `browser/references` | 通过 | 通过 | 一致通过 |
| https | `browser/security` | 通过 | 通过 | 一致通过 |
| audit-fixes | `browser/security` | 通过 | 通过 | 一致通过 |
| identity | `browser/security` | 通过 | 通过 | 一致通过 |
| admin | `browser/security` | 通过 | 通过 | 一致通过 |
| protection | `browser/security` | 通过 | 通过 | 一致通过 |
| wake-voice | `browser/tasks` | 通过 | 通过 | 一致通过 |
| voice-local | `browser/tasks` | 退出 2 | 退出 1 | 两侧缺可选本地语音模型；未执行深层语音验收 |
| voice-player | `browser/tasks` | 通过 | 通过 | 一致通过 |
| skills | `browser/tasks` | 通过 | 通过 | 一致通过 |
| skills-offline | `browser/tasks` | 退出 1 | 通过 | 首次原版偶发失败；双方各两次重跑通过 |
| tasks | `browser/tasks` | 通过 | 通过 | 一致通过 |
| commands | `browser/tasks` | 通过 | 通过 | 一致通过 |
| ops-coverage | `browser/tools` | 通过 | 通过 | 一致通过 |
| tool-loop-smoke | `browser/tools` | 通过 | 通过 | 一致通过 |
| tool-auth | `browser/tools` | 通过 | 通过 | 一致通过 |
| web-search | `browser/tools` | 通过 | 通过 | 一致通过 |
| time-context | `browser/tools` | 通过 | 通过 | 一致通过 |
| context | `browser/tools` | 通过 | 通过 | 一致通过 |
| theme-controls | `browser/workspace` | 通过 | 通过 | 一致通过 |
| riso-ui | `browser/workspace` | 通过 | 通过 | 一致通过 |
| workspace-ui | `browser/workspace` | 通过 | 通过 | 一致通过 |
| toolbar-toggles | `browser/workspace` | 通过 | 通过 | 一致通过 |
| materials-layout | `browser/workspace` | 通过 | 通过 | 一致通过 |
| i18n | `browser/workspace` | 通过 | 通过 | 一致通过 |
| embed | `integration/services` | 通过 | 通过 | 一致通过 |
| mcp | `integration/services` | 通过 | 通过 | 一致通过 |
| tool-continuation | `browser/tools` | 100s超时 | 退出 1 | 新版动态import搬迁路径已修复；双方各两次重跑见最终验证记录 |
| history-api | `integration/services` | 通过 | 通过 | 一致通过 |
| migrate | `integration/services` | 通过 | 通过 | 一致通过 |
| background-openai | `integration/services` | 通过 | 通过 | 一致通过 |
| desktop | `integration/services` | 通过 | 通过 | 一致通过 |

## 差异套件双侧重复实测

共享关闭，每次预算330秒；日志为本轮本机临时证据路径。

| 套件 | 版本 | 次数 | 退出码 | 耗时秒 | 日志 |
|---|---|---|---|---|---|
| page-links | new | 1 | 0 | 37.567 | `/tmp/final-new-page-links-1.log` |
| page-links | new | 2 | 0 | 22.311 | `/tmp/final-new-page-links-2.log` |
| page-links | old | 1 | 0 | 31.965 | `/tmp/final-old-page-links-1.log` |
| page-links | old | 2 | 0 | 27.963 | `/tmp/final-old-page-links-2.log` |
| skills-offline | new | 1 | 0 | 3.360 | `/tmp/final-new-skills-offline-1.log` |
| skills-offline | new | 2 | 0 | 3.201 | `/tmp/final-new-skills-offline-2.log` |
| skills-offline | old | 1 | 0 | 2.660 | `/tmp/final-old-skills-offline-1.log` |
| skills-offline | old | 2 | 0 | 2.599 | `/tmp/final-old-skills-offline-2.log` |
| tool-continuation | new | 1 | 0 | 125.328 | `/tmp/final-new-tool-continuation-1.log` |
| tool-continuation | new | 2 | 0 | 124.661 | `/tmp/final-new-tool-continuation-2.log` |
| tool-continuation | old | 1 | 0 | 119.681 | `/tmp/final-old-tool-continuation-1.log` |
| tool-continuation | old | 2 | 0 | 120.020 | `/tmp/final-old-tool-continuation-2.log` |
