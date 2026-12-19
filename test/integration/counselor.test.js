'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs/promises');
const url = pathToFileURL(
  process.env.COUNSELOR_HTML ||
    require.resolve('../../counselor/ui/index.html'),
).href;
const password = 'demo-only-1234';
test('咨询师独立工作台 · 速记、版本回退、反思、隔离、锁定与跨环境恢复', async () => {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
  });
  const errors = [];
  async function open() {
    const p = await browser.newPage();
    p.setDefaultTimeout(4500);
    p.on('pageerror', (error) => errors.push(error.message));
    p.on('request', (r) => {
      if (!r.url().startsWith('file:')) errors.push(r.url());
    });
    await p.goto(url);
    return p;
  }
  async function enter(p) {
    await p.fill('#pass', password);
    if (await p.locator('#repeat').count()) await p.fill('#repeat', password);
    await p.click('form button.primary');
    await p.waitForSelector('.rail');
  }
  async function add(p, code) {
    await p.fill('.rail input', code);
    await p.click('.rail form button');
  }
  try {
    const p = await open();
    await enter(p);
    await add(p, 'ZED017');
    await p.click('[data-tab="会谈"]');
    await p.fill('#quick', '虚构速记');
    await p.click('#star');
    await p.click('#back');
    assert.match(await p.inputValue('#quick'), /虚构速记★/);
    await p.selectOption('select', '自定义');
    await p.fill('#template', '示例模板');
    await p.click('#insert');
    assert.equal(await p.inputValue('#note'), '示例模板');
    await p.fill('#summary', '示例摘要</p><script>');
    await p.fill('#follow', '上次跟进');
    await p.click('[data-tab="个人反思"]');
    await p.fill('#reflection', '反思不得显示');
    await p.click('[data-tab="记录"]');
    await p.click('#finish');
    assert.ok(await p.isDisabled('#finish'));
    assert.ok(await p.locator('#note').isEditable());
    assert.ok(await p.isVisible('#askNote'));
    await p.fill('#note', '第二版内容');
    await p.click('#finish');
    await p.fill('#summary', '回退前的摘要');
    await p.click('[data-tab="会谈"]');
    await p.fill('#quick', '改过的速记');
    await p.click('#back');
    const restore = async (n) => {
      await p.click('#history');
      const row = p
        .locator('#versionList details')
        .filter({ has: p.locator('[data-restore="' + n + '"]') });
      await row.locator('summary').click();
      await row.locator('h3').first().waitFor();
      await row.locator('button').click();
    };
    await restore(1);
    assert.equal(await p.inputValue('#note'), '示例模板');
    assert.equal(await p.inputValue('#quick'), '虚构速记★ ');
    assert.match(await p.innerText('#versionMessage'), /第 3 版/);
    await restore(3);
    assert.equal(await p.inputValue('#summary'), '回退前的摘要');
    assert.equal(await p.inputValue('#quick'), '改过的速记');
    await restore(1);
    await p.click('#body > details > summary');
    await p.fill('#addition', '补充记录');
    await p.click('#append');
    await p.click('#finish');
    assert.match(await p.innerText('#versionLabel'), /第 4 版/);
    await p.fill('#note', '未存版本的编辑');
    await p.click('[data-tab="督导准备"]');
    await p.check('[name=meeting]');
    await p.check('[name=part][value=note]');
    await p.click('#prepare');
    assert.match(await p.inputValue('#proposed'), /示例模板/);
    await p.click('[data-tab="记录"]');
    await restore(4);
    assert.match(await p.innerText('#body'), /补充记录/);
    await p.click('#new');
    assert.match(await p.innerText('aside'), /示例摘要<\/p><script>/);
    assert.doesNotMatch(await p.innerText('aside'), /反思不得显示/);
    await p.click('#source');
    assert.match(await p.innerText('#body'), /补充记录/);
    await p.click('[data-tab="概念化"]');
    await p.fill('#idea', '假设甲');
    await p.fill('#reason', '初访观察');
    await p.click('#publish');
    await p.click('#reuse');
    assert.equal(await p.inputValue('#idea'), '假设甲');
    await p.fill('#idea', '假设乙');
    await p.fill('#reason', '新增反例');
    await p.click('#publish');
    assert.match(await p.innerText('#body'), /上一版的理解/);
    await p.click('[data-tab="主题回顾"]');
    await p.fill('#terms', '补充记录 反思不得显示 虚构速记');
    assert.match(await p.innerText('#hits'), /补充记录/);
    assert.doesNotMatch(await p.innerText('#hits'), /反思不得显示|虚构速记/);
    await p.click('#hits button');
    await p.click('[data-tab="督导准备"]');
    await p.check('[name=meeting]');
    await p.check('[name=part][value=note]');
    await p.click('#prepare');
    assert.equal(await p.inputValue('#packet'), '');
    await p.click('#adopt');
    await p.fill('#question', '考试学校');
    assert.ok(await p.isEnabled('#export'));
    const exported = p.waitForEvent('download');
    await p.click('#export');
    const plain = await fs.readFile(await (await exported).path(), 'utf8');
    assert.match(plain, /示例模板/);
    assert.doesNotMatch(plain, /ZED017|虚构速记|反思不得显示|上次跟进|假设乙/);
    await p.click('[data-tab="个人反思"]');
    await p.evaluate(() => {
      window.__TAURI__ = {
        core: {
          invoke: (command, args) =>
            command === 'discover_models'
              ? [{ model: 'mock', port: 11434 }]
              : new Promise((r) => {
                  window.selectedText = args.excerpt;
                  window.complete = r;
                }),
        },
      };
    });

    await p.click('#chooseModel');
    await p.click('#useLocal');
    await p.locator('#reflection').evaluate((el) => el.setSelectionRange(0, 2));
    await p.click('#ask');
    await p.click('#sendMaterial');
    await p.waitForFunction(() => !!window.selectedText);
    assert.equal(await p.evaluate(() => window.selectedText), '反思');
    await add(p, 'A018');
    await p.evaluate(() => window.complete('迟到回复'));
    await p.click('[data-tab="主题回顾"]');
    await p.fill('#terms', '补充记录');
    assert.match(await p.innerText('#hits'), /匹配 0/);
    await p.click('[data-tab="督导准备"]');
    assert.equal(await p.inputValue('#packet'), '');
    assert.doesNotMatch(await p.innerText('aside'), /上次跟进/);
    await p.click('[data-tab="个人反思"]');
    assert.equal(await p.inputValue('#reflection'), '');
    assert.doesNotMatch(await p.innerText('#dialogue'), /迟到回复/);
    await p.keyboard.press('Escape');
    await p.waitForSelector('#pass');
    assert.doesNotMatch(await p.content(), /ZED017|反思不得显示/);
    await p.reload();
    await p.fill('#pass', 'wrong-secret');
    await p.click('form button.primary');
    await p.waitForSelector('.error:not(:empty)');
    await enter(p);
    const download = p.waitForEvent('download');
    await p.click('#backup');
    const path = await (await download).path();
    const raw = await fs.readFile(path, 'utf8');
    assert.doesNotMatch(raw, /ZED017|上次跟进|示例模板|反思不得显示/);
    const restored = await open();
    await restored.setInputFiles('#file', path);
    await enter(restored);
    await restored.click('[data-case="1"]');
    assert.match(await restored.innerText('aside'), /上次跟进/);
    for (const width of [1250, 390]) {
      await restored.setViewportSize({ width, height: 840 });
      assert.ok(
        await restored.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (process.env.COUNSELOR_SHOTS)
        await restored.screenshot({
          path: process.env.COUNSELOR_SHOTS + '/' + width + '.png',
          fullPage: true,
        });
    }
    await restored.click('[data-case="1"]');
    await restored.click('aside summary');
    await restored.click('#source');
    assert.match(await restored.innerText('#versionLabel'), /第 4 版/);
    assert.match(await restored.innerText('#history'), /5/);
    await restored.click('[data-tab="个人反思"]');
    assert.equal(await restored.inputValue('#reflection'), '反思不得显示');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('导入模型、直接整理与撤销、跨会谈回顾及恢复', async () => {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
  });
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(4000);
    await p.addInitScript(() => {
      window.requests = [];
      window.disk = null;
      window.__TAURI__ = {
        core: {
          invoke: async (command, args) => {
            if (command === 'discover_models') return [];
            if (command === 'configure_api') {
              window.imported = args;
              return;
            }
            if (command === 'login_start') {
              window.started = 1;
              return;
            }
            if (command === 'login_status')
              return !window.started
                ? '未登录'
                : window.started++ === 1
                  ? '登录中'
                  : '已登录';
            if (command === 'private_read')
              return { revision: null, raw: window.disk };
            if (command === 'private_write') {
              window.disk = args.raw;
              return 'revision';
            }
            if (command === 'private_backup') {
              window.backupFile = args.raw;
              return true;
            }
            if (command === 'local_assist') {
              window.requests.push(args);
              return args.provider === 'api'
                ? '```json\n{"note":"草稿","summary":"主题一","follow":"下次一","sources":{"note":"小林","summary":"未发送的引用"}}\n```'
                : '演示回复';
            }
            if (command === 'forget_credentials') return;
            throw Error(command);
          },
        },
      };
    });
    await p.goto(url);
    await p.click('#private');
    const enter = async () => {
      await p.fill('#pass', password);
      if (await p.locator('#repeat').count()) await p.fill('#repeat', password);
      await p.click('form [type=submit]');
      await p.waitForSelector('.rail');
    };
    await enter();
    await p.fill('.rail form input:first-child', 'EX123');
    await p.press('#caseName', 'Enter');
    assert.equal(await p.locator('[data-session]').count(), 1);
    assert.ok(
      await p.locator('#note').evaluate((n) => n === document.activeElement),
    );
    assert.doesNotMatch(await p.content(), /凭据编号|留存复核|确认发送/);
    await p.fill('#note', '不能自动发送的正文');
    await p.click('[data-tab="会谈"]');
    await p.fill('#quick', '小林 12345678');
    await p.click('#finishQuick');
    await p.click('#dismiss');
    assert.equal(await p.evaluate(() => window.requests.length), 0);
    await p.click('#ask');
    await p.click('[data-method=api]');
    await p.setInputFiles('#importMd', {
      name: 'service.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        '服务地址：https://fixture.invalid/v1\nAPI Key: test-fixture-123\n模型：fixture\n思考等级：高',
      ),
    });
    await p.waitForSelector('#useApi');
    assert.doesNotMatch(await p.innerText('#mdReview'), /test-fixture-123/);
    assert.equal(await p.evaluate(() => window.imported), undefined);
    await p.click('#useApi');
    assert.equal(
      await p.evaluate(() => window.imported.key),
      'test-fixture-123',
    );
    assert.equal(await p.inputValue('#material'), '小林 12345678');
    assert.equal(await p.evaluate(() => window.requests.length), 0);
    await p.fill('#material', '小林 已删减');
    await p.click('#sendMaterial');
    await p.waitForSelector('#proposal textarea');
    assert.equal(await p.textContent('[data-draft-card=note] mark'), '小林');
    assert.doesNotMatch(await p.innerHTML('#proposal'), /12345678|未发送的引用/);
    const [req] = await p.evaluate(() => window.requests);
    assert.equal(req.provider, 'api');
    assert.equal(req.excerpt, '小林 已删减');
    assert.doesNotMatch(JSON.stringify(req), /不能自动发送的正文|EX123/);
    assert.equal(await p.inputValue('#note'), '不能自动发送的正文');
    await p.fill('#suggest-note', '编辑过的草稿');
    await p.click('#accept');
    assert.equal(
      await p.inputValue('#note'),
      '不能自动发送的正文\n\n编辑过的草稿',
    );
    assert.equal(await p.inputValue('#summary'), '主题一');
    assert.match(await p.innerText('aside'), /下次一/);
    await p.click('#undoDraft');
    assert.equal(await p.inputValue('#note'), '不能自动发送的正文');
    assert.equal(await p.inputValue('#follow'), '');
    assert.equal(await p.inputValue('#quick'), '小林 12345678');
    assert.equal(req.effort, 'high');
    assert.doesNotMatch(JSON.stringify(req), /test-fixture-123/);
    await p.click('#chooseModel');
    await p.click('[data-method=chatgpt]');
    assert.doesNotMatch(await p.innerText('#modelPane'), /回调|授权码/);
    await p.click('#login');
    await p.waitForSelector('#modelDialog', { state: 'detached' });
    assert.match(await p.innerText('#chooseModel'), /ChatGPT/);

    await p.click('#finish');
    await p.click('#askNote');
    await p.click('#cancelSend');
    assert.equal(await p.evaluate(() => window.requests.length), 1);
    await p.click('#askNote');
    await p.click('#sendMaterial');
    await p.waitForFunction(() => window.requests.length === 2);
    assert.equal(
      await p.evaluate(() => window.requests[1].excerpt),
      '不能自动发送的正文',
    );
    assert.equal(
      await p.evaluate(() => window.requests[1].provider),
      'chatgpt',
    );
    await p.waitForFunction(
      () => document.querySelector('#suggest-note')?.value === '演示回复',
    );
    await p.click('#accept');
    assert.match(await p.inputValue('#note'), /演示回复/);
    assert.ok(await p.isEnabled('#finish'));
    await p.click('#undoDraft');
    assert.ok(await p.isDisabled('#finish'));
    await p.fill('#summary', '主题一');
    await p.click('#new');
    await p.fill('#follow', '跟进二');
    await p.click('#recap');
    await p.click('#sendMaterial');
    await p.waitForFunction(() => window.requests.length === 3);
    const review = await p.evaluate(() => window.requests[2]);
    assert.equal(review.mode, 'review');
    assert.match(review.excerpt, /主题一[\s\S]*跟进二/);
    assert.doesNotMatch(review.excerpt, /12345678|不能自动发送/);
    await p.click('#backup');
    await p.waitForFunction(() => !!window.backupFile);
    const backup = await p.evaluate(() => window.backupFile);
    assert.doesNotMatch(backup, /EX123|12345678/);
    await p.click('#caseAdmin > summary');
    await p.click('#erase');
    await p.click('#erase');
    assert.equal(await p.locator('[data-case]').count(), 0);
    await p.click('#lock');
    await p.waitForSelector('#restoreText', { state: 'attached' });
    await p.fill('#pass', password);
    await p.click('.gate details > summary');
    await p.fill('#restoreText', '恢复');
    const original = await p.evaluate(() => window.disk);
    const malformed = JSON.parse(backup);
    malformed.payload =
      (malformed.payload.startsWith('A') ? 'B' : 'A') +
      malformed.payload.slice(1);
    for (const data of [JSON.stringify(malformed), backup]) {
      await p.setInputFiles('#file', {
        name: 'copy.json',
        mimeType: 'application/json',
        buffer: Buffer.from(data),
      });
      await p.click('#restore');
      if (data === backup) {
        await p.waitForSelector('#applyRecovery');
        assert.equal(await p.evaluate(() => window.disk), original);
        await p.click('#applyRecovery');
      } else {
        await p.waitForSelector('.gate .error:not(:empty)');
        assert.equal(await p.evaluate(() => window.disk), original);
      }
    }
    await p.waitForSelector('#note');
    await p.click('[data-session="0"]');
    assert.equal(await p.inputValue('#note'), '不能自动发送的正文');
  } finally {
    await browser.close();
  }
});

test('旧个案改名、重名区分、昵称查找和原记录保留', async () => {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
  });
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(4000);
    await p.goto(url);
    await p.evaluate(async (password) => {
      const { seal } = await vault.open(password, null);
      const id = crypto.randomUUID();
      const data = {
        cases: [
          {
            code: 'A017',
            goal: '目标',
            sessions: [
              {
                id,
                date: '2026-01-01',
                quick: '',
                summary: '',
                follow: '',
                note: '原记录',
                final: true,
                additions: [],
              },
            ],
          },
        ],
        reflections: { [id]: '原反思' },
        template: '',
      };
      localStorage.setItem(
        'alongside.counselor.v1',
        await seal(JSON.stringify(data)),
      );
    }, password);
    async function reopen() {
      await p.reload();
      await p.fill('#pass', password);
      await p.click('form button.primary');
      await p.waitForSelector('#currentName');
    }
    await reopen();
    assert.equal(await p.textContent('#currentName'), 'A017');
    assert.match(await p.innerText('#versionLabel'), /第 1 版/);
    assert.ok(await p.isVisible('#ask'));
    await p.fill('#note', '在旧版定稿上修改');
    await p.click('#finish');
    await p.click('#history');
    await p.click('#versionList details:last-child summary');
    await p.click('[data-restore="1"]');
    assert.equal(await p.inputValue('#note'), '原记录');
    await p.click('#rename');
    await p.fill('#renameInput', ' 小林[周三] ');
    await p.click('#renamePanel button.primary');
    assert.equal(await p.textContent('#currentName'), '小林[周三]');
    await p.click('[data-tab="督导准备"]');
    await p.fill('#packet', '小林[周三]');
    assert.ok(await p.isEnabled('#export'));
    await p.fill('#caseName', '小林[周三]');
    await p.click('.rail form button');
    assert.match(await p.textContent('.rail .error'), /同名/);
    await p.fill('#caseName', 'Mia 林');
    await p.click('.rail form button');
    await p.fill('#caseSearch', 'mia');
    assert.equal(await p.locator('[data-case]:visible').count(), 1);
    await p.fill('#caseSearch', '周三');
    await p.click('[data-case]:visible');
    assert.equal(await p.inputValue('#note'), '原记录');
    await p.click('#lock');
    await p.waitForSelector('#pass');
    await reopen();
    await p.click('[data-case="1"]');
    assert.equal(await p.textContent('#currentName'), '小林[周三]');
    await p.click('[data-tab="个人反思"]');
    assert.equal(await p.inputValue('#reflection'), '原反思');
  } finally {
    await browser.close();
  }
});


test('引导回忆、逐项留用退回、概念化双轨滑块与反例回查', async () => {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
  });
  const errors = [];
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(4500);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(url);
    await p.fill('#pass', password);
    if (await p.locator('#repeat').count()) await p.fill('#repeat', password);
    await p.click('form button.primary');
    await p.waitForSelector('.rail');
    await p.fill('.rail input', '林默');
    await p.click('.rail form button');
    // 1. 引导回忆 -> 生成可审阅草稿 -> 单处留用与退回
    await p.click('#startRecall');
    await p.locator('.recall-q').waitFor();
    await p.fill('#recallAnswer', '但是今天TA主动拒绝了同事的临时加活，状态比上次松弛。');
    await p.click('#recallNext');
    await p.fill('#recallAnswer', '下次一起看看拒绝之后的愧疚感怎么处理。');
    await p.click('#recallNext');
    await p.click('#recallApply');
    await p.locator('.draft-card .draft-source').first().waitFor();
    await p.click('[data-keep="note"]');
    assert.match(await p.inputValue('#note'), /主动拒绝了同事/);
    await p.click('[data-undo=note]');
    assert.equal(await p.inputValue('#note'), '');
    await p.click('[data-keep=note]');
    await p.fill('#suggest-summary', '');
    await p.click('[data-keep=summary]');
    assert.match(await p.innerText('[data-draft-card=summary]'), /内容为空/);
    assert.equal(await p.locator('[data-undo=summary]').count(), 0);
    await p.click('[data-reject="summary"]');
    await p.click('#discard');
    await p.click('[data-undo=note]');
    assert.equal(await p.inputValue('#note'), '');
    await p.fill('#note', '但是今天TA主动拒绝了同事的临时加活');
    assert.equal(await p.inputValue('#summary'), '');
    // 2. 概念化双轨滑块 + 反例回查
    await p.click('[data-tab="概念化"]');
    await p.fill('#idea', 'TA 总是难以拒绝他人');
    await p.fill('#reason', '初访印象');
    await p.click('#publish');
    await p.click('#findCounterLocal');
    await p.locator('[data-add-counter="0"]').click();
    assert.match(await p.inputValue('#counter'), /主动拒绝了同事/);
    await p.fill('#idea', 'TA 已开始尝试设立边界');
    await p.fill('#reason', '第 1 次出现反例');
    await p.click('#publish');
    await p.locator('.concept-scrubber').waitFor();
    await p.click('#cPrev');
    assert.match(await p.locator('.concept-dual').innerText(), /总是难以拒绝他人/);
    await p.click('[data-tab="主题回顾"]');
    await p.click('#timeline summary');
    await p.waitForSelector('#timeline [data-source]');
    assert.match(await p.innerText('#timeline'), /难以拒绝他人[\s\S]*开始尝试设立边界/);
    await p.click('#timeline [data-source]');
    assert.match(await p.inputValue('#note'), /主动拒绝/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('个案理解按会谈复核，原文与推测分开，撤销和版本回看不污染原记录', async () => {
  const browser = await chromium.launch({executablePath:'/usr/bin/google-chrome'});
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(url);
    await p.fill('#pass', password);
    await p.fill('#repeat', password);
    await p.click('form button.primary');
    await p.fill('#caseName','虚构案例');
    await p.click('.rail form button');
    await p.fill('#note','答应主管代班');
    await p.click('[data-tab="个人反思"]');
    await p.fill('#reflection','不应发送的私人反思');
    await p.click('[data-tab="概念化"]');
    await p.fill('#idea','从不拒绝代班');
    await p.fill('#reason','早期观察');
    await p.click('#publish');
    await p.click('#new');
    await p.fill('#note','我想过答应，后来这次拒绝了同事\n不发送这一行');
    await p.click('[data-tab="概念化"]');
    await p.evaluate(() => {
      window.calls = [];
      window.__TAURI__ = {core:{invoke:async (cmd,args) => {
        if (cmd === 'discover_models') return [{model:'fixture',port:11434}];
        if (cmd !== 'local_assist') return;
        window.calls.push(args);
        return JSON.stringify({
          items:[{id:'S1L1',side:'支持',why:'主管场景'},{id:'S2L1',side:'反例',why:'只适用于本次，不能概括为永久改变'}],
          decision:'收窄',idea:'目前只在主管情境下观察到答应',reason:'出现一次例外',
          alternative:'可能与对象有关',question:'两次有什么不同？',refs:['S1L1','S2L1'],
        });
      }}};
    });
    await p.click('#findCounterAI');
    await p.click('#useLocal');
    const material = await p.inputValue('#material');
    assert.match(material,/早期观察/);
    assert.doesNotMatch(material,/私人反思|虚构案例/);
    await p.fill('#material',material.replace('答应','拒绝'));
    assert.ok(await p.isDisabled('#sendMaterial'));
    await p.fill('#material',material.split('\n').slice(0,-1).join('\n'));
    await p.click('#sendMaterial');
    await p.waitForSelector('#adoptReview');
    assert.doesNotMatch(await p.evaluate(()=>window.calls[0].excerpt),/不发送这一行/);
    assert.equal(await p.inputValue('#idea'),'');
    assert.ok(await p.isDisabled('#adoptReview'));
    assert.ok(await p.isDisabled('[data-evidence="1"]'));
    await p.click('[data-dismiss-ref="1"]');
    await p.click('#findCounterAI');
    await p.click('#sendMaterial');
    await p.waitForSelector('.review-result');
    assert.match(await p.innerText('#counterHits'), /沿用核对结果/);
    assert.equal(await p.locator('#adoptReview').count(),0);
    assert.equal(await p.locator('[data-evidence="1"]').count(),0);
    await p.click('#corrections summary');
    await p.click('#ruleList button');
    await p.click('#findCounterAI');
    await p.click('#sendMaterial');
    await p.check('[data-verify="1"]');
    await p.click('[data-evidence="1"]');
    assert.match(await p.inputValue('#counter'),/我想过答应，后来这次拒绝了同事/);
    assert.doesNotMatch(await p.inputValue('#counter'),/永久改变/);
    await p.click('#adoptReview');
    assert.match(await p.inputValue('#idea'),/主管情境/);
    await p.click('#adoptReview');
    assert.equal(await p.inputValue('#idea'),'');
    await p.click('#findCounterAI');
    await p.click('#sendMaterial');
    await p.check('[data-verify="1"]');
    await p.click('#adoptReview');
    await p.click('#publish');
    await p.click('[data-tab="记录"]');
    assert.equal(await p.inputValue('#note'),'我想过答应，后来这次拒绝了同事\n不发送这一行');
    await p.fill('#note','更正：当时只是演练');
    await p.click('#lock');
    await p.fill('#pass',password);
    await p.click('form button.primary');
    await p.click('[data-tab="概念化"]');
    await p.click('#conceptDualHost summary');
    assert.match(await p.innerText('#conceptDualHost .review-basis'),/我想过答应，后来这次拒绝了同事/);
    await p.click('#cPrev');
    assert.match(await p.innerText('.concept-dual'),/从不拒绝代班/);
    await p.click('[data-session="0"]');
    await p.click('[data-tab="概念化"]');
    assert.doesNotMatch(await p.evaluate(()=>caseReview.prepare(active.sessions.slice(0,1),'假设').excerpt),/演练/);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

test('持续理解 · 跟进、撤回、排除、独立对照与加密重开', async () => {
  const browser = await chromium.launch({executablePath:'/usr/bin/google-chrome'});
  try {
    const p = await browser.newPage({viewport:{width:1050,height:820}});
    p.setDefaultTimeout(5500);
    const errors=[];
    p.on('pageerror', e=>errors.push(e.message));
    await p.goto(url);
    async function unlock() {
      await p.fill('#pass', password);
      if (await p.locator('#repeat').count()) await p.fill('#repeat',password);
      await p.click('form button.primary');
      await p.waitForSelector('.rail');
    }
    await unlock();
    await p.fill('#caseName','虚构长期案例');
    await p.click('.rail form button');
    await p.fill('#note','曾拒绝代班\n主管提出代班，我答应了');
    await p.fill('#follow','再看一次实际回应');
    await p.click('[data-tab="概念化"]');
    await p.fill('#idea','可以拒绝同事');
    await p.fill('#reason','上次描述');
    await p.fill('#openQuestion','实际发生了吗？');
    await p.click('#publish');
    await p.click('#new');
    await p.fill('#note','上次是演练。这周我先问了日期。');
    await p.click('#followBoard > summary');
    assert.match(await p.innerText('#followBoard'),/实际发生了吗/);
    await p.click('#followBoard article:first-of-type summary');
    await p.fill('#followBoard article:first-of-type textarea','内部跟进备注');
    await p.click('[data-follow="0"][data-action="已回应"]');
    assert.match(await p.innerText('#followBoard > summary'),/1 项/);
    await p.click('[data-tab="概念化"]');
    await p.click('#corrections > summary');
    await p.selectOption('#trackState','已撤回');
    await p.fill('#trackWhy','咨询师内部判断');
    await p.click('#trackSave');
    assert.equal(await p.locator('#reuse').count(),0);
    await p.selectOption('#excludeSession','0');
    await p.selectOption('#excludeLine','曾拒绝代班');
    await p.fill('#excludeReason','只是演练');
    await p.click('#excludeSave');
    await p.waitForSelector('#ruleList button');
    await p.click('#lock');
    await unlock();
    await p.click('[data-tab="概念化"]');
    assert.match(await p.innerText('#corrections summary'),/1 条排除/);
    assert.match(await p.innerText('#conceptDualHost'),/已撤回/);
    await p.fill('#idea','不应发送的先入看法');
    await p.evaluate(()=>{
      window.__TAURI__={core:{invoke:async (cmd,args)=>{
        if(cmd==='discover_models') return [{model:'fixture',port:11434}];
        window.request=args;
        return JSON.stringify({decision:'可对照',items:[{id:'S1L1',why:'直接答应'},{id:'S2L1',why:'先问日期'}],
          idea:'回应过程有差异',reason:'不等同于拒绝',alternative:'也许对象不同',question:'当时怎么考虑的？'});
      }}};
    });
    await p.click('#trajectory');
    await p.click('#useLocal');
    const input=await p.inputValue('#material');
    assert.doesNotMatch(input,/曾拒绝代班|内部|实际发生了吗|先入看法|可以拒绝/);
    assert.match(input,/主管提出代班/);
    await p.fill('#material',input.split('\n').slice(0,-1).join('\n'));
    assert.ok(await p.isDisabled('#sendMaterial'));
    await p.fill('#material',input);
    await p.click('#sendMaterial');
    await p.waitForSelector('#adoptReview');
    assert.equal(await p.evaluate(()=>window.request.mode),'trajectory');
    assert.match(await p.innerText('#counterHits'),/也许对象不同/);
    await p.click('#adoptReview');
    await p.click('#publish');
    assert.match(await p.innerText('#brief'),/可|理解/);
    await p.click('#corrections > summary');
    await p.click('#ruleList button');
    await p.click('#lock');
    await unlock();
    await p.click('[data-tab="概念化"]');
    assert.match(await p.innerText('#corrections summary'),/0 条排除/);
    assert.match(await p.innerText('#conceptDualHost'),/回应过程有差异/);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
});

test('旧版个案草稿迁移至最近会谈，错误的跨个案纠错引用无法导入', async()=>{
  const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome'});
  try {
    const p=await browser.newPage();
    await p.goto(url);
    const result=await p.evaluate(async password=>{
      const {seal}=await vault.open(password,null);
      const s=()=>({id:crypto.randomUUID(),note:'原文',quick:'',date:'2026-12-19',follow:'',summary:'',additions:[]});
      const data={cases:[{code:'AA',sessions:[s(),s()],hypothesis:{idea:'旧草稿'}},{code:'BB',sessions:[s()]}],reflections:{}};
      const open=async()=>vault.open(password,await seal(JSON.stringify(data)));
      const restored=(await open()).data.cases[0];
      data.cases[0].exclusions=[{sequence:1,source:data.cases[1].sessions[0].id,at:data.cases[0].sessions[1].id,line:'原文',reason:'勘误'}];
      return [restored.sessions[0].conceptDraft?.idea || '',restored.sessions[1].conceptDraft?.idea,await open().then(()=>false,()=>true)];
    },password);
    assert.deepEqual(result,['','旧草稿',true]);
  } finally {await browser.close();}
});

test('引导回忆保留原问答、未完输入和审阅修改，隔离不同会谈', async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(url);
    async function unlock() {
      await p.fill('#pass', password);
      if (await p.locator('#repeat').count()) await p.fill('#repeat', password);
      await p.click('form button.primary');
      await p.waitForSelector('.rail');
    }
    await unlock();
    await p.fill('#caseName', '虚构测试');
    await p.click('.rail form button');
    await p.evaluate(() => {
      window.__TAURI__ = {core:{invoke:async(cmd, args) => {
        if (cmd === 'discover_models') return [{model:'fixture',port:11434}];
        if (cmd === 'local_assist') {
          window.sent = args.excerpt;
          if (window.failRecall) throw Error('模拟断线');
          return new Promise(resolve => { window.replyRecall = resolve; });
        }
      }}};
    });
    await p.click('#startRecall');
    const opening = await p.textContent('.recall-q');
    const answer = '  第一行\n第二行 <原文>  ';
    await p.fill('#recallAnswer', answer);
    await p.click('#recallAskAI');
    await p.click('#useLocal');
    await p.click('#cancelSend');
    assert.equal(await p.inputValue('#recallAnswer'), answer);
    await p.evaluate(() => { window.failRecall = true; });
    await p.click('#recallAskAI');
    await p.click('#sendMaterial');
    await p.waitForFunction(() => document.querySelector('#recallStatus').textContent.includes('模拟断线'));
    assert.equal(await p.inputValue('#recallAnswer'), answer);
    await p.evaluate(() => { window.failRecall = false; });
    await p.click('#recallAskAI');
    await p.fill('#material', '已删减');
    await p.click('#sendMaterial');
    await p.waitForFunction(() => !!window.replyRecall);
    assert.equal(await p.evaluate(() => window.sent), '已删减');
    const updated = answer + '补写';
    await p.fill('#recallAnswer', updated);
    await p.evaluate(() => window.replyRecall('那时听到了什么？'));
    assert.equal(await p.inputValue('[data-edit-recall="0"]'), updated);
    assert.ok((await p.textContent('.recall-card')).includes(opening));
    await p.fill('#recallAnswer', '暂时写到这');
    await p.click('#new');
    await p.click('#startRecall');
    assert.equal(await p.inputValue('#recallAnswer'), '');
    assert.equal(await p.locator('.recall-card').count(), 0);
    await p.click('[data-session="0"]');
    await p.click('#startRecall');
    assert.equal(await p.textContent('.recall-q'), '那时听到了什么？');
    assert.equal(await p.inputValue('#recallAnswer'), '暂时写到这');
    await p.click('#recallSkip');
    await p.fill('[data-edit-recall="0"]', '修改原回答');
    await p.fill('#recallAnswer', '直接整理这一条');
    await p.click('#recallApply');
    assert.match(await p.inputValue('#suggest-note'), /修改原回答.*暂时写到这.*直接整理这一条/s);
    await p.fill('#suggest-note', '手动改过的草稿');
    await p.click('[data-keep=summary]');
    await p.click('#startRecall');
    await p.click('[data-tab="个人反思"]');
    await p.fill('#reflection', '虚构反思');
    await p.click('#ask');
    await p.evaluate(() => { window.replyRecall = null; });
    await p.click('#sendMaterial');
    await p.waitForFunction(() => !!window.replyRecall);
    await p.evaluate(() => window.replyRecall('虚构回应'));
    await p.fill('#moreText', '单独的追问草稿');
    await p.click('[data-tab="记录"]');
    await p.click('#startRecall');
    await p.fill('#recallAnswer', '重启前最后一笔');
    await p.click('#lock');
    await p.waitForSelector('#pass');
    assert.doesNotMatch(await p.evaluate(() => JSON.stringify(localStorage)), /最后一笔|修改原回答|手动改过/);
    await p.reload();
    await unlock();
    await p.click('[data-session="0"]');
    await p.click('[data-tab="个人反思"]');
    assert.equal(await p.inputValue('#moreText'), '单独的追问草稿');
    await p.click('[data-tab="记录"]');
    await p.click('#pendingDrafts button');
    assert.equal(await p.inputValue('#suggest-note'), '手动改过的草稿');
    assert.equal(await p.inputValue('#suggest-summary'), '');
    await p.click('#accept');
    assert.equal(await p.inputValue('#note'), '手动改过的草稿');
    await p.click('#startRecall');
    assert.equal(await p.inputValue('#recallAnswer'), '重启前最后一笔');
    assert.equal(await p.inputValue('[data-edit-recall="1"]'), '暂时写到这');
    assert.equal(await p.locator('.recall-card').count(), 3);
    await p.click('[data-del-recall="0"]');
    await p.click('[data-del-recall="0"]');
    assert.equal(await p.locator('.recall-card').count(), 2);
    assert.equal(await p.inputValue('#recallAnswer'), '重启前最后一笔');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('免设置体验可取消退出或转为加密演示库，已有库不会被覆盖', async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(5000);
    await p.goto(url);
    for (const content of ['示例回答', '另一份回答']) {
      await p.click('#try');
      await p.click('#startRecall');
      await p.fill('#recallAnswer', content);
      await p.click('#lock');
      await p.click('#stayTrial');
      assert.equal(await p.inputValue('#recallAnswer'), content);
      await p.click('#lock');
      for (const field of await p.locator('#trialExit input').all()) await field.fill(password);
      await p.click('#saveTrial');
      if (content === '示例回答') {
        await p.waitForSelector('#trialExit', {state:'detached'});
        await p.click('#lock');
      } else {
        await p.waitForFunction(() => document.querySelector('#trialExit [role=alert]').textContent.includes('未覆盖'));
        const exported = p.waitForEvent('download');
        await p.click('#exportTrial');
        const raw = await fs.readFile(await (await exported).path(), 'utf8');
        assert.doesNotMatch(raw, /另一份回答/);
        const opened = await require('../../counselor/ui/vault.js').open(password, raw);
        assert.equal(opened.data.cases[0].sessions.at(-1).recall.pending, content);
        await p.click('#discardTrial');
      }
    }
    await p.fill('#pass', password);
    await p.click('form button.primary');
    await p.click('#startRecall');
    assert.equal(await p.inputValue('#recallAnswer'), '示例回答');
  } finally {
    await browser.close();
  }
});
