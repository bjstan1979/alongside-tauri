const {test} = require('node:test');
const assert = require('node:assert/strict');
const renderer = import('../../src/host/chat-markdown.js');

test('chat Markdown renders nested blocks, tables, tasks and literal code', async () => {
  const {renderChatMarkdown:render} = await renderer;
  const html = render('# 标题\n\n**重点**与*强调*、~~删去~~、`a < b`\n\n> 引用\n\n1. 第一项\n   - 子项\n\n- [x] 完成\n- [ ] 待办\n\n| 名称 | 值 |\n| --- | ---: |\n| 甲 | 2 |\n\n```html\n<img onerror="evil()">\n```\n\n---');
  for (const tag of ['h1','strong','em','s','code','blockquote','ol','ul','table','th','td','pre','hr']) assert.match(html,new RegExp('<'+tag+'[ >]'));
  assert.match(html, /type="checkbox" disabled checked/);
  assert.match(html, /&lt;img onerror=/);
  assert.doesNotMatch(html, /<img/);
});

test('untrusted HTML, unsafe protocols and image tracking never become active content', async () => {
  const {renderChatMarkdown:render} = await renderer;
  for (const source of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', '<iframe src="https://evil.test">', '<style>body{display:none}</style>']) {
    const html = render(source);
    assert.doesNotMatch(html, /<(?:script|img|svg|iframe|style)\b/i);
    assert.match(html,/&lt;/);
  }
  for (const url of ['javascript:alert(1)','jav&#x61;script:alert(1)','data:text/html,evil','data:image/png;base64,abc','vbscript:evil','file:///etc/passwd','//evil.test','/\\evil.test']) {
    assert.doesNotMatch(render(`[危险](${url}) ![图](${url})`),/<(?:a|img)\b/);
  }
  assert.doesNotMatch(render('![隐私](https://evil.test/pixel)'), /<img/);
  assert.match(render('![图片](https://example.com/x.png)'),/class="chat-image-link"/);
  const links=render('[外部](https://example.com) [来源](/#reference=test&chapter=0&block=1) https://example.org');
  assert.match(links,/rel="noopener noreferrer"/);
  assert.match(links,/href="\/#reference=test&amp;chapter=0&amp;block=1"/);
});

test('streaming incomplete Markdown, plain line breaks and long text retain content', async () => {
  const {renderChatMarkdown:render} = await renderer;
  assert.match(render('第一行\n第二行'),/第一行<br>\n第二行/);
  assert.match(render('```js\nconst x = "<safe>"'),/<pre><code[^>]*>const x = &quot;&lt;safe&gt;&quot;/);
  assert.match(render('**尚未写完'),/尚未写完/);
  assert.ok(render('一'.repeat(100000)).includes('一'.repeat(100000)));
});

test('CJK punctuation does not disable emphasis markers', async () => {
  const {renderChatMarkdown:render} = await renderer;
  for (const source of ['读**《书》**后', '这是**“重点”**。', '他说**‘话’**。', '列表**「项」**：']) {
    const html = render(source);
    assert.match(html,/<strong>/);
    assert.doesNotMatch(html,/\*\*/);
  }
});
