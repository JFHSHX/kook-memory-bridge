// Entirely synthetic. Keep real labels outside the checkout.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { writeMemory } from '../plugin/lib/core.js';
import { normalizeUnit } from '../plugin/lib/units.js';
import { evaluateFile } from '../standalone/evaluate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-replay-'));
const rows = [],
  cases = [];
const add = (id, text, fields = {}) =>
  rows.push({
    id,
    msgId: id,
    ts: Date.parse('2025-05-05'),
    ...normalizeUnit({ text, mentionedAt: '2025-05-05', ...fields }),
  });
const ask = (category, query, ...relevantIds) => cases.push({ category, query, relevantIds });
const subjects = [
  ['月末报表（简称月报）交给何清负责，周五前提交。', '月报谁管？', '月底汇总归谁负责？'],
  ['灰度发布（又称金丝雀发布）先覆盖百分之五的流量。', '金丝雀发布？', '小流量上线的比例是多少？'],
  ['持续集成（CI）在代码提交后自动运行单元测试。', 'CI 跑什么？', '代码提交后会执行哪些检查？'],
  ['灾难恢复（简称灾备）的演练安排在每周三。', '灾备演练？', '什么时候进行灾难恢复演习？'],
  ['单点登录（SSO）因超时停用，改为密码登录。', 'SSO 为何停用？', '为什么关掉统一登录？'],
  ['数据仓库（简称数仓）由玲玲负责维护。', '数仓负责人？', '谁负责维护数据仓库？'],
  ['服务等级协议（SLA）要求可用性达到百分之九十九。', 'SLA 要求？', '服务水平协议规定的可用率是多少？'],
  ['消息队列（MQ）已切换到 RabbitMQ，批量发送。', 'MQ 切到哪？', '现在用哪一个消息中间件？'],
  ['存储迁移（又称搬库）定在周六晚上。', '搬库时间？', '周几开始迁移存储？'],
  ['代码审查（简称评审）必须由两名同事批准。', '评审几人？', '审代码要几位同事同意？'],
];
subjects.forEach(([body, short], i) => {
  add('s' + i, body);
  ask('short', short, 's' + i);
});
subjects.forEach(([, , question], i) => ask('paraphrase', question, 's' + i));
const projects = ['Atlas', 'Orion', 'Lumen', 'Iris', 'Grove'];
for (const [i, name] of projects.entries()) {
  for (const [key, field, value] of [
    ['cache', '缓存', ['Redis', 'Memcached', 'Valkey', '本地文件', 'KeyDB'][i]],
    ['report', '日报负责人', ['小林', '徐阳', '江岩', '明月', '韩枫'][i]],
  ]) {
    add(name + key, field + '是' + value + '。', { privateTags: ['#project/' + name] });
    ask('project', name + ' 的' + field + '是什么？', name + key);
  }
}
for (const [i, thing] of ['白桦行程', '南站班车', '摄影讲座', '市集开幕', '图书展览'].entries()) {
  for (const [n, year] of [2023, 2025].entries()) {
    add('date' + i + n, thing + '地点是' + (n ? '东门' : '西门') + '。', {
      retrieval: { stateKey: 'schedule/event' + i, validFrom: year + '-02-01T00:00:00Z' },
    });
  }
  ask('temporal', thing + '现在的地点？', 'date' + i + '1');
  ask('temporal', thing + '的历史地点？', 'date' + i + '0', 'date' + i + '1');
}
for (const q of [
  'Atlas 的缓存密码？',
  'Orion 的日报文件路径？',
  'Lumen 的周报负责人？',
  'Zephyr 的缓存是什么？',
  'Grove 的备份周期？',
  '月报经费多少钱？',
  '灾备机房的温度？',
  'MQ 的接入密钥？',
  '评审工具许可证？',
  '数仓建设预算？',
  '代码审查的在线网址？',
  '摄影讲座的票价？',
  '图书展览的作者？',
  '南站班车的车牌号？',
  '白桦行程的航班号？',
  '陶瓷釉料怎么配？',
  '火山喷发的原理',
  '意大利面的热量',
  '潮水何时上涨',
  '水星公转周期',
])
  ask('negative', q);
add('other', 'Atlas 的缓存密码，隔离测试。', { bank: 'another' });
const fetchOriginal = globalThis.fetch;
try {
  assert.equal(cases.length, 60);
  globalThis.fetch = async () => {
    throw new Error('离线评测禁止联网');
  };
  writeMemory(dir, rows);
  const file = path.join(dir, 'fixture.jsonl');
  fs.writeFileSync(file, cases.map((item) => JSON.stringify(item)).join('\n'));
  const before = fs.readFileSync(path.join(dir, 'index.jsonl'));
  const report = await evaluateFile(file, dir, {}, 'default', { compareLocal: true });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['fixture.jsonl', 'index.jsonl']);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'index.jsonl')), before);
  assert.doesNotMatch(JSON.stringify(report), /Atlas|白桦行程|s2"|代码审查/);
  for (const key of ['baseline', 'enriched']) {
    const m = report[key];
    console.log(
      key,
      'hits',
      m.hits,
      'of',
      m.answerable,
      'precision',
      m.precisionAt3.toFixed(3),
      'false accepts',
      m.falseAccepts,
    );
    for (const [name, r] of Object.entries(m.groups))
      console.log(
        name,
        r.hits,
        r.relevant + '/' + r.returned,
        'miss',
        r.missedLines.join(','),
        'unexpected',
        r.unexpectedLines.join(','),
      );
  }
  assert.equal(report.enriched.queries, 60);
  assert.deepEqual(report.changes, {
    gainedLines: [3, 15],
    lostLines: [],
    newUnexpectedLines: [],
    resolvedUnexpectedLines: [],
  });
  for (const result of [report.baseline, report.enriched]) {
    assert.equal(result.firstHits, result.hits);
    assert.equal(result.turnHitAt1, result.firstHits / result.answerable);
    assert.equal(result.groups.negative.turnHitAt1, 0);
    assert.ok(result.falseAccepts <= 1);
    assert.equal(result.groups.project.hits, 10);
    assert.equal(result.groups.project.precisionAt3, 1);
    assert.equal(result.groups.temporal.hits, 10);
    assert.equal(result.groups.temporal.precisionAt3, 1);
  }
  assert.ok(report.enriched.groups.short.hits >= 9);
  assert.ok(report.enriched.groups.paraphrase.hits >= 7);
  assert.ok(report.enriched.hits >= report.baseline.hits);
} finally {
  globalThis.fetch = fetchOriginal;
  fs.rmSync(dir, { recursive: true, force: true });
}
