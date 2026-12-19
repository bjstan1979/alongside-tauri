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
    const usable = scope.map(s => ({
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
    return { scope, ids, rules, blocked, filter, usable, versions, state, previous: obsolete ? null : last };
  }
  function exclude(c, source, line, reason, at) {
    if (!line.trim() || !reason.trim() || !c.sessions.includes(source) || !c.sessions.includes(at)) return;
    const list = (c.exclusions ||= []);
    list.push({source: source.id, line: line.trim(), reason: reason.trim(), at: at.id,
      sequence: list.length + 1, time: new Date().toISOString()});
  }
  return { current, exclude, states };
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
  select.onchange();
  $('#excludeSave').onclick = () => {
    const reason = $('#excludeReason').value.trim();
    if (!line.value || !reason) return notify('请选择有误原文并写下纠错说明。');
    if (model.blocked(line.value)) return notify('已在排除范围内。');
    continuity.exclude(active,model.scope[select.selectedIndex],line.value,reason,session);
    refresh();
  };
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
