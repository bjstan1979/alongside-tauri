'use strict';
const storageKey = 'alongside.counselor.v1';
const $ = (selector) => document.querySelector(selector);
const main = $('main'),
  statusText = $('#status');
const escapeText = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const templates = {
  叙事: '来访者陈述\n\n我的观察\n\n本次工作与回应\n\n后续计划',
  SOAP: 'S 主观陈述\n\nO 客观观察\n\nA 评估\n\nP 计划',
  DAP: 'D 资料\n\nA 评估\n\nP 计划',
  BIRP: 'B 行为\n\nI 干预\n\nR 回应\n\nP 计划',
  初访: '求助原因\n\n背景与重要经历\n\n目标与约定\n\n后续安排',
};
let store,
  lastRaw,
  active,
  session,
  tab,
  timer,
  closing = false;
let pending = Promise.resolve(),
  revision = 0,
  saved = 0;
function report(message, failed = false) {
  statusText.textContent = message;
  statusText.toggleAttribute('data-failed', failed);
}
const MiB = 1024 * 1024;
function capacity(bytes) {
  return (bytes / MiB).toFixed(1) + ' MiB';
}
function save(recover = false) {
  if (trying) return Promise.resolve();
  const number = ++revision;
  const snapshot = JSON.stringify(store.data);
  report('保存中…');
  pending = pending
    .then(async () => {
      if (number !== revision) return;
      const next = await store.seal(snapshot);
      if (privateMode) {
        if (next.length > 128 * MiB) throw Error('128 MiB');
        diskRevision = await native('private_write', {
          raw: next,
          revision: diskRevision,
          recover,
        });
        saved = number;
        if (number === revision) report(next.length >= 50 * MiB
          ? '已加密保存 · ' + capacity(next.length) + '，建议备份并精简记录'
          : '已加密保存');
        return;
      }
      await navigator.locks.request(storageKey, () => {
        if (localStorage.getItem(storageKey) !== lastRaw)
          throw Error('conflict');
        localStorage.setItem(storageKey, next);
        lastRaw = next;
        saved = number;
        if (number === revision) report('已加密保存');
      });
    })
    .catch((error) => {
      if (number === revision) report(String(error).includes('128 MiB')
        ? '未保存 · 超过应急上限 128 MiB，请返回编辑并精简内容'
        : String(error).includes('64 MiB')
        ? '未保存 · 已超过 64 MiB，请导出应急备份或减少内容'
        : '未保存，请检查空间或其他窗口，先备份', true);
    });
  return pending;
}
window.onbeforeunload = (event) => {
  if (saved !== revision || (trying && trialEdited)) {
    event.preventDefault();
    event.returnValue = true;
  }
};
function resetTimer() {
  clearTimeout(timer);
  if (store && !trying && !closing) timer = setTimeout(lock, 5 * 60 * 1000);
}
for (const event of ['keydown', 'pointerdown', 'input', 'wheel'])
  document.addEventListener(event, resetTimer);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('dialog[open]')) lock();
});
$('#lock').onclick = lock;
async function lock() {
  if (!store || closing || $('form.gate')) return;
  if ($('#trialExit')) return;
  if (trying && trialEdited) return reviewTrialExit();
  for (const dialog of document.querySelectorAll('dialog.workspace')) {
    dialog.close();
    dialog.remove();
  }
  if (trying) {
    closeModels();
    updateSelection(null);
    trying = false;
    store = active = session = null;
    $('nav').hidden = true;
    $('#backup').hidden = false;
    $('#models').hidden = false;
    $('#lock').textContent = '锁定 Esc';
    if (native) await native('forget_credentials').catch(() => {});
    await start();
    return;
  }
  closing = true;
  closeModels();
  updateSelection(null);
  clearTimeout(timer);
  main.replaceChildren();
  $('nav').hidden = true;
  if (native) await native('forget_credentials').catch(() => {});
  await pending;
  if (saved !== revision) {
    main.innerHTML =
      '<section class="gate">保存失败，仍有未写入的更改。请先备份。<p><button id="rescue">导出加密备份</button> <button id="retry">重试锁定</button></p><p id="rescueStatus" role="status"></p><label>输入当前口令返回编辑<input id="resumePass" type="password" autocomplete="off"></label><button id="resumeEdit">返回编辑</button><button id="leaveBackup" hidden>保留备份，放弃未写入的更改并锁定</button></section>';
    $('#rescueStatus').textContent = statusText.textContent;
    $('#rescue').onclick = backup;
    $('#leaveBackup').onclick = () => {
      revision = saved;
      closing = false;
      lock();
    };
    $('#resumeEdit').onclick = async () => {
      const owner = store, resume = $('#resumeEdit'), pass = $('#resumePass').value;
      $('#resumePass').value = '';
      try {
        const proof = await owner.seal(JSON.stringify({ cases: [], reflections: {} }));
        await vault.open(pass, proof, privateMode);
        if (owner !== store || !closing || !resume.isConnected) return;
        closing = false;
        $('nav').hidden = false;
        report('仍有未保存更改，请备份并调整内容', true);
        render();
        resetTimer();
      } catch {
        if ($('#rescueStatus')) $('#rescueStatus').textContent = '口令验证失败';
      }
    };
    $('#retry').onclick = () => {
      closing = false;
      save();
      lock();
    };
    return;
  }
  active = session = store = lastRaw = null;
  closing = false;
  gate();
}
async function backup(event) {
  const button = event.currentTarget;
  if (!store || button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = '正在准备加密备份，请稍候…';
  try {
    await writeBackup(button);
  } finally {
    button.textContent = label;
    button.disabled = false;
  }
}
async function writeBackup(button) {
  const current = store;
  const number = revision;
  let raw;
  try {
    raw = await current.seal(JSON.stringify(current.data));
  } catch {
    const msg = '备份加密失败，请检查可用内存。';
    if ($('#rescueStatus')) $('#rescueStatus').textContent = msg;
    else report(msg, true);
    return;
  }
  if (current !== store) return;
  if (privateMode) {
    try {
      button.textContent = '正在打开保存窗口或校验备份…';
      const written = await native('private_backup', { raw });
      if (current === store && written && number === revision) {
        const msg = '加密备份已写入并回读校验';
        report(saved === revision ? msg : msg + ' · 当前库仍未保存', saved !== revision);
        if ($('#rescueStatus')) {
          $('#rescueStatus').textContent = msg;
          $('#leaveBackup').hidden = false;
        }
      }
    } catch (e) {
      if (current === store) {
        report(String(e), true);
        if ($('#rescueStatus')) $('#rescueStatus').textContent = String(e);
      }
    }
    return;
  }
  downloadDemoBackup(raw);
}
function downloadDemoBackup(raw) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob([raw], { type: 'application/json' }),
  );
  link.download = 'alongside-counselor-' + Date.now() + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
$('#dataInfo').onclick = async () => {
  const owner = store;
  if (!privateMode || !owner) return;
  const dlg = document.createElement('dialog');
  dlg.className = 'workspace';
  dlg.innerHTML = '<h2>数据与恢复</h2><p role="status">读取中…</p><p>每日快照保留最近 14 个有保存记录的日期，按 UTC 分日。锁定后可在「恢复受损记录库」中选择快照。请另存加密备份到其他设备。</p><button>关闭</button>';
  dlg.querySelector('button').onclick = () => dlg.close();
  dlg.onclose = () => dlg.remove();
  document.body.append(dlg);
  dlg.showModal();
  const status = dlg.querySelector('[role=status]');
  try {
    await pending;
    const info = await native('private_info');
    if (store !== owner || !dlg.open) return;
    status.textContent = '磁盘记录库 ' + capacity(info.size_bytes) +
      ' · 常规上限 64 MiB · 应急备份上限 128 MiB。快照日期（UTC）' +
      (info.days.map(dayLabel).join('、') || '暂无');
  } catch { status.textContent = '无法读取快照信息'; }
};
$('#models').onclick = openModels;
$('#backup').onclick = backup;
window.closeWorkspace = async () => {
  if (closing || $('form.gate')?.inert) return;
  if (trying && trialEdited && !$('#trialExit')) return reviewTrialExit(true);
  if (store) await lock();
  if (!store && saved === revision) await native('finish_close');
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    document.body.classList.remove('waitingForLogin');
    return;
  }
  if (privateMode && $('#modelDialog[data-signing]'))
    document.body.classList.add('waitingForLogin');
  else if (privateMode) lock();
});
// Older vaults have only code. Keep it as the immutable internal key.
const caseName = (item) => item.name ?? item.code;
const nameKey = (text) => text.trim().normalize('NFKC').toLowerCase();
function nameProblem(name, except) {
  if (!nameKey(name)) return '请填写名字或昵称';
  if (
    store.data.cases.some(
      (item) => item !== except && nameKey(caseName(item)) === nameKey(name),
    )
  )
    return '已有同名个案，请加个好记的区别，如“小林（周三）”。';
  return '';
}
function wireRename() {
  const panel = $('#renamePanel'),
    input = $('#renameInput');
  $('#rename').onclick = () => {
    panel.hidden = false;
    input.value = caseName(active);
    input.focus();
    input.select();
  };
  $('#cancelRename').onclick = () => {
    panel.hidden = true;
    $('#renameProblem').textContent = '';
  };
  panel.onsubmit = (e) => {
    e.preventDefault();
    const next = input.value.trim();
    const problem = nameProblem(next, active);
    $('#renameProblem').textContent = problem;
    if (problem) return;
    const old = caseName(active);
    panel.hidden = true;
    if (next === old) return;
    if (active.name && nameKey(old) !== nameKey(next)) {
      const previous = (active.pastNames ||= []);
      if (!previous.includes(old)) previous.push(old);
    }
    active.name = next;
    save();
    $('#currentName').textContent = next;
    $('.rail [data-case].selected').textContent =
      next + ' · ' + active.sessions.length + ' 次';
    if ($('#caseSearch')) {
      $('#caseSearch').value = '';
      $('#caseSearch').oninput();
    }
  };
}
function selectCase(item) {
  active = item;
  session = item?.sessions.at(-1);
  tab = '记录';
  render();
}
function field(id, title, value, rows = 3, disabled = false) {
  return `<label>${title}<textarea id="${id}" rows="${rows}" ${disabled ? 'readonly' : ''}>${escapeText(value)}</textarea></label>`;
}
function bind(id, obj, key = id) {
  const input = $('#' + id);
  if (!input || input.readOnly) return;
  input.oninput = () => {
    obj[key] = input.value;
    if (obj === session) updateVersionLabel();
    if (id === 'summary' || id === 'follow')
      recap(active.sessions.indexOf(session));
    save();
  };
}
// Only the working session is edited. Snapshots never share mutable additions.
function recordCopy(s) {
  return {
    quick: s.quick,
    note: s.note,
    summary: s.summary,
    follow: s.follow,
    additions: s.additions.map(({ text, time }) => ({ text, time })),
    addition: s.addition || '',
  };
}
function currentVersion(s) {
  return s.checkpoints?.[s.version - 1];
}
function changed(s) {
  const savedRecord = currentVersion(s);
  if (!savedRecord) return false;
  return (
    ['quick', 'note', 'summary', 'follow', 'addition'].some(
      (k) => (s[k] || '') !== savedRecord[k],
    ) || JSON.stringify(s.additions) !== JSON.stringify(savedRecord.additions)
  );
}
function versionName(s) {
  return currentVersion(s)
    ? '第 ' + s.version + ' 版' + (changed(s) ? ' · 有修改' : '')
    : '草稿';
}
function checkpoint(s, automatic = false) {
  const versions = (s.checkpoints ||= []);
  versions.push({
    ...recordCopy(s),
    time: new Date().toISOString(),
    base: s.version || 0,
    automatic,
  });
  s.version = versions.length;
}
function updateVersionLabel() {
  if (!$('#versionLabel')) return;
  const label = versionName(session);
  $('#versionLabel').textContent = label;
  $('.rail [data-session].selected span').textContent = label;
  if ($('#finish')) {
    $('#finish').disabled = currentVersion(session)
      ? !changed(session)
      : !['quick', 'note', 'summary', 'follow', 'addition'].some((key) =>
          session[key]?.trim(),
        ) && !session.additions.length;
    $('#finish').textContent = currentVersion(session)
      ? '保存新版本'
      : '保存版本';
    for (const button of document.querySelectorAll('[data-restore]'))
      button.disabled =
        Number(button.dataset.restore) === session.version && !changed(session);
  }
}
function versionTools() {
  const box = $('#versions');
  const versions = session.checkpoints || [];
  box.innerHTML =
    '<div class="row"><button id="finish"></button><button id="history" aria-expanded="false" ' +
    (versions.length ? '' : 'hidden') +
    '>历史版本（' +
    versions.length +
    '）</button><small id="versionMessage" role="status"></small></div><div id="versionList" hidden></div>';
  updateVersionLabel();
  $('#finish').onclick = () => {
    if ($('#finish').disabled) return;
    checkpoint(session);
    save();
    versionTools();
  };
  const list = $('#versionList');
  $('#history').onclick = () => {
    list.hidden = !list.hidden;
    $('#history').setAttribute('aria-expanded', String(!list.hidden));
    if (list.hidden) return;
    list.innerHTML = versions
      .map((v, i) => {
        const date = v.time ? new Date(v.time).toLocaleString() : session.date;
        return `<details><summary>第 ${i + 1} 版${i + 1 === session.version ? ' · 当前基础' : ''}${v.automatic ? ' · 回退前自动保存' : ''}${v.base ? ' · 基于第 ' + v.base + ' 版' : ''}　<small>${escapeText(date)}</small></summary>
        <div class="snapshot"><button data-restore="${i + 1}">恢复到第 ${i + 1} 版</button></div></details>`;
      })
      .reverse()
      .join('');
    for (const row of list.querySelectorAll('details')) {
      const button = row.querySelector('button');
      const number = Number(button.dataset.restore);
      const v = versions[number - 1];
      row.ontoggle = () => {
        if (!row.open || row.querySelector('h3')) return;
        for (const [label, value] of [
          ['会谈记录', v.note],
          ['本次摘要', v.summary],
          ['约定与跟进', v.follow],
          ['速记', v.quick],
          ...v.additions.map((a) => ['补充', a.text]),
          ['补充草稿', v.addition],
        ]) {
          if (value)
            button.insertAdjacentHTML(
              'beforebegin',
              '<h3>' + label + '</h3><p>' + escapeText(value) + '</p>',
            );
        }
      };
      button.onclick = () => {
        const backup = changed(session);
        if (backup) checkpoint(session, true);
        Object.assign(session, recordCopy(v), { version: number });
        save();
        render();
        $('#versionMessage').textContent = backup
          ? '回退前的修改保留在第 ' + versions.length + ' 版。'
          : '已恢复到第 ' + number + ' 版。';
        $('#versions').scrollIntoView({ block: 'nearest' });
      };
    }
    updateVersionLabel();
  };
}
function addSession() {
  if (privateMode && active.consent.withdrawn) return;
  const now = new Date();
  session = {
    id: crypto.randomUUID(),
    date: new Date(now - now.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10),
    note: '',
    quick: '',
    summary: '',
    follow: '',
    additions: [],
  };
  active.sessions.push(session);
  tab = '记录';
  save();
  render();
}
function render() {
  if (tab === '会谈') {
    main.innerHTML = `<section class="quiet"><div class="row"><b>${escapeText(caseName(active))} · 第 ${active.sessions.indexOf(session) + 1} 次</b>
      <button class="end" id="back">结束速记</button>
      <button class="primary" id="finishQuick">结束并用 AI 整理</button></div>
      ${field('quick', '会谈速记', session.quick, 15)}<button id="star">★ 标记重要片段</button></section>`;
    bind('quick', session);
    const quick = $('#quick');
    quick.focus();
    $('#star').onclick = () => {
      quick.setRangeText(
        '★ ',
        quick.selectionStart,
        quick.selectionStart,
        'end',
      );
      quick.dispatchEvent(new Event('input'));
      quick.focus();
    };
    if ($('#finishQuick'))
      $('#finishQuick').onclick = () => {
        if (!quick.value.trim()) {
          quick.focus();
          return;
        }
        $('#back').click();
        $('#ask').click();
      };
    $('#back').onclick = () => {
      tab = '记录';
      render();
    };
    return;
  }
  const cases = store.data.cases;
  main.innerHTML = `<div class="grid"><details class="rail" ${!active || !matchMedia('(max-width:690px)').matches ? 'open' : ''}>
    <summary>个案空间与时间线</summary>
    <form autocomplete="off"><input id="caseName" aria-label="个案名字或昵称" placeholder="名字或昵称，如小林" maxlength="64" required>

    <button class="primary">＋ 新建个案</button><small class="error" role="alert"></small></form>
    ${cases.length > 1 ? '<input type="search" id="caseSearch" aria-label="按名字查找" placeholder="按名字查找" autocomplete="off"><small id="noMatch" hidden>没有匹配的名字</small>' : ''}
    ${cases.map((item, i) => `<button data-case="${i}" class="${item === active ? 'selected' : ''}">${escapeText(caseName(item))} · ${item.sessions.length} 次</button>`).join('')}
    ${
      active
        ? '<hr><h3>会谈时间线</h3>' +
          active.sessions
            .map(
              (item, i) =>
                `<button data-session="${i}" class="${item === session ? 'selected' : ''}">第 ${i + 1} 次 · <span>${versionName(item)}</span><br><small>${escapeText(item.date)}</small></button>`,
            )
            .reverse()
            .join('')
        : ''
    }
    </details><section></section><aside></aside></div>`;
  $('form').onsubmit = (event) => {
    event.preventDefault();
    const name = $('#caseName').value.trim();
    const problem = nameProblem(name);
    if (problem) {
      $('.rail .error').textContent = problem;
      return;
    }
    let code;
    do {
      code = crypto.randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase();
    } while (cases.some((item) => item.code === code));
    const consent = privateMode ? { created: new Date().toISOString() } : null;
    cases.unshift({ code, name, sessions: [], goal: '', consent });
    active = cases[0];
    addSession();
    $('#note').focus();
  };
  if ($('#caseSearch'))
    $('#caseSearch').oninput = () => {
      const q = nameKey($('#caseSearch').value);
      for (const button of main.querySelectorAll('[data-case]'))
        button.hidden = !nameKey(caseName(cases[button.dataset.case])).includes(
          q,
        );
      $('#noMatch').hidden = !!$('.rail [data-case]:not([hidden])');
    };
  for (const button of main.querySelectorAll('[data-case]'))
    button.onclick = () => selectCase(cases[button.dataset.case]);
  for (const button of main.querySelectorAll('[data-session]'))
    button.onclick = () => {
      session = active.sessions[button.dataset.session];
      tab = '记录';
      render();
    };
  if (!active) {
    $('section').innerHTML = privateMode
      ? '<h1>成年个案 · 单人记录</h1><p>填一个方便你记住的称呼，比如“小林”或“阿宁”，不用写全名。回车即可开始第一次会谈，其他资料随时可以补。</p>'
      : '<h1>从一个虚构个案开始</h1><p>填写名字或昵称，再写下工作目标与第一次会谈记录。</p>';
    $('aside').innerHTML =
      '<h2>会前回顾</h2>下次回到这里，可以看到自己的摘要和跟进约定。';
    return;
  }
  const index = active.sessions.indexOf(session);
  const previous = continuity.current(active, session).usable[index - 1];
  $('aside').innerHTML =
    '<h2>会前回顾</h2><div id="brief"></div><div id="nextTime"></div>' +
    (previous
      ? `<button id="source">第 ${index} 次 · ${versionName(previous)} ↗</button><hr><h3>上次摘要</h3><p>${escapeText(previous.summary || '未填写')}</p><h3>约定与跟进</h3><p>${escapeText(previous.follow || '未填写')}</p>`
      : '<p class="muted">这是第一次会谈，暂无更早记录。</p>') +
    field('goal', '个案目标', active.goal);
  if (matchMedia('(max-width:690px)').matches) {
    const review = document.createElement('details');
    review.open = !session;
    review.innerHTML = '<summary>会前回顾与个案目标</summary>';
    review.append(...$('aside').childNodes);
    $('aside').append(review);
  }
  if (previous)
    $('#source').onclick = () => {
      session = active.sessions[index - 1];
      tab = '记录';
      render();
    };
  bind('goal', active);
  if (session) { briefing(); recap(index); }
  $('section').innerHTML =
    `<div class="row"><h1><span id="currentName">${escapeText(caseName(active))}</span>${session ? ' · 第 ' + (index + 1) + ' 次' : ''}</h1>
    <button id="rename">改名</button><button class="primary end" id="new">＋ 新会谈</button></div>
    <form id="renamePanel" hidden autocomplete="off"><label>名字或昵称<input id="renameInput" maxlength="64" required></label>
    <button class="primary">保存名字</button> <button type="button" id="cancelRename">取消</button>
    <p class="error" role="alert" id="renameProblem"></p></form><div id="editor"></div>`;
  wireRename();
  $('#new').onclick = addSession;
  if (privateMode) {
    caseControls();
    if (active.consent.withdrawn) {
      $('#rename').hidden = true;
      $('#new').disabled = true;
      $('aside').replaceChildren();
      $('#editor').innerHTML =
        '<p>这个个案已停用。</p><button id="resume">重新启用</button>';
      $('#resume').onclick = () => {
        delete active.consent.withdrawn;
        save();
        render();
      };
      return;
    }
  }
  if (!session) {
    $('#editor').textContent = '写下个案目标，或直接新建第一次会谈。';
    return;
  }
  renderEditor();
}
function renderEditor() {
  $('#editor').innerHTML =
    `<div class="row"><small>${escapeText(session.date)} · <span id="versionLabel">${versionName(session)}</span></small>
    ${['记录', '个人反思', '会谈', '概念化', '主题回顾', '督导准备'].map((name) => `<button data-tab="${name}" class="${tab === name ? 'selected' : ''}">${name === '会谈' ? '进入速记' : name}</button>`).join('')}</div><hr><div id="body"></div>`;
  for (const button of main.querySelectorAll('[data-tab]'))
    button.onclick = () => {
      tab = button.dataset.tab;
      render();
    };
  const body = $('#body');
  if (
    trying &&
    active.code === 'DEMO01' &&
    session === active.sessions[2] &&
    tab === '记录' &&
    !currentVersion(session)
  ) {
    body.insertAdjacentHTML(
      'beforebegin',
      '<p class="tip">点「AI 整理速记」看看小林这周的变化。也可以直接按标记填入摘要和跟进。</p>',
    );
  }
  if (tab === '概念化') return formulation(body);
  if (tab === '主题回顾') return review(body);
  if (tab === '督导准备') return supervision(body);
  if (tab === '个人反思') {
    const notes = store.data.reflections;
    body.innerHTML = field('reflection', '给自己的话', notes[session.id], 12);
    bind('reflection', notes, session.id);
    reflectionTools(body);
    return;
  }
  body.innerHTML =
    '<div id="versions"></div><div id="draftActions"></div>' +
    (session.quick ? field('quick', '原始速记', session.quick, 3, true) : '') +
    `<div class="row"><select aria-label="记录模板">${[...Object.keys(templates), '自定义'].map((name) => '<option>' + name + '</option>').join('')}</select>
      <button id="insert">追加模板</button></div>
      <div id="custom" hidden>${field('template', '自定义模板（全库共用，请勿填写个案内容）', store.data.template)}</div>` +
    field('note', '会谈记录', session.note, 8) +
    field('summary', '本次摘要', session.summary, 2) +
    field('follow', '约定与跟进', session.follow, 2) +
    session.additions
      .map(
        (item) =>
          `<hr><small>补充 · ${escapeText(item.time)}</small><p>${escapeText(item.text)}</p>`,
      )
      .join('') +
    '<details><summary>另写补充</summary>' +
    field('addition', '补充内容', session.addition) +
    '<button id="append">保存补充</button></details><p class="error" role="alert"></p>';
  versionTools();
  bind('addition', session);
  $('#append').onclick = () => {
    if (!session.addition?.trim()) {
      body.querySelector('.error').textContent = '请填写补充内容';
      return;
    }
    session.additions.push({
      text: session.addition,
      time: new Date().toLocaleString(),
    });
    session.addition = '';
    save();
    render();
  };
  for (const id of ['note', 'summary', 'follow']) bind(id, session);
  assistantPanel($('#draftActions'), 'draft');
  if (session.quick.trim()) quickDraft();
  bind('template', store.data);
  $('select').onchange = () => {
    $('#custom').hidden = $('select').value !== '自定义';
  };
  $('#insert').onclick = () => {
    const value = templates[$('select').value] ?? store.data.template;
    if (!value.trim()) {
      $('#template').focus();
      return;
    }
    const input = $('#note');
    input.value += (input.value ? '\n\n' : '') + value;
    input.dispatchEvent(new Event('input'));
    input.focus();
  };
}
start();
