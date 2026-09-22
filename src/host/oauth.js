// oauth: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch } from './bridge.js';
import { resetProactiveContext } from './companion.js';
import { $, showToast } from './dom.js';
import { cfg } from './model-config.js';
import { loadMemory, showSettingsView } from './settings.js';
import { SEED, saveAll, setEditorHTML, updateWatch } from './workspace.js';

// OAuth state belongs to this settings operation, not to the current note.
let agEpoch=0, agPoll=null, agAccount=null, agModelCatalog=[];

function syncThinkingChoices(){
  const supported=$("#cfgProvider").value==='antigravity'?agModelCatalog.find(m=>m.id===$("#agModel").value)?.thinking_efforts:null;
  for(const option of $("#cfgThinking").options)option.disabled=!!option.value&&!!supported&&!supported.includes(option.value);
}

async function agAPI(name, body){
  const res=await apiFetch("/api/antigravity/"+name,{method:body===undefined?"GET":"POST",body:body===undefined?undefined:JSON.stringify(body),timeoutMs:90000});
  const data=await res.json();if(!res.ok)throw new Error(data.error||"Google 连接失败");return data;
}

function stopAgPoll(){clearTimeout(agPoll);agPoll=null;}

function renderAgStatus(data){
  agAccount=data;
  $("#agStatus").textContent=data.error || (data.pending?"等待 Google 授权…":data.needsLogin?"Google 登录已失效，请重新授权。":data.connected?"已连接 Google"+(data.email?" · "+data.email:""):"尚未连接 Google。");
  $("#agLogout").hidden=!data.connected&&!data.pending;
  $("#agLogout").textContent=data.connected?"断开连接":"取消授权";
  $("#agLogin").textContent=data.connected?"重新授权":"登录 Google";
  $("#agPending").hidden=!data.pending;
  if(!data.pending){$("#agAuthLink").removeAttribute("href");$("#agCallback").value="";}
  if(!data.connected || data.needsLogin)$("#agModel").replaceChildren(new Option("登录后读取可用模型",""));
}

async function loadAgModels(epoch,force=false){
  const data=await agAPI("models"+(force?"?refresh=1":""));if(epoch!==agEpoch)return;
  agModelCatalog=data.models;
  const c=cfg(), preferred=$("#agModel").value||c.antigravityModel||(c.provider==="antigravity"?c.model:"");
  $("#agModel").replaceChildren(...data.models.map(m=>new Option(m.name,m.id)));
  if(data.models.some(m=>m.id===preferred))$("#agModel").value=preferred;
  syncThinkingChoices();
}

async function checkAgStatus(epoch){
  try{
    const data=await agAPI("status");if(epoch!==agEpoch)return;
    renderAgStatus(data);
    if(data.pending){stopAgPoll();agPoll=setTimeout(()=>checkAgStatus(epoch),2000);}
    else if(data.connected&&!data.needsLogin)await loadAgModels(epoch);
  }catch(err){if(epoch===agEpoch)$("#agStatus").textContent=err.message;}
}

function syncProviderForm(){
  const google=$("#cfgProvider").value==="antigravity";
  $("#apiKeySettings").hidden=google;$("#antigravitySettings").hidden=!google;
  syncThinkingChoices();
  stopAgPoll();const epoch=++agEpoch;if(google)checkAgStatus(epoch);
}

export function bindOauth(){
  $("#agModel").addEventListener('change',syncThinkingChoices);
  $("#cfgProvider").addEventListener("change",syncProviderForm);
  $("#agLogin").addEventListener("click",async()=>{
    stopAgPoll();const epoch=++agEpoch;$("#agLogin").disabled=true;
    $("#agStatus").textContent="正在准备授权…";
    try{
      const data=await agAPI("login",{});if(epoch!==agEpoch)return;
      $("#agAuthLink").href=data.url;$("#agCallback").value="";
      renderAgStatus({...agAccount,pending:true,error:null});
      $("#agStatus").textContent="点击下方链接，在 Google 页面确认授权。";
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
    try{const data=await agAPI("logout",{});if(epoch!==agEpoch)return;renderAgStatus(data);resetProactiveContext();}
    catch(err){if(epoch===agEpoch)$("#agStatus").textContent=err.message;}
  });
  $("#agRefresh").addEventListener("click",async()=>{
    const epoch=agEpoch;$("#agRefresh").disabled=true;
    try{await loadAgModels(epoch,true);if(epoch===agEpoch)showToast("Google 模型列表已更新");}
    catch(err){if(epoch===agEpoch)$("#agStatus").textContent=err.message;}
    finally{$("#agRefresh").disabled=false;}
  });
  $("#cfgReset").addEventListener("click", async ()=>{
    await setEditorHTML(SEED, "恢复示例笔记");
    saveAll(); updateWatch(); showSettingsView("home");
    showToast("已恢复示例笔记");
  });
  $("#memoryReload").addEventListener("click", loadMemory);
}

export { agAccount, syncProviderForm };
