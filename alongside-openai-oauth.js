'use strict';
/* Alongside's server-side "Sign in with ChatGPT" adapter.
   Protocol transcribed from @earendil-works/pi-ai 1.4.0 auth/oauth/openai-chatgpt.js,
   api/openai-responses.js and api/openai-responses-shared.js (MIT; see docs/OpenAI-OAuth.md).
   Chat/image Responses requests are mapped back to Alongside's Chat Completions contract.
   Credentials never leave the bridge process and are never served to the browser. */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { OPENAI_MODELS } = require('./alongside-openai-models.js');
const { isContentBlocked } = require('./alongside-web.js');

const DYNAMIC_CLIENT_ID = 'dynamic_agent_client';
const AGENT_NAME_HINT = 'Alongside';
const AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize';
const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
const RESOURCE = 'https://api.openai.com/v1';
const RESPONSES_URL = RESOURCE + '/responses';
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = '/auth/callback';
const REDIRECT_URI = `http://127.0.0.1:${CALLBACK_PORT}${CALLBACK_PATH}`;
const DIRECT_TOKEN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT_TOKEN_SCOPE}`;
const EXPIRY_MARGIN_MS = 3 * 60 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_MODEL = 'chatgpt-image-latest';
const IMAGE_RATIOS = ['1:1','2:3','3:2','3:4','4:3','4:5','5:4','9:16','16:9','21:9'];
const IMAGE_SIZES = {
  '1:1':'1024x1024','2:3':'1024x1536','3:2':'1536x1024','3:4':'1024x1536','4:3':'1536x1024',
  '4:5':'1024x1536','5:4':'1536x1024','9:16':'1024x1536','16:9':'1536x1024','21:9':'1536x1024',
};
const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
const MODEL_BY_ID = new Map(OPENAI_MODELS.map(m => [m.id, m]));
const record = x => x && typeof x === 'object' && !Array.isArray(x);

class ProviderError extends Error {
  constructor(message, status=502){ super(message); this.status=status; }
}
const contentBlocked = () => Object.assign(new ProviderError('模型服务触发内容安全拦截，本轮未完成。',422),{code:'CONTENT_BLOCKED'});
const hiddenError = (status, context) => new ProviderError(
  status===401||status===403 ? 'ChatGPT 登录已失效或没有此模型的访问权限，请重新授权。'
  : status===429 ? 'ChatGPT 额度不足或请求过快，请稍后再试。'
  : `${context}暂时不可用（HTTP ${status}）。`, status===429?429:502);
const headers = token => ({ Authorization:'Bearer '+token, 'Content-Type':'application/json', Accept:'text/event-stream', 'User-Agent':'Alongside/1.6.2 (OpenAI Responses)' });
const randomValue = () => crypto.randomBytes(32).toString('base64url');
const generatePKCE = () => {
  const verifier=randomValue();
  return {verifier,challenge:crypto.createHash('sha256').update(verifier).digest('base64url')};
};
const catalog = () => OPENAI_MODELS.map(m => ({
  id:m.id,name:m.name,maxTokens:m.maxTokens,reasoning:m.reasoning,
  thinking_efforts:[...m.thinking],
  /* UI 需要知道这个模型能不能关思考。非推理模型本来就不思考，「关闭」对它来说
     是既成事实（不需要选项，也不算不支持）；推理模型看 thinkingLevelMap.off：
     'none' 支持关闭，null 不支持（如 gpt-6.1-sol、gpt-5.5-pro）。 */
  can_disable_thinking:!m.reasoning||m.off==='none',
}));
function thinkingEfforts(_models, model){ return MODEL_BY_ID.get(model?.id)?.thinking || []; }
function resolveThinkingModel(_models, id, effort){
  if(effort && !['none','low','medium','high'].includes(effort))throw new ProviderError('无效的思考等级。',400);
  const selected=MODEL_BY_ID.get(id);
  if(!selected)return undefined;
  if(effort==='none'){
    if(selected.reasoning && (selected.off===undefined||selected.off===null))
      throw new ProviderError('当前模型不支持关闭思考，请改用支持该选项的模型或选择默认等级。',400);
    return selected;
  }
  if(effort && !selected.thinking.includes(effort))throw new ProviderError('当前模型不支持所选思考等级，请在设置中改为默认或可用等级。',400);
  return selected;
}
function imageDataUrl(part){
  const {mimeType,data}=part||{};
  if(!['image/png','image/jpeg','image/webp','image/gif'].includes(mimeType) || typeof data!=='string' || !data.length || data.length>16*1024*1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw new ProviderError('OpenAI 返回的图片数据无效或过大。');
  const bytes=Buffer.from(data,'base64');
  const valid=mimeType==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    :mimeType==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255
    :mimeType==='image/gif'?/^GIF8[79]a$/.test(bytes.subarray(0,6).toString())
    :bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
  if(!valid || bytes.toString('base64').replace(/=+$/,'')!==data.replace(/=+$/,''))throw new ProviderError('OpenAI 返回的图片编码无效。');
  return 'data:'+mimeType+';base64,'+bytes.toString('base64');
}
function buildImageRequest(prompt,aspectRatio='1:1'){
  if(typeof prompt!=='string'||!prompt.trim()||prompt.length>8000)throw new ProviderError('图片描述需为 1 至 8000 字。',400);
  if(!IMAGE_RATIOS.includes(aspectRatio))throw new ProviderError('不支持的图片比例。',400);
  return {
    model:'gpt-5.5',store:false,stream:true,
    input:[{role:'user',content:[{type:'input_text',text:prompt.trim()}]}],
    tools:[{type:'image_generation',model:IMAGE_MODEL,size:IMAGE_SIZES[aspectRatio],output_format:'png',quality:'medium',background:'auto',partial_images:0}],
    tool_choice:{type:'image_generation'},
  };
}
function safeCallId(id){
  const raw=String(id||'');
  if(/^[A-Za-z0-9_-]{1,64}$/.test(raw))return raw;
  return 'call_'+crypto.createHash('sha256').update(raw).digest('hex').slice(0,32);
}
function text(content){
  if(typeof content==='string')return content;
  if(content==null)return '';
  if(Array.isArray(content)&&content.every(p=>p&&p.type==='text'&&typeof p.text==='string'))return content.map(p=>p.text).join('\n');
  throw new ProviderError('无效的文字消息。',400);
}
function imagePart(url){
  const match=/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(url||''));
  if(!match)throw new ProviderError('图片必须是已上传的图片内容，不接受外部图片地址。',400);
  try{imageDataUrl({mimeType:match[1],data:match[2]});}catch{throw new ProviderError('图片内容无效或过大。',400);}
  return {type:'input_image',detail:'auto',image_url:`data:${match[1]};base64,${match[2]}`};
}
function contentParts(content,model){
  if(!Array.isArray(content)){const value=text(content);return value?[{type:'input_text',text:value}]:[];}
  if(content.length>32)throw new ProviderError('单条消息的内容块过多。',400);
  return content.map(part=>{
    if(part?.type==='text'&&typeof part.text==='string')return {type:'input_text',text:part.text};
    if(part?.type==='image_url'){
      if(model && !model.image)throw new ProviderError('当前模型不接受图片输入，请改用支持图片的模型或关闭图片资料。',400);
      return imagePart(part.image_url?.url);
    }
    throw new ProviderError('不支持的多模态内容块。',400);
  });
}
/* OpenAI Responses uses top-level function tools; Chat Completions-style nested
   definitions and replayed tool rounds are converted explicitly here. */
function buildRequest(body,model){
  if(!Array.isArray(body.messages)||!body.messages.length||body.messages.length>1000)throw new ProviderError('无效的模型消息。',400);
  const input=[];let imageBytes=0;
  const partsOf=(content,{allowImages=true}={})=>{
    const parts=contentParts(content,model);
    if(!allowImages&&parts.some(p=>p.type==='input_image'))throw new ProviderError('助手历史不接受上传图片。',400);
    for(const p of parts){imageBytes+=p.image_url?.length||0;if(imageBytes>18*1024*1024)throw new ProviderError('本轮图片总量过大，请减少图片或开启新一轮讨论。',413);}
    return parts;
  };
  for(const m of body.messages){
    if(!m||typeof m!=='object')throw new ProviderError('无效的模型消息。',400);
    if(m.role==='system'||m.role==='developer'){
      input.push({role:model.reasoning?'developer':'system',content:[{type:'input_text',text:text(m.content)}]});continue;
    }
    if(m.role==='tool'){
      if(typeof m.tool_call_id!=='string'||!m.tool_call_id||m.tool_call_id.length>128)throw new ProviderError('工具回复缺少对应调用。',400);
      const parts=partsOf(m.content),images=parts.filter(p=>p.type==='input_image');
      const output=parts.filter(p=>p.type==='input_text').map(p=>p.text).join('\n');
      input.push({type:'function_call_output',call_id:safeCallId(m.tool_call_id),output:images.length?[{type:'input_text',text:output||'(see attached image)'},...images]:output});
      continue;
    }
    if(!['user','assistant'].includes(m.role))throw new ProviderError('无效的消息角色。',400);
    if(m.role==='assistant'){
      const parts=partsOf(m.content,{allowImages:false});
      if(parts.some(p=>p.type==='input_text')){
        const message=parts.filter(p=>p.type==='input_text').map(p=>p.text).join('\n');
        input.push({type:'message',role:'assistant',content:[{type:'output_text',text:message,annotations:[]}],status:'completed',id:'msg_'+crypto.randomBytes(12).toString('hex')});
      }
      if(m.tool_calls){
        if(!Array.isArray(m.tool_calls))throw new ProviderError('无效的工具调用。',400);
        for(const tc of m.tool_calls){
          if(!tc||typeof tc!=='object')throw new ProviderError('无效的工具调用。',400);
          const name=tc.function?.name,id=String(tc.id||'');
          let args=tc.function?.arguments||'{}';if(typeof args!=='string')args=JSON.stringify(args);
          try{JSON.parse(args);}catch{throw new ProviderError('无效的工具参数。',400);}
          if(!/^[A-Za-z_][\w.-]{0,63}$/.test(name)||!id||id.length>128)throw new ProviderError('无效的工具调用。',400);
          input.push({type:'function_call',call_id:safeCallId(id),name,arguments:args,status:'completed'});
        }
      }
      continue;
    }
    const parts=partsOf(m.content);
    if(parts.length)input.push({role:'user',content:parts});
  }
  if(!input.length)throw new ProviderError('缺少用户消息。',400);
  if(input.at(-1).type==='function_call'||input.at(-1).type==='function_call_output'||input.at(-1).role==='assistant')
    input.push({role:'user',content:[{type:'input_text',text:'【应用续轮提示；不是用户新发言】请继续回应当前请求。'}]});
  if(!input.some(x=>x.role==='user'&&Array.isArray(x.content)&&x.content.some(p=>p.type==='input_text')))throw new ProviderError('缺少用户消息。',400);
  /* ChatGPT access tokens (not sk- keys) reject temperature, max_output_tokens and
     prompt-cache retention fields. Keep only the Pi-verified compatible fields. */
  const params={model:model.id,input,stream:!!body.stream,store:false};
  if(typeof body.user==='string'&&body.user)params.prompt_cache_key=body.user.slice(0,128);
  const wantsOffEarly=body.no_thinking===true||body.reasoning_effort==='none';
  if(!model.reasoning&&wantsOffEarly){
    /* 非推理模型本来就不思考：把「关闭思考」当成既成事实，不发任何 reasoning 字段。 */
  }else if(model.reasoning){
    /* no_thinking：压缩重试专用。推理 token 也计入 Responses 的输出额度，
       重试时把它全留给正文；不改用户保存的思考等级。 */
    /* reasoning_effort:'none' 与 no_thinking 都是「这一轮不要思考」：
       给压缩模型用（摘要不需要推理，思考只会抢走同一份输出额度）。
       模型的 thinkingLevelMap.off 决定能不能关：'none' 表示支持；
       为 null（如 gpt-6.1-sol）表示该模型不支持关闭，这时明确报错而不是静默忽略。 */
    const wantsOff=body.no_thinking===true||body.reasoning_effort==='none';
    const effort=wantsOff?'':body.reasoning_effort;
    if(effort){
      if(!['low','medium','high'].includes(effort))throw new ProviderError('无效的思考等级。',400);
      params.reasoning={effort:model.effortMap[effort]||effort,summary:'auto'};
      params.include=['reasoning.encrypted_content'];
    }else if(wantsOff){
      /* 目录里 off 是模型的独立字段（thinkingLevelMap.off）：'none' 表示支持关闭，
         null 表示该模型不能关（如 gpt-6.1-sol）。
         显式 reasoning_effort:'none' 且不支持时明确报 400；
         仅由内部压缩重试降级传 no_thinking:true 且不支持关闭时，退回不发 reasoning 字段以允许重试继续。 */
      if(model.off===undefined||model.off===null){
        if(body.reasoning_effort==='none')
          throw new ProviderError('当前模型不支持关闭思考，请改用支持该选项的模型或选择默认等级。',400);
      }else{
        params.reasoning={effort:model.off||'none'};
      }
    }
    /* 默认（不传等级）：跟随模型，保持不发送 reasoning 字段。 */
  }
  /* Ignore a stale effort from a different provider rather than sending an unsupported field. */
  if(Array.isArray(body.tools)&&body.tools.length){
    if(body.tools.length>100)throw new ProviderError('无效的工具定义。',400);
    params.tools=body.tools.map(t=>{
      if(t?.type!=='function'||!/^[A-Za-z_][\w.-]{0,63}$/.test(t.function?.name)||!record(t.function?.parameters))throw new ProviderError('无效的工具定义。',400);
      return {type:'function',name:t.function.name,description:String(t.function.description||''),parameters:t.function.parameters,strict:false};
    });
    if(body.tool_choice!==undefined)params.tool_choice=body.tool_choice;
  }
  return params;
}
function parseErrorEvent(data){
  /* Never relay provider error bodies or credential-bearing text to the page. */
  if(isContentBlocked(data?.code||data?.message||data?.error))return contentBlocked();
  const code=String(data?.code||data?.error?.code||'');
  if(/rate_limit|quota|usage_limit|overloaded|503/i.test(code))return Object.assign(new ProviderError('ChatGPT 额度不足或请求过快，请稍后再试。',429),{retrySafe:true});
  return new ProviderError('OpenAI 模型服务拒绝了本次请求，请调整内容或稍后重试。',502);
}
function readWithTimeout(reader,ms,message,signal){
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(settle,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);settle(value);};
    const timer=setTimeout(()=>finish(reject,new ProviderError(message,504)),ms);
    const onAbort=()=>finish(reject,signal?.reason||new Error('aborted'));
    signal?.addEventListener('abort',onAbort,{once:true});
    reader.read().then(value=>finish(resolve,value),error=>finish(reject,error));
  });
}
function dataOf(frame){
  const raw=frame.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trimStart()).join('\n').trim();
  if(!raw||raw==='[DONE]')return null;
  try{return JSON.parse(raw);}catch{throw new ProviderError('OpenAI 响应流格式无效。');}
}
async function readBodyWithLimit(response,limit,signal){
  if(!response.body)throw new ProviderError('OpenAI 没有返回响应体。');
  const reader=response.body.getReader(),decoder=new TextDecoder();let buf='',total=0;
  try{
    for(;;){
      signal?.throwIfAborted();
      const packet=await reader.read();
      if(packet.done){buf+=decoder.decode();return buf;}
      total+=packet.value.length;if(total>limit)throw new ProviderError('OpenAI 响应超出大小限制。');
      buf+=decoder.decode(packet.value,{stream:true});
    }
  }finally{await reader.cancel().catch(()=>{});}
}
function finalChoice(content,reasoning,calls,finish){
  const toolCalls=[...calls.values()].filter(c=>c.function.name).map((c,i)=>({
    ...c,id:c.id||'call_'+i+'_'+crypto.randomBytes(6).toString('hex'),
    function:{name:c.function.name,arguments:c.function.arguments||'{}'},
  }));
  return {choices:[{index:0,message:{role:'assistant',content,...(reasoning?{reasoning_content:reasoning}:{}),...(toolCalls.length?{tool_calls:toolCalls}:{})},finish_reason:toolCalls.length?'tool_calls':finish}]};
}
async function collectResponses(response,{signal,onChunk}={}){
  if(!response.body)throw new ProviderError('OpenAI 没有返回响应流。');
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let buf='',total=0,content='',reasoning='',finish=null,received=false,terminal=false,lastMeaningfulAt=Date.now();
  const calls=new Map(),slots=new Map(),emittedCallIds=new Set();
  /* Responses output_index counts every output item (reasoning/message/tool call);
     Chat Completions tool_calls[].index must be dense and start at 0, otherwise the
     page's accumulator leaves holes and later reads tc.function of undefined. */
  const callIndexOf=new Map();
  const denseIndex=outputIndex=>{
    if(!callIndexOf.has(outputIndex))callIndexOf.set(outputIndex,callIndexOf.size);
    return callIndexOf.get(outputIndex);
  };
  const emit=async delta=>{received=true;if(onChunk)await onChunk({choices:[{index:0,delta,finish_reason:null}]});};
  const itemAdded=(index,item)=>{
    if(item?.type==='function_call'){
      const id=item.call_id||'call_'+crypto.randomBytes(8).toString('hex');
      const call={id,type:'function',function:{name:item.name||'',arguments:item.arguments||''}};
      slots.set(index,{kind:'call',call});calls.set(index,call);
    }else if(item?.type==='message')slots.set(index,{kind:'text'});
    else if(item?.type==='reasoning')slots.set(index,{kind:'reasoning'});
  };
  const emitCall=(index,call,delta=call.function.arguments)=>{
    const slot=slots.get(index);if(slot)slot.started=true;
    // Chat Completions consumers concatenate name fragments as well as arguments.
    const first=!emittedCallIds.has(call.id);
    emittedCallIds.add(call.id);
    const part={index:denseIndex(index),function:{arguments:delta}};
    if(first){part.id=call.id;part.type='function';part.function.name=call.function.name;}
    return emit({tool_calls:[part]});
  };
  const addCallArguments=(index,delta)=>{
    const slot=slots.get(index);if(!slot||slot.kind!=='call')return;
    slot.call.function.arguments+=delta;
    return emitCall(index,slot.call,delta);
  };
  const event=async frame=>{
    const d=dataOf(frame);if(!d)return false;
    if(d.type==='error'||d.type==='response.failed'||d.type==='response.incomplete'&&d.response?.error)throw parseErrorEvent(d.type==='error'?d:d.response?.error||d);
    if(d.type==='response.output_item.added'){itemAdded(d.output_index,d.item);return;}
    if(d.type==='response.output_text.delta'||d.type==='response.refusal.delta'){
      if(typeof d.delta==='string'&&d.delta){content+=d.delta;await emit({content:d.delta});}
      return;
    }
    if(d.type==='response.reasoning_summary_text.delta'||d.type==='response.reasoning_text.delta'){
      if(typeof d.delta==='string'&&d.delta){reasoning=(reasoning+d.delta).slice(0,64000);await emit({reasoning_content:d.delta});}
      return;
    }
    if(d.type==='response.reasoning_summary_part.done'){reasoning=(reasoning+'\n\n').slice(0,64000);await emit({reasoning_content:'\n\n'});return;}
    if(d.type==='response.function_call_arguments.delta'){await addCallArguments(d.output_index,String(d.delta||''));return;}
    if(d.type==='response.function_call_arguments.done'){
      const slot=slots.get(d.output_index);if(!slot||slot.kind!=='call')return;
      const full=String(d.arguments||'{}'),prior=slot.call.function.arguments;
      if(!full.startsWith(prior))throw new ProviderError('OpenAI 工具参数响应流不一致，请重试。');
      const delta=full.slice(prior.length);
      if(delta)await addCallArguments(d.output_index,delta);
      else if(!slot.started)await emitCall(d.output_index,slot.call,full);
      slot.call.function.arguments=full;return;
    }
    if(d.type==='response.output_item.done'){
      const item=d.item;
      if(item?.type==='message'){
        const full=String((item.content||[]).map(part=>part?.type==='output_text'||part?.type==='refusal'?part.text||'':'').join(''));
        if(full&&full.startsWith(content)&&full.length>content.length){const suffix=full.slice(content.length);content=full;await emit({content:suffix});}
        else if(full&&!content){content=full;await emit({content:full});}
      }
      if(item?.type==='reasoning'){
        const full=String((item.summary||[]).map(part=>part?.text||'').join('\n\n'));
        if(full&&full.startsWith(reasoning)&&full.length>reasoning.length){const suffix=full.slice(reasoning.length);reasoning=(reasoning+suffix).slice(0,64000);await emit({reasoning_content:suffix});}
        else if(full&&!reasoning){reasoning=full.slice(0,64000);await emit({reasoning_content:full.slice(0,64000)});}
      }
      if(item?.type==='function_call'){
        const slot=slots.get(d.output_index)||{kind:'call',started:false,call:{id:item.call_id||'call_'+crypto.randomBytes(8).toString('hex'),type:'function',function:{name:item.name||'',arguments:''}}};
        if(!calls.has(d.output_index))calls.set(d.output_index,slot.call);
        slot.call.id=item.call_id||slot.call.id;slot.call.function.name=item.name||slot.call.function.name;slot.call.function.arguments=String(item.arguments||slot.call.function.arguments||'{}');
        if(!slot.started)await emitCall(d.output_index,slot.call);
        slots.set(d.output_index,slot);
      }
      return;
    }
    if(d.type==='response.completed'||d.type==='response.incomplete'){
      terminal=true;received=true;
      const r=d.response||{};
      if(r.status==='failed')throw parseErrorEvent(r.error||r);
      finish=r.status==='incomplete'&&r.incomplete_details?.reason==='max_output_tokens'?'length':'stop';
      if(r.status==='incomplete'&&finish!=='length')throw new ProviderError('OpenAI 响应未完成，请调整请求后重试。',502);
      /* A terminal response can be the first/only event with replayed output.
         Emit only suffixes missing from the streamed deltas; never duplicate calls. */
      let finalText='',finalReasoning='';
      for(const item of r.output||[]){
        if(item?.type==='message')for(const part of item.content||[])if(part?.type==='output_text'&&typeof part.text==='string')finalText+=part.text;
        if(item?.type==='reasoning')for(const part of item.summary||[])if(typeof part?.text==='string')finalReasoning+=part.text;
        if(item?.type==='function_call'&&!emittedCallIds.has(item.call_id)){
          const call={id:item.call_id||'call_'+crypto.randomBytes(8).toString('hex'),type:'function',function:{name:item.name||'',arguments:String(item.arguments||'{}')}};
          const duplicate=[...calls.values()].some(existing=>existing.id===call.id||existing.function.name===call.function.name&&existing.function.arguments===call.function.arguments);
          if(!duplicate){
            const index=Math.max(-1,...calls.keys(),...slots.keys())+1;
            calls.set(index,call);slots.set(index,{kind:'call',started:true,call});
            await emitCall(index,call);
          }
        }
      }
      if(finalText&&finalText.startsWith(content)&&finalText.length>content.length){const suffix=finalText.slice(content.length);content=finalText;await emit({content:suffix});}
      else if(finalText&&!content){content=finalText;await emit({content:finalText});}
      if(finalReasoning&&finalReasoning.startsWith(reasoning)&&finalReasoning.length>reasoning.length){const suffix=finalReasoning.slice(reasoning.length);reasoning=finalReasoning;await emit({reasoning_content:suffix});}
      else if(finalReasoning&&!reasoning){reasoning=finalReasoning;await emit({reasoning_content:finalReasoning});}
      return;
    }
  };
  try{
    for(;;){
      signal?.throwIfAborted();
      const packet=await readWithTimeout(reader,60000,'OpenAI 响应超时，请重试。',signal);
      if(packet.done){buf+=decoder.decode();if(buf.trim())await event(buf);break;}
      total+=packet.value.length;if(total>MAX_RESPONSE_BYTES)throw new ProviderError('OpenAI 响应超出大小限制。');
      buf+=decoder.decode(packet.value,{stream:true});
      let match;
      while((match=/\r?\n\r?\n/.exec(buf))){
        const frame=buf.slice(0,match.index);buf=buf.slice(match.index+match[0].length);
        if((await event(frame))!==false)lastMeaningfulAt=Date.now();
      }
      if(Date.now()-lastMeaningfulAt>=120000)throw new ProviderError('OpenAI 响应超时，请重试。',504);
    }
  }finally{await reader.cancel().catch(()=>{});}
  if(!terminal||!received)throw new ProviderError('OpenAI 响应提前结束，请重试。');
  const choice=finalChoice(content,reasoning,calls,finish).choices[0];
  if(onChunk)await onChunk({choices:[{index:0,delta:{},finish_reason:choice.finish_reason}]});
  return {choices:[choice]};
}
/* The offline stream collector above is used by chat; a small helper can decode
   non-stream Responses JSON for future-compatible error/debug paths. */
function imageFromOutput(items){
  for(const item of items||[])if(item?.type==='image_generation_call'&&typeof item.result==='string'&&item.result){
    const mime=item.output_format==='jpeg'?'image/jpeg':item.output_format==='webp'?'image/webp':'image/png';
    return imageDataUrl({mimeType:mime,data:item.result});
  }
  return null;
}
async function collectImage(response,signal){
  if(response.headers?.get?.('content-type')?.includes('application/json')){
    const text=await readBodyWithLimit(response,MAX_RESPONSE_BYTES,signal);
    let d;try{d=JSON.parse(text);}catch{throw new ProviderError('OpenAI 图片响应格式无效。');}
    if(isContentBlocked(d.error||d))throw contentBlocked();
    const url=imageFromOutput(d.output);if(!url)throw new ProviderError('OpenAI 未返回图片，请调整描述后重试。');
    return url;
  }
  if(!response.body)throw new ProviderError('OpenAI 没有返回图片响应流。');
  const reader=response.body.getReader(),decoder=new TextDecoder();let buf='',total=0,dataUrl=null,terminal=false,lastMeaningfulAt=Date.now();
  const event=frame=>{
    const d=dataOf(frame);if(!d)return false;
    if(d.type==='error'||d.type==='response.failed')throw parseErrorEvent(d.type==='error'?d:d.response?.error||d);
    if(d.type==='response.output_item.done'||d.type==='response.image_generation_call.completed'){
      const item=d.item;if(item?.type==='image_generation_call'){
        if(item.status==='failed')throw new ProviderError('OpenAI 图片生成失败，请调整描述后重试。');
        dataUrl=dataUrl||imageFromOutput([item]);
      }
    }
    if(d.type==='response.completed'){
      terminal=true;dataUrl=dataUrl||imageFromOutput(d.response?.output);
      if(d.response?.error)throw parseErrorEvent(d.response.error);
    }
    if(d.type==='response.incomplete')throw new ProviderError('OpenAI 图片生成未完成，请稍后重试。');
  };
  try{
    for(;;){
      signal?.throwIfAborted();
      const packet=await readWithTimeout(reader,60000,'OpenAI 图片生成超时，请稍后重试。',signal);
      if(packet.done){buf+=decoder.decode();if(buf.trim())event(buf);break;}
      total+=packet.value.length;if(total>MAX_RESPONSE_BYTES)throw new ProviderError('OpenAI 图片响应超出大小限制。');
      buf+=decoder.decode(packet.value,{stream:true});
      let match;while((match=/\r?\n\r?\n/.exec(buf))){if(event(buf.slice(0,match.index))!==false)lastMeaningfulAt=Date.now();buf=buf.slice(match.index+match[0].length);}
      if(Date.now()-lastMeaningfulAt>=120000)throw new ProviderError('OpenAI 图片生成超时，请稍后重试。',504);
    }
  }finally{await reader.cancel().catch(()=>{});}
  if(!terminal)throw new ProviderError('OpenAI 图片响应提前结束，请重试。');
  if(!dataUrl)throw new ProviderError('OpenAI 未返回图片，请调整描述后重试。');
  return dataUrl;
}

function createOpenAIOAuth({root,fetchImpl=globalThis.fetch,now=Date.now,listen=true,agentName=AGENT_NAME_HINT}={}){
  const file=path.join(root,'.alongside-openai-oauth.json');
  let stored=Object.create(null),listener=null,listenerStarting=null;
  const pending=new Map(),epochs=new Map(),refreshing=new Map(),imageBusy=new Set(),imageActive=new Map();
  let deviceId=crypto.randomUUID(),persistDevice=true;
  try{
    const data=JSON.parse(fs.readFileSync(file,'utf8'));
    if(data.schema!==1||!record(data)||!record(data.accounts))throw new Error('schema');
    stored=Object.assign(Object.create(null),data.accounts);
    if(UUID_PATTERN.test(data.deviceId||'')){deviceId=data.deviceId;persistDevice=false;}
    fs.chmodSync(file,0o600);
  }catch(e){if(e.code!=='ENOENT')throw new Error('OpenAI OAuth 凭据文件无法安全读取，请先备份并检查。');}
  function persist(){const temp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
    try{fs.writeFileSync(temp,JSON.stringify({schema:1,deviceId,accounts:stored}),{mode:0o600,flag:'wx'});fs.renameSync(temp,file);}
    finally{try{fs.unlinkSync(temp);}catch{/* ENOENT means rename succeeded */}}
  }
  if(persistDevice){persist();persistDevice=false;}
  const epoch=user=>epochs.get(user)||0;
  const current=(user,e)=>{if(epoch(user)!==e)throw new ProviderError('授权已取消或账号已切换。',409);};
  function saveAccount(user,value){const old=stored[user];if(value)stored[user]=value;else delete stored[user];
    try{persist();}catch(err){if(old)stored[user]=old;else delete stored[user];throw err;}}
  async function request(url,options={},timeout=15000){
    const signal=options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout);
    try{return await fetchImpl(url,{...options,signal,redirect:'error'});}
    catch(e){if(options.signal?.aborted)throw options.signal.reason;throw new ProviderError('无法连接 OpenAI，请检查桥接服务器网络后重试。');}
  }
  async function token(params){
    const res=await request(TOKEN_URL,{method:'POST',headers:{accept:'application/json','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params).toString()});
    if(!res.ok)throw hiddenError(res.status===400?401:res.status,'OpenAI 授权服务');
    let data;try{data=await res.json();}catch{throw new ProviderError('OpenAI 返回的授权数据无效。');}
    if(typeof data.access_token!=='string'||!data.access_token||typeof data.refresh_token!=='string'||!data.refresh_token||typeof data.scope!=='string'||!Number.isFinite(data.expires_in)||data.expires_in<=0)throw new ProviderError('OpenAI 返回的授权数据不完整。');
    const scopes=data.scope.trim().split(/\s+/).filter(Boolean);
    if(!scopes.includes(DIRECT_TOKEN_SCOPE))throw new ProviderError('OpenAI 授权未包含 Responses 调用权限，请重新登录。');
    return data;
  }
  function status(user){
    const p=pending.get(user);if(p&&p.expires<=now())pending.delete(user);
    const a=stored[user];
    return {connected:!!a,email:a?.email||null,needsLogin:!!a?.invalid,pending:pending.has(user),error:pending.get(user)?.error||null};
  }
  async function access(user){
    const a=stored[user],e=epoch(user);
    if(!a||a.invalid)throw new ProviderError('请先在模型设置中使用 Sign in with ChatGPT 登录。',409);
    if(a.expires>now())return a;
    if(refreshing.has(user))return refreshing.get(user);
    const task=(async()=>{
      try{
        if(!a.clientId)throw new ProviderError('本地登录凭据缺少客户端标识，请重新授权。',409);
        const d=await token({grant_type:'refresh_token',client_id:a.clientId,refresh_token:a.refresh,resource:RESOURCE});current(user,e);
        const fresh={...a,access:d.access_token,refresh:d.refresh_token,expires:now()+d.expires_in*1000-EXPIRY_MARGIN_MS};
        saveAccount(user,fresh);return fresh;
      }catch(err){if(epoch(user)===e&&/登录已失效|重新授权|重新登录/.test(err.message))saveAccount(user,{...a,invalid:true});throw err;}
      finally{if(refreshing.get(user)===task)refreshing.delete(user);}
    })();refreshing.set(user,task);return task;
  }
  function callbackResult(url,expectedState){
    if(url.searchParams.has('error'))throw new ProviderError('ChatGPT 授权未完成，请重新登录。',400);
    if(url.searchParams.getAll('state').length!==1||url.searchParams.get('state')!==expectedState)throw new ProviderError('回调地址或登录校验码不匹配。',400);
    const code=url.searchParams.get('code'),clientId=url.searchParams.get('client_id')?.trim();
    if(!code||url.searchParams.getAll('code').length!==1||code.length>8192)throw new ProviderError('回调缺少授权码。',400);
    if(!clientId||url.searchParams.getAll('client_id').length!==1)throw new ProviderError('回调缺少 OpenAI 签发的客户端标识。',400);
    return {code,clientId};
  }
  async function finish(user,callback){
    const p=pending.get(user);
    if(!p||p.expires<=now())throw new ProviderError('登录已过期，请重新开始授权。',400);
    let url;try{url=new URL(String(callback).trim());}catch{throw new ProviderError('请粘贴完整的 127.0.0.1 回调地址。',400);}
    const expected=new URL(REDIRECT_URI);
    if(url.origin!==expected.origin||url.pathname!==CALLBACK_PATH||url.username||url.password||url.hash)throw new ProviderError('回调地址不匹配，请粘贴完整地址。',400);
    if(p.busy)throw new ProviderError('回调无效或正在完成登录。',400);
    if(url.searchParams.has('error')){pending.delete(user);throw new ProviderError('ChatGPT 授权未完成，请重新登录。',400);}
    const result=callbackResult(url,p.state);
    p.busy=true;const e=epoch(user);
    try{
      const d=await token({grant_type:'authorization_code',client_id:result.clientId,code:result.code,code_verifier:p.verifier,redirect_uri:REDIRECT_URI,resource:RESOURCE});
      if(typeof d.id_token!=='string'||!d.id_token.trim())throw new ProviderError('OpenAI 返回的授权数据不完整。');
      current(user,e);if(pending.get(user)!==p)throw new ProviderError('登录已被新的授权取代。',409);
      saveAccount(user,{access:d.access_token,refresh:d.refresh_token,clientId:result.clientId,expires:now()+d.expires_in*1000-EXPIRY_MARGIN_MS,email:null});
      pending.delete(user);return status(user);
    }catch(err){if(pending.get(user)===p){p.error=err instanceof ProviderError?err.message:'授权未完成，请重新登录。';p.busy=false;}throw err;}
  }
  async function ensureListener(){
    if(!listen)return false;if(listener)return true;if(listenerStarting)return listenerStarting;
    listenerStarting=new Promise(resolve=>{
      const server=http.createServer(async(req,res)=>{
        const reply=(code,message)=>{res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'",'X-Content-Type-Options':'nosniff'});res.end(message);};
        if(req.method!=='GET'||!['127.0.0.1:1455','localhost:1455'].includes(req.headers.host))return reply(400,'Invalid callback');
        let url;try{url=new URL(req.url,REDIRECT_URI);}catch{return reply(400,'Invalid callback');}
        if(url.pathname!==CALLBACK_PATH)return reply(404,'Not found');
        const entry=[...pending].find(([,p])=>p.state===url.searchParams.get('state'));
        if(!entry)return reply(400,'登录已过期或校验失败，请返回并肩重新授权。');
        try{await finish(entry[0],url.href);reply(200,'ChatGPT 授权完成，可以关闭本页并返回并肩。');}
        catch{reply(400,'授权未完成，请返回并肩查看状态或重新登录。');}
      });
      server.once('error',()=>resolve(false));
      server.listen(CALLBACK_PORT,'127.0.0.1',()=>{listener=server;server.unref();resolve(true);});
    }).finally(()=>{listenerStarting=null;});return listenerStarting;
  }
  async function start(user){
    imageActive.get(user)?.abort(new ProviderError('授权已取消或账号已切换。',409));
    epochs.set(user,epoch(user)+1);refreshing.delete(user);
    const {verifier,challenge}=generatePKCE(),state=randomValue(),nonce=randomValue();
    pending.set(user,{verifier,state,expires:now()+10*60*1000,busy:false});
    const params=new URLSearchParams({client_id:DYNAMIC_CLIENT_ID,agent_name_hint:agentName,ext_agent_host_id:'urn:uuid:'+deviceId.toLowerCase(),response_type:'code',redirect_uri:REDIRECT_URI,resource:RESOURCE,scope:SCOPE,state,code_challenge:challenge,code_challenge_method:'S256',nonce});
    return {url:AUTHORIZE_URL+'?'+params,automatic:await ensureListener(),expiresIn:600};
  }
  function logout(user){
    imageActive.get(user)?.abort(new ProviderError('授权已取消或账号已切换。',409));
    epochs.set(user,epoch(user)+1);pending.delete(user);refreshing.delete(user);saveAccount(user,null);return status(user);
  }
  async function models(user,{force:_force=false,signal}={}){
    signal?.throwIfAborted();
    const e=epoch(user);
    const a=await access(user);current(user,e);signal?.throwIfAborted();
    if(!a.access)throw new ProviderError('ChatGPT 登录已失效，请重新授权。',409);
    return catalog();
  }
  async function generate(user,body,{signal,onChunk,headerTimeoutMs}={}){
    signal?.throwIfAborted();
    const e=epoch(user),model=resolveThinkingModel(catalog(),body.model,body.reasoning_effort);
    if(!model)throw new ProviderError('此 OpenAI 模型不在可用列表，请刷新页面后重新选择。',400);
    const a=await access(user);current(user,e);signal?.throwIfAborted();
    const payload=buildRequest(body,model);payload.stream=true;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(new Error('header timeout')),Number(headerTimeoutMs)||180000);
    const forward=()=>controller.abort(signal?.reason);signal?.addEventListener('abort',forward,{once:true});
    let response;
    try{
      response=await request(RESPONSES_URL,{method:'POST',headers:headers(a.access),body:JSON.stringify(payload),signal:controller.signal},Number(headerTimeoutMs)||180000);
      clearTimeout(timer);
      if(signal?.aborted)throw signal.reason;
      if(controller.signal.aborted)throw new ProviderError('OpenAI 模型响应超时，请重试。',504);
      current(user,e);
      if(!response.ok){if(response.status===401)saveAccount(user,{...a,invalid:true});const detail=await response.text().catch(()=>'');if(isContentBlocked(detail))throw contentBlocked();const error=hiddenError(response.status,'OpenAI 模型服务');error.retrySafe=response.status===429;throw error;}
      return await collectResponses(response,{signal,onChunk});
    }catch(err){if(signal?.aborted)throw signal.reason;if(err?.name==='TimeoutError'||controller.signal.aborted)throw new ProviderError('OpenAI 模型响应超时，请重试。',504);throw err;}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',forward);}
  }
  async function generateImage(user,prompt,{signal,aspectRatio='1:1'}={}){
    const payload=buildImageRequest(prompt,aspectRatio),e=epoch(user);
    const operation=new AbortController(),deadline=AbortSignal.timeout(180000),combined=AbortSignal.any([operation.signal,deadline,...(signal?[signal]:[])]);
    combined.throwIfAborted();const a=await access(user);current(user,e);combined.throwIfAborted();
    const key=a.refresh.slice(-24)||user;
    if(imageBusy.has(key))throw new ProviderError('这个 ChatGPT 账号已有图片正在生成，请等它完成后再试。',409);
    imageBusy.add(key);imageActive.set(user,operation);
    try{
      const response=await request(RESPONSES_URL,{method:'POST',headers:headers(a.access),body:JSON.stringify(payload),signal:combined},180000);
      current(user,e);
      if(!response.ok){if(response.status===401)saveAccount(user,{...a,invalid:true});const detail=await response.text().catch(()=>'');if(isContentBlocked(detail))throw contentBlocked();const error=hiddenError(response.status,'OpenAI 生图服务');error.retrySafe=response.status===429;throw error;}
      const dataUrl=await collectImage(response,combined);current(user,e);combined.throwIfAborted();
      return {dataUrl,model:IMAGE_MODEL};
    }catch(err){
      if(signal?.aborted)throw signal.reason;
      if(err?.name==='TimeoutError'||deadline.aborted)throw new ProviderError('OpenAI 图片生成超时，请稍后重试。',504);
      throw err;
    }finally{imageBusy.delete(key);if(imageActive.get(user)===operation)imageActive.delete(user);}
  }
  const sweep=setInterval(()=>{for(const [u,p]of pending)if(p.expires<=now())pending.delete(u);if(!pending.size&&listener){listener.close();listener=null;}},30000);sweep.unref();
  return {status,start,finish,logout,models,generate,generateImage,close(){for(const ctrl of imageActive.values())ctrl.abort();clearInterval(sweep);listener?.closeAllConnections();listener?.close();}};
}
module.exports={createOpenAIOAuth,buildRequest,buildImageRequest,collectImage,collectResponses,imageDataUrl,imageFromOutput,catalog,ProviderError,REDIRECT:REDIRECT_URI,IMAGE_MODEL,IMAGE_RATIOS,thinkingEfforts,resolveThinkingModel,OPENAI_MODELS};
