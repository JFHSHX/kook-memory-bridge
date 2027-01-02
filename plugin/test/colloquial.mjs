// Deliberately overlapping synthetic subjects, including unsupported fields.
import assert from 'node:assert/strict';
import { __internals } from '../lib/index.js';
import { normalizeUnit } from '../lib/units.js';
const make = (id, text) => ({ ...normalizeUnit({ text }), ts: Date.now(), id, msgId: id });
const entries = [
  ['a', '桂花图书馆的邮政编码是 300000。'],
  ['b', '松塔图书馆有两层，去年重新装修。'],
  ['c', '桂花图书馆的联系电话已经改成总机。'],
  ['d', '海滨展馆的门票价格为二十元。'],
  ['e', '海滨展馆的服务台周五关闭。'],
  ['f', 'Orion 搜索服务报警阈值是 200 毫秒。'],
  ['g', 'Atlas 搜索服务只在测试时启用。'],
  ['h', '北海压缩机的质保期为两年。'],
  ['i', '南海压缩机的生产日期是去年。'],
  ['j', '离线归档失败时，自动重试三次。'],
  ['k', '离线归档文档过长会按段落拆分。'],
  ['l', '迁移脚本使用幂等写入，重复执行不增加条数。'],
  ['m', '自动汇总报告仅在每周三执行。'],
  ['n', '银河报表的标题是月度进度。'],
  ['o', '红松邮箱服务已停用。'],
  ['p', '绣球传输服务的短消息传输预算充足，全部发送成功。'],
  ['q', '热更新 v3.1.4 还没正式发布。'],
  ['r', '热更新 v3.1.3 正式发布，标题是修复断线。'],
  ['s', '夜莺提取成功，事实已保存。'],
  ['t', '赤松仓库的地址是南边。'],
].map((a) => make(...a));
const cases = [
  ['桂花图书馆邮编', 'a'],
  ['海滨展馆票价', 'd'],
  ['Orion 搜索服务报警门槛是多少？', 'f'],
  ['北海压缩机保修期是多久？', 'h'],
  ['离线归档失败了怎么办？', 'j'],
  ['离线归档文档太长了怎么分成几段？', 'k'],
  ['迁移脚本重新跑一次会重复吗？', 'l'],
  ['银河报表标题叫啥？', 'n'],
  ['热更新 v3.1.3 发布的标题是啥？', 'r'],
  ['桂花图书馆电话是多少？', 'c'],
  ['赤松仓库的地址在哪？', 't'],
  ['自动汇总报告周几执行？', 'm'],
  ['Orion 搜索服务邮政编码'],
  ['Atlas 搜索服务报警门槛是多少？'],
  ['松塔图书馆邮编'],
  ['松塔图书馆的电话是多少？'],
  ['南海压缩机保修期'],
  ['离线归档服务联系电话'],
  ['Orion 搜索服务质保期'],
  ['银河报表邮编'],
  ['热更新 v3.1.4 的发布说明'],
  ['热更新 v3.1.4 发布主题？'],
  ['夜莺提取不到任何事实怎么办？'],
  ['绣球短消息发不出去的原因？'],
  ['红松邮箱服务电话号码'],
  ['赤松仓库联系邮箱'],
  ['南海压缩机保修期是几年？'],
  ['Atlas 搜索服务官网地址'],
  ['海滨展馆联系电话'],
  ['松塔图书馆票价'],
];
for (const [q, target] of cases) {
  const r = await __internals.searchInjection(entries, q, { explain: true });
  assert.deepEqual(r.meta.resultIds, target ? [target] : [], q);
}
const inspect = (text, query) => __internals.searchInjection([make('one', text)], query, { explain: true });
const notReleased = await inspect('蓝莓 v3.0.0 尚未发布', '蓝莓 v3.0.0 发布主题');
assert.equal(notReleased.meta.excluded[0].reason, 'unreleased');
const status = await inspect('蓝莓 v3.0.0 尚未发布', '蓝莓 v3.0.0 是否发布？');
assert.deepEqual(status.meta.resultIds, ['one']);
const detail = await inspect('松塔服务已上线。', '松塔服务邮编');
assert.equal(detail.meta.excluded[0].reason, 'attribute');
console.log('✓ 30 条口语及同类项目回归，12 道有答案题准确命中、18 道无答案题不注入，区分发布状态与内容');
