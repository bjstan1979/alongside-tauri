'use strict';
/* Browser-facing model proxy. The API key stays in the server-side encrypted
   model_configs row; the page only knows whether a key is set. */
const { openaiGenerate } = require('./alongside-llm.js');
const { ProviderError } = require('./alongside-openai-oauth.js');

const MAX_BODY = 24 * 1024 * 1024;

function installModelProxy({ route, readBody, json, HttpError, db, secrets, tasks, ferment }) {
  route('POST', '/api/chat/completions', async ({ req, res, u, USER }) => {
    const compression = u.searchParams.get('compression') === '1';
    tasks?.foreground?.(1);
    ferment?.setGenerating?.(USER, true);
    ferment?.touch?.(USER);
    const controller = new AbortController();
    const abort = () => controller.abort(new Error('Client disconnected'));
    res.once('close', abort);
    let headersSent = false;
    try {
      const body = await readBody(req, MAX_BODY, { json: true });
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '无效的请求。');
      const row = db.prepare('SELECT config FROM model_configs WHERE user=?').get(USER);
      const stored = row ? JSON.parse(row.config) : {};
      const config = secrets ? secrets.openConfig(stored) : stored;
      const selected = compression ? config.compression : config;
      if (compression && (!selected || !selected.enabled)) throw new HttpError(400, '未启用独立压缩模型。');
      if (!selected || (selected.provider && selected.provider !== 'openai')) throw new HttpError(400, '当前模型不是 OpenAI 兼容接口；Sign in with ChatGPT 请使用独立的 OAuth 补全接口。');
      if (!selected.base || !selected.key || !selected.model) throw new HttpError(400, '兼容接口尚未配置完整（Base URL、Key、模型名）。');

      const stream = body.stream === true;
      /* Open the SSE response before waiting for the first upstream token. A
         provider that only sends comment heartbeats must not look like a hung
         response-header request; the page's stream idle timer takes over. */
      if (stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Accel-Buffering': 'no',
        });
        res.write(': connected\n\n');
        headersSent = true;
      }
      const writeSSE = async chunk => {
        if (controller.signal.aborted) throw controller.signal.reason;
        if (!res.write('data: ' + JSON.stringify(chunk) + '\n\n')) {
          await new Promise((resolve, reject) => {
            const cleanup = () => { res.off('drain', done); controller.signal.removeEventListener('abort', stopped); };
            const done = () => { cleanup(); resolve(); };
            const stopped = () => { cleanup(); reject(controller.signal.reason); };
            res.once('drain', done);
            controller.signal.addEventListener('abort', stopped, { once: true });
          });
        }
      };

      const result = await openaiGenerate(selected, body, {
        signal: controller.signal,
        ...(stream ? { onChunk: writeSSE } : {}),
      });
      if (stream) {
        res.end('data: [DONE]\n\n');
      } else {
        json(res, 200, result);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      // Client-body errors keep the central handler's 400/408/413 teardown.
      if (error instanceof HttpError || error instanceof SyntaxError) throw error;
      const status = error instanceof ProviderError ? error.status : 502;
      const payload = {
        error: error instanceof ProviderError ? error.message : '兼容接口请求失败，请重试。',
        status,
        /* 上游真实状态码：status 是桥接对外映射后的码（多为 502），
           只报它就分不清是限流、鉴权还是服务端故障。 */
        ...(Number.isInteger(error?.upstreamStatus) ? { upstream_status: error.upstreamStatus } : {}),
        retrySafe: error?.retrySafe === true || status === 429,
      };
      if (headersSent) {
        res.end('data: ' + JSON.stringify(payload) + '\n\n');
        return;
      }
      json(res, status, payload);
    } finally {
      res.off('close', abort);
      tasks?.foreground?.(-1);
      ferment?.setGenerating?.(USER, false);
      ferment?.touch?.(USER);
    }
  });
}

module.exports = { installModelProxy };
