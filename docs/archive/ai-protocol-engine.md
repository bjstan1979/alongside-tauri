# AIProtocolEngine 归档

2026-10-18，`AIProtocolEngine`（propose / commit / undo、事务日志、redo 栈）从 `master` 移除，归档分支：

```
git fetch origin archive/ai-protocol-engine-2026-10-18
git switch archive/ai-protocol-engine-2026-10-18
```

归档内容：

- `src/bn/ai-protocol.js` 中 §20–22 的 `AIProtocolEngine` / `createAIProtocolEngine`
- `test/unit/ai-protocol.test.js` 中事务预览、提交、撤销与失败回滚的测试
- `test/unit/large-file-audit.test.js` 的 P20 快照撤销回归

`master` 保留并继续维护：BN ↔ 协议块投影、组件注册表、导图/流程图/图表语义操作与转换、AI 上下文提取、版本冲突辅助函数。

为什么归档而不是继续冻结：代码留在主分支但无人接线，会被误认为生产能力；测试也会随 BlockNote 升级逐渐失去真实性。归档分支保留完整实现与测试作为未来设计的参考，主分支只保留真实在用的协议层。

重启前先读 `docs/design-decisions.md` §11，完成“快照回滚 vs 引擎 CAS”的双轨合并设计，再从归档分支取回代码与测试。
