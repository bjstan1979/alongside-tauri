'use strict';
// Called from renderEditor. Drafts live under the current case or session only.
function sourceButtons(container) {
  for (const link of container.querySelectorAll('[data-source]')) {
    link.onclick = () => {
      const match = active.sessions.find((s) => s.id === link.dataset.source);
      if (match) {
        session = match;
        tab = '记录';
        render();
        $('#note').focus();
      }
    };
  }
}
function sourceLink(item) {
  return `<button data-source="${escapeText(item.id)}">第 ${active.sessions.indexOf(item) + 1} 次 · ${escapeText(item.date)} ↗</button>`;
}
function formulation(body) {
  const versions = (active.versions ||= []);
  const last = versions.at(-1);
  const draft = (active.hypothesis ||= {});
  const labels = {
    idea: '当前理解（暂定假设）',
    evidence: '支持材料',
    counter: '不符合假设的材料',
    reason: '为何形成或修正这个理解',
    openQuestion: '尚待了解',
  };
  body.innerHTML = `<h2>个案概念化</h2><p class="muted">记录自己如何理解这个人。保存新版本会关联当前选中的会谈，之前的版本仍可回看。</p>
    ${last ? '<button id="reuse">沿用上一版作为起点</button>' : ''}
    ${Object.entries(labels)
      .map(([key, label]) => field(key, label, draft[key], 2))
      .join('')}
    <div id="counterBox" class="counter-box"></div>
    <button class="primary" id="publish">保存第 ${versions.length + 1} 版</button><small role="alert"></small>
    <hr><h2>理解演变（双轨对照）</h2><div id="conceptDualHost"></div>`;
  for (const key of Object.keys(labels)) bind(key, draft);
  mountCounterReview($('#counterBox'), {
    draft,
    versions,
    sourceLink,
    sourceButtons,
    onAppendCounter: (line) => {
      const box = $('#counter');
      box.value = [box.value.trim(), line].filter(Boolean).join('\n');
      box.dispatchEvent(new Event('input'));
    },
  });
  renderConceptDualView($('#conceptDualHost'), versions, labels, sourceLink, sourceButtons);
  if (last)
    $('#reuse').onclick = () => {
      for (const key of Object.keys(labels))
        if (key !== 'reason' && !draft[key]) draft[key] = last[key] || '';
      save();
      formulation(body);
    };
  $('#publish').onclick = () => {
    if (!draft.idea?.trim() || !draft.reason?.trim()) {
      body.querySelector('[role=alert]').textContent =
        '请填写当前理解和形成或修正的原因';
      return;
    }
    versions.push({
      ...draft,
      time: new Date().toLocaleString(),
      source: session.id,
    });
    active.hypothesis = {};
    save();
    formulation(body);
  };
  sourceButtons(body);
}
function review(body) {
  body.innerHTML = `<h2>跨会谈主题回顾</h2><p class="muted">只查本案的会谈记录、摘要、跟进与已保存补充。多个词用空格分隔，匹配其中任意一个。</p>
    <label>查找原文<input type="search" id="terms" maxlength="150" placeholder="例如 拒绝 边界"></label>
    <label class="choice"><input type="checkbox" id="finalOnly">只看已保存版本的会谈</label><div id="hits"></div>`;
  function search() {
    const words = $('#terms').value.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = $('#hits');
    hits.replaceChildren();
    if (!words.length) return;
    let count = 0;
    for (const item of active.sessions) {
      if ($('#finalOnly').checked && !currentVersion(item)) continue;
      const fields = [
        ['记录', item.note],
        ['摘要', item.summary],
        ['跟进', item.follow],
        ...item.additions.map((a) => ['补充', a.text]),
      ];
      const excerpts = [];
      for (const [name, text] of fields) {
        for (const line of text.split('\n')) {
          if (words.some((word) => line.toLowerCase().includes(word)))
            excerpts.push(
              '<small>' + name + '</small><p>' + escapeText(line) + '</p>',
            );
        }
      }
      if (!excerpts.length) continue;
      count++;
      hits.insertAdjacentHTML(
        'beforeend',
        '<hr>' +
          sourceLink(item) +
          (' ' + versionName(item)) +
          excerpts.join(''),
      );
    }
    hits.insertAdjacentHTML('afterbegin', '<p>匹配 ' + count + ' 次会谈</p>');
    sourceButtons(hits);
  }
  $('#terms').oninput = search;
  $('#finalOnly').onchange = search;
}
function supervision(body) {
  const doc = (active.supervision ||= {});
  const options = {
    summary: '摘要',
    note: '会谈记录',
    follow: '跟进',
    additions: '补充',
  };
  const checks = (items, name) =>
    items
      .map(
        ([key, label]) =>
          `<label class="choice"><input type="checkbox" name="${name}" value="${key}">${label}</label>`,
      )
      .join('');
  body.innerHTML = `<h2>准备督导材料</h2><p class="muted">从各次会谈当前选用的保存版本中选取片段，或直接写下想讨论的问题。</p>
    ${
      checks(
        active.sessions.flatMap((s, i) =>
          currentVersion(s)
            ? [[i, '第 ' + (i + 1) + ' 次 · 第 ' + s.version + ' 版']]
            : [],
        ),
        'meeting',
      ) || '<p>暂无保存版本，可先填写督导问题。</p>'
    }
    <hr>${checks(Object.entries(options), 'part')}
    ${active.versions?.length ? checks([['latest', '最新理解（假设）']], 'idea') : ''}
    <p><button id="prepare">预览所选材料</button></p><div id="preview"></div>
    ${field('packet', '独立督导草稿', doc.packet, 9)}
    ${field('question', '我希望督导讨论的问题', doc.question, 3)}
    <button id="export" disabled>导出 TXT</button>`;
  const selected = (name) =>
    Array.from(
      body.querySelectorAll('input[name="' + name + '"]:checked'),
      (n) => n.value,
    );
  const output = () =>
    [doc.packet || '', doc.question ? '希望讨论的问题\n' + doc.question : '']
      .filter(Boolean)
      .join('\n\n');
  function inspect() {
    $('#export').disabled = !output().trim();
  }
  for (const id of ['packet', 'question']) {
    bind(id, doc);
    $('#' + id).addEventListener('input', inspect);
  }
  inspect();
  $('#prepare').onclick = () => {
    const chunks = [];
    for (const n of selected('meeting')) {
      const item = currentVersion(active.sessions[n]);
      if (!item) continue;
      const parts = selected('part')
        .map((key) => {
          const text =
            key === 'additions'
              ? item.additions.map((a) => a.text).join('\n')
              : item[key];
          return text ? options[key] + '\n' + text : '';
        })
        .filter(Boolean);
      if (parts.length)
        chunks.push('第 ' + (+n + 1) + ' 次会谈\n' + parts.join('\n'));
    }
    if (selected('idea').length)
      chunks.push('当前假设\n' + active.versions.at(-1).idea);
    $('#preview').innerHTML = chunks.length
      ? field('proposed', '检查并编辑本次选段', chunks.join('\n\n'), 6) +
        '<button id="adopt">追加至草稿</button>'
      : '请选择有内容的会谈及字段，或勾选最新理解。';
    if (chunks.length)
      $('#adopt').onclick = () => {
        $('#packet').value = [$('#packet').value, $('#proposed').value]
          .filter(Boolean)
          .join('\n\n');
        $('#packet').dispatchEvent(new Event('input'));
        $('#preview').replaceChildren();
      };
  };
  $('#export').onclick = () => {
    if (!output().trim()) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob(['\ufeff', output()], { type: 'text/plain;charset=utf-8' }),
    );
    link.download = 'supervision-' + Date.now() + '.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    inspect();
  };
}

function reflectionTools(body) {
  const prompts = [
    '刚才哪一刻，你最想立刻做点什么？',
    '当时你实际观察到了什么，又推测了什么？',
    '有没有另一种理解也能解释当时的情景？',
    '你想把哪个问题带到督导中？',
  ];
  body.insertAdjacentHTML(
    'beforeend',
    '<button id="prompt">给我一个反思问题</button><p id="cue"></p><div id="dialogue"></div>',
  );
  let index = 0;
  $('#prompt').onclick = () => {
    $('#cue').textContent = prompts[index++ % prompts.length];
  };
  showDialogue();
  assistantPanel($('#dialogue'), 'reflect');
}
function showDialogue() {
  $('#dialogue').innerHTML = (session.dialogue || [])
    .map(
      (turn) =>
        '<hr><small>我</small><p>' +
        escapeText(turn.question) +
        '</p><small>模型回应 · 仅供反思</small><p>' +
        escapeText(turn.reply) +
        '</p>',
    )
    .join('');
}
async function requestHelp(button, progress, mode, excerpt, receive) {
  if (!excerpt) {
    progress.textContent =
      mode === 'draft' ? '先写几句速记或会谈记录。' : '先写下此刻的想法。';
    return;
  }
  const selection = chosen;
  if ([...excerpt].length > 12000) {
    progress.textContent = '内容较长，请缩短到 12000 字以内再试。';
    return;
  }
  if (!window.__TAURI__?.core?.invoke) {
    progress.textContent = '请在 Windows 咨询师版中使用 AI。';
    return;
  }
  const owner = session;
  const current = () => button.isConnected && owner === session && !closing;
  if (!selection)
    return openModels(() => {
      if (current()) requestHelp(button, progress, mode, excerpt, receive);
    });
  button.disabled = true;
  progress.textContent = mode === 'reflect' ? '正在读你的反思…' : '正在整理…';
  try {
    const text = await invokeModel('local_assist', {
      ...selection,
      confirmed: true,
      mode,
      excerpt,
    });
    if (!current()) return;
    progress.textContent = '';
    receive(text);
  } catch (error) {
    if (current()) progress.textContent = String(error);
  } finally {
    button.disabled = false;
  }
}

function recap(index) {
  const box = $('#nextTime');
  const latest = session === active.sessions.at(-1);
  box.innerHTML =
    latest && (session.summary || session.follow)
      ? '<h3>下次从这里开始 · 第 ' +
        (index + 1) +
        ' 次</h3><p>' +
        escapeText(
          [session.summary, session.follow].filter(Boolean).join('\n'),
        ) +
        '</p><hr>'
      : '';
  const items = active.sessions
    .slice(0, index + 1)
    .flatMap((s, i) =>
      s.summary?.trim() || s.follow?.trim()
        ? ['第 ' + (i + 1) + ' 次\n摘要：' + s.summary + '\n跟进：' + s.follow]
        : [],
    )
    .slice(-3);
  if (items.length < 2) return;
  box.insertAdjacentHTML(
    'beforeend',
    '<button id="recap">AI 回顾最近 ' +
      items.length +
      ' 份摘要与跟进</button><p role="status"></p>',
  );
  const button = $('#recap');
  const output = button.nextElementSibling;
  button.onclick = () =>
    requestHelp(
      button,
      output,
      'review',
      items.join('\n\n'),
      (text) => (output.textContent = text),
    );
}

function parseDraft(text) {
  const body = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    const data = JSON.parse(body);
    const keys = ['note', 'summary', 'follow'];
    if (
      keys.some((key) => typeof data?.[key] === 'string' && data[key].trim())
    ) {
      const out = Object.fromEntries(
        keys.map((key) => [
          key,
          typeof data[key] === 'string' ? data[key].trim() : '',
        ]),
      );
      out.sources =
        data.sources && typeof data.sources === 'object' ? data.sources : {};
      return out;
    }
  } catch {
    /* Some models return ordinary prose. */
  }
  return { note: body, summary: '', follow: '', sources: {} };
}

function propose(result, reply, sourceText = '') {
  const draft = parseDraft(reply);
  const fields = {
    note: '会谈记录',
    summary: '本次摘要',
    follow: '约定与跟进',
  };
  const stateByKey = { note: 'pending', summary: 'pending', follow: 'pending' };
  const changes = [];
  result.innerHTML =
    '<h3>整理草稿 · 可逐项留用或退回</h3>' +
    Object.entries(fields)
      .map(([id, label]) => {
        const val = draft[id] || '';
        const srcHint =
          (typeof draft.sources?.[id] === 'string' && draft.sources[id].trim()) ||
          inferSourceNote(val, sourceText);
        return `<div class="draft-card" data-draft-card="${id}">
          <div class="row draft-head">
            <b>${label}</b>
            <span class="draft-source">${escapeText(srcHint)}</span>
            ${
              val
                ? `<span class="end draft-btns">
                    <button type="button" class="draft-keep" data-keep="${id}">✓ 留用</button>
                    <button type="button" class="draft-reject" data-reject="${id}">✕ 退回</button>
                  </span>`
                : ''
            }
          </div>
          ${field('suggest-' + id, '', val, id === 'note' ? 5 : 2)}
        </div>`;
      })
      .join('') +
    '<div class="row"><button class="primary" id="accept">全部留用</button> <button id="discard">放弃</button></div>';

  function applyOne(key) {
    if (stateByKey[key] !== 'pending') return false;
    const input = $('#' + key);
    const box = $('#suggest-' + key);
    if (!input || !box) return false;
    const before = input.value;
    const addition = box.value.trim();
    if (!addition || before.trim().endsWith(addition)) {
      stateByKey[key] = 'skipped';
      return false;
    }
    input.value = [before, addition].filter(Boolean).join('\n\n');
    changes.push({ input, before, after: input.value });
    input.dispatchEvent(new Event('input'));
    stateByKey[key] = 'kept';
    return true;
  }

  for (const btn of result.querySelectorAll('[data-keep]')) {
    btn.onclick = () => {
      const key = btn.dataset.keep;
      const card = result.querySelector('[data-draft-card="' + key + '"]');
      applyOne(key);
      if (card) {
        card.classList.add('is-kept');
        card.querySelector('.draft-btns').innerHTML = '<small class="draft-done">✓ 已留用</small>';
      }
    };
  }
  for (const btn of result.querySelectorAll('[data-reject]')) {
    btn.onclick = () => {
      const key = btn.dataset.reject;
      stateByKey[key] = 'rejected';
      const box = $('#suggest-' + key);
      if (box) box.value = '';
      const card = result.querySelector('[data-draft-card="' + key + '"]');
      if (card) card.remove();
    };
  }
  $('#discard').onclick = () => result.replaceChildren();
  $('#accept').onclick = () => {
    for (const key of Object.keys(fields)) applyOne(key);
    if (!changes.length) {
      result.textContent = '没有新增内容。';
      return;
    }
    result.innerHTML =
      '已填入记录，原文保留。 <button id="undoDraft">撤销本次填入</button>';
    const undo = $('#undoDraft');
    for (const { input } of changes)
      input.addEventListener('input', () => undo.remove(), { once: true });
    undo.onclick = () => {
      if (changes.some(({ input, after }) => input.value !== after)) return;
      for (const { input, before } of changes) {
        input.value = before;
        input.dispatchEvent(new Event('input'));
      }
      result.replaceChildren();
    };
  };
}

function assistantPanel(anchor, mode) {
  const draft = mode === 'draft';
  const panel = document.createElement('div');
  panel.className = 'assist';
  anchor.after(panel);
  const quick = draft && session.quick.trim();
  const title = draft
    ? quick
      ? 'AI 整理速记'
      : 'AI 整理会谈记录'
    : '陪我想想';
  panel.innerHTML = `<div class="row"><button class="primary" id="ask">${title}</button>
    ${draft ? '<button id="startRecall" type="button">提问帮我回忆</button>' : ''}
    <button id="chooseModel"></button></div>
    <p id="progress" role="status"></p><div id="proposal"></div>`;
  $('#chooseModel').onclick = openModels;
  updateSelection(chosen);
  const ask = $('#ask');
  const result = $('#proposal');
  const progress = $('#progress');
  const input = $(draft ? (quick ? '#quick' : '#note') : '#reflection');
  if (draft && $('#startRecall')) {
    const recall = mountRecallGuide(panel.querySelector('.row'), (reply, rawSrc) =>
      propose(result, reply, rawSrc),
    );
    $('#startRecall').onclick = () => recall.toggle();
  }
  if (quick) {
    ask.insertAdjacentHTML(
      'afterend',
      '<button id="askNote">AI 整理会谈记录</button>',
    );
    const note = $('#note');
    const second = $('#askNote');
    second.onclick = () => {
      if (ask.disabled) return;
      const part = note.value
        .slice(note.selectionStart, note.selectionEnd)
        .trim();
      send(part || note.value.trim(), null, note);
    };
    note.addEventListener('selectionchange', () => {
      second.textContent = note.value
        .slice(note.selectionStart, note.selectionEnd)
        .trim()
        ? 'AI 整理记录选段'
        : 'AI 整理会谈记录';
    });
  }
  const selected = () =>
    input.value.slice(input.selectionStart, input.selectionEnd).trim();
  input.addEventListener('selectionchange', () => {
    ask.textContent = selected() ? (draft ? 'AI 整理选段' : '聊聊选段') : title;
  });
  if (!draft) {
    panel.insertAdjacentHTML('beforeend', '<div id="more"></div>');
    if (session.dialogue?.length) followUp();
  }
  function followUp() {
    if ($('#moreText')) return;
    $('#more').innerHTML =
      field('moreText', '接着聊', '', 2) +
      '<button id="continue">继续</button>';
    $('#continue').onclick = () => {
      const last = session.dialogue.at(-1);
      const question = $('#moreText').value.trim();
      if (!question || ask.disabled) return;
      send(
        '上一轮：' +
          last.question +
          '\n回应：' +
          last.reply +
          '\n追问：' +
          question,
        question,
      );
    };
  }
  function send(excerpt, question, source = input) {
    const before = source.value;
    requestHelp(ask, progress, mode, excerpt, (reply) => {
      if (draft) {
        propose(result, reply, before);
        if (source.value !== before)
          progress.textContent = '这份草稿基于修改前的内容。';
      } else {
        (session.dialogue ||= []).push({ question, reply });
        save();
        showDialogue();
        followUp();
        if (excerpt !== question && $('#moreText').value.trim() === question)
          $('#moreText').value = '';
        $('#moreText').focus();
      }
    });
  }
  ask.onclick = () => {
    const excerpt = selected() || input.value.trim();
    send(excerpt, excerpt);
  };
}

// Keep every line verbatim in the record. Only explicit marks supply recap fields.
function quickDraft() {
  const wrap = document.createElement('div');
  wrap.innerHTML = `<button id="sortQuick">按标记填入空白栏</button><small id="sortResult" role="status"></small>`;
  $('#quick').parentElement.after(wrap);
  $('#sortQuick').onclick = () => {
    const lines = session.quick
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);
    const summary = lines
      .filter((x) => x.startsWith('★'))
      .map((x) => x.slice(1).trim());
    const next = lines
      .filter((x) => /^(下次|跟进|约定)\s*[：:]/.test(x))
      .map((x) => x.replace(/^[^：:]+[：:]\s*/, ''));
    const values = {
      note: lines.join('\n'),
      summary: summary.join('\n'),
      follow: next.join('\n'),
    };
    const changed = [];
    for (const [id, value] of Object.entries(values)) {
      if (!value || session[id].trim()) continue;
      $('#' + id).value = session[id] = value;
      changed.push(id);
    }
    if (changed.length) {
      updateVersionLabel();
      save();
    }
    $('#sortResult').textContent = changed.length
      ? ' 已填入空白栏，原文保留。★ 用作摘要，「下次」用作跟进。'
      : ' 只填空白栏。可用 ★ 标出摘要，用「下次：」标出跟进。';
    if (changed.length) $('#note').focus();
  };
}
