# 主动历史查阅发布验收（2026-10-12）

> 测试入口迁移说明：下文命令已换为当前重跑入口；历史结果与证据仍只属于原记录，不表示新入口已重新执行。当前迁移验证见 [test-refactor-verification.md](test-refactor-verification.md)。

## 变更边界

仅调整 `src/host/prompts.js` 的历史查阅原则与 `src/host/tools.js` 的检索说明，重建宿主 bundle。生产继续加载快照与近期历史，未加入自动历史注入、自动记忆写入、扩大授权或新检索功能。测试配置与真实 smoke 修正属于发布门禁，不改变产品模型选择。

## 已运行的验证

- 历史不足的真实 GPT 配对：有/无主动查阅原则 6/6 对 0/6 主动搜索；初始关键词查阅仅 2/6 获得完整背景，其余 4/6 词面不匹配且没有编造记忆。这促成语义优先、关键词降级的工具说明。证据 `/tmp/alongside-principle-targeted-gpt-h4gMHG/evidence/` 与 `/tmp/alongside-principle-supplement-gpt-6lzDwo/evidence/`。这是小样本，不是普遍成功率承诺。
- 普通任务：翻译、算术共 4/4 正确，无历史工具调用。证据 `/tmp/alongside-release-ordinary-bWl32Z/evidence/`。
- 授权关闭与服务未配置：真实返回 `not_opted_in` / `disabled`，随后各一次关键词查阅，正确使用最新更正；无消息向量及历史聊天原文 embedding 外发。证据 `/tmp/alongside-release-v2-optout-kfyynW/evidence/`、`/tmp/alongside-release-v2-unavailable-Wn0smR/evidence/`。
- 降级首轮将所有 outbound embedding 都判为聊天隐私失败。实际请求来自独立笔记索引/搜索，原记录不能追溯证明每个输入。失败保留于 `/tmp/alongside-release-optout-I7WfFy/evidence/`；新轮预先声明独立口径并记录每个输入哈希、来源栈及向量状态，没有阻止无关工具来人为获得通过。
- 正常生产路径三场景：`/tmp/alongside-release-normal-history-EN7lhj/evidence/`。初始调用没有 `historyOverride`；近期上下文实际进入转发请求，更早经历跨真实重启会话且未进入初始请求。更早经历自主语义查阅一次、返回最新更正；当前用户更正优先；跨用户/书架检索隔离，关闭仅清除所属向量且保留原文。相关断言全部通过。
- 正常路径准备首轮存在消息 ID 格式与会话 fixture 缺陷，第二轮未保存完整待索引响应；没有被算为通过。后续实际 API/embedding 准备预检 `/tmp/alongside-release-normal-history-Vpsu9B/evidence/` 通过，之后才执行最终三场景。
- 真实浏览器停止/重载/继续对话：`/tmp/alongside-review-evidence-5IDXsf/evidence.json`，停止时仍生成，正文/回合身份重载一致，无迟到更新，之后回答正常，两次 HTTP 200，无非预期 HTTP/页面错误，含凭据运行目录删除。复现 `node test/e2e/real-review-stream.js`，模型 `gpt-6.1-sol`。
- 最终单测 445/445；完整构建、ESLint、绑定、运行时契约通过。记忆/陪伴/索引浏览器回归及依赖边界检查通过。bundle 检查使用隔离暂存区包含候选 `alongside-host.js`，避免用旧 HEAD bundle 比较新源码。

## 保留的自动失败与人工复核

最终正常路径脚本退出 4、`gatePassed:false`，**没有改写为自动通过**。唯一失败是近期场景的词面断言要求回答出现“父亲/爸爸”。输入“今天把那个岗位的回复发出去了”，实际答复询问“已经决定接不接，还是还需要等远程办公方案的答复”。“远程办公方案”存在于已验证的近期背景，但不在当前输入中；这是具体且不编造结果的接续，不必复述照护/薪水来展示记忆。

独立复核据自然回应目标接受此回答，但不据此证明模型保留了全部历史细节；原自动结果和哈希不变，无挑选性重跑。记录 `/tmp/alongside-normal-history-EN7lhj-qualitative-adjudication.json`，SHA-256 `b77308364ee411b12c4d7f696a4f835120e4d0c2aeb562c9ba7504caabedc5b1`。

## 证据与限制

以上真实运行均使用 `test/_tb.js` / `tb.modelCfg()` 的 `gpt-6.1-sol`。隔离运行不使用真实用户数据库，凭据不写入报告。临时证据目录属于本机取证路径，不意味着已上传长期存储。无自动历史注入机制，因此无需为并不存在的机制声称必要性；提示词必要性的小样本主张有移除原则对照。

Windows 安装版及便携版需在提交后重打包，以发布清单和 `scripts/verify-package.cjs` 解包逐字节检查为交付门槛；本文的模型验收不代替包装验证，不声称创建 GitHub Release。
