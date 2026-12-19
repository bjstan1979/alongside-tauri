'use strict';
// Interpret Markdown as inert text, never render it or fetch referenced links.
function parseModelFile(text) {
  const fields = {
    base: [
      'base',
      'url',
      'baseurl',
      'apibase',
      'apibaseurl',
      '接口url',
      '服务端点',
      'api端点',
      'api接口地址',
      'api接口',
      '接口',
      '服务url',
      'apiurl',
      'endpoint',
      'openaiapibase',
      'openaibaseurl',
      '接口地址',
      '接口基础地址',
      '服务地址',
      '基础地址',
      'api地址',
      'api基础地址',
      '请求地址',
    ],
    key: [
      'apikey',
      'key',
      'openaiapikey',
      '密钥',
      '密匙',
      'api密钥',
      '令牌',
      'token',
      'authorization',
    ],
    model: [
      'model',
      'modelid',
      'modelname',
      'openaimodel',
      '模型',
      '模型名',
      '模型名称',
      '模型id',
      '默认模型',
      '模型标识',
      'model名称',
      '模型编号',
    ],
    effort: ['reasoningeffort', 'effort', '思考等级', '推理等级'],
  };
  const labels = {
    base: '服务地址',
    model: '模型名称',
    key: '密钥',
    effort: '思考等级',
  };
  const result = {};
  function identify(label) {
    const normalized = label.toLowerCase().replace(/[\s_.*#`"'\-]/g, '');
    return Object.keys(fields).find((k) => fields[k].includes(normalized));
  }
  function add(label, value) {
    const field = identify(label);
    if (!field || typeof value !== 'string') return;
    let v = value
      .trim()
      .replace(/^\*\*|\*\*$/g, '')
      .trim()
      .replace(/,\s*$/, '')
      .replace(/^([`'"])(.*)\1$/, '$2')
      .trim();
    if (!v) return;
    if (field === 'key') v = v.replace(/^Bearer\s+/i, '');
    if (field === 'base') {
      const link = v.match(/^\[.*?\]\((https:\/\/[^\s)]+)\)$/);
      v = (link?.[1] || v)
        .replace(/^<|>$/g, '')
        .replace(/\/+$/, '')
        .replace(/\/chat\/completions$/i, '');
    }
    if (result[field] && result[field] !== v)
      throw Error(
        '文件里有多个' + labels[field] + '，请每份文件只放一套配置。',
      );
    result[field] = v;
  }
  const source = text.replace(/^\uFEFF/, '').replace(/\r/g, '');
  const blocks = Array.from(
    source.matchAll(/```(?:json)?\s*\n([^]*?)\n```/gi),
    (m) => m[1],
  );
  for (const body of [source, ...blocks]) {
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      continue;
    }
    if (data && typeof data === 'object')
      for (const [k, v] of Object.entries(data)) add(k, v);
  }
  let heading = '';
  for (let line of source.split('\n')) {
    line = line
      .trim()
      .replace(/^[-+*>]\s+/, '')
      .replace(/^export\s+/, '');
    if (!line || line.startsWith('```')) continue;
    const label = line.replace(/[:：]$/, '');
    if (identify(label)) {
      heading = label;
      continue;
    }
    if (heading) {
      if (!identify(line.split(/[:：=]/)[0])) {
        add(heading, line);
        heading = '';
        continue;
      }
      heading = '';
    }
    if (line.startsWith('|')) {
      const parts = line.split('|');
      add(parts[1], parts[2]);
      continue;
    }
    const m = line.match(/^([^:：=]{1,60})\s*[:：=]\s*(.+)$/);
    if (m) add(m[1], m[2]);
  }
  const missing = ['base', 'key', 'model'].filter((k) => !result[k]);
  if (missing.length)
    throw Error(
      '没有找到' +
        missing.map((k) => labels[k]).join('、') +
        '。请检查文件或使用示例格式。',
    );
  let address;
  try {
    address = new URL(result.base);
  } catch {
    throw Error('服务地址不完整，请检查文件。');
  }
  if (
    address.protocol !== 'https:' ||
    address.username ||
    address.password ||
    address.search ||
    address.hash ||
    result.base.includes(result.key)
  )
    throw Error('请使用独立的 HTTPS 服务地址，密钥另起一行。');
  if (
    !/^[!-~]{4,4096}$/.test(result.key) ||
    /^(?:\$|<|\*|your[_-]|replace[_-])/i.test(result.key)
  )
    throw Error('请在文件中填入有效的密钥。');
  if (
    result.model.length > 150 ||
    /\s|^sk-/i.test(result.model) ||
    result.model.includes(result.key)
  )
    throw Error('请检查文件里的模型名称。');
  const level =
    { 默认: '', 低: 'low', 中: 'medium', 高: 'high', default: '' }[
      result.effort
    ] ?? (result.effort || '').toLowerCase();
  if (!['', 'low', 'medium', 'high'].includes(level))
    throw Error('思考等级应为默认、低、中或高。');
  return {
    base: address.href.replace(/\/+$/, ''),
    key: result.key,
    model: result.model,
    effort: level,
  };
}
if (typeof module !== 'undefined') module.exports = { parseModelFile };
