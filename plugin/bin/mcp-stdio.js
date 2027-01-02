#!/usr/bin/env node
import readline from 'node:readline';
import { __internals } from '../lib/index.js';
import { createMcpHandler } from '../lib/mcp.js';

import { resolveDataDir } from '../lib/core.js';
import { syncCodex } from '../lib/codex-autosave.js';
import { startDshWatcher } from '../lib/dsh-watch.js';

let started = false;
let dshClient = false;
const tools = __internals.buildClientTools({});
const handle = createMcpHandler(tools);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();
rl.on('line', line => {
  queue = queue.then(async () => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); }
    catch (error) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } }) + '\n');
      return;
    }
    const response = await handle(message);
    if (!started && message?.method === 'initialize') {
      dshClient = ['dsh-mcp-client', 'dsh-go', 'dsh'].includes(message.params?.clientInfo?.name);
    }
    if (!started && message?.method === 'notifications/initialized') {
      started = true;
      if (!dshClient) void syncCodex(resolveDataDir(), { startup: true }).catch(() => {
        process.stderr.write('Codex 启动同步未完成，请检查 codex status\n');
      });
      if (dshClient) void startDshWatcher(resolveDataDir()).catch(() => {
        process.stderr.write('DSH 自动保存监视启动失败，请检查 dsh status\n');
      });
    }
    if (response) process.stdout.write(JSON.stringify(response) + '\n');
  }).catch(error => {
    process.stderr.write(`MCP 处理失败: ${error?.stack || error}\n`);
  });
});
// Let Node drain stdout, including large tools/list responses sent just before EOF.
rl.on('close', () => { queue.finally(() => process.stdout.end()); });
