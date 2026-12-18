---
name: "并肩 Alongside"
description: "An editorial Ink & Paper commercial studio for solo writing and AI companionship."
colors:
  primary: "#2f5d73"
  accent-soft: "#ebf1f4"
  accent-line: "#b5cad4"
  cinnabar: "#c44234"
  riso-indigo: "#2f5d73"
  riso-leaf: "#3f7358"
  bg: "#f4f4f1"
  paper: "#fbfbf9"
  surface-chat: "#f7f7f4"
  ink: "#23262b"
  ink-soft: "#525860"
  ink-muted: "#737982"
  line: "#e2e3dd"
  night-ground: "#17181b"
  night-paper: "#222529"
  night-chat: "#1c1f23"
  night-ink: "#eceae4"
  night-accent: "#e4765f"
typography:
  display:
    fontFamily: "Noto Serif SC, Source Han Serif SC, Songti SC, STZhongsong, FangSong, Georgia, serif"
    fontSize: "28px"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "0"
  body:
    fontFamily: "PingFang SC, Hiragino Sans GB, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, Noto Sans SC, system-ui, sans-serif"
    fontSize: "15.5px"
    fontWeight: 400
    lineHeight: 1.82
    letterSpacing: "0"
  label:
    fontFamily: "PingFang SC, Hiragino Sans GB, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, Noto Sans SC, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: "0"
  companion:
    fontFamily: "Alongside WenKai Screen, PingFang SC, Microsoft YaHei UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.72
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Cascadia Code, JetBrains Mono, Consolas, Menlo, monospace"
    fontSize: "13px"
rounded:
  paper: "4px"
  control: "8px"
  card: "12px"
  modal: "14px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "8px 14px"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.control}"
    padding: "8px 14px"
  field:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 11px"
  note-card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "16px 14px"
---

# Design System: 并肩 Alongside

## Overview

**Creative North Star: "Editorial Ink & Paper Studio"**

并肩的核心界面是一间安静、克制、富有书房纸墨质感的商业级个人写作工作室。正文是一张边界清晰、留白舒展的棉纸画布，右侧是常驻的陪伴对话栏，资料与任务是可开合的右侧补充版面；桌面端保持双栏结构，窄屏在「笔记正文／与陪伴者对话」页签间切换。

视觉克制而精确：大面积留给温润的纸面与深石墨文字，极少量沉稳靛青钢蓝承担当前态与主行动，叶绿用于完成与插入状态，朱砂红仅用于删除确认、差异与错误提示；移除零散虚线框、全局噪点纹理与突兀的暖粉错配，以 `1px` 发丝线、清晰字号阶梯与细腻微交互建立商业桌面级软件的秩序感。

## Colors

### Primary
- **靛青钢蓝 (`#2F5D73`)**：浅色模式主行动、激活页签底线、焦点外框与引用标线；搭配雾蓝浅底 (`#EBF1F4`) 与雾蓝边线 (`#B5CAD4`)。
- **夜读番茄珊瑚 (`#E4765F`)**：夜读模式主色；搭配 `#342825` 浅底与 `#6D4840` 边线。

### Secondary
- **叶绿油墨 (`#3F7358`)**：完成状态、新增差异与积极反馈。
- **编辑朱砂红 (`#C44234`)**：删除二次确认、错误状态与删去差异；不作为日常大面积装饰。

### Neutral
- **画布底 (`#F4F4F1`) / 写作纸 (`#FBFBF9`) / 对话浅底 (`#F7F7F4`)**
- **主墨 (`#23262B`) / 次墨 (`#525860`) / 淡墨 (`#737982`) / 发丝线 (`#E2E3DD`)**
- **夜读组**：夜底 `#17181B`、夜纸 `#222529`、夜对话 `#1C1F23`、阅读器 `#30343A`、暖象牙字 `#ECEAE4`。

### Named Rules
**The Ink Budget Rule.** 强功能色合计不超过视口的 15%；纸面与墨色永远是视觉主体。

**The Night Ink Rule.** 夜读使用中性偏暖的深炭纸墨与番茄珊瑚油墨，避免冷蓝科技光或浑浊棕黄。

## Typography

### Font Families
- **UI & Writing / Reader Sans (`--font-sans` / `--font`):** `"PingFang SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif`
- **Display & Primary Headings (`--font-serif`):** `"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STZhongsong", "FangSong", Georgia, serif`
- **Companion Voice (`--font-agent`):** `"Alongside WenKai Screen", var(--font-sans)` (vendored locally via `agent-wenkai-screen-v1.522.woff2`, dedicated exclusively to AI reply prose)
- **Code / Logs / Source (`--font-mono`):** `ui-monospace, "SFMono-Regular", "Cascadia Code", "JetBrains Mono", Consolas, Menlo, monospace`

### Type Scale & Weights
- **9-Step Token Scale:** `--fs-2xs` (`11px`, global floor), `--fs-xs` (`12px`), `--fs-sm` (`13px`, standard UI control & side panel base), `--fs-base` (`14px`, form inputs & cards), `--fs-body` (`15.5px`, editor body × `--efs`), `--fs-md` (`16px`, panel headings & reader default), `--fs-lg` (`20px`, modal headings & H2), `--fs-xl` (`24px`, H1), `--fs-2xl` (`28px`, note document title)
- **Standard Weights:** `400` (body), `500` (controls/labels), `600` (subheadings/tabs), `700` (primary headings/strong)

### Named Rules
**The Writing Voice Rule.** 仅笔记题名、H1/H2、书架主标题及弹窗展示级标题使用衬线表达作品声音；AI 陪伴回复固定使用内置霞鹜文楷（`--font-agent`）形成笔迹区隔；参考阅读器、工具栏、表单、面板与数据一律使用无衬线（`--font-sans`）及 `tabular-nums`。

## Layout

- **双栏工作区**：左侧正文列（正文 `max-width: 780px` 居中）、右侧常驻陪伴对话栏，中间由 `1px` 发丝线与悬停可见抓手分隔，支持拖拽与键盘 `←/→/Home/End` 微调。
- **单面板统一尺度**：右侧资料与任务抽屉、书架画廊、设置弹层及全部模态弹窗共享同一套圆角（控件 `8px`、卡片 `12px`、弹窗 `14px`、状态胶囊 `9999px`）、`1px` 边框与 4 级阴影阶梯。

**The One Panel Rule.** 侧栏任何视图都必须复用同一组原语（页签、分区头、列表、按钮、状态胶囊、空状态、表单行）；新增视图不得引入第二套卡片、边框或字号尺度。

## Elevation & Depth

深度来自纯净纸面分层、1px 发丝线与克制的环境投影（不使用无偏移彩色霓虹光晕）。书架卡片保留标志性的轻印刷位移影 (`4px 4px 12px`) 与细腻微抬反馈。

## Do's and Don'ts

- **Do** 保持书架打开时完整接管工作区视口，不透出底层双栏。
- **Do** 保持同一页面内单一主 CTA 原则，避免多个实心主按钮并排竞争注意力。
- **Don't** 在浅色模式混用未对齐的桃粉浅底或生硬虚线框。
- **Don't** 在双栏工作区之上再叠出浮动对话气泡。
