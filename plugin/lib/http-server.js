import { topicScheduler } from './topic-scheduler.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { diag } from './core.js';
import { clientDevice, decodeDevice } from './devices.js';
import { runtime, version } from './identity.js';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { workspaceSnapshot } from './workspace.js';
import { assertBankId } from './banks.js';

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

function privateToken(dir) {
  const filename = path.join(dir, 'studio-admin.token');
  try {
    fs.writeFileSync(filename, randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077))) {
    throw new Error('studio-admin.token 必须是仅当前用户可读写的普通文件');
  }
  const token = fs.readFileSync(filename, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('自动生成的 studio-admin.token 无效');
  return token;
}

export function createHttpServer({ tools, workspace, authToken = '', readToken = '', host = '127.0.0.1', port = 8787 }) {
  let started;
  const admin = String(authToken || '').trim();
  const reader = String(readToken || (workspace && !workspace.demo && (workspace.cfg?.httpReadToken || process.env.KOOK_HTTP_READ_TOKEN)) || '').trim();
  let token = admin;
  const readers = new Map();
  function registerReader(credential, banks) {
    if (typeof credential !== 'string' || !credential.trim() || /\s/.test(credential) || readers.has('Bearer ' + credential))
      throw new Error('只读令牌必须有效且不能重复');
    if (banks !== undefined && (!Array.isArray(banks) || !banks.length ||
        banks.some(b => typeof b !== 'string' || !b || assertBankId(b) !== b))) throw new Error('只读授权需要非空库名列表');
    readers.set('Bearer ' + credential, banks && [...new Set(banks)]);
  }
  const readerCfg = workspace && !workspace.demo ? workspace.cfg || {} : {};
  if (reader) registerReader(reader, readerCfg.httpReadBanks !== undefined ? readerCfg.httpReadBanks :
    (workspace && !workspace.demo ? process.env.KOOK_HTTP_READ_BANKS?.split(',').map(b => b.trim()) : undefined));
  if (readerCfg.httpReaders !== undefined) {
    if (!Array.isArray(readerCfg.httpReaders)) throw new Error('httpReaders 必须为数组');
    for (const entry of readerCfg.httpReaders) registerReader(entry?.token, entry?.banks ?? []);
  }
  const registry = typeof tools === 'function' ? tools : () => tools;
  const find = name => registry().find(def => def.name === name);
  const execute = async (name, args) => {
    const def = find(name);
    if (!def) throw new Error('未知工具: ' + name);
    if (workspace && name === 'kook_rebuild' && args?.dryRun !== true && !args?.expectedPreview) {
      return { ok: false, error: '请先预检，再提供 expectedPreview' };
    }
    if (workspace && name === 'kook_recall' && args?.refresh) {
      return { ok: false, error: '请先在数据同步中预检并重建，再召回' };
    }
    if (workspace && name === 'kook_http') throw new Error('服务管理请使用本机 MCP 或 CLI');
    const audit = workspace && !workspace.demo && !['kook_recall','kook_status','kook_reflect'].includes(name);
    let ok = false;
    try {
      const result = await def.execute(args || {});
      ok = result?.ok !== false;
      return result;
    } finally {
      if (audit) diag(workspace.dir, 'http_operation', {
        tool: def.name, ok, dryRun: args?.dryRun === true,
        action: ['set','create','delete','refresh','list','get','plan','maintain'].includes(args?.action) ? args.action : undefined,
      });
    }
  };
  const topics = workspace && !workspace.demo ? topicScheduler(workspace.cfg || {},
    args=>execute('kook_mental_model',args),(event,data)=>diag(workspace.dir,event,data)) : null;
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => {
      if (status === 200 && value?.ok === false) status = 422;
      const body = JSON.stringify(value);
      const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
      if (status === 200 && value?.projection === 'graph' && body.length > 4096 &&
          /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding'] || '')) {
        res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip' });
        const gzip = createGzip({ level: 3 });
        gzip.on('error', () => res.destroy());
        gzip.pipe(res);
        gzip.end(body);
        return;
      }
      res.writeHead(status, headers);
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
      if (workspace && !admin && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '')) {
        return send(403, { ok: false, error: '请通过本机地址访问控制台' });
      }
      const readOnly = readers.has(req.headers.authorization);
      const allowed = readers.get(req.headers.authorization);
      const forbidden = () => send(403, { ok:false, error:'无权访问该库' });
      if (token && !readOnly && req.headers.authorization !== 'Bearer ' + token) return send(401, { ok: false, error: 'unauthorized' });
      const pageRequest = workspace && req.method === 'POST' && url.pathname === '/v1/workspace/page';
      if (readOnly && !pageRequest && (req.method !== 'GET' || !['/healthz','/v1/workspace'].includes(url.pathname))) {
        return send(403, { ok: false, error: '只读会话仅可浏览本地索引' });
      }
      if (workspace && req.method === 'GET' && url.pathname === '/v1/workspace') {
        if (allowed && url.searchParams.getAll('bank').some(b => !allowed.includes(b))) return forbidden();
        const options = { projection: url.searchParams.get('projection') ?? 'full',
          id: url.searchParams.get('id'), modelId: url.searchParams.get('modelId') };
        return send(200, { ...workspaceSnapshot(workspace, url.searchParams.get('bank'), options, allowed, readOnly), readOnly });
      }
      if (req.method === 'GET' && url.pathname === '/healthz') return send(200, { ok: true, status: 'ok', runtime, version, tools: registry().length, uptimeMs: Date.now() - started });
      if (req.method === 'GET' && url.pathname === '/v1/status') return send(200, await execute('kook_status', { localOnly: url.searchParams.get('localOnly') === 'true' }));
      if (req.method === 'GET' && url.pathname === '/v1/tools') return send(200, { ok: true, tools: registry().map(def => ({ name: def.name, description: def.description, parameters: def.parameters })) });
      if (req.method === 'GET' && url.pathname === '/v1/memories') return send(200, await execute('kook_recall', {
        query: url.searchParams.get('query') || undefined, bank: url.searchParams.get('bank') || 'default',
        limit: Number(url.searchParams.get('limit') || 10), tags: url.searchParams.getAll('tag'),
        relevantOnly: url.searchParams.get('relevantOnly') === 'true',
        deviceView: url.searchParams.get('deviceView') || 'here',
        view: url.searchParams.get('view') ?? undefined, asOf: url.searchParams.get('asOf') ?? undefined,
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
      if (!args || Array.isArray(args) || typeof args !== 'object') return send(400, { ok: false, error: 'JSON object required' });
      if (req.headers['x-kook-client'] === 'coordinated') {
        args[clientDevice] = decodeDevice(req.headers['x-kook-device']);
      }
      if (pageRequest) {
        if (allowed && (args.bank !== undefined && !allowed.includes(args.bank) ||
            url.searchParams.getAll('bank').some(b => !allowed.includes(b)))) return forbidden();
        return send(200, workspaceSnapshot(workspace, args.bank, { ...args, projection: 'page' }, allowed, readOnly));
      }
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
      if (req.method === 'POST' && url.pathname.startsWith('/v1/tools/')) {
        const name = url.pathname.split('/')[3];
        if (['kook_edit','kook_forget'].includes(name) &&
            (req.headers['x-kook-client'] === 'coordinated' || workspace?.cfg?.requireWriteRevision === true) &&
            (!args.expectedRevision || !(args.id || args.msgId))) {
          return send(422, { ok: false, error: '编辑和删除必须提供 ID 和 expectedRevision' });
        }
        return send(200, await execute(name, args));
      }
      return send(404, { ok: false, error: 'not found' });
    } catch (error) {
      if (error.code === 'REVISION_CONFLICT') return send(409, { ok: false, error: clean(error.message), code: error.code });
      return send(500, { ok: false, error: clean(error.message) });
    }
  });
  return {
    server,
    async start({ port: requestedPort = port, host: requestedHost = host } = {}) {
      if (!['127.0.0.1', '::1', 'localhost'].includes(requestedHost) && !admin) {
        throw new Error('监听非回环地址必须配置 httpToken 或 KOOK_HTTP_TOKEN');
      }
      if (!admin && workspace && !workspace.demo) token = privateToken(workspace.dir);
      if (readers.size && (readers.has('Bearer ' + token) || !token)) throw new Error('只读令牌与管理员令牌必须分别设置且不同');
      started = Date.now();
      await new Promise((resolve, reject) => {
        const onError = error => { server.off('listening', resolve); reject(error); };
        server.once('error', onError);
        server.listen(requestedPort, requestedHost, () => { server.off('error', onError); resolve(); });
      });
      topics?.start();
      const address = server.address();
      const hostname = requestedHost.includes(':') ? '[' + requestedHost + ']' : requestedHost;
      return { ok: true, url: 'http://' + hostname + ':' + address.port, host: requestedHost, port: address.port };
    },
    async stop() { await topics?.stop(); await new Promise(resolve => server.close(() => resolve())); return { ok: true }; },
  };
}

export function createHttpTools({ cfg, dir, tools }) {
  let running = null;
  const output = render => ({ schema: { type: 'object' }, render });
  const text = value => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
  return [{
    name: 'kook_http',
    description: '带 Bearer 登录的 HTTP 控制台。未配置管理员令牌时仅监听本机，令牌保存在数据目录 studio-admin.token。',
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
