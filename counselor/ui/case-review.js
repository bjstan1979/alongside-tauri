'use strict';
// The model selects identifiers. Only the local record supplies evidence text.
const caseReview = (() => {
  const decisions = ['初拟', '暂留', '收窄', '修正', '材料不足'];
  const sides = ['支持', '反例', '待核实'];
  function chars(text) {
    let count = 0;
    for (const ch of text) {
      if (ch && ++count > 12000) break;
    }
    return count;
  }
  const single = (value) => (value || '').trim().replace(/[\r\n]+/g, ' ');
  function prepare(sessions, idea, previous, independent = false) {
    const target = single(idea) || single(previous?.idea);
    const heading = independent ? '按会谈顺序独立比较以下材料，保留例外及不确定性。' : [
      '本次假设：' + (target || '尚未形成，请谨慎初拟'),
      previous && '前版假设（非事实）：' + single(previous.idea),
      previous?.reason && single(previous.reason).length <= 1200 && '前版理由（待复核）：' + single(previous.reason),
      previous?.openQuestion && single(previous.openQuestion).length <= 500 && '前版待了解：' + single(previous.openQuestion),
    ].filter(Boolean).join('\n');
    if (chars(heading) > 8000) throw Error('复核背景超过 8000 字，请精简假设或取消引用前版。');
    const groups = sessions.map((item, index) => {
      const rows = [];
      const fields = [['记录', item.note], ['速记', item.quick],
        ...item.additions.map((a, i) => ['补充' + (i + 1), a.text])];
      for (const [kind, value] of fields) {
        for (const part of value.split(/\r?\n/)) {
          const line = part.trim();
          if (!line) continue;
          const id = 'S' + (index + 1) + 'L' + (rows.length + 1);
          const label = '第 ' + (index + 1) + ' 次 · ' + kind;
          const text = '[' + id + ' ' + label + '] ' + line;
          rows.push({ id, label, line, text, item, cost: chars(text) + 1 });
        }
      }
      return rows;
    });
    // Sample whole lines from the newest and earliest sessions before filling gaps.
    const order = [];
    for (let i = groups.length - 1; i >= 0; i--) order.push(groups[i]);
    if (order.length > 2) order.splice(1, 0, order.pop());
    let room = 12000 - chars(heading) - 1;
    const chosen = new Set();
    let round = order.filter(g => g.length);
    for (let i = 0; round.length && room > 0; i++) {
      for (const group of round) {
        // Alternate the opening and closing lines so late clarifications survive.
        const row = group[i % 2 ? group.length - 1 - Math.floor(i / 2) : i / 2];
        if (row.cost <= room) {
          chosen.add(row);
          room -= row.cost;
        }
      }
      round = round.filter(g => g.length > i + 1);
    }
    const all = groups.flat();
    if (!chosen.size) throw Error(all.length ? '单条记录太长，请分行后再试。' : '请先填写记录、速记或补充。');
    const rows = all.filter(row => chosen.has(row));
    const excerpt = heading + '\n\n' + rows.map(row => row.text).join('\n');
    if (independent && new Set(rows.map(r=>r.item)).size < 2)
      throw Error('独立对照至少需要两次有记录的会谈。');
    return { heading, target: independent ? '' : target, rows, excerpt, total: all.length, independent };
  }

  function validSelection(excerpt, sent) {
    const split = excerpt.indexOf('\n\n');
    if (split < 0 || !sent.startsWith(excerpt.slice(0, split + 2))) return false;
    const original = excerpt.slice(split + 2).split('\n');
    const rows = sent.slice(split + 2).split('\n').filter(Boolean);
    let index = 0;
    for (const line of rows) {
      index = original.indexOf(line, index);
      if (index < 0) return false;
      index++;
    }
    return rows.length > 0;
  }
  function parse(pack, sent, reply) {
    const fail = () => { throw Error('复核结果缺少可核对的依据或格式有误，未写入。请重新复核。'); };
    const lines = new Set(sent.split('\n'));
    if (!validSelection(pack.excerpt, sent)) throw Error('假设已变动，请回到概念化页面修改后重新复核。');
    const allowed = new Map(pack.rows.filter(r => lines.has(r.text)).map(r => [r.id, r]));
    const aliases = new Map();
    for (const row of allowed.values()) {
      aliases.set('['+row.id+']', row.id);
      aliases.set('['+row.id+' '+row.label+']', row.id);
    }
    const canonical = id => aliases.get(id) || id;
    let data;
    try { data = JSON.parse(reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
    catch { fail(); }
    // JSON.parse silently keeps the last duplicate key. Count actual id keys
    // (not text inside quoted values) to detect merged evidence objects.
    const ids = [...reply.matchAll(/"(?:[^"\\]|\\.)*"\s*:?/g)]
      .filter(([token]) => token.endsWith(':') && JSON.parse(token.slice(0, -1)) === 'id');
    if (pack.independent) {
      if (!['可对照','材料不足'].includes(data?.decision) || !Array.isArray(data.items) || data.items.length > 5) fail();
      data.items = data.items.map(item => ({id:item?.id, why:item?.why, side:'待核实'}));
      data.refs = data.items.map(item => item.id);
    }
    if (!(pack.independent || decisions.includes(data?.decision)) || !Array.isArray(data.items) || data.items.length > 6 || ids.length !== data.items.length ||
        !Array.isArray(data.refs) || data.refs.length > 6) fail();
    const get = (v) => {
      if (typeof v !== 'string' || v.length > 1200) fail();
      return v.trim();
    };
    data.refs = data.refs.map(canonical);
    const seen = new Set();
    const items = data.items.map((item) => {
      const row = allowed.get(canonical(item?.id));
      if (!row || seen.has(row.id) || !sides.includes(item.side) || !get(item.why)) fail();
      seen.add(row.id);
      return { ...row, side: item.side, why: item.why.trim(), correctedBy: canonical(get(item.correctedBy ?? '')) };
    });
    for (const row of items) {
      if (!row.correctedBy) continue;
      const correction = items.find(other => other.id === row.correctedBy);
      if (!correction || correction.correctedBy ||
          pack.rows.findIndex(r => r.id === correction.id) <= pack.rows.findIndex(r => r.id === row.id)) fail();
      row.side = '已更正';
    }
    // Verbatim text verifies provenance, not the logical relation to the hypothesis.
    for (const row of items) row.needsCheck = row.side === '反例';
    const decision = data.decision, reason = get(data.reason), question = get(data.question);
    if (!reason || (!question && decision !== '材料不足') || data.refs.some(id => !seen.has(id))) fail();
    for (const text of [reason, question, data.idea, data.alternative, ...items.map(r => r.why)]) {
      if (typeof text === 'string' && (text.match(/S\d+L\d+/g) || []).some(id => !seen.has(id))) fail();
    }
    const refs = items.filter(r => !r.correctedBy && data.refs.includes(r.id));
    if (decision === '材料不足') return { items, decision, reason, question, refs };
    const idea = get(data.idea), alternative = get(data.alternative || '');
    if (pack.independent) {
      if (!idea || !alternative || new Set(refs.map(r => r.item)).size < 2 ||
          new Set(refs.map(r=>r.line)).size < 2) fail();
      items.sort((a,b) => pack.rows.indexOf(allowed.get(a.id))-pack.rows.indexOf(allowed.get(b.id)));
      return { items, decision, idea, reason, alternative, question, refs };
    }
    if (!idea || (decision === '初拟') !== !pack.target) fail();
    const required = ['收窄', '修正'].includes(decision) ? '反例' : '支持';
    if (required === '反例' && single(idea).replace(/[。！.!]$/, '') === single(pack.target).replace(/[。！.!]$/, '')) fail();
    const corrected = refs.some(r => items.some(old => old.correctedBy === r.id));
    if (!refs.some(r => r.side === required) && !(required === '反例' && corrected)) {
      if (required === '反例' && refs.some(r => r.side === '支持')) {
        return { items, decision:'依据待核对', refs, question,
          reason:'AI 建议修改，但未引用有效反例或更正。请先核对下面的原文，原假设保持不变。' };
      }
      fail();
    }
    return { items, decision, idea, reason, alternative, question, refs };
  }
  return { prepare, parse, validSelection };
})();
if (typeof module !== 'undefined') module.exports = caseReview;
