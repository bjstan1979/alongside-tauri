'use strict';

/* Observe the real dispatcher, never replace tool implementations or results.
   Capture the turn before load_note can change workspace/session state. */
async function installTrace(page) {
  await page.evaluate(() => {
    const original = window.executeToolCall;
    if (typeof original !== 'function') throw new Error('executeToolCall harness unavailable');
    const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    window.__searchLoadTrace = [];
    window.executeToolCall = async function(...params) {
      const tc = params[0];
      let args;
      try { args = JSON.parse(tc.function?.arguments || '{}'); }
      catch { args = tc.function?.arguments; } // Let the original dispatcher handle malformed JSON.
      const entry = {
        name: tc.function?.name,
        args: clone(args),
        turn: clone(state.activeTurn),
      };
      window.__searchLoadTrace.push(entry);
      const result = await original.apply(this, params);
      entry.result = clone(result);
      return result;
    };
  });
}

function returnedUids(result) {
  if (result?.ok !== true || typeof result.result !== 'string') return [];
  return [...result.result.matchAll(/\[note_uid=([^\]\s]+)\]/g)].map(match => match[1]);
}

function requireSearch(trace, targetUid) {
  const search = trace.find(entry => entry.name === 'search_notes' &&
    entry.turn && returnedUids(entry.result).includes(targetUid));
  if (!search) throw new Error('No successful search_notes result returned target UID');
  return search;
}

function requireSearchLoadChain(trace, targetUid) {
  const relevant = trace.filter(entry => ['search_notes', 'load_note'].includes(entry.name));
  const loads = relevant.filter(entry => entry.name === 'load_note');
  if (!loads.length) throw new Error('No load_note dispatched');
  for (const load of loads) {
    const index = relevant.indexOf(load);
    const search = relevant.slice(0, index).find(entry => entry.name === 'search_notes' &&
      entry.turn && entry.turn === load.turn && returnedUids(entry.result).includes(load.args?.note_uid));
    if (!search) throw new Error('load_note must follow a successful same-turn search returning its UID');
    if (load.args?.note_uid !== targetUid) throw new Error('load_note used wrong target UID');
    if (load.result?.ok !== true) throw new Error('load_note failed');
  }
  requireSearch(relevant, targetUid);
  return loads[loads.length - 1];
}

module.exports = { installTrace, returnedUids, requireSearch, requireSearchLoadChain };
