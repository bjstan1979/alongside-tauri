'use strict';
// Guided recall interview, dual-track conceptualization scrubber, and counter-evidence lookup.

function inferSourceNote(text, sourceText) {
  if (!text || !text.trim()) return '材料中未提及，保持留空';
  const lines = String(sourceText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return '来自本次输入';
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const clean = lines[i].replace(/^[★\-\d.\s]+/, '').slice(0, 12);
    if (clean.length >= 2 && text.includes(clean)) hits.push(i + 1);
  }
  if (hits.length) return '溯源：来自原材第 ' + hits.slice(0, 3).join('、') + ' 行';
  return '溯源：综合本次原材整理（请核对细节）';
}

function buildRecallSteps() {
  const idx = active.sessions.indexOf(session);
  const prev = idx > 0 ? active.sessions[idx - 1] : null;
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
  let stepIdx = 0;
  let customQ = '';
  const answers = [];

  function currentQuestion() {
    if (customQ) return { key: 'ai', label: 'AI 追问', q: customQ };
    return steps[stepIdx % steps.length];
  }

  function composeOfflineDraft() {
    const noteParts = [], summaryParts = [], followParts = [];
    const srcNote = [], srcSummary = [], srcFollow = [];
    answers.forEach((a, i) => {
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
    return JSON.stringify({
      note: noteParts.join('\n\n'),
      summary: summaryParts.slice(0, 2).join('；'),
      follow: followParts.join('\n'),
      sources: {
        note: srcNote.length ? '来自' + srcNote.join('、') : '',
        summary: srcSummary.length ? '来自' + srcSummary.join('、') : '',
        follow: srcFollow.length ? '来自' + srcFollow.join('、') : '',
      },
    });
  }

  function renderRecall() {
    const cur = currentQuestion();
    wrap.innerHTML = `<div class="row"><h3>引导回忆 · 边答边记</h3>
      <span class="muted">第 ${answers.length + 1} 步 · 不必写完美，一两句即可</span>
      <button id="recallClose" class="end" type="button">收起</button></div>
      <div class="recall-q">${escapeText(cur.q)}</div>
      <textarea id="recallAnswer" rows="2" placeholder="想到什么写什么，区分来访者原话与自己的观察…"></textarea>
      <div class="row recall-actions">
        <button id="recallNext" class="primary" type="button">记下并问下一个</button>
        <button id="recallSkip" type="button">换一个问题</button>
        <button id="recallAskAI" type="button">让 AI 顺着追问</button>
        ${answers.length ? '<button id="recallApply" type="button">整理为可审阅草稿（' + answers.length + ' 条）</button>' : ''}
      </div>
      <p id="recallStatus" class="muted" role="status"></p>
      ${
        answers.length
          ? '<div class="recall-cards">' +
            answers
              .map(
                (a, i) =>
                  `<div class="recall-card"><small>${escapeText(a.label)} · ${escapeText(a.q)}</small><p>${escapeText(a.text)}</p><button data-del-recall="${i}" type="button">移除</button></div>`,
              )
              .join('') +
            '</div>'
          : ''
      }`;
    $('#recallClose').onclick = () => { wrap.hidden = true; };
    $('#recallSkip').onclick = () => {
      customQ = '';
      stepIdx = (stepIdx + 1) % steps.length;
      renderRecall();
      $('#recallAnswer').focus();
    };
    $('#recallNext').onclick = () => {
      const val = $('#recallAnswer').value.trim();
      if (!val) {
        $('#recallStatus').textContent = '先写下一两句回忆，或点「换一个问题」。';
        $('#recallAnswer').focus();
        return;
      }
      answers.push({ key: cur.key, label: cur.label, q: cur.q, text: val });
      customQ = '';
      stepIdx = (stepIdx + 1) % steps.length;
      renderRecall();
      $('#recallAnswer').focus();
    };
    $('#recallAskAI').onclick = () => {
      const btn = $('#recallAskAI');
      const status = $('#recallStatus');
      const ctx = [
        session.quick?.trim() ? '已有速记：\n' + session.quick.trim() : '',
        answers.length
          ? '已回忆内容：\n' + answers.map((a, i) => i + 1 + '. ' + a.q + '\n答：' + a.text).join('\n')
          : '',
        $('#recallAnswer').value.trim() ? '正在写：' + $('#recallAnswer').value.trim() : '',
      ].filter(Boolean).join('\n\n') || '咨询师刚结束会谈，尚未写下速记，请提出第一个温和的开场回忆问题。';
      requestHelp(btn, status, 'recall', ctx, (q) => {
        customQ = q.trim();
        renderRecall();
        $('#recallAnswer').focus();
      });
    };
    if ($('#recallApply')) {
      $('#recallApply').onclick = () => {
        onToProposal(composeOfflineDraft(), answers.map((a) => a.text).join('\n'));
        wrap.hidden = true;
      };
    }
    for (const del of wrap.querySelectorAll('[data-del-recall]')) {
      del.onclick = () => {
        answers.splice(Number(del.dataset.delRecall), 1);
        renderRecall();
      };
    }
  }

  return {
    open() { wrap.hidden = false; renderRecall(); $('#recallAnswer').focus(); },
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
          <div class="row"><h3>对应会谈原材</h3>${sourceLink(srcSession)}</div>
          ${srcSession.summary ? '<small>摘要</small><p>' + escapeText(srcSession.summary) + '</p>' : ''}
          ${srcSession.follow ? '<small>约定与跟进</small><p>' + escapeText(srcSession.follow) + '</p>' : ''}
          ${srcSession.quick ? '<small>速记片段</small><p>' + escapeText(srcSession.quick.slice(0, 260)) + '</p>' : ''}
          ${!srcSession.summary && !srcSession.follow && !srcSession.quick ? '<p class="muted">该次会谈暂无摘要或速记。</p>' : ''}
        </div>`
      : '<div class="concept-track"><h3>对应会谈原材</h3><p class="muted">未关联具体会谈。</p></div>';
    host.innerHTML = `${scrubber}
      <div class="concept-dual">
        <div class="concept-track">
          <h3>第 ${idx + 1} 版理解（咨询师视角）</h3>
          ${Object.entries(labels)
            .map(([k, label]) => (v[k] ? '<small>' + label + '</small><p>' + escapeText(v[k]) + '</p>' : ''))
            .join('')}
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
      <button id="findCounterLocal" type="button">反例回查（扫描本案转折与例外）</button>
      <button id="findCounterAI" type="button">AI 深度回查本案反例</button>
    </div>
    <p id="counterStatus" class="muted" role="status"></p>
    <div id="counterHits"></div>`;
  $('#findCounterLocal').onclick = () => {
    const idea = (draft.idea || versions.at(-1)?.idea || '').trim();
    const hitsBox = $('#counterHits');
    const matches = [];
    active.sessions.forEach((s, i) => {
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
          if (contrastRe.test(clean)) matches.push({ session: s, index: i, kind, line: clean });
        }
      }
    });
    if (!matches.length) {
      $('#counterStatus').textContent = idea
        ? '本案现有记录中未扫描到明显转折或例外句，可尝试「AI 深度回查本案反例」。'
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
  $('#findCounterAI').onclick = () => {
    const idea = (draft.idea || versions.at(-1)?.idea || '').trim();
    const status = $('#counterStatus');
    if (!idea) {
      status.textContent = '请先填写「当前理解（暂定假设）」，再回查反例。';
      return;
    }
    const corpus = active.sessions
      .map((s, i) => {
        const body = [s.summary, s.note, s.follow].filter(Boolean).join('\n');
        return body ? '【第 ' + (i + 1) + ' 次会谈 · ' + s.date + '】\n' + body : '';
      })
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 9500);
    if (!corpus) {
      status.textContent = '本案还没有可比对的会谈记录。';
      return;
    }
    requestHelp(
      $('#findCounterAI'),
      status,
      'counter',
      '当前暂定假设：\n' + idea + '\n\n本案历次记录：\n' + corpus,
      (reply) => {
        const hitsBox = $('#counterHits');
        hitsBox.innerHTML = `<div class="counter-hit">
          <p>${escapeText(reply)}</p>
          <button id="appendAICounter" type="button">＋ 记入「不符合假设的材料」</button>
        </div>`;
        $('#appendAICounter').onclick = () => {
          onAppendCounter(reply.trim());
          $('#appendAICounter').disabled = true;
          $('#appendAICounter').textContent = '已记入';
        };
      },
    );
  };
}
