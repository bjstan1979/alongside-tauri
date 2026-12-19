'use strict';
// Guided recall interview, dual-track conceptualization scrubber, and counter-evidence lookup.

function buildRecallSteps() {
  const idx = active.sessions.indexOf(session);
  const prev = idx > 0 ? continuity.current(active,session).usable[idx - 1] : null;
  const prevFollow = prev?.follow?.trim();
  return [
    {
      key: 'opening',
      label: '开场与状态',
      q: prevFollow
        ? '上次留下的跟进是「' +
          prevFollow.slice(0, 48) +
          (prevFollow.length > 48 ? '…' : '') +
          '」。今天一开场，TA 提到了吗，或者状态和上次有什么不同？'
        : '今天会谈一开始，TA 带着什么状态或最先提起的话题进来？',
    },
    {
      key: 'moment',
      label: '关键原话或瞬间',
      q: '整次会谈里，有没有哪一句话、停顿或情绪变化让你印象最深？尽量写下当时实际发生或说出的内容。',
    },
    {
      key: 'observe',
      label: '你的观察与回应',
      q: '在那个片段里，你观察到了什么，你当时做了怎样的回应（或选择先沉默/倾听），TA 随后有什么反应？',
    },
    {
      key: 'follow',
      label: '收尾与下次线头',
      q: '今天结束前你们达成了什么具体约定，或者你自己想提醒下次接着看的线头是什么？',
    },
  ];
}

function mountRecallGuide(anchor, onToProposal) {
  const wrap = document.createElement('div');
  wrap.className = 'recall-box';
  wrap.hidden = true;
  anchor.after(wrap);

  const steps = buildRecallSteps();
  const owner = session;
  const state = owner.recall || { step: 0, current: steps[0], pending: '', answers: [] };
  const answers = state.answers;
  const start = $('#startRecall');
  function updateLabel() {
    if (owner.recall) start.textContent = '继续回忆 · ' + answers.length + ' 条' + (state.pending ? ' · 有未完回答' : '');
  }
  updateLabel();

  function persist() {
    owner.recall = state;
    updateLabel();
    save();
  }

  // Commit the question and its latest answer together, including edits made
  // while the model was running. Never replace the input on cancel or failure.
  function advance(question) {
    if (state.pending || state.current.key === 'ai')
      answers.push({ ...state.current, text: state.pending });
    state.pending = '';
    if (!question) state.step = (state.step + 1) % steps.length;
    state.current = question || steps[state.step];
    persist();
    renderRecall();
    if (!wrap.hidden) $('#recallAnswer').focus();
  }

  function composeOfflineDraft() {
    const noteParts = [], summaryParts = [], followParts = [];
    const srcNote = [], srcSummary = [], srcFollow = [];
    answers.forEach((a, i) => {
      if (!a.text.trim()) return;
      const tag = '回忆第 ' + (i + 1) + ' 条';
      if (a.key === 'follow') {
        followParts.push(a.text);
        srcFollow.push(tag);
      } else {
        noteParts.push('【' + a.label + '】' + a.text);
        srcNote.push(tag);
        if (a.key === 'opening' || a.key === 'moment') {
          summaryParts.push(a.text);
          srcSummary.push(tag);
        }
      }
    });
    return {
      note: noteParts.join('\n\n'),
      summary: summaryParts.slice(0, 2).join('；'),
      follow: followParts.join('\n'),
      sources: {
        note: srcNote.length ? '来自' + srcNote.join('、') : '',
        summary: srcSummary.length ? '来自' + srcSummary.join('、') : '',
        follow: srcFollow.length ? '来自' + srcFollow.join('、') : '',
      },
    };
  }

  function renderRecall() {
    const cur = state.current;
    wrap.innerHTML = `<div class="row"><h3>引导回忆 · 边答边记</h3>
      <span class="muted">第 ${answers.length + 1} 步 · ${trying ? '临时体验，退出会清空。仅限虚构内容。' : '问答随本次会谈自动加密保存，留用后仍可回看。'}</span>
      <button id="recallClose" class="end" type="button">收起</button></div>
      <div class="recall-q">${escapeText(cur.q)}</div>
      <textarea id="recallAnswer" rows="2" placeholder="想到什么写什么，区分来访者原话与自己的观察…"></textarea>
      <div class="row recall-actions">
        <button id="recallNext" class="primary" type="button">记下并问下一个</button>
        <button id="recallSkip" type="button">换一个问题</button>
        <button id="recallAskAI" type="button">让 AI 顺着追问</button>
        <button id="recallApply" type="button"></button>
      </div>
      <p id="recallStatus" class="muted" role="status"></p>
      ${
        answers.length
          ? '<div class="recall-cards">' +
            answers
              .map(
                (a, i) =>
                  `<div class="recall-card"><small>${escapeText(a.label)} · ${escapeText(a.q)}</small><textarea rows="2" aria-label="修改第 ${i + 1} 条回答" data-edit-recall="${i}"></textarea><button data-del-recall="${i}" type="button">移除</button></div>`,
              )
              .join('') +
            '</div>'
          : ''
      }`;
    const input = $('#recallAnswer');
    input.value = state.pending;
    function updateActions() {
      const count = answers.filter(a => a.text.trim()).length + Number(!!state.pending.trim());
      $('#recallApply').disabled = !count;
      $('#recallApply').textContent = '整理为可审阅草稿（' + count + ' 条）';
      $('#recallSkip').textContent = state.pending ? '保留回答并换一题' : '换一个问题';
    }
    updateActions();
    input.oninput = () => {
      state.pending = input.value;
      persist();
      updateActions();
    };
    $('#recallClose').onclick = () => { wrap.hidden = true; };
    $('#recallSkip').onclick = () => advance();
    $('#recallNext').onclick = () => {
      if (state.pending.trim()) return advance();
      $('#recallStatus').textContent = '先写下一两句回忆，或点「换一个问题」。';
      input.focus();
    };
    $('#recallAskAI').onclick = () => {
      const btn = $('#recallAskAI');
      const status = $('#recallStatus');
      const answered = answers.filter(a => a.text.trim());
      const ctx = [
        owner.quick?.trim() ? '已有速记：\n' + owner.quick.trim() : '',
        answered.length
          ? '已回忆内容：\n' + answered.map((a, i) => i + 1 + '. ' + a.q + '\n答：' + a.text).join('\n')
          : '',
        state.pending.trim() ? '当前问题：' + cur.q + '\n正在写：' + state.pending : '',
      ].filter(Boolean).join('\n\n') || '咨询师刚结束会谈，尚未写下速记，请提出第一个温和的开场回忆问题。';
      requestHelp(btn, status, 'recall', ctx, (q) => {
        if (!q.trim()) {
          status.textContent = '没有收到问题，原回答已保留。';
          return;
        }
        advance({ key: 'ai', label: 'AI 追问', q: q.trim() });
      });
    };
    $('#recallApply').onclick = () => {
      if (state.pending) advance();
      onToProposal(composeOfflineDraft(), answers.map(a => a.q + '\n答：' + a.text).join('\n'));
      wrap.hidden = true;
    };
    for (const box of wrap.querySelectorAll('[data-edit-recall]')) {
      const answer = answers[Number(box.dataset.editRecall)];
      box.value = answer.text;
      box.oninput = () => {
        answer.text = box.value;
        persist();
        updateActions();
      };
    }
    for (const del of wrap.querySelectorAll('[data-del-recall]')) {
      function confirmDelete() {
        del.textContent = '确认移除此条问答（已有草稿和正文保留）';
        del.onclick = () => {
          answers.splice(Number(del.dataset.delRecall), 1);
          persist();
          renderRecall();
        };
        del.onblur = () => {
          del.textContent = '移除';
          del.onclick = confirmDelete;
        };
      }
      del.onclick = confirmDelete;
    }
  }

  return {
    open() { wrap.hidden = false; if (!wrap.childElementCount) renderRecall(); $('#recallAnswer').focus(); },
    toggle() { if (wrap.hidden) this.open(); else wrap.hidden = true; },
  };
}

function renderConceptDualView(host, versions, labels, sourceLink, sourceButtons) {
  if (!versions.length) {
    host.innerHTML = '<p>还没有保存过版本。</p>';
    return;
  }
  let idx = versions.length - 1;
  function draw() {
    const v = versions[idx];
    const prev = idx > 0 ? versions[idx - 1] : null;
    const srcSession = active.sessions.find((s) => s.id === v.source);
    const scrubber =
      versions.length >= 2
        ? `<div class="concept-scrubber">
            <button id="cPrev" type="button" ${idx <= 0 ? 'disabled' : ''}>◀</button>
            <input id="cRange" type="range" min="0" max="${versions.length - 1}" value="${idx}" aria-label="概念化演变滑块">
            <button id="cNext" type="button" ${idx >= versions.length - 1 ? 'disabled' : ''}>▶</button>
            <span class="muted">第 ${idx + 1} / ${versions.length} 版 · ${escapeText(v.time)}</span>
          </div>`
        : `<p class="muted">第 1 版 · ${escapeText(v.time)}</p>`;
    const rightTrack = srcSession
      ? `<div class="concept-track">
          <div class="row"><h3>关联会谈（当前内容）</h3>${sourceLink(srcSession)}</div>
          ${srcSession.summary ? '<small>摘要</small><p>' + escapeText(srcSession.summary) + '</p>' : ''}
          ${srcSession.follow ? '<small>约定与跟进</small><p>' + escapeText(srcSession.follow) + '</p>' : ''}
          ${srcSession.quick ? '<small>速记片段</small><p>' + escapeText(srcSession.quick.slice(0, 260)) + '</p>' : ''}
          ${!srcSession.summary && !srcSession.follow && !srcSession.quick ? '<p class="muted">该次会谈暂无摘要或速记。</p>' : ''}
        </div>`
      : '<div class="concept-track"><h3>关联会谈（当前内容）</h3><p class="muted">未关联具体会谈。</p></div>';
    host.innerHTML = `${scrubber}
      <div class="concept-dual">
        <div class="concept-track">
          <h3>第 ${idx + 1} 版理解（咨询师视角）</h3><small>${escapeText(v.changes?.at(-1)?.state || '暂定假设')}</small>
          ${Object.entries(labels)
            .map(([k, label]) => (v[k] ? '<small>' + label + '</small><p>' + escapeText(v[k]) + '</p>' : ''))
            .join('')}
          ${reviewBasis(v)}
          ${prev ? '<hr><small>上一版的理解（第 ' + idx + ' 版）</small><p class="muted">' + escapeText(prev.idea) + '</p>' : ''}
        </div>
        ${rightTrack}
      </div>`;
    if (versions.length >= 2) {
      $('#cPrev').onclick = () => { if (idx > 0) { idx--; draw(); } };
      $('#cNext').onclick = () => { if (idx < versions.length - 1) { idx++; draw(); } };
      $('#cRange').oninput = (e) => { idx = Number(e.target.value); draw(); };
    }
    sourceButtons(host);
  }
  draw();
}

function mountCounterReview(host, { draft, versions, sourceLink, sourceButtons, onAppendCounter }) {
  const contrastRe = /但是|不过|其实|第一次|拒绝|主动|不一样|反而|没再|改变|松了一口气|否认|不想|不同意/;
  host.innerHTML = `<div class="row">
      <button id="findCounterLocal" type="button">本地找转折句</button>
      <button id="findCounterAI" type="button">AI 复核假设与反例</button>
      <button id="trajectory" type="button">AI 独立对照历次会谈</button>
    </div>
    <p class="muted">复核到第 ${active.sessions.indexOf(session) + 1} 次会谈为止的记录、速记和补充。可先写假设，也可从已有记录初拟。独立对照只看原文，不带入假设或前版理由。个人反思不参与。</p>
    <label class="choice" id="previousChoice" hidden><input type="checkbox" id="withPrevious" checked>带上前版假设、理由和待了解问题（以预览为准）</label>
    <p id="counterStatus" class="muted" role="status"></p>
    <div id="counterHits"></div>`;
  const model = continuity.current(active, session);
  const { usable: scope, previous } = model;
  const hits = $('#counterHits'), status = $('#counterStatus');
  $('#previousChoice').hidden = !previous;
  const includePrevious = $('#withPrevious');
  let ticket = 0;
  includePrevious.onchange = () => {
    ticket++;
    hits.replaceChildren();
    status.textContent = '';
  };
  $('#idea').addEventListener('input', () => {
    ticket++;
    hits.replaceChildren();
    status.textContent = '假设已修改，可重新复核。';
  });
  $('#findCounterLocal').onclick = () => {
    ticket++;
    const idea = (draft.idea || previous?.idea || '').trim();
    const hitsBox = hits;
    const matches = [];
    scope.forEach((s, i) => {
      const pool = [
        ['记录', s.note],
        ['摘要', s.summary],
        ['速记', s.quick],
        ...s.additions.map((a) => ['补充', a.text]),
      ];
      for (const [kind, text] of pool) {
        for (const line of String(text || '').split(/\r?\n/)) {
          const clean = line.trim();
          if (clean.length < 4) continue;
          if (contrastRe.test(clean)) matches.push({ session: model.scope[i], index: i, kind, line: clean });
        }
      }
    });
    if (!matches.length) {
      $('#counterStatus').textContent = idea
        ? '本案现有记录中未扫描到明显转折或例外句，可尝试「AI 复核假设与反例」。'
        : '本案现有记录中暂无可比对的转折或例外片段。';
      hitsBox.replaceChildren();
      return;
    }
    $('#counterStatus').textContent = '在本案中找到 ' + matches.length + ' 处包含转折/例外信号的片段（仅供核对）：';
    hitsBox.innerHTML = matches
      .slice(0, 8)
      .map(
        (m, k) => `<div class="counter-hit">
          <div class="row">${sourceLink(m.session)}<small>${escapeText(m.kind)}</small>
            <button data-add-counter="${k}" type="button">＋ 记入反例</button></div>
          <p>${escapeText(m.line)}</p>
        </div>`,
      )
      .join('');
    sourceButtons(hitsBox);
    for (const btn of hitsBox.querySelectorAll('[data-add-counter]')) {
      btn.onclick = () => {
        const m = matches[Number(btn.dataset.addCounter)];
        onAppendCounter('第 ' + (m.index + 1) + ' 次会谈（' + m.kind + '）：' + m.line);
        btn.disabled = true;
        btn.textContent = '已记入';
      };
    }
  };
  $('#findCounterAI').onclick = () => compare(false);
  $('#trajectory').onclick = () => compare(true);
  function compare(independent) {
    const run = ++ticket;
    hits.replaceChildren();
    let pack;
    try {
      if (!independent && draft.idea?.trim() && model.versions.some(v =>
          ['已撤回','已修正'].includes(v.changes?.at(-1)?.state) && v.idea.trim() === draft.idea.trim()))
        throw Error('这条假设已经撤回或修正。请更新草稿，或使用独立对照。');
      if (!independent && model.blocked(draft.idea)) throw Error('当前假设含已排除的材料，请先修改。');
      pack = independent ? caseReview.prepare(scope, '', null, true) :
        caseReview.prepare(scope, draft.idea, includePrevious.checked ? previous : null);
      for (const row of pack.rows) row.item = model.scope[scope.indexOf(row.item)];
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    const coverage = (count) => '本次复核 ' + count + ' / ' + pack.total +
      ' 条材料。' + (count < pack.total ? '部分材料未纳入，不能据此判断其他会谈。' : '');
    status.textContent = coverage(pack.rows.length);
    requestHelp($(independent ? '#trajectory' : '#findCounterAI'), status,
      independent ? 'trajectory' : 'counter', pack.excerpt, (reply, sent) => {
      if (ticket !== run) return;
      const result = caseReview.parse(pack, sent, reply);
      for (const row of result.items) {
        if (row.side !== '反例' || !continuity.rejected(active,pack.target,row)) continue;
        row.side = '咨询师已否定此反例';
        row.needsCheck = false;
        row.why = '保留材料供回查，不再据此修改同一假设。';
        if (result.refs.includes(row)) {
          result.decision = '沿用核对结果';
          result.reason = '建议依赖已被你否定的反例，未采用。可在「假设状态与纠错」中重新核对。';
          result.idea = result.alternative = result.question = '';
        }
      }
      const sentLines = new Set(sent.split('\n'));
      status.textContent = coverage(pack.rows.filter(r => sentLines.has(r.text)).length);
      showCaseReview(hits, result, pack, draft, sourceLink, sourceButtons);
    }, coverage(pack.rows.length));
  }
}

function reviewBasis(version) {
  const basis = version.review;
  if (!basis || !Array.isArray(basis.sources)) return '';
  return '<details class="review-basis"><summary>采用时的 AI 建议与原文 · ' +
    escapeText(basis.decision) + '</summary><p>复核前的假设 · ' +
    escapeText(basis.target || '未填写') + '</p><p>当时的建议 · ' +
    escapeText(basis.idea) + '</p>' +
    (basis.reason ? '<p>当时的理由 · ' + escapeText(basis.reason) + '</p>' : '') +
    basis.sources.map(s =>
      '<p><small>' + escapeText(s.label) + ' · ' + escapeText(s.id) +
      (s.correctedBy ? ' · 已被 ' + escapeText(s.correctedBy) + ' 更正，不作依据' : '') + '</small><br>' +
      escapeText(s.line) + '</p>').join('') + '</details>';
}

function showCaseReview(host, result, pack, draft, sourceLink, sourceButtons) {
  const esc = escapeText;
  const { decision, idea, reason, alternative, question, refs, items } = result;
  const guarded = refs.some(row => row.needsCheck);
  const line = (label, value) => value ? '<p><b>' + label + '</b> ' + esc(value) + '</p>' : '';
  host.innerHTML = '<article class="review-result"><h3>AI 建议 · ' + esc(decision) + (guarded ? ' · 依据待核实' : '') + '</h3>' +
    line('复核前', pack.target) + line(pack.independent ? '独立观察' : '暂定理解', idea) + line('判断理由', reason) +
    line('另一种可能', alternative) + line('下次可问', question) +
    '<small>原文来自本次发送的记录，分类和解释由 AI 提出，请核对说话人和上下文。</small></article>' +
    items.map((row, i) => {
      const usable = row.side === '反例' || row.side === '支持';
      return '<article class="counter-hit"><div class="row">' + sourceLink(row.item) +
        '<small>' + esc(row.id) + ' · ' + esc(row.label) + '</small></div>' +
        '<blockquote>' + esc(row.line) + '</blockquote>' +
        line(row.needsCheck ? '待核实 · AI 提出的可能反例' : 'AI 判断 · ' + esc(row.side), row.why) +
        (row.needsCheck ? '<label class="choice"><input type="checkbox" data-verify="' + i +
          '">已核对原文，确认这条材料确实与假设相反。请区分想法、演练、推迟决定和实际行为。</label><button data-dismiss-ref="' + i + '">这条原文不构成当前假设的反例</button>' : '') +
        (row.correctedBy ? line('后续更正', row.correctedBy) : '') +
        (usable ? '<button data-evidence="' + i + '">仅将原文记入' + row.side + '</button>' : '') +
        '</article>';
    }).join('') +
    (idea ? '<p class="muted">采用会替换草稿的假设、理由、其他解释和待了解问题，并保留本次引用。请自行核对已有的支持和反例，保存版本后才会进入历史。</p><button id="adoptReview">采用为可编辑草稿</button>' : '<p>未采用新判断，保留原有理解。</p>');
  sourceButtons(host);
  const adopt = $('#adoptReview');
  function checkEvidence() {
    let ready = true;
    for (const box of host.querySelectorAll('[data-verify]')) {
      const index = box.dataset.verify;
      const button = host.querySelector('[data-evidence="' + index + '"]');
      button.disabled = !box.checked || !!button.dataset.added;
      if (!box.checked && refs.includes(items[Number(index)])) ready = false;
    }
    if (adopt) adopt.disabled = !ready;
  }
  for (const box of host.querySelectorAll('[data-verify]')) box.onchange = checkEvidence;
  checkEvidence();
  for (const button of host.querySelectorAll('[data-dismiss-ref]')) {
    const row = items[Number(button.dataset.dismissRef)];
    button.onclick = () => {
      (active.dismissals ||= []).push({target:pack.target,source:row.item.id,line:row.line,
        at:session.id,time:new Date().toISOString()});
      save();
      render();
      $('#counterStatus').textContent = '已记住你的核对结果。原文仍保留，先前手动写入的内容请自行核对。';
    };
  }
  for (const button of host.querySelectorAll('[data-evidence]')) {
    const row = items[Number(button.dataset.evidence)];
    button.onclick = () => {
      const box = $(row.side === '支持' ? '#evidence' : '#counter');
      const quote = row.label + ' · ' + row.line;
      if (!box.value.split('\n').includes(quote)) {
        box.value = [box.value, quote].filter(Boolean).join('\n');
        box.dispatchEvent(new Event('input'));
      }
      button.disabled = true;
      button.closest('article').querySelector('[data-dismiss-ref]')?.remove();
      button.dataset.added = 'true';
      button.textContent = '已记入原文';
    };
  }
  if (!idea) return;
  adopt.onclick = () => {
    const next = {
      idea, reason, alternative, openQuestion: question,
      review: { decision, target: pack.target, idea, reason,
        sources: items.filter(row => refs.includes(row) || refs.some(r => r.id === row.correctedBy))
          .map(({ id, label, line, correctedBy }) => ({ id, label, line, correctedBy })) },
    };
    const before = Object.fromEntries(Object.keys(next).map(k => [k, draft[k]]));
    function apply(values) {
      Object.assign(draft, values);
      for (const k of ['idea', 'reason', 'alternative', 'openQuestion']) $('#' + k).value = draft[k] || '';
      $('#basis').innerHTML = reviewBasis(draft);
      save();
    }
    apply(next);
    for (const button of host.querySelectorAll('[data-dismiss-ref]')) button.remove();
    for (const box of host.querySelectorAll('[data-verify]')) {
      if (refs.includes(items[Number(box.dataset.verify)])) box.disabled = true;
    }
    adopt.textContent = '撤销本次采用';
    adopt.onclick = () => {
      if (Object.keys(next).some(k => draft[k] !== next[k])) return;
      apply(before);
      host.replaceChildren();
      $('#counterStatus').textContent = '已还原采用前的草稿。';
    };
    for (const k of ['reason', 'alternative', 'openQuestion']) {
      $('#' + k).addEventListener('input', () => adopt.remove(), { once: true });
    }
    $('#counterStatus').textContent = '已填入草稿，尚未保存为新版本。';
  };
}
