# 语义检索与回访增强包（2026-10）

本批功能围绕一个目标：**让旧内容重新参与写作**——按意思找回（而不是只按关键词），
找回的每一段都带来源。所有能力本地优先：向量与片段留在本机库，外部只外发切片明文给嵌入服务。

## 语义检索层（alongside-embed.js）

- 嵌入配置：`embedding.json`（gitignore，含密钥）或环境变量 `ALONGSIDE_EMBED_*`。
  默认 SiliconFlow `Qwen/Qwen3-Embedding-0.6B`；生产部署用 8B（4096 维）。
  **无密钥整体安静关闭**：所有端点回 `enabled:false`，搜索回退 LIKE，主路径零影响。
- 索引：机会式——不挂保存路径；修订账本 seq + updated_at 双信号判过期，
  查询前与周期 tick 补索引，未变片段按 hash 复用（零嵌入成本）。旧笔记
  （无 content_json）按空行切 content_md 兜底，无块锚点但可检索。
- 端点：`/api/embed/status`、`/api/embed/reindex`、`/api/search/semantic`、
  `/api/related`（写作侧相关段落）、`/api/recall-related`（跨笔记回访，排除本篇）。
- `search_notes` 工具与 `/api/notes/search` 混入语义结果：LIKE 无命中时语义层补位。

## 用户面

- **本页洞察面板**（`#pageInsights`，正文下方）：本页大纲（标题跳转）、
  相关段落（跨笔记推荐，显式点击查询）、口语版回顾（单发模型短稿 + TTS，
  不进入会话、不落聊天记录）。
- **段落级来路**：正文右键「查看这段的来路」→ 块传记视图（从出现到消失），
  数据来自修订账本 blocks_json，可一键回整篇来路。
- **随手记收件箱**（资料面板新 tab）：跨笔记快捕，归档或填入对话输入框；
  `read_inbox` 工具供陪伴者只读清单——写入正文仍须用户逐条确认。
- **块级逐条审阅**：提案条「逐块」弹层，改/增/删每条可单独还原
  （还原新块 id 临时解除编辑守卫，结束后按 p.allowedIds 恢复）。

## 陪伴者面（工具）

- `recall_related`：跨笔记旧想法回访，带来源与相关度；结果声明为旧材料，
  引用前须 read_note 核对、分清归属。
- 后台发酵接入语义碰撞源：`signals.related`（其他笔记片段，作者不明），
  semantic 缺席时保持全同步时序不变（回归依赖该时序）。

## 机器面

- **MCP 只读端点**（alongside-mcp.js）：`POST /mcp`，JSON-RPC 2.0，
  鉴权与 /api 同源。工具：list_notes / search_notes（LIKE+语义）/ read_note（分段）/ 
  note_history。**刻意不暴露写入**——外部 agent 写作必须走应用内提案审阅与修订账本。

## 测试

test:embed / test:insights / test:block-review / test:inbox / test:mcp 入链；
单测 test/unit/embed.test.js（抽取/切片/余弦/配置，无网络）。回归均用 mock 嵌入服务，
不触真实 SiliconFlow。

## 规模上限与升级路径（已知边界，暂不动代码）

当前检索实现：查询时把该用户**全部** chunk 载入内存做余弦（`searchChunks`）。
个人库量级下的实测边界：

- **≤5 万片段（约几百篇多页笔记）**：单次查询全量扫描无感（内存几十 MB、
  毫秒级余弦）；个人写作场景大概率永远停在这一档。
- 超过后的升级阶梯（按序，不要跳级）：
  1. **内存常驻索引**：启动时构建 per-user 向量缓存，索引写入时增量更新，
     查询零扫库。改动只在 alongside-embed.js 内部，对外契约不变。
  2. **按书架/笔记分区裁剪**：带 note_uid 的查询（related/recall）先过滤分区。
  3. **sqlite-vec 最后**：它带原生扩展，与"node:sqlite 零原生依赖"原则冲突
     （该原则是 Windows 交叉打包一天完成的根基）；除非 1+2 实测仍不够，不碰。

嵌入模型换档（如 8B→4B 或反之）时维度不同，旧向量作废：删除
`note_embed_meta` 对应行即可（model 不匹配会自动判过期并按 hash 无法复用——
hash 只覆盖文本，不含模型，所以**换模型必须清 meta 表**触发全量重嵌）。
