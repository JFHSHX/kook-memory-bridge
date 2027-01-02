// Optional MCP / CLI client. Only the single HTTP writer needs KOOK credentials.
import { captureSource } from './capture-profiles.js';
import { runtimeQuestion, runtimeReply } from './identity.js';
import { deviceIdentity } from './devices.js';
const guarded = new Set(['kook_edit', 'kook_forget']);

export function bridgeClient(config = {}) {
  // Keep the destination and credential together. An environment override
  // must never redirect a credential read from the private configuration.
  const localPair = config.bridgeURL !== undefined || config.bridgeToken !== undefined;
  const raw = localPair ? config.bridgeURL : process.env.KOOK_BRIDGE_URL;
  const token = localPair ? config.bridgeToken : process.env.KOOK_BRIDGE_TOKEN;
  if (raw === undefined && token === undefined) return null;
  if (!raw || typeof token !== 'string' || !token.trim())
    throw new Error('集中写入需要同时配置 KOOK_BRIDGE_URL 和 KOOK_BRIDGE_TOKEN');
  const url = new URL(raw);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    url.pathname !== '/' ||
    !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
  ) {
    throw new Error('KOOK_BRIDGE_URL 请使用 HTTPS 服务根地址或本机 HTTP 地址，不可包含凭据或参数');
  }
  const headers = {
    authorization: 'Bearer ' + token.trim(),
    'content-type': 'application/json',
    'x-kook-client': 'coordinated',
  };
  async function request(route, body, timeoutMs = 10000) {
    const requestHeaders = { ...headers };
    if (/^\/v1\/tools\/kook_(retain|recall|reflect)$/.test(route)) {
      const info = deviceIdentity(config, config.dataDir, route.endsWith('_retain'));
      requestHeaders['x-kook-device'] = Buffer.from(JSON.stringify(info)).toString('base64url');
    }
    let response;
    try {
      response = await fetch(new URL(route, url), {
        method: body ? 'POST' : 'GET',
        headers: requestHeaders,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
        body: body && JSON.stringify(body),
      });
    } catch {
      throw new Error('集中服务连接失败。未回退到直连写入，若已提交请先核对再重试');
    }
    if (response.status === 401 || response.status === 403) throw new Error('集中服务拒绝访问，请检查令牌权限');
    const result = await response.json().catch(() => null);
    if (!result || (!response.ok && response.status !== 422)) {
      throw new Error(result?.error || '集中服务响应异常，请核对后重试');
    }
    return result;
  }
  return (tools) =>
    tools
      .filter((def) => def.name !== 'kook_http')
      .map((def) => {
        const strict = guarded.has(def.name);
        const parameters = strict
          ? {
              ...def.parameters,
              required: [...new Set([...(def.parameters.required || []), 'expectedRevision'])],
            }
          : def.parameters;
        return {
          ...def,
          parameters,
          description:
            def.description +
            (strict ? ' 集中模式须先召回并传入所见记录的 revision 作为 expectedRevision。' : ''),
          async execute(args = {}) {
            const question =
              def.name === 'kook_recall' ? args.query : def.name === 'kook_reflect' && args.question;
            if (question && !args.simulateAuto && runtimeQuestion(question, args))
              return runtimeReply(question);
            if (def.name === 'kook_status' && args.localOnly === true)
              return { ...(await def.execute(args)), connection: 'client', remoteChecked: false };
            const source = def.name === 'kook_retain' && captureSource(args.metadata);
            if (source) {
              const health = await request('/healthz');
              if (!health.runtime?.capabilities?.includes(source + 'AutoSave'))
                throw new Error('集中写入服务须先升级以支持 ' + source + ' 自动保存');
            }
            if (strict) {
              if (!args.expectedRevision || !(args.id || args.msgId))
                throw new Error('集中写入需要记录 ID 和 expectedRevision，请先召回');
              // An old server might ignore the revision field. Fail closed before sending any edit.
              const health = await request('/healthz');
              if (!health.runtime?.capabilities?.includes('coordinatedWrites'))
                throw new Error('集中服务需要升级后才能安全编辑');
            }
            const result = await request('/v1/tools/' + def.name, args, def.timeoutMs);
            return def.name === 'kook_status'
              ? { ...result, connection: 'writer', remoteChecked: true }
              : result;
          },
        };
      });
}
