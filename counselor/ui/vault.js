'use strict';
// One authenticated envelope, including case codes, templates and reflections.
const vault = (() => {
  const encode = (bytes) => {
    if (bytes.toBase64) return bytes.toBase64();
    let text = '';
    for (let i = 0; i < bytes.length; i += 16384)
      text += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(text);
  };
  const decode = (str) => Uint8Array.fromBase64 ? Uint8Array.fromBase64(str) : Uint8Array.from(atob(str), (x) => x.charCodeAt(0));
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));
  const utf8 = new TextEncoder();
  function validWorkspace(item) {
    const { recall, moreDraft, reviewDrafts } = item;
    const question = q => q && ['opening', 'moment', 'observe', 'follow', 'ai'].includes(q.key) &&
      typeof q.q === 'string' && typeof q.label === 'string';
    return (moreDraft === undefined || typeof moreDraft === 'string') &&
      (recall === undefined || (recall && question(recall.current) &&
        Number.isInteger(recall.step) && recall.step >= 0 && recall.step < 4 &&
        typeof recall.pending === 'string' && Array.isArray(recall.answers) &&
        recall.answers.every(a => question(a) && typeof a.text === 'string'))) &&
      (reviewDrafts === undefined || (Array.isArray(reviewDrafts) &&
        reviewDrafts.every(r => r && typeof r.local === 'boolean' && typeof r.sourceText === 'string' &&
          ['note', 'summary', 'follow'].every(k => typeof r.draft?.[k] === 'string'))));
  }
  async function open(password, raw, privateMode = false) {
    const format = privateMode
      ? 'counselor-private-v1'
      : 'alongside-counselor-v1';
    const algorithm = (iv) =>
      privateMode
        ? { name: 'AES-GCM', iv, additionalData: utf8.encode(format) }
        : { name: 'AES-GCM', iv };
    const envelope = raw === null ? null : JSON.parse(raw);
    if (raw !== null && envelope?.format !== format) throw Error('format');
    const salt = envelope ? decode(envelope.salt) : random(16);
    const base = await crypto.subtle.importKey(
      'raw',
      utf8.encode(password),
      'PBKDF2',
      false,
      ['deriveKey'],
    );
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const data = envelope
      ? JSON.parse(
          new TextDecoder().decode(
            await crypto.subtle.decrypt(
              algorithm(decode(envelope.iv)),
              key,
              decode(envelope.payload),
            ),
          ),
        )
      : { cases: [], reflections: {}, template: '' };
    if (!Array.isArray(data.cases) || !data.reflections) throw Error('format');
    const ids = new Set(),
      codes = new Set();
    const validName = (n) =>
      typeof n === 'string' && n.length <= 64 && n.trim().length > 0;
    for (const c of data.cases) {
      if (
        !/^[A-Z0-9_]{1,16}$/.test(c.code) ||
        codes.has(c.code) ||
        (c.name !== undefined && !validName(c.name)) ||
        (c.pastNames !== undefined &&
          (!Array.isArray(c.pastNames) || !c.pastNames.every(validName))) ||
        !Array.isArray(c.sessions) ||
        (privateMode && !c.consent)
      )
        throw Error('case');
      codes.add(c.code);
      for (const item of c.sessions) {
        if (
          !/^[a-f0-9-]{36}$/.test(item.id) ||
          ids.has(item.id) ||
          !validWorkspace(item) ||
          !Array.isArray(item.additions) ||
          !['note', 'summary', 'follow', 'quick', 'date'].every(
            (k) => typeof item[k] === 'string',
          )
        )
          throw Error('meeting');
        if (!item.checkpoints && item.final) {
          item.checkpoints = [
            { ...recordCopy(item), addition: '', time: item.finalAt || null },
          ];
          item.version = 1;
        }
        delete item.final;
        delete item.finalAt;
        if (
          item.checkpoints !== undefined &&
          (!Array.isArray(item.checkpoints) ||
            !Number.isInteger(item.version) ||
            item.version < 1 ||
            item.version > item.checkpoints.length ||
            item.checkpoints.some(
              (v) =>
                !v ||
                !['note', 'summary', 'follow', 'quick', 'addition'].every(
                  (k) => typeof v[k] === 'string',
                ) ||
                !Array.isArray(v.additions) ||
                v.additions.some((a) => typeof a?.text !== 'string'),
            ))
        )
          throw Error('versions');
        ids.add(item.id);
      }
      // Verify links before a restored vault can replace the working file.
      const own = new Set(c.sessions.map(s => s.id));
      const list = value => value === undefined ? [] : Array.isArray(value) ? value : [null];
      const text = value => typeof value === 'string';
      const validDraft = v => v && typeof v === 'object' && !Array.isArray(v) &&
        ['idea','evidence','counter','alternative','openQuestion','reason'].every(k => v[k] === undefined || text(v[k])) &&
        (!v.review || (Array.isArray(v.review.sources) && v.review.sources.every(r => text(r?.line))));
      if (list(c.exclusions).some((r,i)=> !r || !own.has(r.source) || !own.has(r.at) ||
          !text(r.line) || !r.line.trim() || !text(r.reason) || r.sequence !== i+1 ||
          (r.revoked !== undefined && !text(r.revoked))) ||
          list(c.dismissals).some(r=> !r || !own.has(r.source) || !own.has(r.at) ||
            !text(r.target) || !text(r.line) || (r.revoked !== undefined && !text(r.revoked))) ||
          list(c.followEvents).some(e=> !e || !own.has(e.at) || !text(e.key) || !text(e.note) ||
            !['待跟进','已回应','暂缓'].includes(e.status)) ||
          list(c.versions).some(v=> !validDraft(v) || !own.has(v.source) || !text(v.idea) ||
            list(v.changes).some(change=> !change || !own.has(change.at) ||
              !text(change.reason) || !continuity.states.includes(change.state))) ||
          c.sessions.some(s=> (s.conceptDraft !== undefined && !validDraft(s.conceptDraft)) ||
            s.additions.some(a=>!text(a?.text)))) throw Error('case history');
      if (c.hypothesis && c.sessions.length) {
        if (!validDraft(c.hypothesis)) throw Error('draft');
        c.sessions.at(-1).conceptDraft ||= c.hypothesis;
        delete c.hypothesis;
      }
    }
    async function seal(json) {
      const iv = random(12);
      const cipher = await crypto.subtle.encrypt(
        algorithm(iv),
        key,
        utf8.encode(json),
      );
      return JSON.stringify({
        format,
        salt: encode(salt),
        iv: encode(iv),
        payload: encode(new Uint8Array(cipher)),
      });
    }
    return { data, seal };
  }
  return { open };
})();
if (typeof module !== 'undefined') module.exports = vault;
