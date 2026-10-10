import timeContext from '../../alongside-history.js';
// Render Markdown; suppress reserved internal time labels, including legacy replies.
import MarkdownIt from 'markdown-it';
import markdownItCjkFriendly from 'markdown-it-cjk-friendly';

const md = new MarkdownIt({html:false, breaks:true, linkify:true, typographer:false});
md.use(markdownItCjkFriendly);
const escape = md.utils.escapeHtml;
const defaultValidate = md.validateLink;
md.validateLink = url => defaultValidate(url) && /^(?:https?:|mailto:|\/(?!\/)|#)/i.test(url)
  && !/[\u0000-\u0020\\]|%(?:0[0-9a-f]|1[0-9a-f]|5c)/i.test(url);

md.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  if (/^(?:https?:|mailto:)/i.test(token.attrGet('href') || '')) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer');
  }
  return renderer.renderToken(tokens, index, options);
};
// Model output must not silently fetch tracking pixels or other remote resources.
// Images remain explicit links; uploaded/generated image previews have their own UI.
md.renderer.rules.image = (tokens, index, options, env, renderer) => {
  const token = tokens[index], src = token.attrGet('src') || '';
  const label = escape(renderer.renderInlineAsText(token.children || [], options, env) || '查看图片');
  return md.validateLink(src)
    ? `<a href="${escape(src)}" target="_blank" rel="noopener noreferrer" class="chat-image-link">${label}</a>`
    : label;
};
md.renderer.rules.table_open = () => '<div class="chat-table-scroll" tabindex="0" role="region" aria-label="表格，可横向滚动"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

// Read-only task lists, with no new plugin or mutable form state in the conversation.
md.core.ruler.after('inline', 'chat_tasks', state => {
  for (let i = 2; i < state.tokens.length; i++) {
    const token = state.tokens[i], first = token.children?.[0];
    if (token.type !== 'inline' || state.tokens[i-1].type !== 'paragraph_open'
      || state.tokens[i-2].type !== 'list_item_open' || first?.type !== 'text') continue;
    const match = /^\[([ xX])\]\s+/.exec(first.content);
    if (!match) continue;
    first.content = first.content.slice(match[0].length);
    const checkbox = new state.Token('html_inline', '', 0);
    checkbox.content = `<input type="checkbox" disabled${match[1] !== ' ' ? ' checked' : ''} aria-label="${match[1] !== ' ' ? '已完成' : '未完成'}"> `;
    token.children.unshift(checkbox);
    state.tokens[i-2].attrJoin('class', 'chat-task');
  }
});

export function renderChatMarkdown(text) {
  const source = String(text ?? '');
  try { return md.render(source); }
  catch { return `<div class="chat-plain">${escape(source)}</div>`; }
}

export function setChatBody(message, text, {stopped = false} = {}) {
  text=timeContext.cleanAssistantTimeMetadata(text);
  let body = message.querySelector(':scope > .chat-markdown');
  if (!body) {
    body = document.createElement('div');
    body.className = 'chat-markdown';
    message.replaceChildren(body);
  }
  const bodyText = String(text ?? '');
  if (message.dataset.messageBody !== bodyText) message.dataset.messageBody = bodyText;
  const source = bodyText;
  // Keep the stop notice outside an unfinished code fence (including after reload).
  body.innerHTML = stopped && source.endsWith(CHAT_STOPPED_SUFFIX)
    ? renderChatMarkdown(source.slice(0, -CHAT_STOPPED_SUFFIX.length)) + '<p class="chat-stopped">' + CHAT_STOPPED_NOTICE + '</p>'
    : renderChatMarkdown(source);
}

// Stopped-notice contract with the producer (generation.js): it appends exactly
// CHAT_STOPPED_SUFFIX to the partial reply and calls setChatBody({stopped:true}).
// Shared constants so producer string and consumer slice length cannot drift apart.
export const CHAT_STOPPED_NOTICE = '已停止';
export const CHAT_STOPPED_SUFFIX = '\n\n' + CHAT_STOPPED_NOTICE;

// Coalesce network chunks into one paint. Dispose before final metadata or a stopped
// message is installed so an old frame cannot overwrite the completed reply.
// 150ms 合帧而非逐 rAF：markdown 重解析+innerHTML 重建成本随累计文本增长，
// 60fps 全量重排是流式卡顿主因；终态由 generation.js 的 dispose+setChatBody 兑现。
const STREAM_FRAME_MS = 150;
export function chatStream(message, afterRender) {
  let frame = null, latest = '', disposed = false;
  return {
    update(text) {
      if (disposed) return; // dispose 后不得再武装帧，否则迟到分块会覆盖已完成的回复
      latest = text;
      if (frame !== null) return;
      frame = setTimeout(() => {
        frame = null;
        if (!message.isConnected) return;
        setChatBody(message, latest);
        afterRender?.();
      }, STREAM_FRAME_MS);
    },
    dispose() { disposed = true; if (frame !== null) clearTimeout(frame); frame = null; },
  };
}
