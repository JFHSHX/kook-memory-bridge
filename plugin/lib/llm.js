import { normalizeUnit, LINK_TYPES } from './units.js';
import { validateObservationDecision } from './consolidation.js';
import { resolveProviderKey } from './provider-credentials.js';
import { HINT_PROMPT } from './retrieval-hints.js';

export function extractJson(input) {
  const source = String(input || '').replace(/```(?:json)?/gi, '').trim();
  const starts = [...source].map((c, i) => ['{', '['].includes(c) ? i : -1).filter(i => i >= 0);
  for (const start of starts) {
    const open = source[start];
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let i = start; i < source.length; i++) {
      const char = source[i];
      if (escaped) { escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (quoted) continue;
      if (char === open) depth++;
      if (char === close) {
        depth--;
        if (depth === 0) {
          const candidate = source.slice(start, i + 1).replace(/,\s*([}\]])/g, '$1');
          try { return JSON.parse(candidate); } catch { break; }
        }
      }
    }
  }
  throw new Error('LLM 输出中没有可解析的 JSON 对象/数组');
}

async function chatRequest(fetchImpl, url, { apiKey, body, timeoutMs, retries = 1, signal }) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      signal?.throwIfAborted();
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body), signal: signal || AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const error = new Error(`LLM HTTP ${response.status}: ${text.slice(0, 180)}`);
        error.retryable = response.status === 429 || response.status >= 500;
        throw error;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt >= retries || error.retryable === false) break;
    }
  }
  throw new Error(`LLM 调用失败：${lastError?.message || lastError}`);
}

export function createLLMClient(config = {}, { fetch: fetchImpl = globalThis.fetch, env = process.env } = {}) {
  const baseURL = String(config.llmBaseURL || '').replace(/\/$/, '');
  const model = config.llmModel || '';
  const apiKeyEnv = config.llmApiKeyEnv || 'NS_API_KEY';
  const apiKey = resolveProviderKey({ env, name: apiKeyEnv, explicit: config.llmApiKey, allowCredentials: env === process.env });
  const client = {
    enabled: Boolean(baseURL && model && apiKey),
    model,
    async complete(messages, { responseFormat, temperature = 0.1, maxTokens = 3000, timeoutMs = 60000, signal, retries = 1 } = {}) {
      if (!client.enabled) throw new Error(`LLM 未配置：需要 llmBaseURL、llmModel 与 ${apiKeyEnv}；可用 chunks/verbatim 离线模式`);
      const body = { model, messages, temperature, max_tokens: maxTokens, ...(config.llmDisableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}) };
      if (responseFormat) body.response_format = responseFormat;
      for (let attempt = 0; attempt <= retries; attempt++) {
        const json = await chatRequest(fetchImpl, `${baseURL}/chat/completions`, { apiKey, body, timeoutMs, retries, signal });
        const content = json.choices?.[0]?.message?.content;
        if (typeof content === 'string' && content.trim()) return content;
        if (Array.isArray(content)) {
          const joined = content.map(part => part?.text || '').join('');
          if (joined.trim()) return joined;
        }
      }
      throw new Error('LLM 响应缺少 choices[0].message.content（已重试）');
    },
    async completeJson(messages, options = {}) {
      const raw = await client.complete(messages, { ...options, responseFormat: options.responseFormat || { type: 'json_object' } });
      return extractJson(raw);
    },
  };
  return client;
}

export const DEFAULT_RETRIEVAL_TAG_ALLOWLIST = Object.freeze([
  '#topic/retrieval', '#topic/embedding', '#topic/relevance', '#topic/dedup',
  '#topic/preference', '#topic/deployment', '#topic/testing', '#topic/security',
  '#topic/frontend', '#topic/backend',
  '#topic/decision', '#topic/performance', '#topic/cost',
]);

function cleanRetrievalTagList(tags) {
  const list = Array.isArray(tags) ? tags : tags ? [tags] : [];
  return [...new Set(list.map(value => String(value || '').trim().toLocaleLowerCase())
    .map(value => value.startsWith('#') ? value : `#${value}`)
    .filter(value => /^#(project|topic)\/[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u.test(value)))];
}

/** 模型分事实标签只能来自受控允许列表；用户显式传入的全局 tags 不走此限制。 */
export function normalizeRetrievalTags(tags, allowlist = DEFAULT_RETRIEVAL_TAG_ALLOWLIST) {
  const allowed = new Set(cleanRetrievalTagList(allowlist));
  return cleanRetrievalTagList(tags).filter(tag => allowed.has(tag)).slice(0, 3);
}

export function buildFactExtractionPrompt({ content, mode = 'concise', mission = '', context = '', now = new Date().toISOString(), retrievalTagAllowlist } = {}) {
  const verbose = mode === 'verbose';
  const allowedRetrievalTags = cleanRetrievalTagList(retrievalTagAllowlist ?? DEFAULT_RETRIEVAL_TAG_ALLOWLIST);
  return [
    { role: 'system', content: [
      '你是 Hindsight 风格的长期记忆抽取器。只输出 JSON：{"facts":[...]}。',
      '每段输入通常产出 2–5 条粗粒度叙事事实；很短输入可只产 1 条。不要碎片化，不要输出解释。',
      '没有耐用事实时必须返回 {"facts":[]}。纯问题、闲聊、确认/续聊指令、重启通知等短暂状态，以及“像某物一样”这类不完整指代，不得改写成事实凑数。',
      '短句也可能是重要偏好、决定、约束、纠正或项目进展，不能仅因短而丢弃；优先保留助手已经确认完成的具体结果，而非复述用户命令。',
      '共指消解到具体实体；相对时间转 ISO occurredStart/End；mentionedAt 由系统提供，不编造。',
      '用户/外部客观事实 factType=world，agent 的所作所为 factType=experience，观察=observation，主观信念=opinion。',
      '实体 fields: {name,type,canonical}，type 仅 PERSON/ORG/LOCATION/PRODUCT/CONCEPT/OTHER。',
      '链接 fields: {target,type,weight}。只能引用输入给出的 msgId。同批新事实可用 documentId:序号，序号是 facts 数组下标，从 0 开始。因果边由结果指向明确的原因，用 caused_by。',
      '每条 field: text,factType,occurredStart,occurredEnd,entities,links,tags,retrieval,confidence；无日期用 null。决策正文保留原文明确给出的原因。',
      HINT_PROMPT,
      `每条 tags 最多 3 个，只能从此允许列表选择：${allowedRetrievalTags.join(' ') || '(已禁用，全部返回空数组)'}。不得发明标签。`,
      'tags 位于 KOOK 明文消息头，只能是非敏感的 #topic 主题。项目标签放 retrieval.topics。人名、地址、组织和其他实体只放加密 entities。',
      verbose ? 'verbose：保留更多上下文、推理链和关系，但仍只输出耐用事实。' : 'concise：压缩为清晰、独立、可检索的事实。',
      `当前时间 ${now}`,
    ].join('\n') },
    { role: 'user', content: `记忆使命：${mission || '保留 durable、具体、有证据价值的事实'}\n上下文：${context || '(无)'}\n\n输入：\n${content}` },
  ];
}

export function parseExtractedFacts(raw, { bank = 'default', documentId, chunkId = null, tags = ['#fact'], privateTags, context = '', mentionedAt = new Date().toISOString(), metadata = {}, factType: forcedFactType = null, retrievalTagAllowlist } = {}) {
  const list = Array.isArray(raw) ? raw : raw?.facts;
  const allowedRetrievalTags = cleanRetrievalTagList(retrievalTagAllowlist ?? DEFAULT_RETRIEVAL_TAG_ALLOWLIST);
  if (!Array.isArray(list)) throw new Error('事实抽取结果缺少 facts 数组');
  if (list.length > 20) throw new Error('单次抽取事实超过 20 条，已拒绝');
  return list.map((fact, index) => {
    if (!String(fact?.text || fact?.fact || '').trim()) return null;
    const factType = forcedFactType || fact.factType || fact.fact_type || 'world';
    const autoTag = factType === 'experience' ? '#exp' : factType === 'observation' ? '#observation' : factType === 'opinion' ? '#opinion' : '#fact';
    const links = (Array.isArray(fact.links) ? fact.links : []).map(link => {
      if (!link || typeof link !== 'object') return link;
      // 模型可能把文档内事实引用误放到 type（例如 documentId:0）。
      // 纠正为合法因果边。检索只在同批事实中解析序号。
      if (/^documentId:\d+$/i.test(String(link.type || link.link_type || ''))) {
        return { ...link, type: 'caused_by' };
      }
      // URL 是目标地址而非关系类型；其他未支持的关系安全归为语义边。
      // 不让可选的模型链接使整条事实丢失。
      if (!LINK_TYPES.has(String(link.type || link.link_type || 'entity'))) {
        return { ...link, type: 'semantic' };
      }
      return link;
    });
    const inferred = normalizeRetrievalTags(fact.tags, allowedRetrievalTags);
    const hints = fact.retrieval ?? { keywords: fact.keywords, aliases: fact.aliases };
    return normalizeUnit({
      bank, documentId, chunkId, context,
      text: fact.text || fact.fact,
      privateTags,
      retrieval: { ...hints, stateKey: undefined, validFrom: undefined, topics: [
        ...inferred.filter(tag => tag.startsWith('#project/')),
        ...(Array.isArray(hints.topics) ? hints.topics : []),
      ] },
      factType,
      contentHash: metadata.contentHash || null,
      tags: [...new Set([...tags, autoTag, ...inferred.filter(tag => tag.startsWith('#topic/'))])],
      occurredStart: fact.occurredStart || fact.occurred_start || null,
      occurredEnd: fact.occurredEnd || fact.occurred_end || null,
      mentionedAt,
      entities: fact.entities || [],
      links,
      confidence: fact.confidence ?? (factType === 'opinion' ? 0.5 : 1),
      metadata: { ...metadata, extractionIndex: index },
    });
  }).filter(Boolean);
}

export async function extractFacts(client, args) {
  const raw = await client.completeJson(buildFactExtractionPrompt(args), { maxTokens: args.maxTokens || 3000 });
  return parseExtractedFacts(raw, args);
}

export function buildObservationReconcilePrompt({ observations = [], facts = [], mission = '' }) {
  return [
    { role: 'system', content: [
      '你在整合长期观察。只输出 JSON：{"decisions":[{"action":"create|update|delete|skip","effect":"unrelated|repeats|changes|ends|adds","observationId":"...","text":"...","sourceMemoryIds":["..."],"scope":["#tag"]}]}',
      'repeats 只增加证据；changes/ends 必须保留“此前/现在”的历史，不抹掉旧理解；raw facts 永不修改。',
      'proofCount 由系统按去重 source ids 计算。只能引用输入实际给出的 fact 和 observation id。scope 不得跨组。',
      '输入 facts 是尚未被现有 observations 覆盖的新事实；有长期价值时必须 create，无长期价值时也必须用 skip 明确处理。',
      '每个输入 fact id 至少出现在一条 decision 的 sourceMemoryIds 中；没有现有 observation 不等于无需 create。只有 facts 为空才允许 decisions=[]。',
      `整合使命：${mission || '长期稳定、可证据回溯的观察'}`,
    ].join('\n') },
    { role: 'user', content: JSON.stringify({ observations, facts }) },
  ];
}

export function parseObservationDecisions(raw, facts, observations = null) {
  const list = raw?.decisions || (raw?.decision ? [raw.decision] : raw?.action ? [raw] : []);
  if (!Array.isArray(list) || (!list.length && facts.length)) throw new Error('观察对账结果缺少 decisions');
  const decisions = list.map(decision => validateObservationDecision(decision, facts));
  if (Array.isArray(observations)) {
    const allowed = new Set(observations.map(o => String(o.id || o.msgId)));
    for (const decision of decisions) {
      if (!['update', 'delete', 'reinforce', 'refine'].includes(decision.action)) continue;
      const target = String(decision.observationId || decision.id || '');
      if (!allowed.has(target)) throw new Error('观察对账引用了未输入的 observation id: ' + target);
    }
  }
  const covered = new Set(decisions.flatMap(decision => decision.sourceMemoryIds));
  const missing = facts.map(f => String(f.id || f.msgId)).filter(id => !covered.has(id));
  if (missing.length) throw new Error('观察对账遗漏 fact id: ' + missing.join(', '));
  return decisions;
}

/** 模型偶尔空答或伪造 id 时，把校验错误反馈给它做一次有界纠正；绝不放宽证据校验。 */
export async function completeObservationDecisions(client, args, { maxTokens = 4000, attempts = 2 } = {}) {
  const prompt = buildObservationReconcilePrompt(args);
  let messages = prompt;
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const raw = await client.completeJson(messages, { maxTokens });
    try { return parseObservationDecisions(raw, args.facts, args.observations); }
    catch (error) {
      lastError = error;
      messages = [...prompt,
        { role: 'assistant', content: JSON.stringify(raw) },
        { role: 'user', content: [
          '上次 JSON 未通过校验：' + error.message,
          '重新输出完整 JSON，不要解释。只能使用下列输入 id，并逐项覆盖所有 facts。',
          'fact ids: ' + args.facts.map(f => String(f.id || f.msgId)).join(', '),
          'observation ids: ' + (args.observations || []).map(o => String(o.id || o.msgId)).join(', '),
        ].join('\n') },
      ];
    }
  }
  throw lastError;
}

export function buildMentalModelDeltaPrompt({ model, newMemories = [] }) {
  return [
    { role: 'system', content: [
      '对 mental model 做增量编辑，不重写全文。未触及块必须逐字保留。',
      '块格式 <!-- mm:block-id -->。只输出 JSON：{"operations":[{"action":"replace|append|delete","id":"block-id","text":"..."}]}。',
      'id 必须原样使用现有块标记中的 block-id，不要包含 mm: 前缀。已有事实变化时必须 replace 对应块，不得 append 新值或保留过期值；只有新增主题才使用新 id。',
      '无基线或问题改变时才全量生成；空答案不是有效刷新。',
    ].join('\n') },
    { role: 'user', content: JSON.stringify({ sourceQuery: model.payload?.sourceQuery || model.question, current: model.text, newMemories: newMemories.map(m => ({ id: m.id || m.msgId, text: m.text, ts: m.ts })) }) },
  ];
}

export function buildReflectPrompt({ question, mentalModels = [], observations = [], memories = [], directives = [], bankConfig = {}, toolTrace = [] }) {
  const disposition = bankConfig.disposition || { skepticism: 3, literalism: 3, empathy: 3 };
  const pack = items => items.map(item => ({ id: item.id || item.msgId, text: item.text, stale: item.stale || false, proofCount: item.proofCount, occurredStart: item.occurredStart, occurredEnd: item.occurredEnd }));
  return [
    { role: 'system', content: [
      bankConfig.reflectMission || '基于检索证据回答，不编造来源。',
      `Disposition: skepticism=${disposition.skepticism}, literalism=${disposition.literalism}, empathy=${disposition.empathy}, biasStrength=${bankConfig.biasStrength ?? 0.5}`,
      '检索阶梯：mental models（stale 必须回查）→ observations（带证据与新鲜度）→ raw facts。',
      '只能引用实际提供的 id，格式 [id]；没有证据就明确说不知道。不要输出工具调用幻想。',
      ...directives.map(d => `硬规则：${d.text || d.content}`),
    ].join('\n') },
    { role: 'user', content: JSON.stringify({ question, mentalModels: pack(mentalModels), observations: pack(observations), memories: pack(memories), toolTrace }) },
  ];
}

export function validateCitations(answer, allowedIds) {
  const allowed = new Set([...allowedIds].map(String));
  const citations = [...String(answer).matchAll(/\[([A-Za-z0-9][A-Za-z0-9_.:-]{1,})\]/g)].map(m => m[1]);
  const unknown = [...new Set(citations.filter(id => !allowed.has(id)))];
  return { ok: unknown.length === 0, citations: [...new Set(citations)], unknown };
}

export async function reflect(client, args) {
  const allowed = [...args.mentalModels, ...args.observations, ...args.memories].map(m => m.id || m.msgId);
  const answer = await client.complete(buildReflectPrompt(args), { maxTokens: args.maxTokens || 3000, temperature: 0.2 });
  const validation = validateCitations(answer, allowed);
  if (!validation.ok) throw new Error(`reflect 引用了未检索 id: ${validation.unknown.join(', ')}`);
  return { answer, citations: validation.citations, basedOn: allowed.filter(id => validation.citations.includes(id)), toolTrace: args.toolTrace || [] };
}
