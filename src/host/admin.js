import {apiFetch} from './bridge.js';
import {$,esc} from './dom.js';
import {openBackups} from './protection.js';

let dialog,epoch=0,members=[],pending=null,busy=false;
async function call(path='',body){
  const r=await apiFetch('/api/users'+path,body?{method:'POST',body:JSON.stringify(body)}:{});
  const d=await r.json();if(!r.ok)throw Error(d.error||'操作未确认，请刷新列表核对后重试');return d;
}
function clearSecret(){ $('#memberSecret').hidden=true;$('#memberToken').value='';$('#memberToken').type='password';$('#memberShow').textContent='显示'; }
function reset(){epoch++;members=[];pending=null;busy=false;clearSecret();$('#memberConfirm').hidden=true;$('#memberList').replaceChildren();$('#memberStatus').textContent='';$('#memberName').value='';lock(false);}
function lock(value){busy=value;for(const b of dialog.querySelectorAll('#adminMembers button, #adminMembers input'))b.disabled=value;}
function status(text){$('#memberStatus').textContent=text;}
function secret(name,token){clearSecret();$('#memberSecretName').textContent=name+' 的访问令牌';$('#memberToken').value=token;$('#memberSecret').hidden=false;}
function render(){
  $('#memberList').innerHTML=members.map(m=>`<li><div><strong>${esc(m.name)}</strong><span class="member-state">${m.disabled?'已停用':'可使用'}</span><small>${esc(m.created_at)}</small></div><div class="learning-actions">${m.disabled?'<button data-action="enable">重新启用</button>':'<button data-action="reveal">查看 / 复制令牌</button><button data-action="rotate">重置令牌</button><button data-action="disable">停用</button>'}</div></li>`).join('');
  [...$('#memberList').children].forEach((li,i)=>li.querySelectorAll('button').forEach(b=>b.onclick=()=>choose(members[i],b.dataset.action)));
  if(!members.length)$('#memberList').textContent='还没有成员。创建后，将令牌私下交给对方即可。';
}
async function refresh(){
  const ticket=++epoch;clearSecret();pending=null;$('#memberConfirm').hidden=true;lock(true);status('正在读取成员…');
  try{const d=await call();if(ticket!==epoch)return;members=d.users;render();status('');}
  catch(e){if(ticket===epoch){members=[];$('#memberList').replaceChildren();status(e.message);}}
  finally{if(ticket===epoch)lock(false);}
}
async function perform(work,done){
  if(busy)return;const ticket=epoch;lock(true);clearSecret();status('处理中…');
  try{const d=await work();if(ticket!==epoch)return;await done(d,ticket);}
  catch(e){if(ticket===epoch)status(e.message+'。如操作结果不确定，请刷新列表核对。');}
  finally{if(ticket===epoch)lock(false);}
}
function choose(m,action){
  if(busy)return;clearSecret();pending=null;$('#memberConfirm').hidden=true;
  if(action==='reveal')return perform(()=>call('/token',{member_id:m.member_id,version:m.version}),d=>{secret(m.name,d.token);status('请私下交付令牌，不要发送到公开对话或截图中。');});
  pending={member:m,action};
  $('#memberConfirmText').textContent=action==='disable'?`停用 ${m.name}？此令牌将无法发起新请求，笔记与对话会保留。已开始的请求和预先安排的任务不会因此取消。`:action==='enable'?`重新启用 ${m.name}？将发放新令牌，之前的令牌仍然失效，原有笔记与对话保留。`:`重置 ${m.name} 的令牌？旧令牌将立即无法发起新请求，需要把新令牌交给成员。笔记与对话不变，已开始的请求和安排的任务不受影响。`;
  $('#memberConfirm').hidden=false;$('#memberCancel').focus();
}
export function openAdmin(){
  $('#settings').classList.remove('open');reset();$('#adminHome').hidden=false;$('#adminMembers').hidden=true;$('#adminBack').hidden=true;$('#adminTitle').textContent='管理员入口';if(!dialog.open)dialog.showModal();
}
export function bindAdmin(){
  document.body.insertAdjacentHTML('beforeend',`<dialog class="learning-dialog admin-dialog" id="adminDialog" aria-labelledby="adminTitle"><header><div><p class="learning-kicker">仅主令牌可用</p><h2 id="adminTitle">管理员入口</h2></div><button id="adminClose" aria-label="关闭管理员入口">×</button></header>
    <button id="adminBack" hidden>← 返回管理员入口</button>
    <section id="adminHome"><p class="learning-muted">使用服务主访问令牌登录的用户是管理员。Google 授权用于调用模型，不决定管理员权限。</p><div class="admin-items"><button id="adminOpenMembers"><i class="ph ph-users" aria-hidden="true"></i><span><strong>创建和管理成员令牌</strong><small>独立访问 · 重置与停用 · 保留成员数据</small></span><span aria-hidden="true">→</span></button><button id="adminOpenBackups"><i class="ph ph-shield-check" aria-hidden="true"></i><span><strong>数据与备份</strong><small>本机与 NAS 副本 · 备份状态 · 安全恢复</small></span><span aria-hidden="true">→</span></button></div></section>
    <section id="adminMembers" hidden><p class="learning-muted">成员只有普通用户权限，笔记与对话按成员隔离。令牌相当于访问密码，请私下交付；不要把主令牌发给成员。</p>
    <form id="memberCreate" class="member-create"><label for="memberName">成员名</label><div class="learning-actions"><input id="memberName" required pattern="[a-zA-Z0-9_-]{1,32}" maxlength="32" autocomplete="off" placeholder="例如 reader_01" aria-describedby="memberNameHint"><button type="submit">创建成员令牌</button></div><small id="memberNameHint">1–32 位字母、数字、下划线或短横线；创建后不可改名。</small></form>
    <div class="member-list-heading"><h3>成员</h3><button id="memberRefresh">刷新列表</button></div><p id="memberStatus" role="status" aria-live="polite"></p><ul id="memberList" class="member-list"></ul>
    <section id="memberConfirm" class="member-box" hidden aria-label="确认成员操作"><p id="memberConfirmText"></p><div class="learning-actions"><button id="memberCancel">取消</button><button id="memberConfirmRun">确认操作</button></div></section>
    <section id="memberSecret" class="member-box" hidden><label id="memberSecretName" for="memberToken"></label><input id="memberToken" type="password" readonly autocomplete="off" spellcheck="false"><div class="learning-actions"><button id="memberShow">显示</button><button id="memberCopy">复制令牌</button><button id="memberSecretClose">收起令牌</button></div><p class="learning-muted">关闭或离开此页面后不再显示。需要时可重新查看。</p></section></section></dialog>`);
  dialog=$('#adminDialog');$('#adminSettings').onclick=openAdmin;$('#adminClose').onclick=()=>{reset();dialog.close();};dialog.addEventListener('close',()=>{if(!dialog.open)reset();});
  $('#adminBack').onclick=openAdmin;window.addEventListener('alongside:admin-back',openAdmin);
  $('#adminOpenMembers').onclick=()=>{$('#adminHome').hidden=true;$('#adminMembers').hidden=false;$('#adminBack').hidden=false;$('#adminTitle').textContent='成员令牌';refresh();};
  $('#adminOpenBackups').onclick=()=>{dialog.close();openBackups();};
  $('#memberRefresh').onclick=refresh;
  $('#memberCreate').onsubmit=e=>{e.preventDefault();const name=$('#memberName').value.trim();perform(()=>call('',{name}),async(d,ticket)=>{const list=await call();if(ticket!==epoch)return;members=list.users;render();$('#memberName').value='';secret(d.user,d.token);status('已创建。请把令牌私下交给成员，在登录页面输入即可。');});};
  $('#memberCancel').onclick=()=>{pending=null;$('#memberConfirm').hidden=true;};
  $('#memberConfirmRun').onclick=()=>{if(!pending)return;const {member,action}=pending;perform(()=>call('/manage',{member_id:member.member_id,version:member.version,action}),async(d,ticket)=>{pending=null;$('#memberConfirm').hidden=true;const list=await call();if(ticket!==epoch)return;members=list.users;render();if(d.token)secret(member.name,d.token);status(action==='disable'?'已停用，成员数据保留。':'新令牌已生成，请交给成员。');});};
  $('#memberShow').onclick=()=>{const input=$('#memberToken');input.type=input.type==='password'?'text':'password';$('#memberShow').textContent=input.type==='password'?'显示':'隐藏';};
  $('#memberCopy').onclick=async()=>{const ticket=epoch;try{await navigator.clipboard.writeText($('#memberToken').value);if(ticket===epoch)status('令牌已复制，请私下交付。');}catch{if(ticket===epoch){status('无法访问剪贴板，请显示令牌后手动复制。');$('#memberToken').focus();$('#memberToken').select();}}};
  $('#memberSecretClose').onclick=clearSecret;
}
