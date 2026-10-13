// Bound unattended work without cutting ordinary multi-page writing at six rounds.
export const TOOL_RUN_LIMITS=Object.freeze({rounds:64,tools:128,milliseconds:20*60*1000});
export function toolBudgetReason(budget,pending,now=Date.now()){
  if(budget.rounds>=TOOL_RUN_LIMITS.rounds)return '已完成64轮工具操作';
  if(budget.tools+pending>TOOL_RUN_LIMITS.tools)return '已达到本段工具数量预算';
  if(now-budget.startedAt>=TOOL_RUN_LIMITS.milliseconds)return '本段工具处理已持续20分钟';
  return '';
}
