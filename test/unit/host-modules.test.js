const HERE = require("node:path").join(__dirname, ".."); /* 文件迁入 test/unit/ 前的目录 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildSync } = require('esbuild');
const root = path.resolve(HERE, '..');

test('host HTML contains markup and external entrypoints, not application code or styles', () => {
  const html = fs.readFileSync(path.join(root, 'alongside-notes.html'), 'utf8');
  assert.doesNotMatch(html, /<style[\s>]|<script\s*>/i);
  assert.match(html, /<script src="\.\/alongside-host\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\.\/alongside-host\.css">/);
  assert.ok(html.split('\n').length < 450); // Structured identity fields add declarative markup, not application code.
});

// Freshness gate (H7, TASK-32).
//
// The local chain is: node scripts/verify-package-manifest.cjs && npm run build && ... && npm run
// test:coverage. `npm run build` rewrites the tracked bundles in the working tree
// before test:unit runs, so comparing a rebuild against the working-tree copy
// is a tautology — a stale committed bundle can never be caught that way.
//
// Instead each test below rebuilds from module sources with esbuild write:false
// (outfile under os.tmpdir, never the repository) and compares byte-for-byte
// against the version committed at git HEAD. A bundle that no longer matches
// its sources fails here until `npm run build` output is committed.
//
// Build options mirror the matching scripts in package.json exactly.

const bundleSpecs = [
  {
    artifact: 'alongside-host.js',
    entry: 'src/entry-host.js',
    options: {
      loader: { '.woff2': 'file' },
      assetNames: 'bn-assets/[name]-[hash]',
    },
    minSrcHostInputs: 20,
  },
  {
    artifact: 'alongside-pm.js',
    entry: 'src/entry-pm.js',
    options: {
      minify: true,
      jsx: 'automatic',
      loader: { '.jsx': 'jsx', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
      assetNames: 'bn-assets/[name]-[hash]',
      alias: { '@blocknote/react/style.css': './src/bn/empty.css', 'docx': './node_modules/@blocknote/xl-docx-exporter/node_modules/docx' },
    },
  },
  {
    artifact: 'alongside-md.js',
    entry: 'src/entry-md.js',
    options: { minify: true },
  },
];

// 即将提交的字节：优先读 index（暂存区），回退 HEAD。
// pre-commit 场景下 src 与 bundles 同 commit，HEAD 还是旧包；index 才是
// "本次提交内容"的真相。提交后 index==HEAD，两种调用方行为一致。
function committedBytes(relPath) {
  for (const rev of [':0', 'HEAD']) { // ':0:<path>' = index 阶段 0
    try {
      return execFileSync('git', ['show', `${rev}:${relPath}`], { cwd: root, maxBuffer: 1 << 26 });
    } catch { /* 未跟踪则试下一来源 */ }
  }
  return null;
}

// Companion outputs live at fixed repo locations: sibling .css files at the
// repo root (alongside-host.css, alongside-pm.css), font assets in bn-assets/.
function committedPathForOutput(basename) {
  if (basename.endsWith('.css')) return basename;
  return `bn-assets/${basename}`;
}

for (const { artifact, entry, options, minSrcHostInputs } of bundleSpecs) {
  test(`tracked ${artifact} reproduces from module sources against the committed bundle`, () => {
    const committed = committedBytes(artifact);
    assert.ok(committed, `${artifact} is not committed at HEAD`);
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-freshness-'));
    try {
      const build = buildSync({
        absWorkingDir: root,
        entryPoints: [entry],
        bundle: true,
        format: 'iife',
        write: false,
        metafile: true,
        preserveSymlinks: true,
        outfile: path.join(tmpOut, artifact),
        ...options,
      });
      assert.deepEqual(build.warnings, [], 'esbuild warnings');

      const js = build.outputFiles.find(f => path.basename(f.path) === artifact);
      assert.ok(js, 'bundle output present');
      assert.equal(Buffer.from(js.text, 'utf8').equals(committed), true,
        `${artifact} at HEAD differs from a fresh esbuild build of ${entry} — run npm run build and commit the refreshed bundle`);

      // Every output (companion CSS, hashed font assets) must match its
      // committed counterpart byte-for-byte.
      for (const output of build.outputFiles) {
        const basename = path.basename(output.path);
        if (basename === artifact) continue;
        const relPath = committedPathForOutput(basename);
        const counterpart = committedBytes(relPath);
        assert.ok(counterpart, `${relPath} produced by the ${artifact} build is not committed at HEAD`);
        assert.equal(Buffer.from(output.contents).equals(counterpart), true,
          `${relPath} at HEAD differs from a fresh esbuild build — run npm run build and commit the refreshed bundle`);
      }

      // No external module requests: any import recorded in the metafile must
      // reference another output of this same build (e.g. url() references
      // from the companion CSS to its bundled fonts), never a missing module.
      const ownOutputs = new Set(Object.keys(build.metafile.outputs).map(k => path.basename(k)));
      for (const output of Object.values(build.metafile.outputs)) {
        for (const request of output.imports || []) {
          assert.ok(ownOutputs.has(path.basename(request.path)),
            `external module request in ${artifact} build: ${request.path} (${request.kind})`);
        }
      }

      if (minSrcHostInputs) {
        assert.ok(Object.keys(build.metafile.inputs).filter(f => f.startsWith('src/host/')).length > minSrcHostInputs,
          'bundle is not assembled from the src/host module sources');
      }
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
}
