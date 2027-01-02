// Optional real Codex CLI smoke test. No user profile, KOOK account, or model key.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createMock } from '../mock/kook-mock.js';
import { readMemory } from '../plugin/lib/core.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-codex-cli-'));
const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
const dir = path.join(root, 'memory');
const mock = createMock();
const answer = '已完成星河项目离线检索功能，提交 12ca456，回归测试全部通过。';
const provider = http.createServer(async (req, res) => {
  for await (const _ of req) {
  }
  if (req.method === 'GET') return res.end('{"models":[]}');
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const item = {
    type: 'message',
    id: 'msg_x',
    role: 'assistant',
    phase: 'final_answer',
    content: [{ type: 'output_text', text: answer }],
  };
  const events = [
    { type: 'response.created', response: { id: 'resp_test', status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    {
      type: 'response.output_text.delta',
      item_id: 'msg_x',
      output_index: 0,
      content_index: 0,
      delta: answer,
    },
    { type: 'response.output_item.done', item, output_index: 0 },
    {
      type: 'response.completed',
      response: {
        id: 'resp_test',
        output: [item],
        status: 'completed',
        usage: { input_tokens: 8, output_tokens: 20, total_tokens: 28 },
      },
    },
  ];
  for (const event of events) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  res.end();
});
try {
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  fs.mkdirSync(dir);
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      key: randomBytes(32).toString('hex'),
      apiBase: 'http://127.0.0.1:' + (await mock.listen()) + '/api/v3',
      botToken: 'test',
      channelId: 'memory',
      channels: { exp: 'experience' },
    }),
  );
  fs.writeFileSync(
    path.join(root, 'config.toml'),
    [
      'model = "test-local"',
      'model_provider = "fixture"',
      '[model_providers.fixture]',
      'name = "loopback fixture"',
      'base_url = "http://127.0.0.1:' + provider.address().port + '/v1"',
      'wire_api = "responses"',
      'requires_openai_auth = false',
      '[analytics]',
      'enabled = false',
      '',
    ].join('\n'),
  );
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    CODEX_HOME: root,
    XDG_STATE_HOME: root,
    NO_PROXY: 'localhost,127.0.0.1',
    TERM: 'dumb',
  };
  const run = (bin, args, extra = {}) => {
    const proc = promisify(execFile)(bin, args, { cwd: root, env: { ...env, ...extra }, timeout: 30000 });
    proc.child.stdin.end();
    return proc;
  };
  await run(process.execPath, [cli, 'codex', 'install'], { KOOK_MEMORY_HOME: dir });
  await run('codex', [
    'exec',
    '--skip-git-repo-check',
    '--web-search',
    'disabled',
    '--no-subagents',
    '--json',
    'synthetic prompt',
  ]);
  for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'codex-events.json')); i++) await delay(50);
  const rows = readMemory(dir);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, answer);
  assert.equal(rows[0].metadata.harness, 'codex');
  assert.equal([...mock.state.messages.values()][0].target_id, 'experience');
  console.log('Real Codex completion → notify → encrypted mock KOOK → index OK');
} finally {
  await mock.close();
  provider.close();
  fs.rmSync(root, { recursive: true, force: true });
}
