const assert = require("node:assert/strict");
const test = require("node:test");
const { fitImageBox } = require("../../src/bn/docx-export.js");

test("fitImageBox：超大照片压进版心（图片 resize 修复）", () => {
  // 4000×3000 手机照片、无 previewWidth → 官方默认会以 4000px 塞入爆版面；现压到 620 宽
  assert.deepEqual(fitImageBox(4000, 3000, undefined), { width: 620, height: 465 });
  // 竖长图：宽没超但高超 900 → 按高缩
  assert.deepEqual(fitImageBox(400, 2000, undefined), { width: 180, height: 900 });
  // 小图不动
  assert.deepEqual(fitImageBox(300, 200, undefined), { width: 300, height: 200 });
  // previewWidth 优先但同样受版心约束（用户拖宽到 2000 的 4000×3000 图）
  assert.deepEqual(fitImageBox(4000, 3000, 2000), { width: 620, height: 465 });
  // previewWidth 小于版心：尊重用户选择
  assert.deepEqual(fitImageBox(4000, 3000, 320), { width: 320, height: 240 });
  // 超高上限的极端长图
  const tall = fitImageBox(600, 3000, undefined);
  assert.deepEqual(tall, { width: 180, height: 900 });
});
