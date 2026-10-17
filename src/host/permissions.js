// permissions: host-page module. See docs/host-modules.md for ownership and startup.
/* 「此刻允许做什么」的单一判定点（2026-10-09 外部工程建议#1，最小版）。
   背景：state 里约 10 个互不统属的开关（generating/toolExecuting/systemReplacing/
   switchingWorkspace/restoringRevision/workspaceConflict/persistenceBlocked/
   activeProposal/turningPage/contextActionBusy…）曾散落在 workspace/proposals/
   boot/chat 各入口人肉组合——agency-leak 事故（a0599f1）正是「activeProposal 守卫
   在 flushBeforeUnload 有、在 toolSaveNote 漏」的漏接形态。
   本模块是**纯函数**（零 import、零 DOM、零全局）：入口把当前开关快照传入，
   判定结果由这里集中给出。新增入口时只查 can()，不再各自拼条件。

   ⚠️ 收敛纪律：本函数只**搬迁既有守卫条件**，不新增/删除任何行为——
   每个分支必须能在原调用点找到等价条件，文案逐字保留。
   快照参数文档（调用方构造，字段可缺省）：
     s = {
       // 保存链（toolSaveNote/flushBeforeUnload）
       restoringRevision, persistenceBlocked, workspaceConflict,
       switchingWorkspace, systemReplacing, saveConflictPhase, savePending,
       // 发送链（send）
       contextActionBusy, turningPage, generating,
       // 生成期编辑兜底（boot onTransaction）
       toolExecuting, hasGenerationAbort, generationAbortAborted, workspaceLocked,
       // 提案（flush 与编辑守卫共用）
       activeProposal,
     } */
export function can(op, s){
  switch(op){
    /* toolSaveNote 入口三闸（原 workspace.js，文案逐字保留） */
    case 'save':
      if(s.restoringRevision) return { ok:false, message:'保存暂停：正在恢复历史版本。' };
      if(s.persistenceBlocked) return { ok:false, message:'保存失败：' + s.persistenceBlocked };
      if(s.workspaceConflict) return { ok:false, message:'保存冲突：请先在对话中选择保留本地草稿或使用数据库版本。' };
      return { ok:true };
    /* flushBeforeUnload（关页 beacon）前置闸（原 workspace.js）——提案存活时
       beacon 拒存（卸载路径不做隐式确认，见 a0599f1 注释） */
    case 'flush_unload':
      if(!s.hasPmView || s.systemReplacing || s.switchingWorkspace) return { ok:false, skip:true };
      if(s.activeProposal) return { ok:false, skip:true };
      if(s.saveConflictPhase || s.persistenceBlocked) return { ok:false, skip:true };
      if(s.restoringRevision) return { ok:false, skip:true };
      if(s.savePending > 0) return { ok:false, skip:true };
      return { ok:true };
    /* send() 入口（原 chat.js：busy/翻页 toast，空稿/生成中静默） */
    case 'send':
      if(s.contextActionBusy) return { ok:false, toastKey:'正在更新对话，请稍后发送。' };
      if(s.turningPage) return { ok:false, toastKey:'正在翻页，稍后再发送。' };
      return { ok:true };
    /* 生成期非遥控编辑的旧兜底中断（原 boot.js onTransaction）——只在锁失效时触发 */
    case 'abort_stale_on_edit':
      if(s.remote || s.toolExecuting || s.systemReplacing) return { ok:false };
      if(!s.generating || !s.hasGenerationAbort || s.generationAbortAborted) return { ok:false };
      if(s.workspaceLocked) return { ok:false };
      return { ok:true };
    /* 正文或面板全局互斥忙态判定（收敛 10 个散落布尔状态） */
    case 'interact':
    case 'panel_busy':
      if(s.generating || s.toolExecuting || s.systemReplacing || s.turningPage || s.switchingWorkspace || s.restoringRevision || s.activeProposal || s.editGuardActive){
        return { ok:false, busy:true, message:'工作区正忙，请稍候。' };
      }
      return { ok:true, busy:false };
    default:
      return { ok:true };
  }
}

/* 状态→操作守卫矩阵（人读参考；实现以上方 switch 为准）：
   操作            | generating | activeProposal | restoring | conflict | persistence | switching | systemReplacing | turningPage
   save（工具/防抖）|   -        | 隐式确认a0599f1 |   拒      |   拒     |    拒       |     -     |      -          |     -
   flush（关页信标） |   -        |      拒        |   拒      |  拒(相位)|    拒       |    拒     |      拒         |     -
   send（发消息）    |  静默拒    |       -        |    -      |    -     |     -       |     -     |       -         | toast 拒
   正文编辑（生成中） |  锁+兜底   |  守卫放行集    |    -      |    -     |     -       |     -     |   系统窗口豁免   |     -
   （未列出的开关对未列出的操作无守卫；新增守卫必须先入本矩阵再上实现。） */
