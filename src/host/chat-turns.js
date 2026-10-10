// Display-only conversation grouping. Original message nodes and stored history stay intact.
import { bThread, el } from './dom.js';
import { state } from './state.js';
import { t } from './i18n.js';

const preferences = new Map();
let scope = '', all = false, sequence = 0;
function currentScope(){ return String(state.noteUid) + ':' + String(state.session); }
function groups(){ return [...bThread.querySelectorAll(':scope > .chat-turn')]; }
const eastEight = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23'
});
function turnTime(node){
  const stamp=node.dataset.sentAt;
  if(stamp && Number.isFinite(Date.parse(stamp)))
    return eastEight.format(new Date(stamp)) + ' UTC+8';
  // Legacy records lack an offset: preserve the recorded time rather than invent a conversion.
  return node.dataset.recordedAt ? node.dataset.recordedAt + ' · ' + t('旧记录时间（时区未知）') : '';
}
function refresh(){
  const turns = groups();
  turns.forEach((turn, index) => {
    const key = currentScope() + ':' + turn.dataset.groupKey;
    const protectedTurn = index === turns.length - 1 || !!turn.querySelector('[data-attention="true"], .b-typing, .b-status, .tools:not(.done), .tools .err');
    turn.open = protectedTurn || all || (preferences.has(key) ? preferences.get(key) : index >= turns.length - 3);
    turn._expectedOpen = turn.open;
  });
  let nav = bThread.querySelector(':scope > .chat-history-control');
  if(turns.length < 4){ nav?.remove(); return; }
  if(!nav){
    nav = el('button', 'chat-history-control'); nav.type = 'button';
    nav.onclick = () => { all = !all; refresh(); };
    bThread.prepend(nav);
  }
  nav.textContent = all ? t('最近三轮') : t('展开历史') + ' · ' + turns.length;
}
export function appendChatNode(node){
  const nextScope = currentScope();
  if(scope !== nextScope){ scope = nextScope; all = false; }
  const turns = groups();
  let turn = turns.at(-1);
  const id = node.dataset.turnId;
  const user = node.matches('.user-row');
  if(!turn || (id && turn.dataset.groupKey !== id) || (user && turn.querySelector('.user-row'))){
    turn = el('details', 'chat-turn');
    turn.dataset.groupKey = id || 'local-' + (++sequence);
    const summary = el('summary', 'chat-turn-title', t('对话记录'));
    turn.append(summary, el('div', 'chat-turn-content'));
    bThread.append(turn);
    summary.addEventListener('click', event => {
      event.preventDefault();
      turn.open = !turn.open;
      preferences.set(nextScope + ':' + turn.dataset.groupKey, turn.open);
      turn._expectedOpen = turn.open;
    });
  }
  turn.querySelector('.chat-turn-content').append(node);
  if(user || (!turn.querySelector('.user-row') && (node.dataset.sentAt || node.dataset.recordedAt || !turn.querySelector('.chat-turn-label')))){
    const text = node.querySelector('.chat-markdown')?.textContent || node.querySelector('.b-msg')?.textContent || '';
    const summary=turn.querySelector('summary');
    const label=el('span','chat-turn-label',text.trim().replace(/\s+/g, ' ').slice(0, 56) || t('对话记录'));
    const stamp=turnTime(node) || turn.querySelector('.chat-turn-time')?.textContent || '';
    summary.replaceChildren(label);
    if(stamp){
      const time=el('time','chat-turn-time',stamp);
      if(node.dataset.sentAt) time.dateTime=node.dataset.sentAt;
      summary.append(time);
    }
  }
  refresh();
}
export function compactToolRecord(box){
  if(box.querySelector('.err') || box.querySelector('.tool-record')) return;
  const details = el('details', 'tool-record');
  const summary = el('summary', '', t('操作记录') + ' · ' + box.querySelectorAll('.t-line').length);
  details.append(summary);
  for(const child of [...box.children]) details.append(child);
  box.append(details);
}
