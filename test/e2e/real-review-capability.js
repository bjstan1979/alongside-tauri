'use strict';

function parseSseJson(text){
  const packets=[];
  for(const line of String(text||'').split(/\r?\n/)){
    if(!line.startsWith('data:')) continue;
    const value=line.slice(5).trim();
    if(!value || value==='[DONE]') continue;
    try{ packets.push(JSON.parse(value)); }catch{}
  }
  return packets;
}

function reasoningCapability({model, reasoningText, responseText}){
  const packets=parseSseJson(responseText);
  const hasReasoningField=packets.some(p=>{
    const d=p.choices?.[0]?.delta;
    return typeof d?.reasoning_content==='string' || typeof d?.reasoning==='string';
  });
  if(String(reasoningText||'').length>0 || hasReasoningField) return 'streamed';
  // A provider can hide reasoning while still reporting its token accounting.
  const hiddenReasoningTokens=packets.find(p=>Number.isSafeInteger(p.usage?.completion_tokens_details?.reasoning_tokens))?.usage?.completion_tokens_details?.reasoning_tokens;
  if(model==='gpt-6.1-sol' || Number.isSafeInteger(hiddenReasoningTokens)) return 'hidden';
  return 'absent';
}

module.exports={parseSseJson,reasoningCapability};
