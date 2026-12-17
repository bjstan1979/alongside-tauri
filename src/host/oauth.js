// oauth: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch, bridgeToken } from './bridge.js';
import { $, askConfirm, showToast } from './dom.js';
import { cfg } from './model-config.js';
import { t } from './i18n.js';
import { loadMemory, showSettingsView } from './settings.js';
import { SEED, saveAll, setEditorHTML, updateWatch } from './workspace.js';

// OAuth state belongs to this settings operation, not to the current note.
// `antigravity` provider values and #ag* IDs are retained as compatibility aliases.
const isOAuth=provider=>provider==='openai-oauth'||provider==='antigravity';
let agEpoch=0, agPoll=null, agAccount=null, agModelCatalog=[], agCatalogToken=null;

function syncThinkingChoices(){
  /* 'none'（关闭思考）取决于模型本身：目录里 can_disable_thinking=false 的模型
     （thinkingLevelMap.off 为 null，如 gpt-6.1-sol）不能关，选中会明确报错，
     所以这里直接禁用，别让人选了才失败。 */
  const entry=id=>agModelCatalog.find(m=>m.id===id);
  const allows=(model,value)=>{
    if(value==='none')return !model||model.can_disable_thinking!==false;
    const efforts=model?.thinking_efforts;
    return !efforts||efforts.includes(value);
  };
  const chatModel=isOAuth($("#cfgProvider").value)?entry($("#agModel").value):null;
  for(const option of $("#cfgThinking").options)option.disabled=!!option.value&&!allows(chatModel,option.value);
  const summaryModel=isOAuth($('#cfgSummaryProvider').value)?entry($('#cfgSummaryGoogleModel').value):null;
  for(const option of $('#cfgSummaryThinking').options)option.disabled=!!option.value&&!allows(summaryModel,option.value);
}

async function agAPI(name, body){
  const res=await apiFetch("/api/openai-oauth/"+name,{method:body===undefined?"GET":"POST",body:body===undefined?undefined:JSON.stringify(body),timeoutMs:90000});
  const data=await res.json();if(!res.ok)throw new Error(data.error||"OpenAI 连接失败");return data;
}

function stopAgPoll(){clearTimeout(agPoll);agPoll=null;}

function renderAgStatus(data){
  agAccount=data;
  if(!data.connected||data.needsLogin){agModelCatalog=[];agCatalogToken=null;$('#cfgSummaryGoogleModel').replaceChildren(new Option(t('请先完成 ChatGPT 授权'),''));}
  $('#cfgSummaryGoogleStatus').textContent=data.connected&&!data.needsLogin?t('已连接 ChatGPT，正在读取可用模型…'):t('请先通过上方 Sign in with ChatGPT 完成授权，再选择压缩模型。');
  $("#agStatus").textContent=data.error || (data.pending?t("等待 ChatGPT 授权…"):data.needsLogin?t("ChatGPT 登录已失效，请重新授权。"):data.connected?t("已连接 ChatGPT")+(data.email?" · "+data.email:""):t("尚未连接 ChatGPT。"));
  $("#agLogout").hidden=!data.connected&&!data.pending;
  $("#agLogout").textContent=data.connected?t("断开连接"):t("取消授权");
  $("#agLogin").textContent=data.connected?t("重新授权"):t("Sign in with ChatGPT");
  $("#agPending").hidden=!data.pending;
  if(!data.pending){$("#agAuthLink").removeAttribute("href");$("#agCallback").value="";}
  if(!data.connected || data.needsLogin)$("#agModel").replaceChildren(new Option(t("登录后读取可用模型"),""));
}

async function loadAgModels(epoch,force=false){
  agCatalogToken=null;
  const who=bridgeToken();
  const data=await agAPI("models"+(force?"?refresh=1":""));if(epoch!==agEpoch||who!==bridgeToken())return;
  agModelCatalog=data.models;agCatalogToken=who;
  const c=cfg(), preferred=$("#agModel").value||c.openaiOauthModel||c.antigravityModel||(isOAuth(c.provider)?c.model:"");
  $("#agModel").replaceChildren(...data.models.map(m=>new Option(m.name,m.id)));
  if(data.models.some(m=>m.id===preferred))$("#agModel").value=preferred;
  const select=$('#cfgSummaryGoogleModel'),wanted=select.value||select.dataset.preferred||'';
  select.replaceChildren(new Option(t('请选择压缩模型'),''),...data.models.map(m=>new Option(m.name+' · '+m.id,m.id)));
  if(wanted&&!data.models.some(m=>m.id===wanted)){const unavailable=new Option('原配置不可用：'+wanted,wanted);unavailable.disabled=true;select.append(unavailable);}
  select.value=wanted;
  $('#cfgSummaryGoogleStatus').textContent=wanted&&!data.models.some(m=>m.id===wanted)?t('原压缩模型不在当前账号的可用列表，请重新选择。'):t('复用已授权的 ChatGPT 账号；列表中的型号可用于独立压缩。');
  syncThinkingChoices();
}

async function checkAgStatus(epoch,force=false){
  try{
    const who=bridgeToken(),data=await agAPI("status");if(epoch!==agEpoch||who!==bridgeToken())return;
    renderAgStatus(data);
    if(data.pending){stopAgPoll();agPoll=setTimeout(()=>checkAgStatus(epoch),2000);}
    else if(data.connected&&!data.needsLogin)await loadAgModels(epoch,force);
  }catch(err){if(epoch===agEpoch){agModelCatalog=[];agCatalogToken=null;$("#agStatus").textContent=err.message;$('#cfgSummaryGoogleStatus').textContent='无法读取可用模型：'+err.message;}}
}

function syncProviderForm(){
  const oauth=isOAuth($("#cfgProvider").value);
  $("#apiKeySettings").hidden=oauth;$("#antigravitySettings").hidden=!oauth;
  syncThinkingChoices();
  stopAgPoll();const epoch=++agEpoch;agModelCatalog=[];agCatalogToken=null;
  const summaryGoogle=$('#cfgSummaryMode').value==='custom'&&isOAuth($('#cfgSummaryProvider').value);
  if(summaryGoogle)$('#cfgSummaryGoogleStatus').textContent=t('正在读取已授权账号的可用模型…');
  if(oauth||summaryGoogle)checkAgStatus(epoch);
}

function validateSummaryGoogle(){
  const model=$('#cfgSummaryGoogleModel').value;
  if(!agAccount?.connected||agAccount.needsLogin||agCatalogToken!==bridgeToken())throw Error('请先完成 ChatGPT 授权并读取可用压缩模型列表。');
  if(!model||!agModelCatalog.some(m=>m.id===model))throw Error('请从可用列表重新选择压缩模型；原型号可能已不可用。');
  if($('#cfgSummaryThinking').selectedOptions[0]?.disabled)throw Error('压缩模型不支持这个思考等级，请选择默认或可用等级。');
  return model;
}

export function bindOauth(){
  $('#cfgSummaryGoogleModel').addEventListener('change',()=>{delete $('#cfgSummaryGoogleModel').dataset.preferred;syncThinkingChoices();if(agModelCatalog.some(m=>m.id===$('#cfgSummaryGoogleModel').value))$('#cfgSummaryGoogleStatus').textContent=t('复用已授权的 ChatGPT 账号；保存后用于独立压缩。');});
  $('#cfgSummaryRefresh').addEventListener('click',async()=>{
    const button=$('#cfgSummaryRefresh');button.disabled=true;agCatalogToken=null;
    try{await checkAgStatus(++agEpoch,true);}finally{button.disabled=false;}
  });
  $("#agModel").addEventListener('change',syncThinkingChoices);
  $("#cfgProvider").addEventListener("change",syncProviderForm);
  $("#agLogin").addEventListener("click",async()=>{
    stopAgPoll();const epoch=++agEpoch;$("#agLogin").disabled=true;
    $("#agStatus").textContent=t("正在准备授权…");
    try{
      const data=await agAPI("login",{});if(epoch!==agEpoch)return;
      $("#agAuthLink").href=data.url;$("#agCallback").value="";
      renderAgStatus({...agAccount,pending:true,error:null});
      $("#agStatus").textContent=t("点击下方链接，在 OpenAI 页面确认授权。");
      agPoll=setTimeout(()=>checkAgStatus(epoch),2000);
    }catch(err){if(epoch===agEpoch)$("#agStatus").textContent=err.message;}
    finally{$("#agLogin").disabled=false;}
  });
  $("#agComplete").addEventListener("click",async()=>{
    const callback=$("#agCallback").value.trim();if(!callback)return;
    $("#agCallback").value="";stopAgPoll();const epoch=++agEpoch;$("#agComplete").disabled=true;
    try{const data=await agAPI("complete",{callback});if(epoch!==agEpoch)return;renderAgStatus(data);await loadAgModels(epoch);}
    catch(err){if(epoch===agEpoch){$("#agStatus").textContent=err.message;agPoll=setTimeout(()=>checkAgStatus(epoch),2000);}}
    finally{$("#agComplete").disabled=false;}
  });
  $("#agLogout").addEventListener("click",async()=>{
    stopAgPoll();const epoch=++agEpoch;
    try{const data=await agAPI("logout",{});if(epoch!==agEpoch)return;renderAgStatus(data);}
    catch(err){if(epoch===agEpoch)$("#agStatus").textContent=err.message;}
  });
  $("#agRefresh").addEventListener("click",async()=>{
    const epoch=agEpoch;$("#agRefresh").disabled=true;
    try{await loadAgModels(epoch,true);if(epoch===agEpoch)showToast(t("OpenAI 模型列表已更新"));}
    catch(err){if(epoch===agEpoch)$("#agStatus").textContent=err.message;}
    finally{$("#agRefresh").disabled=false;}
  });
  $("#cfgReset").addEventListener("click", async ()=>{
    /* 一键覆盖当前笔记并落库：无确认的破坏性操作 + setEditorHTML 系统窗口不记 user 修订，
       误点难以自动恢复；且 setEditorHTML 是异步桥接调用，失败必须接住而不是 unhandled rejection */
    try{
      if(!await askConfirm(t("用示例笔记覆盖当前笔记？当前内容将被替换并保存，此操作无法自动撤销。"), t("恢复示例笔记")))return;
      await setEditorHTML(SEED, "恢复示例笔记");
      saveAll(); updateWatch(); showSettingsView("home");
      showToast(t("已恢复示例笔记"));
    }catch(err){ showToast(t("恢复失败：")+(err?.message||err)); }
  });
  $("#memoryReload").addEventListener("click", loadMemory);
  document.addEventListener('alongside:locale',()=>{if(agAccount)renderAgStatus(agAccount);});
}

export { agAccount, syncProviderForm, validateSummaryGoogle };
