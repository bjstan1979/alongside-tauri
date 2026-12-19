'use strict';
// One authenticated envelope, including case codes, templates and reflections.
const vault = (() => {
  const encode = (bytes) => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 16384)
      text += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(text);
  };
  const decode = (str) => Uint8Array.from(atob(str), (x) => x.charCodeAt(0));
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));
  const utf8 = new TextEncoder();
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
