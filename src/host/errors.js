// errors: host-page module. See docs/host-modules.md for ownership and startup.

/* 把底层错误翻译成用户能懂的提示 */
function friendlyError(err){
  const failure=err?.modelFailure;
  const detail=baseFriendlyError(err);
  if(!failure)return detail;
  if(failure.phase==='compression')return '摘要整理失败（压缩模型：'+failure.model+'）。\n'+detail;
  return '聊天回复失败（聊天模型：'+failure.model+'）。\n'
    +(failure.summaryCompleted?'本次摘要整理已完成（压缩模型：'+failure.summaryModel+'）；错误发生在后续聊天回复阶段。\n':'')+detail;
}
function baseFriendlyError(err){
  /* 兜底格式化器绝不能自己抛：reject(undefined) 或未来某个 falsy err 会把已处理的失败变成 unhandled exception */
  const msg = String(err?.message || err || "未知错误");
  if(err?.code==='CONTENT_BLOCKED')return msg;
  if(err?.code==='SUMMARY_TIMEOUT')return '压缩模型响应超时，原始阅读记录未删除。请检查压缩模型连接后重试。';
  if(/对话已撤回或恢复|授权已取消或账号已切换|Google 响应超时|OpenAI 响应超时/.test(msg))return msg;
  if(/阅读记忆|上下文预算/.test(msg))return msg;
  if(/Failed to fetch|NetworkError|net::/.test(msg))
    return "连不上模型服务（网络问题或接口地址不对）。检查网络和右上角设置里的接口地址，然后重发一次。";
  if(/abort|timeout|timed out/i.test(msg))
    return "模型响应超时了。可能是网络慢或服务繁忙，重发一次通常就好。";
  const m = msg.match(/HTTP (\d{3})/);
  if(m){
    const code = m[1];
    if(code === "401" || code === "403") return "认证失败（" + code + "）：API Key 不对或过期了，去右上角设置里检查。";
    if(code === "429") return "请求太频繁（429）：模型服务限流了，等十几秒再试。";
    if(code === "422") return "模型拒绝了本次请求（422）。尚不能确认原因；本轮未完成，请查看服务返回的信息。";
    if(code.startsWith("5")) return "模型服务开小差了（" + code + "）：服务端临时故障，稍后重试。";
    return "模型返回了错误（" + code + "）：检查设置里的接口地址和模型名。";
  }
  return "调用模型失败了：" + msg + "\n检查一下右上角设置里的接口和 Key。";
}

export { friendlyError };

if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get friendlyError(){ return friendlyError; },
});
