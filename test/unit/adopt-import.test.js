'use strict';
/* 回归（TASK-21 / TASK-10-report H1）：首启导入 <数据目录>\import\ 旧数据时，
   任一文件搬不动（跨卷/被占用/权限）都不得触发 rmSync 清空 import 目录——
   修复前 images 分支的 renameSync 无 catch，异常冒泡导致启动失败，
   重试路径下可能出现"图片半搬 + 源目录被清空"的永久丢失。
   做法：参照 media-menu-native.test.js，node 内以 Module._load mock electron，
   驱动 electron/main.js 里真实的 adoptImportedData；fixture 一律 mkdtemp 临时目录，
   不碰真实数据目录。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

function loadAdoptWithMockElectron() {
  const errorBoxes = [];
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        app: { commandLine: { appendSwitch() {} }, on() {}, setName() {}, requestSingleInstanceLock: () => true, quit() {}, whenReady: () => new Promise(() => {}) },
        BrowserWindow: class {},
        Menu: { buildFromTemplate: (t) => t, setApplicationMenu() {} },
        Tray: class {},
        nativeImage: { createEmpty: () => ({}) },
        /* a8eaf39 起主进程顶层注册 alongside:fetch-image;mock 补齐 ipcMain/net,
           否则 require('../electron/main.js') 在解构处即 TypeError。 */
        ipcMain: { handle() {} },
        net: { fetch: async () => null },
        shell: {}, clipboard: {}, session: {},
        dialog: { showErrorBox: (title, content) => errorBoxes.push({ title, content }) },
      };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve('../../electron/main.js')];
    const { adoptImportedData } = require('../../electron/main.js');
    return { adoptImportedData, errorBoxes };
  } finally {
    Module._load = origLoad;
  }
}

/* 构造 import 目录：旧库 + 令牌 + 两张图；lockedImageName 指定的图通过
   在目标位置放置同名目录使其 rename 必然失败（EISDIR），模拟"被占用/搬不动"。 */
function fixture(lockedImageName) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-adopt-test-'));
  const dataDir = path.join(root, 'data');
  const src = path.join(dataDir, 'import');
  fs.mkdirSync(path.join(src, 'images'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'images'), { recursive: true });
  fs.writeFileSync(path.join(src, 'alongside.db'), 'old-db-bytes');
  fs.writeFileSync(path.join(src, '.alongside-token'), 'old-token');
  fs.writeFileSync(path.join(src, 'images', 'a.png'), 'image-a');
  fs.writeFileSync(path.join(src, 'images', 'b.png'), 'image-b');
  if (lockedImageName) fs.mkdirSync(path.join(dataDir, 'images', lockedImageName));
  return { root, dataDir, src, close() { fs.rmSync(root, { recursive: true, force: true }); } };
}

test('某张图搬不动时：import 目录原样保留、失败项仍在、错误框写明数量且请勿删除', () => {
  const { adoptImportedData, errorBoxes } = loadAdoptWithMockElectron();
  const f = fixture('a.png'); /* a.png 的目标位置被目录占用 → rename 必败 */
  try {
    const r = adoptImportedData(f.dataDir);
    assert.equal(r, true, '导入流程应照常尝试（返回 true）');
    /* 关键断言：import 目录绝不能被 rmSync 清掉 */
    assert.equal(fs.existsSync(f.src), true, 'import 目录必须保留');
    assert.equal(fs.existsSync(path.join(f.src, 'images', 'a.png')), true, '搬不动的图必须原样留在 import\\images');
    /* 搬得动的条目照常收编（保持既有语义） */
    assert.equal(fs.existsSync(path.join(f.src, 'alongside.db')), false, '旧库应已搬入数据目录');
    assert.equal(fs.readFileSync(path.join(f.dataDir, 'alongside.db'), 'utf8'), 'old-db-bytes');
    assert.equal(fs.existsSync(path.join(f.dataDir, 'images', 'b.png')), true, '搬得动的图照常收编');
    /* 错误框：数量准确 + 明示保留位置 + 请勿删除 */
    assert.equal(errorBoxes.length, 1, '应以错误框告知失败');
    assert.match(errorBoxes[0].content, /有 1 个文件未能搬入/);
    assert.match(errorBoxes[0].content, /已保留在 import\\/);
    assert.match(errorBoxes[0].content, /请勿删除/);
  } finally { f.close(); }
});

test('全部条目搬成功时：行为不变——import 目录被清空、不弹错误框', () => {
  const { adoptImportedData, errorBoxes } = loadAdoptWithMockElectron();
  const f = fixture();
  try {
    assert.equal(adoptImportedData(f.dataDir), true);
    assert.equal(fs.existsSync(f.src), false, '全部成功才清空 import 目录（保持既有语义）');
    assert.equal(fs.readFileSync(path.join(f.dataDir, 'images', 'a.png'), 'utf8'), 'image-a');
    assert.equal(fs.readFileSync(path.join(f.dataDir, '.alongside-token'), 'utf8'), 'old-token');
    assert.equal(errorBoxes.length, 0, '无失败时不得弹错误框');
  } finally { f.close(); }
});

test('非 images 条目搬不动时同样不得清空 import 目录（rmSync 门槛覆盖所有失败项）', () => {
  const { adoptImportedData, errorBoxes } = loadAdoptWithMockElectron();
  const f = fixture();
  try {
    fs.mkdirSync(path.join(f.dataDir, '.alongside-token')); /* 令牌目标位置被目录占用 → rename 必败 */
    assert.equal(adoptImportedData(f.dataDir), true);
    assert.equal(fs.existsSync(f.src), true, 'import 目录必须保留');
    assert.equal(fs.existsSync(path.join(f.src, '.alongside-token')), true, '搬不动的令牌必须留在 import\\');
    assert.equal(fs.existsSync(path.join(f.src, 'alongside.db')), false, '其余条目照常收编');
    assert.match(errorBoxes[0].content, /有 1 个文件未能搬入/);
  } finally { f.close(); }
});

test('H5（TASK-27）：alongside.db 本体搬不动时不得 rmSync 清空 import 目录——数据库绝不能被连带删掉', () => {
  if (process.platform === 'win32' || process.getuid() === 0) return; /* 权限法在 Windows/root 下不成立，跳过 */
  const { adoptImportedData, errorBoxes } = loadAdoptWithMockElectron();
  const f = fixture();
  try {
    /* 只让落点在数据目录根的条目搬不进去（含最要命的 alongside.db）：把数据目录根
       改成只读，renameSync 落点 EACCES；images 子目录不受影响照常搬成功——正是 H5
       报告的现场：修复前 :79 的无条件 rmSync 会把留在 import\ 里的旧库连同令牌一起
       删掉——不抛异常、不报错、用户数据只剩半套。 */
    fs.chmodSync(f.dataDir, 0o555);
    assert.equal(adoptImportedData(f.dataDir), null, '数据库搬不进去时必须返回失败，交给 boot 停止启动');
    assert.equal(fs.existsSync(path.join(f.src, 'alongside.db')), true, '旧库必须原样留在 import\\（H5 核心断言）');
    assert.equal(fs.readFileSync(path.join(f.src, 'alongside.db'), 'utf8'), 'old-db-bytes', '旧库内容必须完好');
    assert.equal(fs.existsSync(path.join(f.src, '.alongside-token')), true, '令牌同样必须保留');
    assert.equal(fs.existsSync(path.join(f.src, 'images', 'a.png')), true, '数据库失败时不得先搬图片');
    assert.equal(fs.existsSync(path.join(f.dataDir, 'images', 'a.png')), false, '数据目录不能留下半套导入');
    assert.equal(errorBoxes.length, 1, '只提示一次，不弹第二个“0 个文件”');
    assert.match(errorBoxes[0].content, /数据库未能搬入/);
    assert.match(errorBoxes[0].content, /已保留在 import\\/);
    assert.doesNotMatch(errorBoxes[0].content, /\\n/, '对话框不能出现字面反斜杠 n');
  } finally {
    fs.chmodSync(f.dataDir, 0o755); /* 恢复可写，否则 close() 清不掉 */
    f.close();
  }
});

test('images 目录本身读不可列时：按失败处理并保留 import 目录，不抛异常阻塞启动', () => {
  if (process.platform === 'win32' || process.getuid() === 0) return; /* 权限法在 Windows/root 下不成立，跳过 */
  const { adoptImportedData, errorBoxes } = loadAdoptWithMockElectron();
  const f = fixture();
  try {
    fs.chmodSync(path.join(f.src, 'images'), 0o000); /* readdirSync 将 EACCES */
    assert.doesNotThrow(() => adoptImportedData(f.dataDir), '读不到 images 目录不得让启动崩溃');
    assert.equal(fs.existsSync(f.src), true, 'import 目录必须保留');
    assert.match(errorBoxes[0].content, /未能搬入/);
  } finally {
    fs.chmodSync(path.join(f.src, 'images'), 0o755);
    f.close();
  }
});
