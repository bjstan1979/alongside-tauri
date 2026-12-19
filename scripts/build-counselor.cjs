'use strict';
// Offline handoff. Allow only the exact inline resources bundled here.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const read = (name) =>
  fs
    .readFileSync(path.join(__dirname, '../counselor/ui', name), 'utf8')
    .replaceAll('\r\n', '\n');
const hash = (value) =>
  "'sha256-" + crypto.createHash('sha256').update(value).digest('base64') + "'";
const css = read('style.css');
const version = fs.readFileSync(path.join(__dirname, '../counselor-desktop/Cargo.toml'), 'utf8').match(/^version = "([^"]+)"/m)[1];
const js =
  read('vault.js') +
  '\n' +
  read('config.js') +
  '\n' +
  read('models.js') +
  '\n' +
  read('privacy.js').replace('离线版', version) +
  '\n' +
  read('continuity.js') +
  '\n' +
  read('case-review.js') +
  '\n' +
  read('recall.js') +
  '\n' +
  read('practice.js') +
  '\n' +
  read('app.js');
if (/<\/script/i.test(js) || /<\/style/i.test(css))
  throw Error('Unsafe inline content');
const html = read('index.html')
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + css + '</style>')
  .replace(/<script defer[^>]*><\/script>/g, '')
  .replace('</body>', () => '<script>' + js + '</script></body>')
  .replace("script-src 'self'", 'script-src ' + hash(js))
  .replace("style-src 'self'", 'style-src ' + hash(css));
if (!process.argv[2] || !process.argv[2].endsWith('.html'))
  throw Error('Specify output .html path');
fs.writeFileSync(process.argv[2], html);
