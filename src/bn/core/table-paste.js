// Table paste helpers for converting HTML/TSV/Markdown tables into BlockNote table blocks.
export function cellText(td){
  const clone = td.cloneNode(true);
  for (const br of clone.querySelectorAll("br")) br.replaceWith("\n");
  return (clone.textContent || "").replace(/\u00a0/g, " ").trim();
}

export function htmlTableRows(html){
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const table = doc.querySelector("table");
    if (!table || doc.querySelectorAll("table").length !== 1) return null;
    // 只接管单表格，保留剪贴板中的其他段落、媒体和表格。
    table.remove();
    doc.body.querySelectorAll("script,style").forEach(el => el.remove());
    if (doc.body.textContent.trim() || doc.body.querySelector("img,video,audio,svg,canvas")) return null;
    const rows = [];
    for (const tr of table.querySelectorAll("tr")) {
      const cells = [];
      for (const cell of tr.querySelectorAll("td,th")) {
        cells.push(cellText(cell));
        const span = Math.max(1, Math.min(20, parseInt(cell.getAttribute("colspan") || "1", 10) || 1));
        for (let i = 1; i < span; i++) cells.push("");
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length || !rows[0].length) return null;
    const width = Math.max(...rows.map(r => r.length));
    for (const r of rows) while (r.length < width) r.push("");
    return rows;
  } catch { return null; }
}

export function rowsFromTsv(text){
  if (!text || !text.includes("\t")) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter(l => l.length);
  if (!lines.length) return null;
  const rows = lines.map(l => l.split("\t").map(s => s.trim()));
  if (rows[0].length < 2) return null;
  if (!rows.every(r => r.length === rows[0].length)) return null;
  return rows;
}

export function rowsFromMarkdownTable(text){
  if (!text) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map(l => l.trim());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  if (lines.length < 2 || !lines[0].startsWith("|")) return null;
  const parse = l => l.replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map(s => s.trim().replace(/\\\|/g, "|"));
  const header = parse(lines[0]), separators = parse(lines[1]);
  if (separators.length !== header.length || !separators.every(s => /^:?-+:?$/.test(s))) return null;
  const rows = [header];
  for (let i = 2; i < lines.length; i++) { if (!lines[i].startsWith("|")) return null; rows.push(parse(lines[i])); }
  const width = Math.max(...rows.map(r => r.length));
  for (const r of rows) while (r.length < width) r.push("");
  return rows.length >= 1 && rows[0].length >= 2 ? rows : null;
}
