'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { zip } = require('../reference-fixtures.cjs');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('sniffImageMime：按魔数与扩展名识别合法图片，拒绝非图片', async () => {
  const { sniffImageMime } = await import('../../src/host/md-import-bundle.js');
  assert.equal(sniffImageMime(new Uint8Array(TINY_PNG)), 'image/png');
  assert.equal(sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), 'image/gif');
  assert.equal(sniffImageMime(new Uint8Array([0x42, 0x4d, 0x00, 0x00])), 'image/bmp');
  assert.equal(sniffImageMime(new Uint8Array([0x3c, 0x73, 0x76, 0x67]), 'a.svg'), null);
  assert.equal(sniffImageMime(new Uint8Array([0x68, 0x65, 0x6c, 0x6c]), 'secret.txt'), null);
});

test('extractMarkdownFromZip：解包嵌套目录、过滤 __MACOSX、相对/根/编码/大小写/文件名回退匹配图片', async () => {
  const { extractMarkdownFromZip, resolveMarkdownImages } = await import('../../src/host/md-import-bundle.js');
  const md = [
    '# 旅行记录',
    '',
    '第一段文字',
    '![海边](./images/%E6%B5%B7%E8%BE%B9%201.png)',
    '',
    '第二段文字',
    '![山景](ASSETS/Mountain.PNG "山景标题")',
    '',
    '![[lonely.png|独立图片]]',
    '',
    '<img src="../shared/logo.png" alt="徽标" width="200" />',
    '',
    '![引用图][r1]',
    '',
    '[r1]: <./images/海边 1.png>',
  ].join('\n');

  const archive = zip({
    '__MACOSX/._note.md': 'junk',
    'trip/note.md': md,
    'trip/images/海边 1.png': TINY_PNG,
    'trip/assets/mountain.png': TINY_PNG,
    'trip/deep/lonely.png': TINY_PNG,
    'shared/logo.png': TINY_PNG,
  }, { deflate: true });

  const { docs, resolveZipImage } = await extractMarkdownFromZip(new Uint8Array(archive));
  assert.equal(docs.length, 1);
  assert.equal(docs[0].path, 'trip/note.md');
  assert.equal(docs[0].baseDir, 'trip');

  let uploadCalls = 0;
  const uploaded = [];
  const res = await resolveMarkdownImages(docs[0].text, {
    resolveLocalImage: (ref) => resolveZipImage(docs[0].baseDir, ref),
    uploadDataUrl: async (dataUrl) => {
      assert.ok(dataUrl.startsWith('data:image/png;base64,'));
      uploadCalls++;
      const url = `/images/img-test-${uploadCalls}.png`;
      uploaded.push(url);
      return url;
    },
  });

  assert.equal(res.importedCount, 5);
  assert.equal(res.missingCount, 0);
  assert.equal(res.failedRemoteCount, 0);
  // 5 次引用中 4 个不同源字符串（./images/%E6%B5%B7%E8%BE%B9%201.png 与 ./images/海边 1.png 各自独立）
  for (const label of ['海边', '山景', '独立图片', '徽标', '引用图']) {
    const re = new RegExp('!\\[' + label + '\\]\\(/images/img-test-\\d+\\.png\\)');
    assert.match(res.markdown, re, label + ' 未替换为 /images/ URL: ' + res.markdown);
  }
  // 校验图片相对段落的顺序完全保持不变
  const order = ['第一段文字', '![海边](', '第二段文字', '![山景](', '![独立图片](', '![徽标](', '![引用图]('];
  let prev = -1;
  for (const marker of order) {
    const idx = res.markdown.indexOf(marker);
    assert.ok(idx > prev, '顺序错乱: ' + marker);
    prev = idx;
  }
});

test('resolveMarkdownImages：保留代码块与行内代码、去重上传、远程图成功落盘与失败保底、已有 /images 原样保留', async () => {
  const { resolveMarkdownImages } = await import('../../src/host/md-import-bundle.js');
  const dataPng = 'data:image/png;base64,' + TINY_PNG.toString('base64');
  const md = [
    '```markdown',
    '![代码块里的图](./should-not-touch.png)',
    '<img src="./also-untouched.png" />',
    '```',
    '',
    '行内代码 `![行内](./nope.png)` 不动。',
    '',
    '![重复1](./dup.png)',
    '![重复2](./dup.png)',
    '![远程成功](https://cdn.example.com/ok.png)',
    '![远程失败](https://cdn.example.com/fail.png)',
    '![内嵌](' + dataPng + ')',
    '![已有](/images/already-here.png)',
    '![缺失](./missing.png)',
  ].join('\n');

  let uploads = 0;
  const res = await resolveMarkdownImages(md, {
    resolveLocalImage: async (ref) => (ref === './dup.png' ? dataPng : null),
    fetchRemoteImage: async (url) => (url.endsWith('/ok.png') ? dataPng : null),
    uploadDataUrl: async () => `/images/up-${++uploads}.png`,
  });

  assert.equal(uploads, 3, 'dup.png + ok.png + dataPng 应只上传 3 次');
  assert.equal(res.importedCount, 4, 'dup 出现 2 次 + ok 1 次 + dataPng 1 次 = 4');
  assert.equal(res.failedRemoteCount, 1);
  assert.equal(res.missingCount, 1);
  assert.ok(res.markdown.includes('![代码块里的图](./should-not-touch.png)'));
  assert.ok(res.markdown.includes('<img src="./also-untouched.png" />'));
  assert.ok(res.markdown.includes('`![行内](./nope.png)`'));
  const dup1 = /!\[重复1\]\((\/images\/up-\d+\.png)\)/.exec(res.markdown);
  const dup2 = /!\[重复2\]\((\/images\/up-\d+\.png)\)/.exec(res.markdown);
  assert.ok(dup1 && dup2 && dup1[1] === dup2[1], '重复图片应复用同一上传 URL');
  assert.match(res.markdown, /!\[远程成功\]\(\/images\/up-\d+\.png\)/);
  assert.ok(res.markdown.includes('![远程失败](https://cdn.example.com/fail.png)'));
  assert.match(res.markdown, /!\[内嵌\]\(\/images\/up-\d+\.png\)/);
  assert.ok(res.markdown.includes('![已有](/images/already-here.png)'));
  assert.ok(res.markdown.includes('![缺失](./missing.png)'));
});

test('extractMarkdownFromZip：无 Markdown 文件时给出明确报错', async () => {
  const { extractMarkdownFromZip } = await import('../../src/host/md-import-bundle.js');
  const archive = zip({ 'only-image.png': TINY_PNG }, { deflate: false });
  await assert.rejects(() => extractMarkdownFromZip(new Uint8Array(archive)), /没有找到 Markdown/);
});

test('Tauri commands in main.rs are declared in build.rs and allowed in capabilities/default.json', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '../..');
  const mainRs = fs.readFileSync(path.join(root, 'src-tauri/src/main.rs'), 'utf8');
  const buildRs = fs.readFileSync(path.join(root, 'src-tauri/build.rs'), 'utf8');
  const cap = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/capabilities/default.json'), 'utf8'));
  const m = mainRs.match(/generate_handler!\[([\s\S]*?)\]/);
  assert.ok(m, 'generate_handler! present');
  const cmds = m[1].split(',').map(s => s.trim()).filter(Boolean);
  assert.ok(cmds.includes('pick_import_file') && cmds.includes('read_import_file') && cmds.includes('read_local_image'));
  for (const cmd of cmds) {
    assert.ok(buildRs.includes(`"${cmd}"`), `src-tauri/build.rs missing command "${cmd}"`);
    const perm = `allow-${cmd.replace(/_/g, '-')}`;
    assert.ok(cap.permissions.includes(perm), `src-tauri/capabilities/default.json missing permission "${perm}"`);
  }
});
