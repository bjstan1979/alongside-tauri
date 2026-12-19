'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseModelFile } = require('../../counselor/ui/config.js');
const fixture = {
  base: 'https://example.invalid/v1',
  key: 'mock-1234',
  model: 'fixture',
  effort: 'high',
};
test('咨询师配置支持中文、英文、表格、标题、代码块', () => {
  for (const text of [
    '- **服务地址**：https://example.invalid/v1/\n- **密钥**：`mock-1234`\n- 模型：fixture\n- 思考等级：高',
    'OPENAI_BASE_URL=https://example.invalid/v1/chat/completions\nOPENAI_API_KEY=mock-1234\nMODEL_ID=fixture\nREASONING_EFFORT=high',
    '| 字段 | 内容 |\n|---|---|\n| API Base URL | https://example.invalid/v1 |\n| API Key | mock-1234 |\n| 模型名称 | fixture |\n| 推理等级 | 高 |',
    '## 接口地址\nhttps://example.invalid/v1\n## 密钥\nmock-1234\n## 模型\nfixture\n## 思考等级\n高',
    '```json\n' + JSON.stringify(fixture) + '\n```',
  ])
    assert.deepEqual(parseModelFile(text), fixture);
});
test('含冲突配置、不完整配置或不合适的地址，提示不含密钥', () => {
  const valid =
    'base_url: https://example.invalid/v1\napi_key: mock-1234\nmodel: fixture';
  for (const text of [
    valid + '\nmodel: another',
    valid.replace('https:', 'http:'),
    valid.replace('/v1', '/v1?key=mock-1234'),
    valid.split('\n').slice(0, 2).join('\n'),
  ]) {
    assert.throws(
      () => parseModelFile(text),
      (e) => !e.message.includes('mock-1234'),
    );
  }
});
