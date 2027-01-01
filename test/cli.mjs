import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { normalizeUnit } from '../plugin/lib/units.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kook-cli-test-'));
const row = { ...normalizeUnit({ text: 'CLI 与 MCP 共用引擎测试', tags: ['#fact'] }), id: 'cli-1', msgId: 'cli-1', ts: Date.now() };
fs.writeFileSync(path.join(dir, 'index.jsonl'), JSON.stringify(row) + '\n');
const env = { ...process.env, KOOK_MEMORY_HOME: dir };
const recall = spawnSync(process.execPath, ['cli.js', 'recall', '共用引擎'], { cwd: path.resolve('.'), env, encoding: 'utf8' });
assert.equal(recall.status, 0, recall.stderr);
assert.ok(recall.stdout.includes('cli-1'));
assert.ok(recall.stdout.includes('CLI 与 MCP 共用引擎测试'));
const explain = spawnSync(process.execPath, ['cli.js', 'explain', '共用引擎'], { env, encoding: 'utf8' });
assert.equal(explain.status, 0, explain.stderr);
assert.deepEqual(JSON.parse(explain.stdout).resultIds, ['cli-1']);
assert.ok(!explain.stdout.includes('共用引擎'));
assert.equal(JSON.parse(explain.stdout).planner, 'local');
const fixture = path.join(dir, 'questions.jsonl');
fs.writeFileSync(fixture, [
  { query: '共用引擎', relevantIds: ['cli-1'] },
  { query: '云杉种植指南', relevantIds: [] },
  { query: 'KOOK 版本号', runtime: true },
].map(row => JSON.stringify(row)).join('\n'));
const evaluate = () => spawnSync(process.execPath, ['cli.js', 'evaluate', fixture], { env, encoding: 'utf8' });
const result = evaluate();
assert.equal(result.status, 0, result.stderr);
const summary = JSON.parse(result.stdout);
assert.equal(summary.turnHitAt3, 1);
assert.equal(summary.turnHitAt1, 1);
assert.equal(summary.firstHits, 1);
assert.equal(summary.noAnswerRejection, 1);
assert.equal(summary.runtimeCorrect, 1);
assert.doesNotMatch(result.stdout, /共用引擎|cli-1/);
const compared=spawnSync(process.execPath,['cli.js','evaluate',fixture,'--compare-local'],{env,encoding:'utf8'});
assert.equal(compared.status,0,compared.stderr);
assert.equal(JSON.parse(compared.stdout).enriched.groups.other.hits,1);
assert.deepEqual(JSON.parse(compared.stdout).changes, {
  gainedLines: [], lostLines: [], newUnexpectedLines: [], resolvedUnexpectedLines: [],
});
assert.doesNotMatch(compared.stdout,/共用引擎|cli-1/);
assert.equal(fs.existsSync(path.join(dir,'local-keywords.json')),false);
fs.writeFileSync(fixture, '{"query":"敏感问题","relevantIds":["other-bank"]}');
assert.equal(evaluate().status, 1);
fs.unlinkSync(fixture);
const tags = spawnSync(process.execPath, ['cli.js', 'tags'], { env, encoding: 'utf8' });
assert.equal(tags.status, 0, tags.stderr);
assert.deepEqual(JSON.parse(tags.stdout), [{ tag: '#fact', count: 1, public: 1, private: 0, inferred: 0 }]);
const enrich = spawnSync(process.execPath, ['cli.js', 'enrich', 'default', '--limit', '1'], { env, encoding: 'utf8' });
assert.equal(enrich.status, 0, enrich.stderr);
assert.equal(JSON.parse(enrich.stdout).preview, true);
assert.equal(JSON.parse(enrich.stdout).selected, 1);
assert.ok(!enrich.stdout.includes('共用引擎'));
const wrongTags = spawnSync(process.execPath, ['cli.js', 'edit', 'cli-1', '--private-tags', '#wrong'], { env, encoding: 'utf8' });
assert.equal(wrongTags.status, 1);
assert.match(wrongTags.stderr, /privateTags/);
assert.deepEqual(fs.readdirSync(dir), ['index.jsonl']);
const dry = spawnSync(process.execPath, ['standalone/index.mjs', '--once', 'dry-run'], {
  env: { PATH: process.env.PATH, KOOK_MEMORY_HOME: dir }, encoding: 'utf8',
});
assert.equal(dry.status, 0, dry.stderr);
assert.deepEqual(fs.readdirSync(dir), ['index.jsonl']);
const lock = path.join(dir, 'scheduler-state.json.lock');
const owner = JSON.stringify({ pid: process.pid });
fs.writeFileSync(lock, owner);
const locked = spawnSync(process.execPath, ['standalone/index.mjs', '--daemon'], {
  env: { PATH: process.env.PATH, KOOK_MEMORY_HOME: dir, KOOK_BOT_TOKEN: 'mock' }, encoding: 'utf8', timeout: 3000,
});
assert.equal(locked.status, 1);
assert.match(locked.stdout, /另一个独立调度进程/);
assert.equal(fs.readFileSync(lock, 'utf8'), owner);
const usage = spawnSync(process.execPath, ['cli.js'], { cwd: path.resolve('.'), env, encoding: 'utf8' });
assert.ok(usage.stdout.includes('reflect'));
const invalid = spawnSync(process.execPath, ['cli.js', 'retain', ' '], { cwd: path.resolve('.'), env, encoding: 'utf8' });
assert.equal(invalid.status, 1);
assert.ok(invalid.stderr.includes('不能为空'));
console.log('✓ CLI 新引擎 recall/usage/参数错误');
