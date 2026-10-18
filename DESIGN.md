---
name: "并肩 Alongside"
description: "A warm Risograph companion-note workspace for personal writing."
colors:
  primary: "#b34831"
  riso-indigo: "#3a598a"
  riso-leaf: "#4f775f"
  paper: "#f9f2e7"
  paper-deep: "#eee2d3"
  ink: "#2e2721"
  ink-soft: "#5d5347"
  ink-muted: "#74675a"
  line: "#dccdb9"
  night-ground: "#17181b"
  night-paper: "#222529"
  night-ink: "#eceae4"
  night-accent: "#e4765f"
typography:
  display:
    fontFamily: "Noto Serif SC, Source Han Serif SC, Songti SC, STSong, SimSun, Georgia, serif"
    fontSize: "30px"
    fontWeight: 700
    lineHeight: 1.5
    letterSpacing: "0"
  body:
    fontFamily: "PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.95
    letterSpacing: "0"
  label:
    fontFamily: "PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "0"
rounded:
  paper: "4px"
  control: "7px"
  card: "7px"
  companion: "10px 14px 12px 16px"
spacing:
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.paper}"
    rounded: "{rounded.control}"
    padding: "8px 13px"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-soft}"
    rounded: "{rounded.control}"
    padding: "8px 13px"
  field:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 10px"
  note-card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "16px 14px"
  companion-note:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.companion}"
    padding: "11px 12px"
---

# Design System: 并肩 Alongside

## Overview

**Creative North Star: "油印陪伴小志"**

并肩的核心界面是一份温暖的手工油印小志，不是白绿相间的效率工具。正文是一张有边界的暖纸，陪伴者是贴在页边的便签，资料库是右侧补充版面；打开资料库时，陪伴者让到左边距，正文继续保有呼吸位。视觉应当先让人放松，再帮助人写作。

印刷感来自少量错位油墨、套准记号、细版式线和温暖的纸色，而不是给每个表面加纹理。番茄红只承担当前与主动作，靛蓝标识资料与来源，叶绿用于成功与插入；大面积永远留给纸和文字。界面控件保持熟悉、安静、可预测，禁止为了“像印刷”而牺牲操作密度或可读性。

**Key Characteristics:**
- 暖纸、深墨、少量叠印色，第一眼亲近、放松。
- 正文优先：写作纸是视觉主体，陪伴便签可移动但不可淹没正文。
- 资料库拥有右栏；打开时陪伴便签移到左边距，关闭后恢复用户位置。
- 状态是印刷记号：当前、选中、生成中、同步异常要有清楚而不刺眼的区分。

## Colors

调性是手工纸上的 restrained ink：一个主色、两个辅助油墨、一整套暖中性色。

### Primary
- **油印番茄红**：主行动、当前选中、生成状态和品牌标记。浅色主题使用 `primary`，夜读使用 `night-accent`。

### Secondary
- **资料靛蓝**：资料库、来源引用、任务与知识表面的辅助身份。
- **叶绿油墨**：成功、插入与积极状态；不得与主色大面积混用。

### Neutral
- **暖纸**：正文纸面与主要容器。
- **深墨**：主要文字。
- **柔墨**：次级文字与说明。
- **淡墨**：元信息、禁用与辅助标签。
- **印刷线**：分隔线、边框与低强度结构。
- **夜读纸墨组**：深墨炭背景、石墨纸面、暖象牙文字与番茄珊瑚主色。

### Named Rules
**The Ink Budget Rule.** 番茄红、靛蓝和叶绿合计不超过一个视口的约 15%；纸与文字永远是主体。

**The Night Ink Rule.** 夜读不是蓝黑科技界面，也不是暖棕金纸。使用深墨炭纸、暖象牙文字和番茄珊瑚油墨；色温保持中性偏暖，避免冷蓝光和金色浑浊感。

## Typography

**Display Font:** Noto Serif SC / Source Han Serif SC / Songti SC / SimSun / Georgia serif  
**Body Font:** PingFang SC / Hiragino Sans GB / Noto Sans SC / Microsoft YaHei / system-ui sans  
**Label Font:** 与正文相同的 humane sans，不引入装饰字。

衬线只用于笔记题名与章节题，承担“作品的声音”；界面操作、资料列表和表单使用无衬线，承担工具的清楚。中文字距保持 0，标题不使用负字距。

### Hierarchy
- **Display** (700, 30px, 1.5)：笔记题名。
- **Headline** (700, 21px–18px, 1.5)：章节与小节。
- **Title** (600, 14px–16px, 1.4)：面板与卡片题名。
- **Body** (400, 15.5px–16px, 1.9–1.95)：正文与长阅读。
- **Label** (500–650, 11px–12.5px, 1.5)：控件、状态和元信息；功能性文字不低于 10px。

### Named Rules
**The Writing Voice Rule.** 只有题名和章节题可使用衬线；按钮、标签、表单和数据不允许换成装饰字体。

## Layout

核心工作区是三段式动态版式：中央写作纸、一侧陪伴便签、可开合的右侧资料补充版。桌面默认把写作纸放在剩余空间中央，陪伴便签在右页边；资料库打开后独占右缘，陪伴便签临时移动到左 24px 页边，正文布局引擎保持至少 16px 间隙。关闭资料库时，未被用户拖动过的陪伴位置精确恢复。

顶栏是印刷刊头：第一行承载身份、当前笔记和全局操作，第二行是居中的格式工具。书架是索引跨页，笔记卡是重复条目而不是嵌套卡片。移动端优先保证写作纸、资料库和陪伴气泡不互相遮挡，横向滚动视为缺陷。

## Elevation & Depth

深度来自暖纸层次、1px 印刷线和少量带位移的柔和油墨投影，不使用发光或玻璃效果。夜读投影使用中性黑，避免彩色光晕。纸面、卡片和陪伴便签在静止时保持克制，悬停只发生轻微位移或边线加强。

### Shadow Vocabulary
- **纸面油墨投影** (`5px 6px 14px rgba(46,39,33,.10)`)：写作纸。
- **便签投影** (`6px 7px 16px rgba(46,39,33,.10)`)：陪伴气泡；夜读替换为中性黑。
- **书页投影** (`4px 4px 12px rgba(46,39,33,.10)`)：书架卡片与会话索引。
- **资料版面投影** (`-7px 0 14px rgba(46,39,33,.10)`)：右侧资料库；夜读替换为中性黑。

### Named Rules
**The Printed Lift Rule.** 投影必须有位移和柔和边界；不使用零偏移彩色光晕。

## Shapes

写作纸近似直角（4px），控件和小卡片使用 7px 圆角，陪伴便签使用不对称的 10px 14px 12px 16px，像一张轻微旋转的贴纸。按钮和输入不使用药丸形，状态 chip 可以保留小半径。边线是 1px 印刷线；厚侧边条不属于新系统。

## Components

### Buttons
- **Shape:** 控件圆角（7px）。
- **Primary:** 番茄红底、暖纸字，用于明确创建或继续。
- **Secondary:** 暖纸底、淡印刷线、柔墨字，用于次级操作。
- **Hover / Focus:** 边线和文字转向主色；焦点使用 2px 主色外框。

### Chips
- **Style:** 暖纸或主色浅底、1px 印刷线、7px 以下小圆角。
- **State:** 当前项使用番茄红边线或 5% 主色底，禁用降低透明度但不变成冷灰。

### Cards / Containers
- **Corner Style:** 书架卡片 7px，写作纸 4px，陪伴便签不对称圆角。
- **Background:** 暖纸，卡片可与纸底轻微混合。
- **Shadow Strategy:** 使用位移油墨投影；不叠加大范围光晕。
- **Border:** 1px 深墨与纸的混合线。
- **Internal Padding:** 卡片约 16px 14px，面板内容约 16px–22px。

### Inputs / Fields
- **Style:** 暖纸或纸底混合、1px 印刷线、7px 圆角。
- **Focus:** 主色边线，可配 2px 焦点外框。
- **Error / Disabled:** 错误转向番茄红系；禁用透明度约 .52，仍继承暖墨。

### Navigation
- **顶栏：** 印刷刊头两层，图标按钮 32px，悬停为主色浅底。
- **资料库：** 右侧补充版面，靛蓝标识标签与来源。
- **移动端：** 格式工具折叠排列，资料库全屏，禁止横向滚动。

### Companion Margin Note
陪伴气泡是可拖动、可缩放、可收起的页边便签。头部有两条胶带记号，消息用纸片层叠，用户消息带番茄红浅底。它默认住在右页边；资料库打开时移到左 24px，关闭后恢复未被用户改写的位置。

## Do's and Don'ts

### Do:
- **Do** 让暖纸和深墨占据主要面积，油墨色只用于身份、状态和关系。
- **Do** 保持资料库右栏与陪伴便签的动态让位规则。
- **Do** 为所有交互状态提供可辨识的印刷记号。
- **Do** 夜读使用深墨炭纸、暖象牙文字和番茄珊瑚油墨，遵循 The Night Ink Rule，不引入冷蓝光或暖棕金。

### Don't:
- **Don't** 给普通卡片、按钮或标题加渐变、玻璃光晕或大范围彩色阴影。
- **Don't** 用厚侧边条表达重要性；使用边线、底色或当前位置记号。
- **Don't** 为了印刷感添加全局纸纹；纹理只服务背景和极少数签名表面。
- **Don't** 在双栏工作区之上再叠一层可拖动的浮动对话；桌面端对话是右侧固定栏（1.5.1 起），窄屏用「笔记／聊天」页签切换，只有笔记列本身参与分栏与分隔线拖动。
