'use strict';
const native = window.__TAURI__?.core?.invoke;
let appVersion = '离线版';
let privateMode = false,
  diskRevision = null;
let trying = false;
let trialEdited = false;
document.addEventListener('input', event => {
  if (trying && main.contains(event.target) && event.target.matches('textarea')) trialEdited = true;
});

function reviewTrialExit(closeWindow = false) {
  const dialog = document.createElement('dialog');
  dialog.id = 'trialExit';
  dialog.innerHTML = `<h2>退出会清空体验中的全部修改</h2>
    <p>仅限虚构资料。可以把示例和修改一起保存到本机演示库，清理浏览器数据前请备份。不会覆盖已有库。</p>
    <label>设置演示库口令（至少 10 位，遗失无法找回）<input type="password" autocomplete="new-password"></label>
    <label>重复口令<input type="password" autocomplete="new-password"></label>
    <p role="alert"></p><div class="row"><button id="stayTrial">返回继续写</button>
    <button id="saveTrial" class="primary">加密保存到新演示库</button>
    <button id="exportTrial">另存加密演示备份</button>
    <button id="discardTrial">确认清空并退出</button></div>`;
  document.body.append(dialog);
  dialog.oncancel = event => { if (dialog.inert) event.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  $('#stayTrial').onclick = () => dialog.close();
  $('#discardTrial').onclick = () => {
    trialEdited = false;
    dialog.remove();
    if (closeWindow) window.closeWorkspace();
    else lock();
  };
  $('#saveTrial').onclick = () => keepTrial(false);
  $('#exportTrial').onclick = () => keepTrial(true);
  async function keepTrial(exportOnly) {
    const [pass, repeat] = dialog.querySelectorAll('input');
    const status = dialog.querySelector('[role=alert]');
    if (pass.value.length < 10 || pass.value !== repeat.value) {
      status.textContent = '请两次输入相同的口令，至少 10 位。';
      return;
    }
    dialog.inert = true;
    let conflict = false;
    try {
      const opened = await vault.open(pass.value, null);
      const snapshot = JSON.stringify(store.data);
      const raw = await opened.seal(snapshot);
      await vault.open(pass.value, raw);
      if (exportOnly) {
        downloadDemoBackup(raw);
        status.textContent = '请确认下载成功后再退出。可在创建演示库时选择该备份恢复。';
        return;
      }
      await navigator.locks.request(storageKey, () => {
        conflict = localStorage.getItem(storageKey) !== null;
        if (!conflict) localStorage.setItem(storageKey, raw);
      });
      if (conflict) {
        status.textContent = '已有演示库，未覆盖。可选择「另存加密演示备份」。';
        return;
      }
      opened.data = store.data;
      store = opened;
      lastRaw = raw;
      trying = trialEdited = false;
      dialog.remove();
      $('header span').textContent = '演示库 · 仅限虚构个案';
      $('#backup').hidden = false;
      $('#lock').textContent = '锁定 Esc';
      if (snapshot !== JSON.stringify(store.data)) save();
      else report('已加密保存');
      resetTimer();
      render();
    } catch {
      status.textContent = '未能保存，请保留窗口并检查可用空间。';
    } finally {
      dialog.inert = false;
    }
  }
  dialog.showModal();
}
function tryExample() {
  trialEdited = false;
  privateMode = false;
  trying = true;
  const meeting = (weeks, note, summary, follow, quick = '') => {
    const date = new Date();
    date.setDate(date.getDate() - 7 * weeks);
    return {
      id: crypto.randomUUID(),
      date: new Date(date - date.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 10),
      note,
      summary,
      follow,
      quick,

      additions: [],
    };
  };
  const sessions = [
    meeting(
      2,
      '同事临时请她代班。她答应了，回家后却一直睡不着。',
      '总是先答应别人的请求，事后感到委屈。',
      '留意答应别人之前的第一反应。',
    ),
    meeting(
      1,
      '她发现自己说“可以”时，会不自觉地握紧手。她想试试先停一下，再回应对方。',
      '害怕拒绝会让同事失望，开始注意身体的反应。',
      '问问这周有没有一次，她给自己留出了考虑的时间。',
    ),
    meeting(
      0,
      '',
      '',
      '',
      '同事又来请她代班，这次她说要先看看安排。\n★ “我以为他会生气，结果他说好。”\n下次：聊聊她在等待回复时的感受。',
    ),
  ];
  for (const item of sessions.slice(0, 2)) {
    checkpoint(item);
    item.checkpoints[0].time = null;
  }
  const sample = {
    code: 'DEMO01',
    name: '小林',
    goal: '在答应别人之前，先听听自己的需要。',
    sessions,
  };
  store = {
    data: {
      cases: [sample],
      template: '',
      reflections: {
        [sessions[2].id]:
          '当她说自己停了一下，我很想马上夸她。她自己是怎样看这件事的？',
      },
    },
  };
  $('header span').textContent = '虚构示例 · 退出后清空';
  $('nav').hidden = false;
  $('#backup').hidden = true;
  $('#models').hidden = false;
  $('#lock').textContent = '退出体验';
  report('不保存');
  selectCase(sample);
}
async function start() {
  if (native) appVersion = await native('counselor_version').catch(() => appVersion);
  if (native) {
    try {
      const demo = localStorage.getItem(storageKey);
      const hasPrivate = await native('private_exists');
      if (!demo && !hasPrivate) {
        $('header span').textContent = appVersion;
        main.innerHTML = `<section class="welcome"><small>并肩 · 咨询师版</small><h1>上周谈到哪儿了？</h1>
        <p>上次，小林说她总是来不及想，就答应了同事的请求。<br>今天，她带来了一个新发现。</p>
        <button id="try" class="primary">体验小林的第 3 次会谈 →</button>
        <p class="muted">虚构示例，免设置，退出后清空。</p>
        <hr><div class="row"><button id="private">创建或恢复个案库</button><button id="demo">打开演示库</button></div></section>`;
        $('#try').onclick = tryExample;
        $('#private').onclick = () => {
          privateMode = true;
          gate();
        };
        $('#demo').onclick = () => gate();
        return;
      }
      privateMode = !!hasPrivate;
    } catch {
      /* The regular gate shows storage errors. */
    }
  }
  gate();
}
const dayLabel = (day) => new Date(day * 86400000).toISOString().slice(0, 10);
function confirmRecovery(data, bytes) {
  const count = data.cases.reduce((n, item) => n + item.sessions.length, 0);
  const dialog = document.createElement('dialog');
  dialog.className = 'workspace';
  dialog.innerHTML = '<h2>核对恢复内容</h2><p></p><p>替换前会保留当前库的加密副本。请确认已保管好原口令。</p><div class="row"><button>取消</button><button class="primary end" id="applyRecovery">确认替换</button></div>';
  dialog.querySelector('p').textContent = data.cases.length + ' 个个案 · ' + count +
    ' 次会谈 · ' + capacity(bytes) + (bytes > 64 * MiB ? '。已超过常规容量，恢复后请尽快精简。' : '');
  document.body.append(dialog);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => dialog.close(), 60000);
    dialog.querySelector('button').onclick = () => dialog.close();
    $('#applyRecovery').onclick = () => dialog.close('apply');
    dialog.onclose = () => {
      clearTimeout(timeout);
      dialog.remove();
      resolve(dialog.returnValue === 'apply');
    };
    dialog.showModal();
  });
}
async function gate() {
  $('#dataInfo').hidden = true;
  let existing;
  $('header span').textContent = privateMode
    ? '个案库 · 单人使用'
    : '演示库 · 仅限虚构个案';
  main.textContent = '正在检查本地记录库…';
  try {
    if (!crypto.subtle || !navigator.locks) throw Error();
    if (privateMode) {
      const result = await native('private_read');
      existing = result.raw;
      diskRevision = result.revision;
    } else existing = localStorage.getItem(storageKey);
  } catch {
    main.innerHTML =
      '<p>无法读取存储。请保留现有文件，检查空间与访问权限。</p><button id="again">重新检查</button>';
    $('#again').onclick = gate;
    return;
  }
  const create = existing === null;
  const minimum = privateMode ? 14 : 10;
  main.innerHTML = `<form class="gate" autocomplete="off">
    <small>并肩 · 咨询师版 ${escapeText(appVersion)}</small>
    ${native ? '<div class="row"><button type="button" id="demo">演示库</button><button type="button" id="private">个案库</button></div>' : ''}
    <h1>${create ? '创建' : '解锁'}${privateMode ? '个案库' : '演示库'}</h1>
    <button id="try" type="button">免设置体验示例</button>
    <p class="muted">${privateMode ? '记录自动保存在这台电脑上。' : '只用虚构资料。保存在当前浏览器数据中，清理前请先备份。'}闲置 5 分钟或按 Esc 锁定。</p>
    ${create ? '<label>可选 · 从同类加密备份恢复<input id="file" type="file" accept=".json,.enc"></label>' : ''}
    <label>口令<input type="password" id="pass" minlength="${minimum}" required autocomplete="new-password"></label>
    ${create ? '<label>再次输入口令<input type="password" id="repeat" required autocomplete="new-password"></label><p class="muted">至少 ' + minimum + ' 位，遗失无法找回。恢复时输入原口令。</p>' : ''}
    <p class="error" role="alert"></p><button type="submit" class="primary">${create ? '创建或恢复' : '解锁'}</button>
    ${privateMode && !create ? '<details><summary>恢复受损记录库</summary><p>先验证备份口令，再替换当前库。原密文保存在同目录的 before-restore 文件中。</p><label hidden>每日快照（UTC）<select id="snapshot"><option value="">使用下方备份文件</option></select></label><input id="file" type="file" accept=".json,.enc"><label>输入「恢复」确认<input id="restoreText"></label><button type="button" id="restore">用上方口令恢复备份</button></details>' : ''}
  </form>`;
  if (native) {
    $(privateMode ? '#private' : '#demo').className = 'selected';
    $('#private').onclick = () => {
      privateMode = true;
      gate();
    };
    $('#demo').onclick = () => {
      privateMode = false;
      gate();
    };
  }
  $('#try').onclick = tryExample;
  const form = $('form');
  const snapshots = $('#snapshot');
  if (snapshots) {
    native('private_info').then((info) => {
      if (!snapshots.isConnected || !info?.days?.length) return;
      for (const day of info.days) snapshots.add(new Option(dayLabel(day), String(day)));
      snapshots.parentElement.hidden = false;
      snapshots.onchange = () => { $('#file').disabled = !!snapshots.value; };
    }).catch(() => {});
  }
  async function unlock(recover) {
    if (form.inert || !form.isConnected) return;
    const password = $('#pass').value;
    const day = recover && snapshots?.value;
    const file = !day && $('#file')?.files[0];
    if (password.length < minimum) {
      $('.error').textContent = '口令长度不足';
      return;
    }
    if (create && $('#repeat').value !== password) {
      $('.error').textContent = '两次口令不一致';
      return;
    }
    if (recover && ((!file && !day) || $('#restoreText').value !== '恢复')) {
      $('.error').textContent = '请选择文件并确认恢复';
      return;
    }
    form.inert = true;
    try {
      if (file && file.size > (privateMode ? 134217728 : 8000000)) throw Error();
      const raw = day ? await native('private_snapshot', { day: Number(day) }) :
        file && (create || recover) ? await file.text() : existing;
      const opened = await vault.open(password, raw, privateMode);
      if (recover && !await confirmRecovery(opened.data, raw.length)) {
        form.inert = false;
        $('#pass').value = '';
        return;
      }
      store = opened;
      lastRaw = existing;
      if (create || recover) {
        await save(recover || !!file);
        if (saved !== revision) throw Error();
      }
    } catch {
      store = null;
      revision = saved = 0;
      $('.error').textContent =
        '打开失败，请核对口令、库类型、文件与可用空间。';
      form.inert = false;
      return;
    }
    $('nav').hidden = false;
    $('#dataInfo').hidden = !privateMode;
    if (!privateMode || (!create && !recover)) report(privateMode && existing?.length >= 50 * MiB
      ? '容量接近或超过 64 MiB，请备份并精简记录' : '本地已解锁');
    resetTimer();
    selectCase(store.data.cases[0]);
  }
  if ($('#restore')) $('#restore').onclick = () => unlock(true);
  form.onsubmit = (e) => {
    e.preventDefault();
    unlock(false);
  };
  $('#pass').focus();
}
function caseControls() {
  $('section').insertAdjacentHTML(
    'beforeend',
    '<details id="caseAdmin"><summary>个案管理</summary><button id="erase">删除此个案及全部会谈</button></details>',
  );
  $('#erase').onclick = () => {
    if ($('#erase').textContent !== '再次确认永久移除') {
      $('#erase').textContent = '再次确认永久移除';
      return;
    }
    for (const item of active.sessions) delete store.data.reflections[item.id];
    store.data.cases = store.data.cases.filter((item) => item !== active);
    save();
    selectCase(store.data.cases[0]);
  };
}
