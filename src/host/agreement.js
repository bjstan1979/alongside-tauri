// agreement: host-page module. See docs/host-modules.md for ownership and startup.
import { apiFetch } from './bridge.js';
import { $ } from './dom.js';
import { t } from './i18n.js';
import { state, workspaceScope } from './state.js';
import { deriveNoteName, toolSaveNote } from './workspace.js';

/* 写作约定随笔记 UID 保存；不自动提炼、不从聊天猜测、不混入个人长期记忆。 */
const AGREEMENT_FIELDS = {writing_now:"此刻想写点什么", writing_intent:"写这篇笔记的意图", companion_role:"我需要你做什么"};
const LEGACY_FIELDS = {audience:"写给谁", intent:"想写什么", preserve:"想保留什么", next_step:"下次从这里继续"};
const {WRITING_ROLES, writingIntentPrompt} = AlongsideCore;
// Only the author edits the return point. Keep the model tool allowlist unchanged.
const FORM_KEYS = [...Object.keys(AGREEMENT_FIELDS), 'next_step'];
const NOTE_AGREEMENT_URL = "/api/note-agreement";

function renderRoleHelp(){
  const value=$('#agreementForm').elements.companion_role.value.trim();
  $('#agreementRoleHelp').textContent=WRITING_ROLES.find(r=>r.label===value)?.help || (value?t('会按你的描述参与；你在对话中可以随时调整。'):t('选择一种陪伴方式，或直接写下你的需要。'));
}

let agreementRead = 0, agreementFormRequest = 0, agreementFormState = null;

function emptyAgreement(uid){ return {note_uid:uid, version:0, ...Object.fromEntries([...Object.keys(AGREEMENT_FIELDS),...Object.keys(LEGACY_FIELDS)].map(k=>[k,'']))}; }

function renderAgreementPreview(){
  const a = state.agreement?.note_uid === state.noteUid ? state.agreement : null;
  const preview = $("#agreementPreview");
  preview.textContent = a?.unavailable ? t("暂时无法读取，点击重试") : a?.companion_role || a?.writing_now || a?.writing_intent || t("此刻想写点什么…");
  preview.title = preview.textContent;
}

async function readNoteAgreement(uid){
  const seq = ++agreementRead;
  const scope = workspaceScope.capture({lane:'agreement', document:false});
  let agreement = emptyAgreement(uid);
  try{
    if(uid){
      /* 404 只可能来自"笔记行不存在"（bridge GET 对存在笔记恒回 200）：
         判别器必须用请求时的 noteId——用响应后的 live 状态会把"请求时还是草稿、
         等待期间自动落库"的 404 误诊为服务/笔记异常并缓存 unavailable。 */
      const noteIdAtRequest = state.noteId;
      const res = await apiFetch(NOTE_AGREEMENT_URL + "?note_uid=" + encodeURIComponent(uid), {timeoutMs:5000});
      if(res.status === 404 && state.noteUid === uid && noteIdAtRequest === null){
        // 尚未入库的草稿没有约定；请求时已入库的 404 才是服务/笔记异常，不能冒充空白。
      }else{
        if(!res.ok) throw new Error("HTTP " + res.status);
        const d = await res.json();
        if(!d.agreement || d.agreement.note_uid !== uid) throw new Error("约定身份不匹配");
        agreement = d.agreement;
      }
    }
  }catch(e){ agreement = {...emptyAgreement(uid), unavailable:true, error:e.message}; }
  if(scope.current() && state.noteUid === uid && seq === agreementRead){
    state.agreement = agreement;
    renderAgreementPreview();
  }
  return agreement;
}

async function saveNoteAgreement(uid, changes, version){
  const scope = workspaceScope.capture();
  const res = await apiFetch(NOTE_AGREEMENT_URL, {method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({note_uid:uid, changes, expected_version:version})});
  const d = await res.json().catch(() => ({}));
  if(!res.ok){ const e = new Error(d.error || "HTTP " + res.status); e.status = res.status; throw e; }
  if(!d.agreement || d.agreement.note_uid !== uid) throw new Error("保存响应身份不匹配");
  if(scope.current() && state.noteUid === uid){
    workspaceScope.invalidate('agreement');
    ++agreementRead; // 保存结果使更早发出的读取失效
    state.agreement = d.agreement;
    renderAgreementPreview();
  }
  return d.agreement;
}

function agreementPrompt(agreement = state.agreement){
  if(!agreement || agreement.note_uid !== state.noteUid) return writingIntentPrompt();
  if(agreement.unavailable) return writingIntentPrompt()+"\n\n【这篇的约定暂时不可读取】不要把历史里的旧约定当成最新事实，也不要声称已读到或已更新约定。";
  const legacy=Object.fromEntries(Object.keys(LEGACY_FIELDS).filter(k=>agreement[k]).map(k=>[k,agreement[k]]));
  return '\n\n'+writingIntentPrompt(agreement)
    + '\n约定版本 expected_version='+agreement.version
    + (Object.keys(legacy).length?'\n【此前的约定，仅供接续参考；与当前意图冲突时以当前意图为准】'+JSON.stringify(legacy):'')
    + '\n记录新约定用 update_note_agreement，未经用户确认的想法不写入。';
}

async function openAgreement(){
  const dialog = $("#agreementDialog"), form = $("#agreementForm");
  const request = ++agreementFormRequest, uid = state.noteUid;
  /* 约定随笔记身份走，不随文档代际：陪伴者工具写正文 bump docEpoch 不该把已打开
     的约定对话框打成“笔记已切换”（同 workspace.js 存档快照的 document:false 先例）。 */
  const scope = workspaceScope.capture({document:false});
  agreementFormState = null;
  $('#agreementLegacy').hidden=true;
  $("#agreementNote").textContent = deriveNoteName();
  $("#agreementStatus").textContent = t("正在读取这篇的约定…");
  $("#agreementSave").disabled = true;
  for(const key of FORM_KEYS){ form.elements[key].value = ""; form.elements[key].disabled = true; }
  if(!dialog.open) dialog.showModal();
  const a = await readNoteAgreement(uid);
  if(request !== agreementFormRequest || !dialog.open) return;
  if(!scope.current()){ $("#agreementStatus").textContent = t("笔记已切换，请重新打开约定。"); return; }
  if(a.unavailable){ $("#agreementStatus").textContent = "读取失败（" + a.error + "）。请确认桥接已更新并运行，再重新读取。"; return; }
  agreementFormState = {uid, version:a.version, scope};
  for(const key of FORM_KEYS){ form.elements[key].value = a[key] || ""; form.elements[key].disabled = false; }
  renderRoleHelp();
  const legacy=Object.entries(LEGACY_FIELDS).filter(([k])=>k!=='next_step' && a[k]).map(([k,label])=>label+'：'+a[k]);
  $('#agreementLegacy').hidden=!legacy.length;
  $('#agreementLegacyText').textContent=legacy.join('\n');
  $("#agreementSave").disabled = false;
  $("#agreementStatus").textContent = a.updated_at ? t("上次保存：") + a.updated_at : t("还没有约定。这里只记录你愿意留下的内容。");
}

export function bindAgreement(){
  /* 陪伴方式选择：chips 点击填入（替代 datalist——桌面版弹层交互不可靠，且已有值时
     建议列表被子串过滤成空，看起来就是“选不了”）；输入框仍可自由填写。 */
  const roleInput=$('#agreementForm').elements.companion_role;
  $('#agreementRoles').replaceChildren(...WRITING_ROLES.map(role=>{
    const chip=document.createElement('button');
    chip.type='button';chip.className='agreement-role-chip';chip.textContent=role.label;
    chip.title=role.help;
    chip.addEventListener('click',()=>{roleInput.value=role.label;roleInput.dispatchEvent(new Event('input',{bubbles:true}));roleInput.focus();});
    return chip;
  }));
  roleInput.addEventListener('input',renderRoleHelp);
  $("#agreementBtn").addEventListener("click", openAgreement);
  $("#agreementReload").addEventListener("click", openAgreement);
  $("#agreementClose").addEventListener("click", () => $("#agreementDialog").close());
  $("#agreementDialog").addEventListener("close", () => { ++agreementFormRequest; agreementFormState = null; $("#agreementBtn").focus(); });
  $("#agreementForm").addEventListener("submit", async e => {
    e.preventDefault();
    if(!agreementFormState || $("#agreementSave").disabled) return;
    const {uid,version,scope} = agreementFormState, request = agreementFormRequest;
    const changes = Object.fromEntries(FORM_KEYS.map(k => [k, e.target.elements[k].value]));
    if(!scope.current()){ $("#agreementStatus").textContent = t("笔记已切换，请重新打开约定。"); return; }
    $("#agreementSave").disabled = true;
    $("#agreementReload").disabled = true;
    for(const key of FORM_KEYS) e.target.elements[key].disabled = true;
    $("#agreementStatus").textContent = t("正在保存…");
    try{
      if(state.noteId === null){
        const result = await toolSaveNote(null, true);
        /* 白名单制：toolSaveNote 成功返回只有「已保存/已更新」前缀（与 workspace.js
           存档按钮同一契约）。「保存暂停：正在恢复历史版本。」等跳过路径必须拦下，
           否则草稿未落库就写约定行。 */
        if(!/^(已保存|已更新)/.test(result)) throw new Error(result);
      }
      if(!scope.current()) throw new Error("笔记已切换，本次没有保存约定。");
      const a = await saveNoteAgreement(uid, changes, version);
      if(scope.current() && request === agreementFormRequest && $("#agreementDialog").open){
        agreementFormState = {uid, version:a.version, scope};
        $("#agreementStatus").textContent = t("已保存，只用于这篇笔记。");
      }
    }catch(err){
      if(request === agreementFormRequest) $("#agreementStatus").textContent = err.status === 409
        ? t("另一个窗口更新了约定，本次未覆盖。你的输入还在；可复制保留后点「重新读取」。") : t("未能保存：") + err.message;
    }finally{
      $("#agreementReload").disabled = false;
      if(request === agreementFormRequest){
        $("#agreementSave").disabled = false;
        for(const key of FORM_KEYS) e.target.elements[key].disabled = false;
      }
    }
  });
}

export { AGREEMENT_FIELDS, agreementPrompt, readNoteAgreement, renderAgreementPreview, saveNoteAgreement };



// Opt-in regression instrumentation; no legacy globals are installed in normal pages.
if(typeof window.__ALONGSIDE_TEST_HOOK__ === "function") window.__ALONGSIDE_TEST_HOOK__({
  get readNoteAgreement(){ return readNoteAgreement; },
  set readNoteAgreement(value){ readNoteAgreement = value; }, /* 测试注入口 */ // eslint-disable-line no-func-assign
});
