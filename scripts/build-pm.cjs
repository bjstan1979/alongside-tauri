'use strict';
/* 自动同步 @blocknote/xl-docx-exporter/dist/ 下带哈希的 chunk 文件名到 src/bn/docx-export.js，
   再调用 esbuild 打包，确保兼容无插件的 node:test 与 host-modules.test.js。 */
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const docxDist = path.join(ROOT, 'node_modules', '@blocknote', 'xl-docx-exporter', 'dist');
const docxExportPath = path.join(ROOT, 'src', 'bn', 'docx-export.js');

function findChunk(prefix) {
  const hit = fs.readdirSync(docxDist).find((f) => f.startsWith(prefix) && f.endsWith('.js'));
  if (!hit) throw new Error(`[build-pm] 未找到 ${prefix}*.js 于 ${docxDist}`);
  return hit;
}

function syncDocxChunks() {
  const inter = findChunk('Inter_18pt-Regular-');
  const geist = findChunk('GeistMono-Regular-');
  const styles = findChunk('styles-');
  const orig = fs.readFileSync(docxExportPath, 'utf8');
  const next = orig
    .replace(/node_modules\/@blocknote\/xl-docx-exporter\/dist\/Inter_18pt-Regular-[^"]+\.js/, `node_modules/@blocknote/xl-docx-exporter/dist/${inter}`)
    .replace(/node_modules\/@blocknote\/xl-docx-exporter\/dist\/GeistMono-Regular-[^"]+\.js/, `node_modules/@blocknote/xl-docx-exporter/dist/${geist}`)
    .replace(/node_modules\/@blocknote\/xl-docx-exporter\/dist\/styles-[^"]+\.js/, `node_modules/@blocknote/xl-docx-exporter/dist/${styles}`);
  if (next !== orig) {
    fs.writeFileSync(docxExportPath, next);
    console.log('[build-pm] 已自动同步 docx-exporter chunk 哈希:', { inter, geist, styles });
  }
}

syncDocxChunks();

esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'entry-pm.js')],
  bundle: true,
  minify: true,
  sourcemap: 'external',
  format: 'iife',
  outfile: path.join(ROOT, 'alongside-pm.js'),
  jsx: 'automatic',
  loader: { '.jsx': 'jsx', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
  assetNames: 'bn-assets/[name]-[hash]',
  alias: {
    '@blocknote/react/style.css': path.join(ROOT, 'src', 'bn', 'empty.css'),
    'docx': path.join(ROOT, 'node_modules', '@blocknote', 'xl-docx-exporter', 'node_modules', 'docx'),
  },
  logLevel: 'info',
}).catch(() => process.exit(1));
