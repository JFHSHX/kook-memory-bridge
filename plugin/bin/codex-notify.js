#!/usr/bin/env node
// Codex passes the entire event as one argument. Discard it before loading the bridge.
const [flag, dir] = process.argv.slice(2, 4);
const payload = process.argv.pop();
process.title = 'kook-codex-notify';
try {
  if (flag !== '--data-dir' || !dir || process.argv.length !== 4) throw new Error();
  const event = JSON.parse(payload);
  const { handleCodex } = await import('../lib/codex-autosave.js');
  const result = await handleCodex(dir, event);
  if (['queue-full', 'configuration-error'].includes(result.status)) process.exitCode = 1;
} catch {
  // Do not echo the command line, event or provider errors, even for a malformed payload.
  process.exitCode = 1;
}
