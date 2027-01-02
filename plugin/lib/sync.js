import { previewRevision } from './reconcile.js';

const fingerprint = (items, channel) =>
  previewRevision(new Map(items.map((i) => [String(i.id), i])), [channel], '');

// KOOK pagination has no snapshot token. Recheck all heads after the final channel
// and only retry once. A retry rebuilds the entire candidate set from scratch.
export async function scanChannels({ channels, list, pageSize, maxPages, anchors, unchanged }) {
  async function page(channel, msgId = '') {
    const data = await list(channel, { pageSize, msgId, flag: 'before' });
    if (!unchanged()) throw new Error('重建期间缓存已改变，请重试');
    const items = data?.items;
    if (
      !Array.isArray(items) ||
      items.some(
        (item) =>
          !item?.id ||
          typeof item.content !== 'string' ||
          (item.target_id && String(item.target_id) !== channel),
      )
    ) {
      throw new Error('KOOK 分页响应不完整，重建已中止且旧缓存未改动');
    }
    return items;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const seen = new Map();
    const sources = new Map();
    const heads = [];
    for (const channel of channels) {
      const cursors = new Set();
      const anchor = anchors?.find((h) => h.channel === channel)?.id;
      let cursor = '',
        found = false;
      for (let n = 0; n < maxPages; n++) {
        const items = await page(channel, cursor);
        if (n === 0) {
          const latest = items.reduce(
            (a, b) => (!a || Number(a.create_at) < Number(b.create_at) ? b : a),
            null,
          );
          heads.push({ channel, id: latest ? String(latest.id) : '', digest: fingerprint(items, channel) });
        }
        for (const item of items) {
          const id = String(item.id);
          if (sources.has(id) && sources.get(id) !== channel)
            throw new Error('多个频道返回相同消息 ID，旧缓存未改动');
          sources.set(id, channel);
          seen.set(id, item);
          if (anchor && String(item.id) === anchor) found = true;
        }
        if (found || items.length < pageSize) break;
        const oldest = items.reduce((a, b) => (Number(a.create_at || 0) < Number(b.create_at || 0) ? a : b));
        cursor = String(oldest.id);
        if (cursors.has(cursor)) throw new Error('KOOK 历史分页游标未前进，重建已中止且旧缓存未改动');
        cursors.add(cursor);
        if (n === maxPages - 1) throw new Error(`历史超过 ${maxPages * pageSize} 条，重建已中止且旧缓存未改动`);
      }
      if (anchors && !found) {
        // A missing anchor can indicate deletion or a channel reset.
        return scanChannels({ channels, list, pageSize, maxPages, unchanged });
      }
    }
    let stable = true;
    for (const head of heads) {
      if (fingerprint(await page(head.channel), head.channel) !== head.digest) {
        stable = false;
        break;
      }
    }
    if (stable) return { seen, sources, heads, retries: attempt, incremental: !!anchors };
  }
  throw new Error('扫描期间频道持续变化，仍需同步。请稍后重新预检，旧缓存未改动');
}
