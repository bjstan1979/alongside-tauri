"use strict";
/* 密钥边界单测：模型配置的掩码、保留旧密钥、字段校验。
   这些是"API Key 绝不下发浏览器"与"空字符串表示保留旧值"两条安全契约的核心。
   它们闭包在 alongside-bridge-routes-companion.js 的安装函数里（依赖 db 上下文），
   所以用 testPure() 取回；此前只能靠起真实桥接的 E2E 间接覆盖（该文件行覆盖 28%）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const installRoutesCompanion = require("../../alongside-bridge-routes-companion.js");

const { maskModelConfig, preserveStoredSecrets, validateModelConfig, validatePreferences } = installRoutesCompanion.testPure();

test("maskModelConfig：所有密钥位都返回空串，只留 *_set 标记", () => {
  const masked = maskModelConfig({
    provider: "openai", base: "https://api.example/v1", model: "m",
    key: "sk-live-secret", tavilyKey: "tvly-secret", anysearchKey: "any-secret",
    compression: { enabled: true, provider: "openai", base: "https://s.example/v1", model: "s", key: "sk-summary-secret" },
  });
  assert.equal(masked.key, "");
  assert.equal(masked.tavilyKey, "");
  assert.equal(masked.anysearchKey, "");
  assert.equal(masked.compression.key, "");
  assert.equal(masked.key_set, true);
  assert.equal(masked.tavilyKey_set, true);
  assert.equal(masked.anysearchKey_set, true);
  assert.equal(masked.compression.key_set, true);
  /* 非密钥字段必须原样保留：设置页要靠它们还原表单。 */
  assert.equal(masked.provider, "openai");
  assert.equal(masked.base, "https://api.example/v1");
  assert.equal(masked.model, "m");
  assert.equal(masked.compression.model, "s");
  /* 整份响应里不允许出现任何明文密钥。 */
  const serialized = JSON.stringify(masked);
  for (const secret of ["sk-live-secret", "tvly-secret", "any-secret", "sk-summary-secret"])
    assert.doesNotMatch(serialized, new RegExp(secret), "明文密钥不得出现在掩码结果里：" + secret);
});

test("maskModelConfig：未配置的密钥位 key_set 为 false", () => {
  const masked = maskModelConfig({ provider: "openai", model: "m" });
  assert.equal(masked.key_set, false);
  assert.equal(masked.tavilyKey_set, false);
  assert.equal(masked.anysearchKey_set, false);
  assert.equal(masked.compression, undefined);
});

test("maskModelConfig：空字符串算未设置，空白不算已设置", () => {
  assert.equal(maskModelConfig({ key: "" }).key_set, false);
  /* 长度为 0 才算未设置；纯空格也算「有值」，因为它是用户显式输入的。 */
  assert.equal(maskModelConfig({ key: " " }).key_set, true);
});

test("maskModelConfig：compression 不是对象时不做掩码（避免把数组/字符串当配置）", () => {
  assert.equal(maskModelConfig({ compression: null }).compression, null, "null 不做掩码；由校验层确保它进不了配置表");
  const arrayCase = maskModelConfig({ compression: ["x"] });
  assert.deepEqual(arrayCase.compression, ["x"], "数组不是合法压缩配置，原样透传由校验层拒绝");
});

test("preserveStoredSecrets：空串或缺失表示保留旧密钥", () => {
  const existing = { key: "sk-old", tavilyKey: "tvly-old", anysearchKey: "any-old" };
  for (const incoming of ["", undefined]) {
    const merged = preserveStoredSecrets({ key: incoming, model: "m" }, existing);
    assert.equal(merged.key, "sk-old", "空/缺失必须保留旧 Key（" + JSON.stringify(incoming) + "）");
    assert.equal(merged.model, "m");
  }
  const noFields = preserveStoredSecrets({ model: "m" }, existing);
  assert.equal(noFields.key, "sk-old");
  assert.equal(noFields.tavilyKey, "tvly-old");
  assert.equal(noFields.anysearchKey, "any-old");
});

test("preserveStoredSecrets：null 显式清除密钥", () => {
  const merged = preserveStoredSecrets({ key: null, tavilyKey: null }, { key: "sk-old", tavilyKey: "tvly-old" });
  assert.equal(merged.key, undefined, "null 是显式清除，不是保留");
  assert.equal(merged.tavilyKey, undefined);
});

test("preserveStoredSecrets：新密钥覆盖旧值", () => {
  const merged = preserveStoredSecrets({ key: "sk-new" }, { key: "sk-old" });
  assert.equal(merged.key, "sk-new");
});

test("preserveStoredSecrets：没有旧密钥时不写入空字段", () => {
  const merged = preserveStoredSecrets({ key: "" }, {});
  assert.equal(merged.key, undefined, "旧库没有 Key 时空串不应变成显式空 Key");
});

test("preserveStoredSecrets：压缩模型密钥独立保留", () => {
  const existing = { compression: { enabled: true, key: "sk-summary-old", model: "s" } };
  const kept = preserveStoredSecrets({ compression: { enabled: true, key: "", model: "s2" } }, existing);
  assert.equal(kept.compression.key, "sk-summary-old");
  assert.equal(kept.compression.model, "s2", "非密钥字段以新值为准");

  const cleared = preserveStoredSecrets({ compression: { enabled: true, key: null } }, existing);
  assert.equal(cleared.compression.key, undefined);

  /* 整个 compression 缺失时沿用旧配置，避免「保存主模型」顺手清掉压缩模型凭据。 */
  const omitted = preserveStoredSecrets({ model: "m" }, existing);
  assert.deepEqual(omitted.compression, existing.compression);
});

test("preserveStoredSecrets：非法输入原样返回，由校验层报错", () => {
  for (const bad of [null, undefined, "text", 42, []])
    assert.equal(preserveStoredSecrets(bad, { key: "k" }), bad);
});

test("validateModelConfig：只接受白名单字段，超长/越界一律拒绝", () => {
  const ok = validateModelConfig({
    provider: "openai", base: "https://api.example/v1", key: "sk-x", model: "m",
    reasoning_effort: "high", timeoutMs: 60000, max_tokens: 4096,
    contextWindow: 128000, compactAtRatio: 0.8, compactBudget: 100000,
  });
  assert.equal(ok.provider, "openai");
  assert.equal(ok.timeoutMs, 60000);
  assert.equal(ok.compactAtRatio, 0.8);

  assert.throws(() => validateModelConfig(null), /config 必须是对象/);
  assert.throws(() => validateModelConfig([]), /config 必须是对象/);
  assert.throws(() => validateModelConfig({ provider: "removed-gemini-provider" }), /模型接入方式无效/);
  assert.throws(() => validateModelConfig({ reasoning_effort: "extreme" }), /思考等级无效/);
  assert.throws(() => validateModelConfig({ key: "x".repeat(8193) }), /字段无效/);
  assert.throws(() => validateModelConfig({ timeoutMs: 10 }), /字段无效/, "超时下限 1000ms");
  assert.throws(() => validateModelConfig({ contextWindow: 1000 }), /字段无效/, "上下文窗口下限 32k");
  assert.throws(() => validateModelConfig({ compactAtRatio: 0.2 }), /字段无效/, "压缩阈值下限 0.5");
  assert.throws(() => validateModelConfig({ compactAtRatio: 0.99 }), /字段无效/, "压缩阈值上限 0.95");
});

test("validateModelConfig：未在白名单里的字段被丢弃", () => {
  const result = validateModelConfig({ model: "m", injected: "evil", __proto__: "x" });
  assert.equal(result.model, "m");
  assert.equal(result.injected, undefined);
});

test("validateModelConfig：压缩配置必须显式 enabled，且递归校验", () => {
  assert.throws(() => validateModelConfig({ compression: {} }), /压缩模型配置无效/);
  assert.throws(() => validateModelConfig({ compression: { enabled: "yes" } }), /压缩模型配置无效/);
  assert.throws(() => validateModelConfig({ compression: { enabled: true, contextWindow: 5 } }), /字段无效/);
  const ok = validateModelConfig({ compression: { enabled: true, provider: "openai", model: "s", key: "k" } });
  assert.equal(ok.compression.enabled, true);
  assert.equal(ok.compression.model, "s");
  assert.equal(ok.compression.compression, undefined, "不允许无限递归");
});

test("validatePreferences：只接受已知键与合法值域", () => {
  assert.throws(() => validatePreferences(null), /patch 必须是对象/);
  assert.throws(() => validatePreferences([]), /patch 必须是对象/);
  assert.throws(() => validatePreferences({ theme: "neon" }), /无效/);
  assert.throws(() => validatePreferences({ fontsize: 99 }), /无效/);
  assert.throws(() => validatePreferences({ focus: "yes" }), /无效/);
  const ok = validatePreferences({ theme: "night", fontsize: 16, focus: true });
  assert.equal(ok.theme, "night");
  assert.equal(ok.fontsize, 16);
  assert.equal(ok.focus, true);
});

test("testPure 返回的函数集合稳定（防止有人删掉安全契约的测试入口）", () => {
  const pure = installRoutesCompanion.testPure();
  for (const name of ["maskModelConfig", "preserveStoredSecrets", "validateModelConfig", "validatePreferences"])
    assert.equal(typeof pure[name], "function", name + " 必须在单测入口里可用");
});
