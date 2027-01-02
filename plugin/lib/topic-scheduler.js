// Only the designated HTTP writer runs a timer. MCP, CLI, and read-only
// peers never start another loop. Recompute locally before touching KOOK.
export function automaticBanks(cfg) {
  return Array.isArray(cfg.autoTopicBanks)
    ? [...new Set(cfg.autoTopicBanks.filter((b) => typeof b === 'string' && /^\S{1,64}$/.test(b)))]
    : [];
}
export function topicScheduler(cfg, execute, report) {
  const banks = automaticBanks(cfg);
  const interval = Number.isSafeInteger(cfg.topicIntervalMs)
    ? Math.min(86400000, Math.max(60000, cfg.topicIntervalMs))
    : 1800000;
  let timer,
    busy,
    stopped = false;
  async function step() {
    for (const bank of banks) {
      if (stopped) return;
      try {
        const preview = await execute({ bank, action: 'maintain', dryRun: true });
        if (stopped) return;
        if (!preview.ok || !preview.preview || !preview.planId) throw new Error('无法预览');
        if (!preview.items.some((i) => i.action === 'refresh' || i.action === 'create')) continue;
        const result = await execute({
          bank,
          action: 'maintain',
          dryRun: false,
          expectedPlan: preview.planId,
        });
        if (!result.ok) throw new Error('主题维护未完成');
        report('topic_auto', { bank, created: result.created, refreshed: result.refreshed });
      } catch (error) {
        report('topic_auto_failed', {
          bank,
          reason: error.code === 'REVISION_CONFLICT' ? 'sync-required' : 'check-writer',
        });
      }
    }
  }
  function tick() {
    if (stopped || busy || !banks.length) return;
    busy = step().finally(() => {
      busy = undefined;
    });
    return busy;
  }
  return {
    tick,
    start() {
      if (timer || !banks.length) return;
      stopped = false;
      timer = setInterval(tick, interval);
      timer.unref();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      timer = undefined;
      await busy;
    },
  };
}
