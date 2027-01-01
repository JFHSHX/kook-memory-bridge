import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { apply, __internals } from '../lib/index.js';
import { readMemory, parseMemoryMessage, KOOK_UNIT_MESSAGE_LIMIT } from '../lib/core.js';
import { retainDocument } from '../lib/retain.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-integrity-'));
const original = globalThis.fetch;
after(() => {
  globalThis.fetch = original;
  fs.rmSync(root, { recursive: true, force: true });
});
const key = Buffer.alloc(32, 17);
const long = '记忆的第一行\n第二行是项目计划。'.repeat(170);
const task = { mode: 'verbatim', documentId: 'long', text: long };

// 每个用例有独立索引、模拟频道和模型，重建从真正的 kmb2 消息解密。
function setup(options = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  const cfg = {
    dataDir: dir, botToken: 'mock', key: key.toString('hex'), channelId: 'channel',
    apiBase: 'https://kook.invalid/api/v3', embeddingProvider: 'none', retainDedup: 'block', ...options,
  };
  const state = { messages: [], fail: 0, loseReply: 0, attempts: 0, reads: 0 };
  globalThis.fetch = async (url, options = {}) => {
    const endpoint = new URL(url).pathname;
    if (endpoint.endsWith('/message/list')) {
      state.reads++;
      if (state.failRead) throw new Error('无法核对频道');
      return Response.json({ code: 0, data: { items: state.messages } });
    }
    if (endpoint.endsWith('/message/create')) {
      if (++state.attempts === state.fail) throw new Error('模拟发送失败');
      const id = String(state.messages.length + 1);
      const content = JSON.parse(options.body).content;
      assert.ok(content.length <= KOOK_UNIT_MESSAGE_LIMIT);
      state.messages.push({ id, content, create_at: Date.now() });
      if (state.attempts === state.loseReply) throw new Error('模拟回执丢失');
      return Response.json({ code: 0, data: { msg_id: id, msg_timestamp: Date.now() } });
    }
    if (endpoint.endsWith('/chat/completions')) {
      const text = '用户偏好团队每周一开会';
      const { messages } = JSON.parse(options.body);
      const content = JSON.stringify(messages[0].content.includes('"decisions"')
        ? { decisions: [{ action: 'create', effect: 'adds', text, sourceMemoryIds: ['1'] }] }
        : { facts: [{ text }] });
      return Response.json({ choices: [{ message: { content } }] });
    }
    if (endpoint.endsWith('/embeddings')) return Response.json({}, { status: 503 });
    throw new Error('未模拟的调用 ' + endpoint);
  };
  const tools = __internals.buildTools(cfg);
  const call = (name, args) => tools.find(t => t.name === name).execute(args);
  return {
    cfg, dir, state, rows: () => readMemory(dir),
    decoded: () => state.messages.map(m => parseMemoryMessage(m.content, key).unit),
    dropIndex: () => fs.unlinkSync(path.join(dir, 'index.jsonl')),
    retain: args => call('kook_retain', { mode: 'verbatim', ...args }),
    recall: query => call('kook_recall', { relevantOnly: true, query }),
  };
}

test('只拦同一范围的精确重复，标签顺序无关，不同库和事件时间分别写入', async () => {
  const { retain } = setup();
  const text = '团队完成月度回顾';
  const first = await retain({ text, tags: ['#a', '#b'] });
  const dup = await retain({ text, tags: ['#b', '#a'] });
  assert.equal(dup.count, 0);
  assert.equal(dup.duplicates[0].matchedId, first.id);
  for (const extra of [
    { tags: ['#a', '#b'], bank: 'work' }, { tags: ['#a'] },
    { occurredStart: '2026-11-12' }, { occurredStart: '2026-12-12' },
  ]) assert.equal((await retain({ text, ...extra })).count, 1);
});

test('reinforce 精确命中的 duplicateOf 可以从密文恢复', async () => {
  const { retain, decoded } = setup({ retainDedup: 'reinforce' });
  const first = await retain({ text: '用户喜欢中文' });
  await retain({ text: '用户喜欢中文' });
  assert.equal(decoded()[1].metadata.duplicateOf, first.id);
});

test('冷索引自动重建后才判断重复', async () => {
  const { dropIndex, retain, state, rows } = setup();
  const text = '周三下午进行代码评审';
  await retain({ text, documentId: 'old' });
  dropIndex();
  const second = await retain({ text, documentId: 'new' });
  assert.deepEqual([second.count, state.messages.length, rows().length], [0, 1, 1]);
});

for (const mode of ['off', 'block']) {
  test(mode + ' 下两个私有项目可分别召回同文事实', async () => {
    const { retain, recall } = setup({ retainDedup: mode });
    const projects = ['#project/银杉', '#project/雪松'];
    for (const tag of projects) await retain({ text: '负责人是阿元', privateTags: [tag] });
    for (const tag of projects) assert.equal((await recall(tag)).count, 1);
  });
}

test('过期、结束和已取代的记录不阻止重新启用', async () => {
  const { retain, recall } = setup();
  const text = '银杉周报采用双周制';
  for (const retrieval of [{ status: 'ended' }, { status: 'superseded' }, { validUntil: '2001-01-01T00:00:00Z' }]) {
    await retain({ text, retrieval });
  }
  assert.equal((await retain({ text })).count, 1);
  assert.equal((await recall(text)).count, 1);
});

test('同文更换实体、关键词、别名、项目、上下文或手动链接时保留新信息', async () => {
  const { retain } = setup();
  const text = '银杉使用独立账号';
  for (const extra of [
    {}, { entities: ['甲组'] }, { entities: ['乙组'] }, { context: '测试环境' }, { metadata: { project: '乙' } },
    { retrieval: { keywords: ['银杉'] } }, { retrieval: { aliases: { 银杉: ['小树'] } } },
    { retrieval: { topics: ['#project/北区'] } }, { links: [{ target: '2', type: 'semantic' }] },
  ]) {
    assert.equal((await retain({ text, ...extra })).count, 1);
    assert.equal((await retain({ text, ...extra })).count, 0);
  }
});

test('自动抓取的同文档过滤也区分私有项目', async () => {
  const { cfg, dir } = setup();
  const retain = tag => retainDocument(cfg, dir, {
    text: '团队每周一例会', privateTags: [tag], autoCaptureFallback: true, mode: 'verbatim',
  });
  assert.equal((await retain('#project/银杉')).count, 1);
  assert.equal((await retain('#project/雪松')).count, 1);
  assert.equal((await retain('#project/雪松')).quality.duplicates, 1);
});

for (const [label, text, changed] of [
  ['数字', '项目决定将正式环境的接口访问超时时间从默认值调整到 30 秒，其他设置保持原样。', s => s.replace('30', '60')],
  ['否定', '用户希望每次部署测试通过后自动发布到生产环境，并将操作结果通知项目负责人。', s => s.replace('自动发布', '不要自动发布')],
]) {
  test('近似命中仅作提示，保留' + label + '变化', async () => {
    for (const retainDedup of ['block', 'reinforce']) {
      const { retain, decoded } = setup({ retainDedup, embeddingProvider: 'local' });
      const first = await retain({ text });
      const next = await retain({ text: changed(text) });
      assert.equal(next.count, 1);
      assert.equal(next.similar[0].matchedId, first.id);
      assert.deepEqual(next.duplicates, []);
      assert.equal(decoded()[1].metadata.duplicateOf, undefined);
    }
  });
}

test('关闭 embedding 时更正可写入，且无向量缓存', async () => {
  const { retain, dir } = setup();
  await retain({ text: '请将服务请求超时调整到 30 秒' });
  assert.equal((await retain({ text: '请将服务请求超时调整到 60 秒' })).count, 1);
  assert.equal(fs.existsSync(path.join(dir, 'vectors.json')), false);
});

test('开头的比较符号与小数点有实际含义', async () => {
  const { retain } = setup();
  for (const text of ['<30 秒', '>30 秒', '.5 秒', '5 秒']) {
    assert.equal((await retain({ text })).count, 1, text);
  }
});

test('向量服务失败时可保留事实并返回降级说明', async () => {
  const { retain } = setup({
    embeddingProvider: 'remote', embeddingBaseURL: 'https://model.invalid/v1',
    embeddingModel: 'mock', embeddingApiKey: 'mock',
  });
  await retain({ text: '生产环境使用甲网关' });
  const result = await retain({ text: '生产环境使用乙网关' });
  assert.equal(result.count, 1);
  assert.ok(result.embeddingFallback.length);
});

test('分片保留纯空白段、换行和多字节字符，超过 10 片仍可重建', async () => {
  const { retain, decoded, dropIndex, rows } = setup({ retainDedup: 'off' });
  const text = '甲 乙\n🐉'.repeat(2200) + ' '.repeat(6000) + '末尾';
  const saved = await retain({ ...task, text });
  assert.ok(saved.count > 10);
  const parts = decoded();
  assert.ok(parts.some(p => !p.text.trim()));
  assert.equal(parts.map(p => p.text).join(''), text);
  dropIndex();
  assert.equal((await retain({ ...task, text })).count, 0);
  assert.equal(rows().sort((a, b) => a.metadata.splitIndex - b.metadata.splitIndex).map(p => p.text).join(''), text);
});

for (const failure of ['fail', 'loseReply']) {
  test('分片重试核对频道，覆盖' + (failure === 'fail' ? '发送失败' : '已发送但未收到回执'), async () => {
    const { retain, state, decoded, rows, dropIndex } = setup();
    state[failure] = 2;
    await assert.rejects(retain(task), error => {
      assert.deepEqual(error.completedIds, ['1']);
      assert.equal(error.nextSplitIndex, 1);
      return true;
    });
    assert.equal(rows().length, 1);
    const before = state.messages.length;
    if (failure === 'fail') dropIndex();
    state.failRead = true;
    await assert.rejects(retain(task), /无法核对频道/);
    assert.equal(state.messages.length, before);
    state.failRead = false;
    const resumed = await retain(task);
    const parts = decoded();
    assert.equal(resumed.reusedIds.length, before);
    assert.equal(resumed.count, parts.length - before);
    assert.equal(parts.length, parts[0].metadata.splitTotal);
    assert.deepEqual(parts.map(p => p.metadata.splitIndex), parts.map((_, i) => i));
    assert.equal(new Set(parts.map(p => p.mentionedAt)).size, 1);
    assert.equal(parts.map(p => p.text).join(''), task.text);
    assert.equal(rows().length, parts.length);
    const replay = await retain(task);
    assert.equal(replay.count, 0);
    assert.deepEqual(replay.reusedIds, state.messages.map(m => m.id));
  });
}

test('单片不能阻止独立事实，分片请求也区分显式标签', async () => {
  const { retain, decoded } = setup();
  const first = await retain(task);
  assert.ok(first.count > 1);
  assert.equal((await retain({ text: decoded()[0].text, documentId: 'separate' })).count, 1);
  assert.ok((await retain({ ...task, privateTags: ['#project/雪松'] })).count > 1);
});

test('重试时向量服务不可用也不会改变分片边界', async () => {
  const { state, retain, decoded } = setup({
    embeddingProvider: 'remote', embeddingBaseURL: 'https://model.invalid/v1',
    embeddingModel: 'mock', embeddingApiKey: 'mock',
  });
  state.fail = 2;
  await assert.rejects(retain(task), /模拟发送失败/);
  const result = await retain(task);
  assert.deepEqual(result.reusedIds, ['1']);
  assert.equal(decoded().map(p => p.text).join(''), task.text);
});

test('off 下无显式文档 ID 的第二次记录中断，不复用上一批的尾片', async () => {
  const { state, retain, decoded } = setup({ retainDedup: 'off' });
  const args = { text: long };
  const first = await retain(args);
  state.fail = first.count + 2;
  await assert.rejects(retain(args), /模拟发送失败/);
  const resumed = await retain(args);
  assert.equal(resumed.count, first.count - 1);
  assert.equal(decoded().slice(first.count).map(p => p.text).join(''), long);
  state.loseReply = state.attempts + first.count;
  await assert.rejects(retain(args), /模拟回执丢失/);
  assert.equal((await retain(args)).count, 0);
  assert.equal(decoded().length, 3 * first.count);
});

test('observation 在 verbatim、chunks 和无模型回退下均拒绝超限正文', async () => {
  const { retain, state } = setup();
  for (const mode of ['verbatim', 'chunks', 'concise']) {
    await assert.rejects(retain({ ...task, mode, factType: 'observation' }), /安全传输预算/);
  }
  assert.equal(state.attempts, 0);
});

test('相邻同文分块按位置写入，重放复用所有位置', async () => {
  const { retain, decoded } = setup();
  const text = '甲乙丙丁'.repeat(100) + '第五个阶段';
  const args = { mode: 'chunks', chunkSize: 200, overlap: 0, text };
  await retain(args);
  assert.deepEqual(decoded().map(p => p.metadata.chunkIndex), [0, 1, 2]);
  assert.equal((await retain(args)).reusedIds.length, 3);
  const other = { ...args, documentId: 'other', text: '甲'.repeat(199) + '\n' + ' '.repeat(400) + '乙' };
  const result = await retain(other);
  assert.equal(result.facts.map(f => f.text).join(''), other.text);
});

test('预算内每片保留手动关系，无法容纳时在首次发送前失败', async () => {
  const { retain, decoded, state } = setup();
  const links = Array.from({ length: 20 }, (_, i) => ({ target: 'old-' + i, type: 'semantic', weight: 0.8 }));
  await retain({ text: '甲乙丙丁'.repeat(125), links });
  const parts = decoded();
  assert.ok(parts.length > 1);
  for (const part of parts) assert.deepEqual(part.links, links);
  const impossible = links.map(link => ({ ...link, target: link.target + 'Z'.repeat(200) }));
  await assert.rejects(retain({ ...task, links: impossible }), /安全传输预算/);
  assert.equal(state.attempts, parts.length);
});

test('非默认库自动抓取达到阈值，只整理对应的库', async () => {
  const { cfg, rows } = setup({
    bank: 'work', autoCapture: true, autoConsolidate: true, autoConsolidateThreshold: 1,
    llmBaseURL: 'https://model.invalid/v1', llmModel: 'mock', llmApiKey: 'mock',
  });
  const handlers = new Map();
  apply({ inject() {}, on: (name, fn) => handlers.set(name, fn) }, cfg);
  const auto = __internals.getAutoConsolidation(cfg);
  try {
    await handlers.get('turn/end')({ sessionId: 's', events: [{ role: 'user', content: '用户偏好团队每周一开会' }] });
    assert.deepEqual(auto.status().pendingByBank, { work: 1 });
    auto.start();
    await auto.run();
    assert.deepEqual(auto.status().pendingByBank, {});
    assert.deepEqual(rows().map(r => [r.kind, r.bank]), [['memory', 'work'], ['observation', 'work']]);
  } finally { auto.stop(); }
});

test('同一索引并发首写只新增一次', async () => {
  const { retain, state } = setup();
  const attempts = await Promise.all(Array.from({ length: 4 }, () => retain({ text: '新的并发写入' })));
  assert.equal(attempts.reduce((sum, r) => sum + r.count, 0), 1);
  assert.equal(state.messages.length, 1);
});

test('进程间写锁可回收死进程，两个进程共享目录只写一条', async () => {
  const { dir, cfg, rows } = setup();
  fs.writeFileSync(path.join(dir, 'index.jsonl'), '');
  const lock = path.join(dir, 'retain.lock');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, '99999999-00000000-0000-0000-0000-000000000000'), '');
  const script = `
    import { kook } from '${new URL('../lib/core.js', import.meta.url)}';
    import { retainDocument } from '${new URL('../lib/retain.js', import.meta.url)}';
    kook.send = async () => {
      await new Promise(resolve => setTimeout(resolve, 150));
      return { msg_id: String(process.pid), msg_timestamp: Date.now() };
    };
    const cfg = JSON.parse(process.argv[1]);
    const result = await retainDocument(cfg, cfg.dataDir, { text: '模拟跨进程并发写入', mode: 'verbatim' });
    process.stdout.write(String(result.count));
  `;
  const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(cfg)], { timeout: 10000 });
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(results.map(r => r.stdout).sort(), ['0', '1']);
  assert.equal(rows().length, 1);
  assert.equal(fs.existsSync(lock), false);
});
