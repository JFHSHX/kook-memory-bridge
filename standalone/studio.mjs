#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createMock } from '../mock/kook-mock.js';
import { cacheExists, formatUnitMessage, readJson, rebuildCache } from '../plugin/lib/core.js';
import { __internals } from '../plugin/lib/index.js';
import { createHttpServer } from '../plugin/lib/http-server.js';
import { sampleUnits } from './sample-data.mjs';

function hasWorkspace() {
  if (process.env.KOOK_MEMORY_HOME) return true;
  const dir = path.join(os.homedir(), '.dsh', 'kook-memory');
  const config = path.join(dir, 'config.json');
  const cfg = readJson(config, null);
  return (
    cacheExists(dir) ||
    fs.existsSync(path.join(dir, 'state.json')) ||
    process.env.KOOK_BOT_TOKEN ||
    process.env.KOOK_CHANNEL_ID ||
    (fs.existsSync(config) && !cfg) ||
    cfg?.botToken ||
    cfg?.channelId ||
    cfg?.channels ||
    cfg?.httpToken ||
    cfg?.passphrase
  );
}

// The preview has its own channel, key and disposable data directory, even on a configured machine.
async function demo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-studio-'));
  const mock = createMock();
  const key = randomBytes(32);
  const cfg = {
    dataDir: dir,
    apiBase: 'http://127.0.0.1:' + (await mock.listen()) + '/api/v3',
    botToken: 'demo',
    channelId: 'sample',
    key: key.toString('hex'),
    embeddingProvider: 'none',
    queryPlanner: 'off',
    retainDedup: 'block',
  };
  const service = createHttpServer({
    tools: __internals.buildTools(cfg),
    workspace: { cfg, dir, demo: true },
    authToken: process.env.KOOK_HTTP_TOKEN || '',
    port: Number(process.env.KOOK_HTTP_PORT || 8787),
  });
  async function shutdown() {
    if (service.server.listening) await service.stop();
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  try {
    for (const unit of sampleUnits()) {
      mock.state.messages.set(unit.id, {
        id: unit.id,
        target_id: cfg.channelId,
        content: formatUnitMessage(unit, key),
        create_at: unit.ts,
      });
    }
    await rebuildCache(cfg, dir);
    const address = await service.start();
    console.log('KOOK Memory · 本地演示（退出后清空）', address.url);
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) {
    await shutdown();
    throw error;
  }
}

if (process.argv.includes('--demo') || !hasWorkspace()) await demo();
else await import('./http.mjs');
