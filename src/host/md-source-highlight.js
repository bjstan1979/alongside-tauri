/* 轻量 Markdown 源码语法高亮器（类 Typora 风格，纯文本等宽零字宽偏移） */

function escHtml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const INLINE_RE = /(`[^`\n]+`)|(\$\$[^$\n]+\$\$)|(\$(?!\s)[^$\n]+?(?<!\s)\$)|(!?\[[^\]\n]*\]\([^)\n]*\))|(\*\*[^*\n]+?\*\*|__[^_\n]+?__)|(~~[^~\n]+?~~)|(\*(?!\s)[^*\n]+?(?<!\s)\*)|(<!--[\s\S]*?-->)/g;

function highlightInline(raw) {
  let out = '';
  let last = 0;
  INLINE_RE.lastIndex = 0;
  let m;
  while ((m = INLINE_RE.exec(raw)) !== null) {
    if (m.index > last) out += escHtml(raw.slice(last, m.index));
    const tok = m[0];
    if (m[1]) {
      // Inline code `...`
      const inner = escHtml(tok.slice(1, -1));
      out += `<span class="md-code-inline"><span class="md-punct">\`</span>${inner}<span class="md-punct">\`</span></span>`;
    } else if (m[2]) {
      // Single-line $$...$$
      const inner = escHtml(tok.slice(2, -2));
      out += `<span class="md-math"><span class="md-punct">$$</span>${inner}<span class="md-punct">$$</span></span>`;
    } else if (m[3]) {
      // Inline math $...$
      const inner = escHtml(tok.slice(1, -1));
      out += `<span class="md-math"><span class="md-punct">$</span>${inner}<span class="md-punct">$</span></span>`;
    } else if (m[4]) {
      // Link or image ![alt](url) / [text](url)
      const isImg = tok.startsWith('!');
      const openIdx = isImg ? 1 : 0;
      const closeBracket = tok.indexOf('](');
      const label = escHtml(tok.slice(openIdx + 1, closeBracket));
      const url = escHtml(tok.slice(closeBracket + 2, -1));
      out += `<span class="md-punct">${isImg ? '![' : '['}</span><span class="md-link">${label}</span><span class="md-punct">](</span><span class="md-url">${url}</span><span class="md-punct">)</span>`;
    } else if (m[5]) {
      // Bold **...** or __...__
      const d = escHtml(tok.slice(0, 2));
      const inner = escHtml(tok.slice(2, -2));
      out += `<span class="md-punct">${d}</span><span class="md-strong">${inner}</span><span class="md-punct">${d}</span>`;
    } else if (m[6]) {
      // Strikethrough ~~...~~
      const inner = escHtml(tok.slice(2, -2));
      out += `<span class="md-punct">~~</span><span class="md-del">${inner}</span><span class="md-punct">~~</span>`;
    } else if (m[7]) {
      // Italic *...*
      const inner = escHtml(tok.slice(1, -1));
      out += `<span class="md-punct">*</span><span class="md-em">${inner}</span><span class="md-punct">*</span>`;
    } else if (m[8]) {
      // HTML comment
      out += `<span class="md-comment">${escHtml(tok)}</span>`;
    }
    last = INLINE_RE.lastIndex;
  }
  if (last < raw.length) out += escHtml(raw.slice(last));
  return out;
}

export function highlightMarkdownLines(source, activeLine = -1) {
  const lines = String(source ?? '').split('\n');
  let inFence = false;
  let fenceChar = '';
  let inMathBlock = false;
  const html = new Array(lines.length);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const activeCls = i === activeLine ? ' is-active' : '';
    let lineCls = '';
    let body;

    // 1. Fenced code block open/close
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})(.*)$/);
    if (fenceMatch && (!inFence || fenceMatch[2][0] === fenceChar)) {
      lineCls = ' is-fence';
      const lead = escHtml(fenceMatch[1]);
      const ticks = escHtml(fenceMatch[2]);
      const lang = escHtml(fenceMatch[3]);
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[2][0];
        body = `${lead}<span class="md-fence-delim">${ticks}</span><span class="md-fence-lang">${lang}</span>`;
      } else {
        inFence = false;
        fenceChar = '';
        body = `${lead}<span class="md-fence-delim">${ticks}${lang}</span>`;
      }
    } else if (inFence) {
      lineCls = ' is-fence';
      body = line ? `<span class="md-fence-code">${escHtml(line)}</span>` : '\u200B';
    } else if (/^\s*\$\$\s*$/.test(line)) {
      // Multi-line $$ math block boundary
      inMathBlock = !inMathBlock;
      lineCls = ' is-math-block';
      body = `<span class="md-punct">${escHtml(line)}</span>`;
    } else if (inMathBlock) {
      lineCls = ' is-math-block';
      body = line ? `<span class="md-math-block-code">${escHtml(line)}</span>` : '\u200B';
    } else if (!line) {
      body = '\u200B';
    } else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      // Horizontal rule
      body = `<span class="md-hr">${escHtml(line)}</span>`;
    } else {
      const hMatch = line.match(/^(#{1,6})(\s+)(.*)$/);
      const qMatch = !hMatch && line.match(/^(\s*(?:>\s*)+)(.*)$/);
      const lMatch = !hMatch && !qMatch && line.match(/^(\s*)([-*+]|\d+\.)(\s+)(\[[ xX]\]\s+)?(.*)$/);
      if (hMatch) {
        lineCls = ` is-h is-h${hMatch[1].length}`;
        body = `<span class="md-punct">${escHtml(hMatch[1])}${escHtml(hMatch[2])}</span><span class="md-heading">${highlightInline(hMatch[3])}</span>`;
      } else if (qMatch) {
        lineCls = ' is-quote';
        body = `<span class="md-punct">${escHtml(qMatch[1])}</span><span class="md-quote">${highlightInline(qMatch[2])}</span>`;
      } else if (lMatch) {
        const task = lMatch[4] ? `<span class="md-task">${escHtml(lMatch[4])}</span>` : '';
        body = `${escHtml(lMatch[1])}<span class="md-marker">${escHtml(lMatch[2])}</span>${escHtml(lMatch[3])}${task}${highlightInline(lMatch[5])}`;
      } else if (/^\s*\|.*\|\s*$/.test(line)) {
        // Table row: highlight pipes softly
        body = line.split('|').map(cell => highlightInline(cell)).join('<span class="md-punct">|</span>');
      } else {
        body = highlightInline(line);
      }
    }

    html[i] = `<div class="wc-src-line${lineCls}${activeCls}"><span class="wc-src-ln">${i + 1}</span><span class="wc-src-code">${body}</span></div>`;
  }

  return html.join('');
}
