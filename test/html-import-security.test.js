'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

// Execute the production preprocessing functions in a real browser, with no bridge/user data.
test('HTML preprocessing stays inert and preserves literal callout text', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/bn/island.jsx'), 'utf8');
  const start = source.indexOf('function normalizeLegacyHTML(');
  const end = source.indexOf('\n\nfunction blockToPlainText(', start);
  assert.ok(start >= 0 && end > start);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill(route.request().resourceType() === 'document'
      ? { contentType: 'text/html', body: '<!doctype html><body></body>' }
      : { status: 404, body: '' }));
    await page.goto('http://html-import.test/');
    await page.evaluate(code => {
      window.parseHTML = new Function(code + '\nreturn htmlToBlocks;')();
      window.executions = 0;
    }, source.slice(start, end));
    const evil = '<img src="/missing" onerror="window.executions++">';
    const cases = [
      '<p>' + evil + '</p>',
      '<p class="h">' + evil + '</p>',
      '<div class="art img">' + evil + '</div>',
      '<p>' + evil + '</p><pre class="alongside-mermaid">graph LR; A--&gt;B</pre>',
      '<div class="art callout"><span class="callout-line">&lt;img src="/missing" onerror="window.executions++"&gt;</span></div>',
      '<div class="art story">&lt;b&gt;literal&lt;/b&gt;</div>',
      '',
    ];
    for (const html of cases) {
      const parsed = await page.evaluate(async html => {
        const received = [];
        const blocks = await window.parseHTML({ tryParseHTMLToBlocks: async value => {
          received.push(value);
          return [{ type: 'paragraph', content: 'parsed' }];
        } }, html);
        return { received, blocks };
      }, html);
      assert.ok(parsed.blocks.length);
      if (html.includes('callout-line')) assert.match(parsed.received.join(''), /&lt;img/);
      if (html.includes('art story')) assert.match(parsed.received.join(''), /&lt;b&gt;literal&lt;\/b&gt;/);
    }
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.executions), 0);
  } finally { await browser.close(); }
});
