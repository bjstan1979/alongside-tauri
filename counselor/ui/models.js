'use strict';
let chosen = null;
const providerName = { local: '本机', api: '外部服务', chatgpt: 'ChatGPT' };
const invokeModel = (command, args) =>
  window.__TAURI__.core.invoke(command, args);
function updateSelection(value) {
  chosen = value;
  const title = value
    ? providerName[value.provider] + ' · ' + value.model
    : '选择模型';
  $('#models').textContent = title;
  if ($('#chooseModel')) $('#chooseModel').textContent = title;
  if ($('#chooseModel')) $('#chooseModel').title = value?.base || title;
}
function closeModels() {
  const dialog = $('#modelDialog');
  if (dialog) {
    dialog.close();
    dialog.remove();
  }
}
function openModels(onReady) {
  const resume = typeof onReady === 'function';
  if (!store || closing) return;
  closeModels();
  const dialog = document.createElement('dialog');
  dialog.id = 'modelDialog';
  dialog.innerHTML = `<div class="row"><h2>选择模型</h2><button id="dismiss" class="end">关闭</button></div>
  <p class="muted">${resume ? '选好模型后，会自动继续刚才的操作。' : '整理记录、会前回顾和反思共用这个模型。'}</p>
  <div class="row choices"><button data-method="local">本机模型</button><button data-method="api">导入配置</button><button data-method="chatgpt">ChatGPT</button></div>
  <div id="modelPane"></div><p id="modelStatus" role="status"></p><button id="forget">断开连接</button>`;
  document.body.append(dialog);
  dialog.showModal();
  $('#dismiss').onclick = closeModels;
  $('#forget').hidden = !chosen;
  dialog.onclose = () => dialog.remove();
  const pane = $('#modelPane'),
    msg = $('#modelStatus');
  const say = (text) => {
    msg.textContent = text;
  };
  let step = 0;
  function method(type) {
    delete dialog.dataset.signing;
    const ticket = ++step;
    const valid = () => dialog.isConnected && dialog.open && step === ticket;
    const use = (opts) => {
      if (!valid()) return;
      const selection = {
        provider: type,
        port: 11434,
        base: '',
        effort: '',
        ...opts,
      };
      updateSelection(selection);
      if (type === 'local') {
        store.data.port = selection.port;
        store.data.localModel = selection.model;
        save();
      }
      closeModels();
      if (resume) onReady();
    };
    for (const b of dialog.querySelectorAll('[data-method]'))
      b.classList.toggle('selected', b.dataset.method === type);
    say('');
    if (type === 'local') {
      pane.innerHTML = `<label>本机可用模型<select id="available"></select></label>
      <div class="row"><button id="useLocal" class="primary" disabled>确认使用</button><button id="rescan">重新查找</button></div>
      <details><summary>没有找到？</summary><p>先在本机打开模型服务，再点「重新查找」。也可以指定服务的端口。</p><label>其他端口<input id="port" type="number" min="1" max="65535" value="${escapeText(store.data.port || 11434)}"></label>
      <label>手动填写模型名称（可选）<input id="manualModel" maxlength="150"></label><button id="manualLocal">使用手动设置</button></details>`;
      const list = $('#available'),
        accept = $('#useLocal'),
        scan = $('#rescan'),
        port = $('#port');
      const scanNow = async () => {
        scan.disabled = true;
        accept.disabled = true;
        list.replaceChildren();
        say('正在查找这台电脑上的模型…');
        try {
          const models = await invokeModel('discover_models', {
            extra: port.checkValidity() ? Number(port.value) || null : null,
          });
          if (!valid()) return;
          for (const [i, m] of models.entries())
            list.add(
              new Option(
                m.model +
                  ' · ' +
                  (m.loaded ? '运行中 · ' : '') +
                  ({ 11434: 'Ollama', 1234: 'LM Studio' }[m.port] || '本机') +
                  (models.filter((v) => v.model === m.model).length > 1
                    ? ' (' + m.port + ')'
                    : ''),
                String(i),
              ),
            );
          if (!models.length) {
            say('没有发现模型，请先打开本机的模型服务。');
            return;
          }
          const preferred = models.findIndex(
            (m) =>
              m.model === store.data.localModel && m.port === store.data.port,
          );
          list.selectedIndex = Math.max(0, preferred);
          accept.disabled = false;
          accept.onclick = () => {
            const m = models[list.selectedIndex];
            use({ port: m.port, model: m.model });
          };
          say('找到 ' + models.length + ' 个模型，请确认要使用哪一个。');
        } catch {
          if (valid()) say('查找失败，请检查本机模型服务。');
        } finally {
          scan.disabled = false;
        }
      };
      scan.onclick = scanNow;
      $('#manualLocal').onclick = () => {
        const model = $('#manualModel').value.trim();
        if (
          !model ||
          /^sk-/i.test(model) ||
          !port.value ||
          !port.checkValidity()
        ) {
          say('请检查端口和模型名称。');
          return;
        }
        use({ model, port: Number(port.value) });
      };
      scanNow();
    } else if (type === 'api') {
      pane.innerHTML = `<h3>OpenAI 兼容服务</h3><label>选择 Markdown 配置文件<input type="file" id="importMd" accept=".md,.markdown,text/markdown"></label>
        <div id="mdReview"></div>
        <details><summary>查看文件示例</summary><pre>服务地址：https://example.com/v1
API Key：请换成自己的密钥
模型：请换成模型名称
思考等级：默认</pre><p>每份文件放一套配置，思考等级可省略。文件只在本机读取。</p></details>`;
      const file = $('#importMd'),
        review = $('#mdReview');
      file.onchange = async () => {
        review.replaceChildren();
        say('');
        const f = file.files[0];
        if (!f) return;
        try {
          if (f.size > 262144 || !/[.]m(?:arkdown|d)$/i.test(f.name))
            throw Error('请选择小于 256 KB 的 Markdown 文件。');
          const config = parseModelFile(await f.text());
          if (!valid() || file.files[0] !== f) return;
          const { key, ...preview } = config;
          review.innerHTML =
            '<p></p><button class="primary" id="useApi">确认使用</button>';
          review.firstChild.textContent =
            '服务地址　' +
            preview.base +
            '\n模型　' +
            preview.model +
            '\n思考等级　' +
            ({ low: '低', medium: '中', high: '高' }[preview.effort] ||
              '默认') +
            '\n密钥　已识别';
          const confirm = $('#useApi');
          confirm.onclick = async () => {
            confirm.disabled = file.disabled = true;
            try {
              await invokeModel('configure_api', { base: preview.base, key });
              use(preview);
            } catch {
              if (valid()) say('配置没有生效，请核对文件后重试。');
            } finally {
              confirm.disabled = file.disabled = false;
            }
          };
        } catch (e) {
          if (valid() && file.files[0] === f)
            say(e.message || '无法读取文件，请重新选择。');
        }
      };
    } else {
      pane.innerHTML = `<p>在浏览器中登录后，并肩会自动连接。</p>
        <button class="primary" id="login">使用 ChatGPT 登录</button>
        <details><summary>更换默认模型</summary><label>模型名称<input id="chatModel" value="gpt-5.5" maxlength="150"></label></details>`;
      const login = $('#login'),
        model = $('#chatModel');
      if (chosen?.provider === 'chatgpt') model.value = chosen.model;
      async function check(started) {
        try {
          const status = await invokeModel('login_status');
          if (!valid()) return;
          dialog.toggleAttribute('data-signing', status === '登录中');
          if (status === '已登录') {
            $('#forget').hidden = false;
            if (started) {
              use({ model: model.value.trim() || 'gpt-5.5' });
              return;
            }
            login.disabled = false;
            login.textContent = '使用已登录的 ChatGPT';
            login.onclick = () =>
              use({ model: model.value.trim() || 'gpt-5.5' });
            return;
          }
          if (status === '登录中') {
            $('#forget').hidden = false;
            login.disabled = true;
            say('请在浏览器中登录。完成后会自动返回并肩。');
            setTimeout(() => {
              if (valid()) check(true);
            }, 900);
            return;
          }
          login.disabled = false;
          if (started) say('登录没有完成，请重新登录。');
        } catch {
          if (valid()) {
            delete dialog.dataset.signing;
            login.disabled = false;
            say('无法确认登录状态，请稍后再试。');
          }
        }
      }
      login.onclick = async () => {
        login.disabled = true;
        dialog.dataset.signing = 'yes';
        try {
          await invokeModel('login_start');
          if (valid()) check(true);
        } catch (e) {
          if (valid()) {
            delete dialog.dataset.signing;
            login.disabled = false;
            say(typeof e === 'string' ? e : '登录未完成，请稍后再试。');
          }
        }
      };
      login.disabled = true;
      check(false);
    }
  }
  for (const b of dialog.querySelectorAll('[data-method]'))
    b.onclick = () => method(b.dataset.method);
  $('#forget').onclick = async () => {
    ++step;
    try {
      await invokeModel('forget_credentials');
      if (dialog.isConnected) {
        updateSelection(null);
        closeModels();
      }
    } catch {
      say('断开失败，请退出应用。');
    }
  };
  method(chosen?.provider || 'local');
}
