'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveConfig, modelCfg } = require('../_real-model-config');
const base = 'https://api.sudocode.chat/v1';

test('JSON and env config resolve without mutating parent env', () => {
  const before = Object.fromEntries(['ALONGSIDE_API_BASE', 'ALONGSIDE_API_KEY', 'ALONGSIDE_MODEL', 'ALONGSIDE_TEST_MODEL'].map(k => [k, process.env[k]]));
  assert.deepEqual(resolveConfig({ ALONGSIDE_API_BASE: base, ALONGSIDE_API_KEY: 'secret' }), { base, key: 'secret', model: 'gpt-6.1-sol' });
  assert.deepEqual(resolveConfig({ ALONGSIDE_TEST_MODEL: JSON.stringify({ base, key: 'json-key' }) }), { base, key: 'json-key', model: 'gpt-6.1-sol' });
  assert.deepEqual(Object.fromEntries(Object.keys(before).map(k => [k, process.env[k]])), before);
});

test('deprecated GLM is rejected case-insensitively and errors redact values', () => {
  for(const env of [{ ALONGSIDE_API_BASE: base, ALONGSIDE_API_KEY: 'secret', ALONGSIDE_MODEL: ' GLM-5.3-FLASH ' }, { ALONGSIDE_TEST_MODEL: JSON.stringify({ base, key: 'secret', model: 'glm-5.3-flash' }) }]){
    assert.throws(() => resolveConfig(env), e => e.code === 'ALONGSIDE_REAL_MODEL_DEPRECATED' && !e.message.includes('secret') && !e.message.includes(base));
  }
});

test('URL credentials, queries, and fragments are rejected without echoing values', () => {
  for(const suffix of ['?token=query-secret', '#fragment-secret', '?', '#']){
    for(const env of [{ ALONGSIDE_API_BASE: base + suffix, ALONGSIDE_API_KEY: 'key-secret' }, { ALONGSIDE_TEST_MODEL: JSON.stringify({ base: base + suffix, key: 'key-secret' }) }]){
      assert.throws(() => resolveConfig(env), e => e.code === 'ALONGSIDE_REAL_CONFIG_INVALID' && ![base, 'query-secret', 'fragment-secret', 'key-secret'].some(value => e.message.includes(value)));
    }
  }
  assert.throws(() => resolveConfig({ ALONGSIDE_API_BASE: 'https://user-secret:password-secret@api.example/v1', ALONGSIDE_API_KEY: 'key-secret' }), e => e.code === 'ALONGSIDE_REAL_CONFIG_INVALID' && !['user-secret', 'password-secret', 'key-secret'].some(value => e.message.includes(value)));
});

test('malformed, empty, and file config are handled strictly', () => {
  assert.throws(() => resolveConfig({ ALONGSIDE_TEST_MODEL: '{bad' }), /valid JSON/);
  assert.equal(resolveConfig({}), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-config-'));
  const file = path.join(dir, 'test.env');
  fs.writeFileSync(file, `export ALONGSIDE_API_BASE="${base}"\nexport ALONGSIDE_API_KEY="file-key"\n`, { mode: 0o600 });
  assert.deepEqual(modelCfg({}, file), { base, key: 'file-key', model: 'gpt-6.1-sol' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ChatGPT OAuth default needs no browser secrets and explicit API config stays independent', t => {
  const {realBridgeArgs} = require('../_real-model-config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alongside-test-provider-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'test.env');
  fs.writeFileSync(file,'export ALONGSIDE_TEST_PROVIDER=openai-oauth\n',{mode:0o600});
  const oauth = modelCfg({},file);
  assert.deepEqual(oauth,{provider:'openai-oauth',model:'gpt-6.1-sol'});
  assert.deepEqual(realBridgeArgs(oauth),['--require',require.resolve('../_codex-oauth')]);
  assert.deepEqual(realBridgeArgs(null),[]);
  const api = modelCfg({ALONGSIDE_API_BASE:base,ALONGSIDE_API_KEY:'key'},file);
  assert.deepEqual(api,{base,key:'key',model:'gpt-6.1-sol'});
  assert.deepEqual(realBridgeArgs(api),[]);
  assert.throws(()=>resolveConfig({ALONGSIDE_TEST_PROVIDER:'openai-oauth', ALONGSIDE_API_KEY:'secret'}), /cannot be combined/);
});
