'use strict';
// Only counselor actions create or revoke exclusions. Session ids survive reordering.
const continuity = (() => {
  const states = ['暂定假设', '获得支持', '存在反例', '待核实', '已修正', '已撤回'];
  const key = text => text.normalize('NFKC').replace(/\s+/g, '');
  function current(c, session) {
    const scope = c.sessions.slice(0, c.sessions.indexOf(session) + 1);
    const ids = new Set(scope.map(s => s.id));
    const rules = (c.exclusions || []).filter(r => !r.revoked);
    const keys = rules.map(r => key(r.line)).filter(Boolean);
    const blocked = text => {
      if (!text || !keys.length) return false;
      const normalized = key(text);
      return keys.some(k => normalized.includes(k));
    };
    const filter = text => (text || '').split(/\r?\n/).filter(line => !blocked(line)).join('\n');
    const usable = !rules.length ? scope : scope.map(s => ({
      ...s, note: filter(s.note), quick: filter(s.quick), summary: filter(s.summary),
      follow: filter(s.follow), additions: s.additions.map(a => ({ ...a, text: filter(a.text) })),
    }));
    const versions = (c.versions || []).filter(v => ids.has(v.source));
    const last = versions.at(-1);
    const state = last?.changes?.at(-1)?.state || states[0];
    const obsolete = !last || ['已修正','已撤回'].includes(state) ||
      rules.some(r => (last.exclusionCount || 0) < r.sequence) ||
      [last.idea,last.reason,last.openQuestion].some(blocked) ||
      last.review?.sources?.some(r => !r.correctedBy && blocked(r.line));
    const threads = [];
    function question(source, kind, text) {
      if (!text?.trim() || blocked(text)) return;
      const key = JSON.stringify([source,kind,text.trim()]);
      const events = (c.followEvents || []).filter(e => e.key === key && ids.has(e.at));
      threads.push({source, kind, text, key, events, status: events.at(-1)?.status || '待跟进'});
    }
    for (const s of usable.slice(0,-1)) question(s.id,'跟进',s.follow);
    versions.forEach(v => {
      if (!['已撤回','已修正'].includes(v.changes?.at(-1)?.state) &&
          !rules.some(r => (v.exclusionCount || 0) < r.sequence))
        question(v.source,'理解第 '+(c.versions.indexOf(v)+1)+' 版',v.openQuestion);
    });
    const pending = threads.filter(q => q.status === '待跟进');
    const previous = obsolete ? null : {...last};
    if (previous && blocked(previous.alternative)) previous.alternative = '';
    if (previous && !pending.some(q => q.kind === '理解第 '+(c.versions.indexOf(last)+1)+' 版'))
      previous.openQuestion = '';
    return { scope, ids, rules, blocked, filter, usable, versions, state, previous, threads, pending };
  }
  function exclude(c, source, line, reason, at) {
    if (!line.trim() || !reason.trim() || !c.sessions.includes(source) || !c.sessions.includes(at)) return;
    const list = (c.exclusions ||= []);
    list.push({source: source.id, line: line.trim(), reason: reason.trim(), at: at.id,
      sequence: list.length + 1, time: new Date().toISOString()});
  }
  function rejected(c, target, row) {
    return (c.dismissals || []).some(r => !r.revoked && r.source === row.item.id &&
      key(r.line) === key(row.line) && key(r.target) === key(target));
  }
  return { current, exclude, states, rejected };
})();
if (typeof module !== 'undefined') module.exports = continuity;

function correctionPanel(host, model) {
  const versions = model.versions;
  const options = model.scope.map((s,i) =>
    '<option value="'+i+'">第 '+(i+1)+' 次 · '+escapeText(s.date)+'</option>').join('');
  host.innerHTML = `<summary>假设状态与纠错 · ${model.rules.length} 条排除</summary>
    <p class="muted">已修正或撤回的最近版本不会再作为复核起点。历史内容保留。</p>
    ${versions.length ? '<label>选择理解版本<select id="trackVersion"></select></label><p id="trackedIdea"></p><label>当前状态<select id="trackState"></select></label><label>判断依据<input id="trackWhy" maxlength="500"></label><button id="trackSave">记录状态</button><div id="trackLog"></div>' : ''}
    <h3>排除有误的原文</h3>
    <p class="muted">排除后，复核会跳过本案中含这段原文的整行，暂停沿用旧假设。不同说法需要另行核对。原始记录不变，纠错说明仅留在本机。</p>
    <label>来源会谈<select id="excludeSession">${options}</select></label>
    <label>选择原文<select id="excludeLine"></select></label><p id="linePreview"></p>
    <label>纠错说明<input id="excludeReason" maxlength="500" placeholder="例如：第 5 次已澄清，这是演练"></label>
    <button id="excludeSave">确认排除这条原文</button><p role="status"></p><div id="ruleList"></div>`;
  const notify = text => { host.querySelector('[role=status]').textContent = text; };
  function refresh() {
    save();
    render();
    $('#corrections').open = true;
  }
  if (versions.length) {
    const picker = $('#trackVersion'), state = $('#trackState');
    versions.forEach(v => picker.add(new Option('第 '+(active.versions.indexOf(v)+1)+' 版')));
    continuity.states.forEach(s => state.add(new Option(s,s)));
    picker.selectedIndex = versions.length - 1;
    picker.onchange = () => {
      const v = versions[picker.selectedIndex];
      $('#trackedIdea').textContent = v.idea;
      $('#trackWhy').value = '';
      state.value = v.changes?.at(-1)?.state || continuity.states[0];
      $('#trackLog').innerHTML = (v.changes || []).map(change =>
        '<p><small>'+escapeText(change.time)+' · '+escapeText(change.state)+'</small> '+escapeText(change.reason)+'</p>').join('');
    };
    picker.onchange();
    $('#trackSave').onclick = () => {
      const reason = $('#trackWhy').value.trim();
      if (!reason) return $('#trackWhy').focus();
      const v = versions[picker.selectedIndex];
      (v.changes ||= []).push({state: state.value, reason, at: session.id, time: new Date().toLocaleString()});
      refresh();
    };
  }
  const select = $('#excludeSession'), line = $('#excludeLine');
  select.selectedIndex = model.scope.length - 1;
  select.onchange = () => {
    const s = model.scope[select.selectedIndex];
    line.replaceChildren();
    for (const [label,text] of [['记录',s.note],['速记',s.quick],['摘要',s.summary],['跟进',s.follow],...s.additions.map(a=>['补充',a.text])]) {
      for (const str of text.split(/\r?\n/).map(t=>t.trim()).filter(Boolean)) {
        line.add(new Option(label+' · '+str.slice(0,60),str));
      }
    }
    line.onchange();
  };
  line.onchange = () => { $('#linePreview').textContent = line.value || '本次没有可排除的材料'; };
  host.ontoggle = () => { if (host.open && !line.options.length) select.onchange(); };
  $('#excludeSave').onclick = () => {
    const reason = $('#excludeReason').value.trim();
    if (!line.value || !reason) return notify('请选择有误原文并写下纠错说明。');
    if (model.blocked(line.value)) return notify('已在排除范围内。');
    continuity.exclude(active,model.scope[select.selectedIndex],line.value,reason,session);
    refresh();
  };
  for (const r of active.dismissals || []) {
    if (r.revoked || !model.ids.has(r.source) || !model.ids.has(r.at)) continue;
    const p = document.createElement('p');
    p.textContent = '不作为“'+r.target+'”的反例 · '+r.line+' ';
    const undo = document.createElement('button');
    undo.textContent = '重新核对反例';
    undo.onclick = () => { r.revoked = new Date().toISOString(); refresh(); };
    p.append(undo);
    $('#ruleList').append(p);
  }
  for (const r of active.exclusions || []) {
    if (!model.ids.has(r.source) || !model.ids.has(r.at)) continue;
    const p = document.createElement('p');
    p.textContent = '第 '+(model.scope.findIndex(s=>s.id===r.source)+1)+' 次 · '+r.line+' — '+r.reason;
    if (r.revoked) p.append('（已解除）');
    else {
      const undo = document.createElement('button');
      undo.textContent = '解除排除';
      undo.onclick = () => { r.revoked = new Date().toISOString(); refresh(); };
      p.append(undo);
    }
    $('#ruleList').append(p);
  }
}

function briefing() {
  const box = $('#brief');
  const {scope, rules, previous, state, threads, pending, versions} = continuity.current(active,session);
  const esc = escapeText;
  const link = id => sourceLink(scope.find(s => s.id === id));
  let html = '';
  if (previous) {
    html += '<details class="brief-card"><summary>上次的理解 · '+esc(state)+'</summary><p>'+
      esc(previous.idea)+'</p>'+link(previous.source)+
      (previous.alternative ? '<p>其他可能 · '+esc(previous.alternative)+'</p>' : '')+'</details>';
  } else if (versions.length) html += '<p>前版已停用或依据已变化，请重新核对。</p>';
  if (rules.length) html += '<small>已排除 '+rules.length+' 条原文。可在概念化中回查。</small>';
  if (threads.length) {
    html += '<details id="followBoard" class="brief-card"><summary>待跟进 · '+pending.length+' 项</summary>';
    const order = [...pending,...threads.filter(t=>t.status!=='待跟进')];
    for (const t of order) {
      const i = threads.indexOf(t);
      html += '<article><small>'+esc(t.kind)+' · '+esc(t.status)+'</small><p>'+esc(t.text)+'</p>'+link(t.source)+
        '<details><summary>跟进记录与操作</summary>'+
        t.events.map(e=>'<p>第 '+(scope.findIndex(s=>s.id===e.at)+1)+' 次 · '+esc(e.status)+'<br>'+esc(e.note)+'</p>').join('')+
        '<label>本次备注（仅保存在个案库）<textarea rows="2" maxlength="1000"></textarea></label>'+
        (t.status==='待跟进'?['已回应','暂缓']:['待跟进']).map(action =>
          '<button data-follow="'+i+'" data-action="'+action+'">'+(action==='待跟进'?'重新跟进':action)+'</button>').join('')+
        '</details></article>';
    }
    html += '</details>';
  }
  box.innerHTML = html;
  sourceButtons(box);
  for (const button of box.querySelectorAll('[data-follow]')) {
    button.onclick = () => {
      const t = threads[Number(button.dataset.follow)];
      const note = button.closest('details').querySelector('textarea').value.trim();
      (active.followEvents ||= []).push({key:t.key, status:button.dataset.action, note,
        at:session.id, time:new Date().toISOString()});
      save();
      render();
      $('#followBoard').open = true;
    };
  }
}
