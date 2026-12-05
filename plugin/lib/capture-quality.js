const CONTINUATIONS = new Set([
  '继续', '好的', '好', '嗯', '是的', '对', '没错', '没问题', '可以', '行', '收到', '了解', '明白',
  '开始', '执行', '重试', '再来', '确认', '同意', '谢谢', '感谢', 'ok', 'okay', 'yes', 'continue',
]);

export function normalizeFactText(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase().trim()
    .replace(/\s+/g, ' ')
    .replace(/^[，。！？、,.!?；;：:"“”‘’（）()[\]{}<>《》]+|[，。！？、,.!?；;：:"“”‘’（）()[\]{}<>《》]+$/g, '');
}

export function lowValueAutoFactReason(value) {
  const text = String(value || '').normalize('NFKC').trim();
  if (!text) return 'empty';
  const compact = normalizeFactText(text);
  if (!compact) return 'empty';
  if (CONTINUATIONS.has(compact)) return 'continuation';
  if (/^像.{1,80}一样$/.test(compact)) return 'meta-reference';
  const withoutActor = compact.replace(/^(用户|系统|服务|应用|助手|dsh|kook|user|assistant)/i, '');
  if (/^(已|已经|刚刚|刚)?(完成)?(重启|重新启动|restart)(了|完成)?$/i.test(withoutActor)
    || /^(重启|重新启动|restart)(已|已经)?完成$/i.test(withoutActor)) return 'transient-status';
  // 疑问句也可能包含明确偏好（如“以后都用 pnpm，好吗？”），不能用正则猜语义。
  return '';
}

export function shouldSkipAutoCapture(session, prompt, assistant) {
  const conversation = [prompt, assistant].filter(Boolean).join('\n\n');
  return conversation === session.capturedConversation || (!assistant && prompt === session.capturedPrompt);
}

export function filterAutoCaptureUnits(units, existing) {
  const keyOf = entry => (entry.contentHash || entry.metadata?.contentHash)
    ? `${entry.bank || 'default'}\u0000${entry.factType || 'world'}\u0000${entry.contentHash || entry.metadata?.contentHash}\u0000${entry.occurredStart || ''}\u0000${entry.occurredEnd || ''}\u0000${normalizeFactText(entry.text)}`
    : null;
  // 跨文档同文可能是新的项目进展，交给 consolidation 强化证据；这里只做同文档幂等和批内去重。
  const seen = new Set(existing.filter(entry => entry.kind === 'memory').map(keyOf).filter(Boolean));
  const kept = [];
  const lowValue = [];
  const duplicates = [];
  for (const unit of units) {
    const reason = lowValueAutoFactReason(unit.text);
    if (reason) { lowValue.push({ text: unit.text, reason }); continue; }
    const key = keyOf(unit);
    if (key && seen.has(key)) { duplicates.push(unit.text); continue; }
    if (key) seen.add(key);
    kept.push(unit);
  }
  return { units: kept, lowValue, duplicates };
}
