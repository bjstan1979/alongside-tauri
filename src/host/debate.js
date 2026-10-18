// debate: 纸边思辨庭的最小宿主实现。服务端负责顺序编排，宿主只消费 SSE 并渲染。
import * as editorAdapter from './editor-adapter.js';
import { apiFetch, bridgeAvailable } from './bridge.js';
import { $, showToast } from './dom.js';
import { state } from './state.js';
import { workspaceHTML } from './workspace.js';
import { activeProposal, beginProposal, blocksSignature, prepareProposalMutation, restoreProposalGuard, suspendProposalGuard } from './proposals.js';
import { withToolMutation } from './tool-runner.js';

const SEAT_LABEL = { judge: '主审裁判', pro: '正方 · 立论席', con: '反方 · 质询席' };
const PHASE_LABEL = { framing: '开庭', argument: '交锋', mid: '中场', verdict: '终局' };
let controller = null;
let currentSelection = null;
let currentVerdict = null;
let currentEvidence = [];
let currentDebateId = null;
let panel = null;
const activeCards = new Map();

function ensurePanel() {
  if (panel) return panel;
  panel = document.createElement('aside');
  panel.id = 'debatePanel';
  panel.className = 'debate-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', '纸边思辨庭');
  panel.innerHTML = `
    <header class="debate-head">
      <div><p class="debate-eyebrow">纸边思辨庭</p><h2>正反两席 · 主审一人</h2></div>
      <div class="debate-head-actions"><button type="button" id="debateHistoryBtn" class="debate-link">记录</button><button type="button" id="debateClose" class="debate-close" aria-label="关闭思辨庭">×</button></div>
    </header>
    <p id="debateStatus" class="debate-status" role="status" aria-live="polite">准备开庭…</p>
    <blockquote id="debateQuote" class="debate-quote"></blockquote>
    <details id="debateEvidence" class="debate-evidence" hidden><summary>本场资料证据</summary><div id="debateEvidenceList"></div></details>
    <div id="debateHistoryView" class="debate-history" hidden></div>
    <div id="debateTurns" class="debate-turns" aria-live="polite"></div>
    <div id="debateVerdict" class="debate-verdict"></div>
    <footer class="debate-foot"><span id="debateMeta"></span><button type="button" id="debateStop">停止</button></footer>`;
  document.body.appendChild(panel);
  $('#debateClose').addEventListener('click', () => { panel.hidden = true; });
  $('#debateHistoryBtn').addEventListener('click', () => {
    if (!$('#debateHistoryView').hidden) closeHistoryView();
    else openHistory().catch(e => setStatus(e.message || '读取记录失败', 'error'));
  });
  $('#debateStop').addEventListener('click', () => {
    if (!controller) return;
    controller.abort(new Error('用户停止思辨'));
    setStatus('已停止；已完成的部分保留在记录里。');
  });
  return panel;
}

function setStatus(text, kind = '') {
  const node = $('#debateStatus');
  if (!node) return;
  node.textContent = text;
  node.dataset.kind = kind;
}

function resetPanel(selection) {
  const p = ensurePanel();
  p.hidden = false;
  currentSelection = selection;
  currentVerdict = null;
  currentEvidence = [];
  currentDebateId = null;
  activeCards.clear();
  $('#debateEvidence').hidden = true;
  $('#debateEvidenceList').replaceChildren();
  $('#debateHistoryView').hidden = true;
  $('#debateHistoryBtn').textContent = '记录';
  $('#debateQuote').hidden = false;
  $('#debateTurns').hidden = false;
  $('#debateVerdict').hidden = false;
  $('#debateQuote').textContent = selection.text;
  $('#debateTurns').replaceChildren();
  $('#debateVerdict').replaceChildren();
  $('#debateMeta').textContent = '';
  $('#debateStop').hidden = false;
  setStatus('正在开庭…');
}

function turnCard(data) {
  const key = `${data.seat}-${data.round}-${data.phase}`;
  const old = document.querySelector(`#debateTurns [data-turn="${key}"]`);
  if (old) return old;
  const card = document.createElement('section');
  card.className = 'debate-turn';
  card.dataset.seat = data.seat;
  card.dataset.turn = key;
  const head = document.createElement('div');
  head.className = 'debate-turn-head';
  const label = document.createElement('span');
  label.textContent = SEAT_LABEL[data.seat] || data.seat;
  const phase = document.createElement('span');
  phase.className = 'debate-phase';
  phase.textContent = (data.round ? '第' + data.round + '轮 · ' : '') + (PHASE_LABEL[data.phase] || '');
  head.append(label, phase);
  const body = document.createElement('div');
  body.className = 'debate-turn-body';
  body.setAttribute('aria-busy', 'true');
  card.append(head, body);
  $('#debateTurns').appendChild(card);
  activeCards.set(data.seat, card);
  card.scrollIntoView({ block: 'nearest' });
  return card;
}

function appendDelta(data) {
  const card = activeCards.get(data.seat) || turnCard(data);
  const body = card.querySelector('.debate-turn-body');
  body.textContent += data.text;
}

function cleanEvidenceTitle(title) {
  return String(title || '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s*\([^()]*\.(?:sk|com|org|net|io|cn)[^()]*\)/gi, '')
    .replace(/\s*\(\s*[,;:.]*\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[\s,;:.]+$/g, '')
    .replace(/\.(?:epub|pdf|docx|md|txt)$/i, '')
    .trim()
    .slice(0, 120);
}

function evidenceWhere(item) {
  const parts = [];
  if (item.chapterTitle) parts.push(item.chapterTitle);
  else if (Number.isInteger(item.chapter)) parts.push('第' + (item.chapter + 1) + '章');
  if (Number.isInteger(item.block)) parts.push('第' + (item.block + 1) + '段');
  return parts.join(' · ');
}

function renderEvidence(evidence) {
  currentEvidence = Array.isArray(evidence) ? evidence : [];
  const box = $('#debateEvidence');
  const list = $('#debateEvidenceList');
  list.replaceChildren();
  if (!currentEvidence.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.open = false;
  for (const item of currentEvidence) {
    const row = document.createElement('p');
    row.className = 'debate-evidence-item';
    const label = document.createElement('b');
    label.textContent = `[${item.label || 'E?'}]`;
    const text = document.createElement('span');
    text.textContent = `《${cleanEvidenceTitle(item.title) || item.id || '资料'}》${evidenceWhere(item) ? ' · ' + evidenceWhere(item) : ''}`;
    row.append(label, text);
    if (item.snippet) {
      const snippet = document.createElement('small');
      snippet.textContent = item.snippet;
      row.appendChild(snippet);
    }
    list.appendChild(row);
  }
  box.querySelector('summary').textContent = `本场资料证据（${currentEvidence.length}）`;
}

function verdictMarkdown(verdict, evidence = currentEvidence) {
  const lines = ['# 纸边思辨庭 · 判词', ''];
  if (verdict.crux) lines.push('**争点**：' + verdict.crux, '');
  if (verdict.crux_answer) lines.push('**裁决**：' + verdict.crux_answer, '');
  lines.push('## 评分', '', '| 席位 | 证据 | 逻辑 | 边界 |', '| --- | ---: | ---: | ---: |');
  const groups = verdict.scores?.pro || verdict.scores?.con
    ? [['正方', verdict.scores.pro], ['反方', verdict.scores.con]]
    : [['整体', verdict.scores?.overall || verdict.scores]];
  for (const [label, scores] of groups) {
    lines.push(`| ${label} | ${scores?.evidence ?? '—'} | ${scores?.logic ?? '—'} | ${scores?.resilience ?? '—'} |`);
  }
  lines.push('');
  for (const [key, label] of [['strongest_pro', '正方最强处'], ['strongest_con', '反方最强处'], ['unresolved', '尚未解决']]) {
    if (verdict[key]) lines.push(`## ${label}`, '', verdict[key], '');
  }
  for (const [key, label] of [['stable_revision', '稳健改写'], ['sharp_revision', '锋利改写']]) {
    if (verdict[key]) lines.push(`## ${label}`, '', verdict[key], '');
  }
  if (evidence.length) {
    lines.push('## 引用资料', '');
    for (const item of evidence) {
      const where = evidenceWhere(item);
      lines.push(`- **[${item.label || 'E?'}]** 《${cleanEvidenceTitle(item.title) || item.id || '资料'}》${where ? ' · ' + where : ''}`);
      if (item.snippet) lines.push(`  > ${String(item.snippet).replace(/\s+/g, ' ').slice(0, 220)}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function renderVerdict(verdict) {
  currentVerdict = verdict;
  const box = $('#debateVerdict');
  box.replaceChildren();
  const title = document.createElement('h3');
  title.textContent = '终局裁决';
  box.appendChild(title);
  const groups = verdict.scores?.pro || verdict.scores?.con
    ? [['正方论证', verdict.scores.pro], ['反方论证', verdict.scores.con]]
    : [['整体论证', verdict.scores?.overall || verdict.scores]];
  const groupsBox = document.createElement('div');
  groupsBox.className = 'debate-score-groups';
  for (const [label, scores] of groups) {
    const group = document.createElement('section');
    group.className = 'debate-score-group';
    const heading = document.createElement('h4');
    heading.textContent = label;
    const row = document.createElement('div');
    row.className = 'debate-scores';
    for (const [key, text] of [['evidence', '证据'], ['logic', '逻辑'], ['resilience', '边界']]) {
      const cell = document.createElement('div');
      cell.className = 'debate-score';
      const value = scores?.[key];
      cell.innerHTML = `<b>${value == null ? '—' : value}</b><span>${text}</span>`;
      row.appendChild(cell);
    }
    group.append(heading, row);
    groupsBox.appendChild(group);
  }
  box.appendChild(groupsBox);
  const legend = document.createElement('p');
  legend.className = 'debate-score-legend';
  legend.textContent = '证据：引用能否落到资料/笔记；逻辑：前提能否推出结论；边界：反例与条件变化下是否仍站得住。这是论证质量评分，不是事实判决。';
  box.appendChild(legend);
  if (verdict.crux_answer) {
    const answer = document.createElement('p');
    answer.className = 'debate-answer';
    answer.textContent = '裁决：' + verdict.crux_answer;
    box.appendChild(answer);
  }
  if (verdict.crux) {
    const crux = document.createElement('p');
    crux.className = 'debate-crux';
    crux.textContent = '争点：' + verdict.crux;
    box.appendChild(crux);
  }
  for (const [key, label] of [['strongest_pro', '正方最强处'], ['strongest_con', '反方最强处'], ['unresolved', '尚未解决']]) {
    if (!verdict[key]) continue;
    const p = document.createElement('p');
    p.className = 'debate-note';
    p.textContent = label + '：' + verdict[key];
    box.appendChild(p);
  }
  const addRevision = (kind, label) => {
    if (!verdict[kind]) return;
    const section = document.createElement('section');
    section.className = 'debate-revision';
    const h = document.createElement('h4');
    h.textContent = label;
    const text = document.createElement('p');
    text.textContent = verdict[kind];
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '采纳并生成修订提案';
    button.addEventListener('click', () => applyRevision(kind).catch(e => showToast(e.message || '生成修订失败')));
    section.append(h, text, button);
    box.appendChild(section);
  };
  addRevision('stable_revision', '稳健改写');
  addRevision('sharp_revision', '锋利改写');
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'debate-copy';
  copy.textContent = '复制判词';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(verdictMarkdown(verdict, currentEvidence));
      showToast('判词已复制');
    } catch { showToast('复制失败，请手动选择文本。'); }
  });
  box.appendChild(copy);
  box.scrollIntoView({ block: 'nearest' });
}

function formatDebateTime(ms) {
  try { return new Date(Number(ms) || 0).toLocaleString('zh-CN', { hour12: false }); }
  catch { return ''; }
}

function renderHistoryList(debates) {
  const box = $('#debateHistoryView');
  box.replaceChildren();
  const head = document.createElement('div');
  head.className = 'debate-history-head';
  const title = document.createElement('b');
  title.textContent = '这篇笔记的思辨记录';
  head.append(title);
  box.appendChild(head);
  if (!debates.length) {
    const empty = document.createElement('p');
    empty.className = 'debate-history-empty';
    empty.textContent = '还没有记录。选中一段原文开庭后，完整过程会自动留在这里。';
    box.appendChild(empty);
    return;
  }
  for (const row of debates) {
    const item = document.createElement('div');
    item.className = 'debate-history-item';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'debate-history-open';
    const meta = document.createElement('span');
    meta.className = 'debate-history-meta';
    const status = row.status === 'completed' ? '已完成' : row.status === 'interrupted' ? '已中断' : row.status === 'failed' ? '失败' : '进行中';
    meta.textContent = `${formatDebateTime(row.created_at)} · ${status} · ${row.rounds}轮 · ${row.turn_count}条发言${row.applied_kind ? ' · 已采纳' : ''}`;
    const text = document.createElement('span');
    text.className = 'debate-history-text';
    text.textContent = row.selection_text || row.crux || '（未记录原句）';
    button.append(meta, text);
    button.addEventListener('click', () => loadSavedDebate(row.id).catch(e => setStatus(e.message || '读取记录失败', 'error')));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'debate-history-delete';
    remove.textContent = '删除';
    remove.title = '删除这条思辨记录';
    let armed = false;
    let timer = null;
    remove.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        remove.dataset.armed = '1';
        remove.textContent = '确认删除';
        remove.title = '再次点击确认删除';
        timer = setTimeout(() => {
          armed = false;
          remove.dataset.armed = '0';
          remove.textContent = '删除';
          remove.title = '删除这条思辨记录';
        }, 3000);
        return;
      }
      clearTimeout(timer);
      remove.disabled = true;
      try {
        await deleteDebate(row.id);
        item.remove();
        if (!box.querySelector('.debate-history-item')) await openHistory();
      } catch (error) {
        remove.disabled = false;
        armed = false;
        remove.dataset.armed = '0';
        remove.textContent = '删除';
        setStatus(error.message || '删除失败', 'error');
      }
    });
    item.append(button, remove);
    box.appendChild(item);
  }
}

function closeHistoryView() {
  $('#debateHistoryView').hidden = true;
  $('#debateHistoryBtn').textContent = '记录';
  $('#debateEvidence').hidden = !currentEvidence.length;
  $('#debateQuote').hidden = false;
  $('#debateTurns').hidden = false;
  $('#debateVerdict').hidden = false;
  $('#debateStop').hidden = !controller;
  if (!controller && !currentDebateId) panel.hidden = true;
}

async function deleteDebate(id) {
  const response = await apiFetch('/api/debates/delete', {
    method: 'POST',
    body: JSON.stringify({ id }),
    timeoutMs: 10000,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '删除记录失败');
  if (currentDebateId === id) {
    currentDebateId = null;
    currentVerdict = null;
    currentSelection = null;
    $('#debateTurns').replaceChildren();
    $('#debateVerdict').replaceChildren();
    $('#debateQuote').textContent = '';
  }
}

async function openHistory() {
  if (controller) { showToast('先停止当前这场思辨，再看记录。'); return; }
  const p = ensurePanel();
  p.hidden = false;
  $('#debateHistoryBtn').textContent = '关闭';
  $('#debateHistoryView').hidden = false;
  $('#debateEvidence').hidden = true;
  $('#debateQuote').hidden = true;
  $('#debateTurns').hidden = true;
  $('#debateVerdict').hidden = true;
  $('#debateStop').hidden = true;
  setStatus('正在读取思辨记录…');
  const noteUid = String(state.noteUid || '');
  if (!noteUid) { setStatus('还没有打开笔记。', 'error'); return; }
  const response = await apiFetch('/api/debates/list?note_uid=' + encodeURIComponent(noteUid), { timeoutMs: 10000 });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '读取记录失败');
  renderHistoryList(Array.isArray(data.debates) ? data.debates : []);
  setStatus('完整过程保存在本地数据库，不会随抽屉关闭而丢失。', 'done');
}

async function loadSavedDebate(id) {
  const response = await apiFetch('/api/debates/detail?id=' + encodeURIComponent(id), { timeoutMs: 10000 });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '读取记录失败');
  const debate = data.debate || {};
  const turns = Array.isArray(data.turns) ? data.turns : [];
  currentDebateId = debate.id;
  currentSelection = {
    text: debate.selection_text || '',
    ids: Array.isArray(debate.selection_ids) ? debate.selection_ids : [],
    noteUid: debate.note_uid,
    pageId: debate.page_id,
  };
  currentVerdict = debate.verdict || null;
  renderEvidence(debate.evidence || []);
  $('#debateHistoryView').hidden = true;
  $('#debateHistoryBtn').textContent = '记录';
  $('#debateQuote').hidden = false;
  $('#debateTurns').hidden = false;
  $('#debateVerdict').hidden = false;
  $('#debateStop').hidden = true;
  $('#debateQuote').textContent = debate.selection_text || '';
  const box = $('#debateTurns');
  box.replaceChildren();
  activeCards.clear();
  for (const turn of turns) {
    if (turn.phase === 'verdict' && debate.verdict) continue;
    const card = turnCard(turn);
    const body = card.querySelector('.debate-turn-body');
    body.textContent = turn.content || '';
    body.setAttribute('aria-busy', 'false');
  }
  $('#debateVerdict').replaceChildren();
  if (debate.verdict) renderVerdict(debate.verdict);
  const status = debate.status === 'completed' ? '已完成' : debate.status === 'interrupted' ? '已中断' : debate.status === 'failed' ? '失败' : '进行中';
  const applied = debate.applied_kind ? ` · 已采纳${debate.applied_kind === 'sharp_revision' ? '锋利稿' : '稳健稿'}` : '';
  setStatus(`历史记录 · ${status}${applied}。这是基于 ${formatDebateTime(debate.created_at)} 的正文版本。`, 'done');
  $('#debateMeta').textContent = `模型 ${debate.model || '历史配置'} · ${debate.rounds || 1} 轮`;
}

async function withProposalMutation(fn) {
  suspendProposalGuard();
  try { return await withToolMutation(fn); }
  finally { restoreProposalGuard(); }
}

async function applyRevision(kind) {
  if (!currentSelection || !currentVerdict) throw new Error('没有可用的裁决。');
  if (currentSelection.noteUid !== state.noteUid || currentSelection.pageId !== state.pageId) {
    throw new Error('工作区已经变化，不能把旧裁决贴到当前正文。');
  }
  if (currentSelection.ids.length !== 1) {
    throw new Error('跨块选择暂不支持一键采纳，请复制改写稿后手动替换。');
  }
  if (!editorAdapter.getView() || !editorAdapter.getPM()) throw new Error('编辑器尚未就绪。');
  const revision = String(currentVerdict[kind] || '').trim();
  if (!revision) throw new Error('这一档没有生成改写稿。');
  const beforeHtml = workspaceHTML();
  await prepareProposalMutation({ force: true });
  const preTop = editorAdapter.getBN().getDocument();
  const error = await withProposalMutation(() => editorAdapter.getPM().applyWorkspaceOps(editorAdapter.getView(), [{
    op: 'replace_text',
    target_id: currentSelection.ids[0],
    find_text: currentSelection.text,
    text: revision,
  }]));
  if (error) throw new Error(error);
  await beginProposal({
    beforeHtml,
    beforeSig: blocksSignature(preTop, true),
    agentSig: blocksSignature(),
    summary: kind === 'sharp_revision' ? '思辨庭采纳锋利改写' : '思辨庭采纳稳健改写',
    tool: 'debate_verdict',
  });
  if (currentDebateId) {
    apiFetch('/api/debates/applied', {
      method: 'POST',
      body: JSON.stringify({ id: currentDebateId, kind, proposal_id: activeProposal?.proposal_id || '' }),
    }).catch(() => {});
  }
  showToast('已生成待审修订；完整辩论记录已保存，可在「记录」里重看。');
  setStatus('已生成待审修订。点「应用」后才会写入正文；完整过程已保存。', 'done');
}

function handleEvent(event, data) {
  if (event === 'meta') {
    currentDebateId = data.debate_id || currentDebateId;
    renderEvidence(data.evidence || []);
    const sources = Array.isArray(data.sources) && data.sources.length ? ' · 已读：' + data.sources.join('、') : '';
    $('#debateMeta').textContent = `模型 ${data.model || '当前配置'} · ${data.rounds || 1} 轮 · 约 ${data.context_chars || 0} 字上下文${sources}`;
    return;
  }
  if (event === 'seat_start') {
    if (data.phase !== 'verdict') turnCard(data);
    return;
  }
  if (event === 'delta') {
    appendDelta(data);
    return;
  }
  if (event === 'seat_end') {
    if (data.phase === 'verdict') return;
    const card = turnCard(data);
    const body = card.querySelector('.debate-turn-body');
    body.textContent = data.content || body.textContent;
    body.setAttribute('aria-busy', 'false');
    return;
  }
  if (event === 'verdict') {
    renderVerdict(data);
    setStatus('终局完成。可以采纳改写，或复制判词。', 'done');
    return;
  }
  if (event === 'error') {
    setStatus(data.message || '思辨没有完成，请重试。', 'error');
    return;
  }
  if (event === 'done') {
    $('#debateStop').hidden = true;
    if (data.status === 'completed') setStatus('终局完成。可以采纳改写，或复制判词。', 'done');
  }
}

async function consumeSSE(response) {
  if (!response.body) throw new Error('服务端没有返回事件流。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = block => {
    const lines = block.replace(/\r/g, '').split('\n');
    let event = 'message';
    const data = [];
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    if (!data.length) return;
    try { handleEvent(event, JSON.parse(data.join('\n'))); }
    catch (e) { if (event !== 'delta') setStatus('事件解析失败：' + e.message, 'error'); }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let at;
    while ((at = buffer.indexOf('\n\n')) >= 0) {
      parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 2);
    }
  }
  if (buffer.trim()) parse(buffer);
}

export async function startDebate(selection) {
  if (!bridgeAvailable()) { showToast('开庭思辨需要连接桥接服务。'); return; }
  if (!selection || !selection.text) { showToast('请先选中一段原文。'); return; }
  if (selection.noteUid !== state.noteUid || selection.pageId !== state.pageId) {
    showToast('工作区已经变化，请重新选择原文。'); return;
  }
  if (controller) { showToast('先停止当前这场思辨。'); return; }
  resetPanel(selection);
  controller = new AbortController();
  const mine = controller;
  try {
    const response = await apiFetch('/api/debates', {
      method: 'POST',
      body: JSON.stringify({
        note_uid: selection.noteUid,
        page_id: selection.pageId,
        selection_text: selection.text,
        selection_ids: selection.ids || [],
        rounds: 3,
      }),
      signal: mine.signal,
      timeoutMs: 20000,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `开庭失败（HTTP ${response.status}）`);
    }
    await consumeSSE(response);
  } catch (error) {
    if (mine.signal.aborted) setStatus('已停止；已完成的部分保留在记录里。');
    else setStatus(error.message || '思辨没有完成，请重试。', 'error');
  } finally {
    if (controller === mine) controller = null;
    $('#debateStop').hidden = true;
  }
}

export function bindDebate() {
  document.addEventListener('alongside:debate', event => {
    startDebate(event.detail).catch(error => showToast(error.message || '思辨没有完成'));
  });
  const openHistoryButton = $('#debateHistoryOpen');
  if (openHistoryButton) openHistoryButton.addEventListener('click', () => openHistory().catch(error => showToast(error.message || '读取记录失败')));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && panel && !panel.hidden && !controller) panel.hidden = true;
  });
}

if (typeof window.__ALONGSIDE_TEST_HOOK__ === 'function') window.__ALONGSIDE_TEST_HOOK__({
  get startDebate() { return startDebate; },
  get currentVerdict() { return currentVerdict; },
});
