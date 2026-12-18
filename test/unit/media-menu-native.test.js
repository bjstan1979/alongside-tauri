'use strict';
/* 桌面原生媒体右键菜单回归：
   回归背景——context-menu.js 曾在媒体分支引用其后才声明的 const menu（TDZ），
   async 处理器抛 ReferenceError 被静默吞掉 → 右键图片任何菜单都不弹，
   且 Linux 复现脚本因在 buildFromTemplate 层探测而假阳性通过。
   本测试在 node 内以 mock electron 驱动真实 installContextMenu：
   捕获执行必须返回媒体令牌 → 必须 popup，且弹的必须是媒体模板。 */
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

function loadWithMockElectron() {
  const popupCalls = [];
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        Menu: {
          buildFromTemplate: (template) => ({ template, popup: (opts) => popupCalls.push({ opts, template }) }),
        },
      };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve('../../electron/context-menu.js')];
    const { installContextMenu } = require('../../electron/context-menu.js');
    return { installContextMenu, popupCalls };
  } finally {
    Module._load = origLoad;
  }
}

const HEX32 = 'a'.repeat(32);

function fakeWindow(captureReturn) {
  const wc = new EventEmitter();
  wc.getURL = () => 'http://127.0.0.1:8789/alongside-notes.html';
  wc.isDestroyed = () => false;
  wc.executeJavaScript = async (expr) => {
    if (expr.includes('__alongsideMediaMenu')) return captureReturn;
    return null; /* selection / pageLinks 均无 */
  };
  return { webContents: wc, isDestroyed: () => false };
}

test('右键媒体块（capture 返回令牌）必须弹出菜单', async () => {
  const { installContextMenu, popupCalls } = loadWithMockElectron();
  const win = fakeWindow(HEX32);
  installContextMenu(win);
  win.webContents.emit('context-menu', {}, { x: 10, y: 20, editFlags: { canCopy: false }, isEditable: false });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(popupCalls.length, 1, '媒体分支必须恰好 popup 一次（TDZ 缺陷时为 0 且静默抛错）');
  const labels = popupCalls[0].template.map((item) => item.label || item.type);
  assert.deepStrictEqual(labels, ['复制', '剪切', 'separator', '上移', '下移', 'separator', '删除']);
});

test('右键非媒体（capture 返回 null）弹默认编辑菜单', async () => {
  const { installContextMenu, popupCalls } = loadWithMockElectron();
  const win = fakeWindow(null);
  installContextMenu(win);
  win.webContents.emit('context-menu', {}, { x: 1, y: 2, editFlags: { canCopy: true, canCut: false, canPaste: true, canSelectAll: true }, isEditable: false });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(popupCalls.length, 1);
  const labels = popupCalls[0].template.map((item) => item.label || item.type);
  assert.ok(labels.includes('全选'), '默认菜单应含全选');
  assert.ok(!labels.includes('上移'), '默认菜单不应含媒体动作');
});

test('编辑区右键把来路和双向链接分派到同一段落的不同动作', async () => {
  const { installContextMenu, popupCalls } = loadWithMockElectron();
  const win = fakeWindow(null), runs = [];
  win.webContents.executeJavaScript = async expr => {
    if (expr.includes('__alongsidePageLinksMenu?.capture')) return HEX32;
    if (expr.includes('__alongsidePageLinksMenu?.run')) runs.push(expr);
    return null;
  };
  installContextMenu(win);
  for (const [label, action] of [['查看这段的来路','history'],['插入双向链接…','link']]) {
    win.webContents.emit('context-menu', {}, { x: 1, y: 2, editFlags: {}, isEditable: true });
    await new Promise(resolve => setImmediate(resolve));
    const template = popupCalls.pop().template;
    template.find(item => item.label === label).click();
    assert.deepStrictEqual(runs.splice(0), [`window.__alongsidePageLinksMenu?.run("${HEX32}","${action}")`]);
  }
});
