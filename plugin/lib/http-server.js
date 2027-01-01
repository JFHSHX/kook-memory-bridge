import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { workspaceSnapshot } from './workspace.js';

const assets = new Map([
  ['index.html', 'text/html'], ['studio.css', 'text/css'], ['icons.svg', 'image/svg+xml'],
  ['mark.svg', 'image/svg+xml'], ['inter.woff2', 'font/woff2'],
  ...['studio', 'graph', 'views', 'ui'].map(name => [name + '.js', 'text/javascript']),
]);

async function serveStudio(res, asset) {
  const bytes = await readFile(new URL('../studio/' + asset, import.meta.url));
  res.writeHead(200, {
    'Content-Type': assets.get(asset), 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  res.end(bytes);
}

const clean = value => String(value || '').replace(/Bearer\s+\S+/gi, 'Bearer <redacted>').slice(0, 500);

export function createHttpServer({ tools, workspace, authToken = '', host = '127.0.0.1', port = 8787 }) {
  let started;
  const registry = typeof tools === 'function' ? tools : () => tools;
  const find = name => registry().find(def => def.name === name);
  const execute = async (name, args) => {
    const def = find(name);
    if (!def) throw new Error('未知工具: ' + name);
    return def.execute(args || {});
  };
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => {
      if (status === 200 && value?.ok === false) status = 422;
      const body = JSON.stringify(value);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      // The static application contains no data. All data routes require the same API credentials.
      const asset = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (workspace && req.method === 'GET' && assets.has(asset)) return await serveStudio(res, asset);
      if (workspace && req.headers.origin && req.headers.origin !== 'http://' + req.headers.host
          && req.headers.origin !== 'https://' + req.headers.host) {
        return send(403, { ok: false, error: '只允许同源网页访问' });
      }
      if (workspace && !authToken && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '')) {
        return send(403, { ok: false, error: '请通过本机地址访问控制台' });
      }
      if (authToken && req.headers.authorization !== 'Bearer ' + authToken) return send(401, { ok: false, error: 'unauthorized' });
      if (workspace && req.method === 'GET' && url.pathname === '/v1/workspace') {
        return send(200, workspaceSnapshot(workspace, url.searchParams.get('bank')));
      }
      if (req.method === 'GET' && url.pathname === '/healthz') return send(200, { ok: true, status: 'ok', tools: registry().length, uptimeMs: Date.now() - started });
      if (req.method === 'GET' && url.pathname === '/v1/status') return send(200, await execute('kook_status', {}));
      if (req.method === 'GET' && url.pathname === '/v1/tools') return send(200, { ok: true, tools: registry().map(def => ({ name: def.name, description: def.description, parameters: def.parameters })) });
      if (req.method === 'GET' && url.pathname === '/v1/memories') return send(200, await execute('kook_recall', {
        query: url.searchParams.get('query') || undefined, bank: url.searchParams.get('bank') || 'default',
        limit: Number(url.searchParams.get('limit') || 10), tags: url.searchParams.getAll('tag'),
        relevantOnly: url.searchParams.get('relevantOnly') === 'true',
      }));
      if (req.method === 'GET' && url.pathname === '/v1/mental-models') return send(200, await execute('kook_mental_model', { action: 'list', bank: url.searchParams.get('bank') || 'default' }));
      if (req.method === 'GET' && url.pathname === '/v1/pages') return send(200, await execute('kook_pages', { action: 'list', bank: url.searchParams.get('bank') || 'default' }));
      if (req.method === 'GET' && url.pathname === '/v1/banks') return send(200, await execute('kook_bank', { action: 'list' }));
      if (req.method === 'GET' && url.pathname === '/v1/banks/' + url.pathname.split('/')[3] + '/config') return send(200, await execute('kook_bank', { action: 'get', bank: url.pathname.split('/')[3] }));
      if (req.method === 'GET' && url.pathname.startsWith('/v1/pages/')) {
        const parts = url.pathname.split('/');
        return send(200, await execute('kook_pages', { action: 'get', bank: parts[3], modelId: parts[4] }));
      }
      if (req.method === 'GET' && url.pathname.startsWith('/v1/mental-models/')) return send(200, await execute('kook_mental_model', { action: 'get', bank: url.searchParams.get('bank') || 'default', modelId: url.pathname.split('/')[3] }));
      if (req.method !== 'POST' && req.method !== 'DELETE') return send(405, { ok: false, error: 'method not allowed' });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1048576) return send(413, { ok: false, error: 'body too large' });
        chunks.push(chunk);
      }
      let args = {};
      if (chunks.length) { try { args = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { ok: false, error: 'invalid JSON' }); } }
      if (req.method === 'POST' && url.pathname === '/v1/retain') return send(200, await execute('kook_retain', args));
      if (req.method === 'POST' && url.pathname === '/v1/recall') return send(200, await execute('kook_recall', args));
      if (req.method === 'POST' && url.pathname === '/v1/reflect') return send(200, await execute('kook_reflect', args));
      if (req.method === 'POST' && url.pathname === '/v1/consolidate') return send(200, await execute('kook_consolidate', args));
      if (req.method === 'POST' && url.pathname === '/v1/rebuild') return send(200, await execute('kook_rebuild', args));
      if (req.method === 'POST' && url.pathname === '/v1/pages/refresh') return send(200, await execute('kook_pages', { action: 'refresh', ...args }));
      if (req.method === 'POST' && url.pathname === '/v1/banks/' + url.pathname.split('/')[3] + '/config') return send(200, await execute('kook_bank', { action: 'set', bank: url.pathname.split('/')[3], ...args }));
      if (req.method === 'POST' && url.pathname === '/v1/mental-models') return send(200, await execute('kook_mental_model', { action: 'create', ...args }));
      if (req.method === 'POST' && url.pathname.startsWith('/v1/mental-models/') && url.pathname.endsWith('/refresh')) return send(200, await execute('kook_mental_model', { action: 'refresh', modelId: url.pathname.split('/')[3], ...args }));
      if (req.method === 'DELETE' && url.pathname.startsWith('/v1/mental-models/')) return send(200, await execute('kook_mental_model', { action: 'delete', modelId: url.pathname.split('/')[3], ...args }));
      if (req.method === 'POST' && url.pathname.startsWith('/v1/tools/')) return send(200, await execute(url.pathname.split('/')[3], args));
      return send(404, { ok: false, error: 'not found' });
    } catch (error) { return send(500, { ok: false, error: clean(error.message) }); }
  });
  return {
    server,
    async start({ port: requestedPort = port, host: requestedHost = host } = {}) {
      if (!['127.0.0.1', '::1', 'localhost'].includes(requestedHost) && !String(authToken || '').trim()) {
        throw new Error('监听非回环地址必须配置 httpToken 或 KOOK_HTTP_TOKEN');
      }
      started = Date.now();
      await new Promise((resolve, reject) => {
        const onError = error => { server.off('listening', resolve); reject(error); };
        server.once('error', onError);
        server.listen(requestedPort, requestedHost, () => { server.off('error', onError); resolve(); });
      });
      const address = server.address();
      const hostname = requestedHost.includes(':') ? '[' + requestedHost + ']' : requestedHost;
      return { ok: true, url: 'http://' + hostname + ':' + address.port, host: requestedHost, port: address.port };
    },
    async stop() { await new Promise(resolve => server.close(() => resolve())); return { ok: true }; },
  };
}

export function createHttpTools({ cfg, dir, tools }) {
  let running = null;
  const output = render => ({ schema: { type: 'object' }, render });
  const text = value => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
  return [{
    name: 'kook_http',
    description: 'HTTP API：工具发现、通用工具执行、记忆/模型/页面路由与可选 Bearer 鉴权。',
    parameters: { type: 'object', properties: {
      action: { type: 'string', enum: ['start', 'stop', 'status'] },
      port: { type: 'integer' }, host: { type: 'string' },
    }, required: ['action'], additionalProperties: false },
    output: output((_a, value) => text(value)),
    timeoutMs: 30000, isConcurrencySafe: false,
    execute: async args => {
      if (args.action === 'stop') { if (running) await running.stop(); running = null; return { ok: true, running: false }; }
      if (args.action === 'status') return { ok: true, running: Boolean(running), ...(running ? { url: running.url } : {}) };
      if (args.action === 'start') {
        if (running) return { ok: true, running: true, url: running.url };
        const service = createHttpServer({ tools, workspace: { cfg, dir }, authToken: cfg.httpToken || process.env.KOOK_HTTP_TOKEN || '', host: args.host || cfg.httpHost || '127.0.0.1', port: args.port ?? cfg.httpPort ?? 8787 });
        const address = await service.start();
        running = service;
        running.url = address.url;
        return { ok: true, running: true, url: address.url };
      }
      throw new Error('未知 http action: ' + args.action);
    },
  }];
}
