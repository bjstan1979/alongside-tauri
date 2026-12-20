export function findMatchesInDoc(doc, query, caseSensitive) {
  const q = String(query || "");
  if (!q) return [];
  const needle = caseSensitive ? q : q.toLowerCase();
  const matches = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const chunks = [];
    let full = "";
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        chunks.push({ start: full.length, end: full.length + child.text.length, pmPos: pos + 1 + offset });
        full += child.text;
      } else {
        full += "\uFFFC";
      }
    });
    if (!full) return false;
    const hay = caseSensitive ? full : full.toLowerCase();
    // Lowercasing can expand a character (İ → i + combining dot). Only
    // build an offset table when needed. Keep whole-string case context.
    let original = null;
    if (hay.length !== full.length) {
      original = [];
      for (let i = 0; i < full.length; i++) {
        const length = full[i].toLowerCase().length;
        for (let j = 0; j < length; j++) original.push(i);
      }
    }
    const mapStart = (idx) => {
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        if (idx >= c.start && idx < c.end) return c.pmPos + (idx - c.start);
      }
      return -1;
    };
    const mapEnd = (idx) => {
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        if (idx > c.start && idx <= c.end) return c.pmPos + (idx - c.start);
      }
      return -1;
    };
    let at = 0;
    while (at <= hay.length - needle.length) {
      const hit = hay.indexOf(needle, at);
      if (hit < 0) break;
      // A synthetic combining mark is not a separate original character.
      if (original && original[hit] === original[hit - 1]) {
        at = hit + 1;
        continue;
      }
      const from = mapStart(original ? original[hit] : hit);
      const to = mapEnd(original ? original[hit + needle.length - 1] + 1 : hit + needle.length);
      if (from >= 0 && to > from) matches.push({ from, to });
      at = hit + Math.max(1, needle.length);
    }
    return false;
  });
  return matches;
}
