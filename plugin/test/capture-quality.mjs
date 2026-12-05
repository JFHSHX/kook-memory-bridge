import assert from 'node:assert/strict';
import { lowValueAutoFactReason, filterAutoCaptureUnits, normalizeFactText, shouldSkipAutoCapture } from '../lib/capture-quality.js';

const lowValue = [
  '已重启', '系统已完成重启', '用户已重启', '继续', '像Hindsight一样',
  'OK',
];
for (const text of lowValue) assert.ok(lowValueAutoFactReason(text), `应过滤：${text}`);

const durable = [
  '先不推', '推github', '0.4.1 release', '用户偏好 Vue', '决定使用 Nemotron',
  '不要使用 Step 5', '纠正：版本是 0.4.2', '已重启，Mental 页面自动刷新验证通过', '不',
  '以后都用 pnpm，好吗？', '你可以别再用 React 了吗？', '为什么不能用Embedding',
];
for (const text of durable) assert.equal(lowValueAutoFactReason(text), '', `应保留：${text}`);
assert.equal(normalizeFactText(' 用户偏好  Vue。 '), normalizeFactText('用户偏好 vue'));
assert.notEqual(normalizeFactText('版本 1.2'), normalizeFactText('版本 12'));
assert.notEqual(normalizeFactText('0.4.1 release'), normalizeFactText('0.41 release'));
assert.notEqual(normalizeFactText('2026.1.2'), normalizeFactText('2026.12'));
assert.notEqual(normalizeFactText('使用 Foo Bar'), normalizeFactText('使用 Foobar'));

const existing = [{ kind: 'memory', bank: 'default', factType: 'world', contentHash: 'doc-a', text: '用户偏好 TypeScript' }];
const unit = (text, extra = {}) => ({ kind: 'memory', bank: 'default', factType: 'world', contentHash: 'doc-a', text, ...extra });
const filtered = filterAutoCaptureUnits([
  unit('用户偏好 TypeScript。'),
  unit('用户偏好 TypeScript', { contentHash: 'doc-b' }),
  unit('用户不偏好 TypeScript'),
  unit('用户偏好 TypeScript 5'),
  unit('用户偏好 Vue'),
  unit('用户偏好 TypeScript', { bank: 'other' }),
  unit('用户偏好 TypeScript', { factType: 'experience' }),
  unit('继续'),
], existing);
assert.equal(filtered.duplicates.length, 1);
assert.equal(filtered.lowValue.length, 1);
assert.deepEqual(filtered.units.map(item => item.text), [
  '用户偏好 TypeScript', '用户不偏好 TypeScript', '用户偏好 TypeScript 5', '用户偏好 Vue',
  '用户偏好 TypeScript', '用户偏好 TypeScript',
]);
const timed = filterAutoCaptureUnits([
  unit('用户偏好 TypeScript', { occurredStart: '2026-01-01T00:00:00Z' }),
  unit('用户偏好 TypeScript', { occurredStart: '2026-01-02T00:00:00Z' }),
], []);
assert.equal(timed.units.length, 2, '同文档同文本但事发时间不同必须保留');
const capture = { capturedPrompt: '继续', capturedConversation: '继续\n\n旧助手结果' };
assert.equal(shouldSkipAutoCapture(capture, '继续', '旧助手结果'), true);
assert.equal(shouldSkipAutoCapture(capture, '继续', ''), true);
assert.equal(shouldSkipAutoCapture(capture, '继续', '新的助手结果'), false);
console.log('✓ 保守去噪；重要短句和疑问偏好保留；同文档幂等；跨文档/否定/数字/版本不合并；完整会话指纹');
