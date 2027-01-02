// Optional Chromium checks run against an isolated channel, never the user's workspace.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';

const token = randomUUID();
const service = spawn(process.execPath, ['standalone/studio.mjs', '--demo'], {
  env: { ...process.env, KOOK_HTTP_PORT: '0', KOOK_HTTP_TOKEN: token },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const lines = createInterface({ input: service.stdout });
let browser;
try {
  const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(15000) });
  const address = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(address, '未获得演示服务器地址');
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 830 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const action = (name) => page.locator(`[data-action="${name}"]`).first().click();
  const navigate = async (name) => {
    await page.click(`a[href="#${name}"]`);
    await page.waitForSelector(`a[href="#${name}"][aria-current]`, { state: 'attached' });
  };
  const total = page.locator('a[href="#library"] small');
  const initialText = '演示回归 <b>原样显示</b>' + '长文回放'.repeat(26) + '尾部关键字';
  await page.goto(address);
  await page.fill('#login input', token);
  await page.click('#login button');
  await page.waitForSelector('#map');
  assert.equal(
    await page.evaluate((value) => JSON.stringify([localStorage, sessionStorage]).includes(value), token),
    false,
  );
  const count = Number(await total.innerText());
  assert.ok(count > 0);
  await action('plus');
  assert.equal(await page.innerText('#scale'), '120%');
  await navigate('models');
  await action('model-plan');
  await page.waitForSelector('dialog .details');
  assert.match(await page.innerText('dialog'), /建议关注的主题/);
  await page.keyboard.press('Escape');
  await action('new-model');
  assert.equal(await page.inputValue('#new-model [name=scope]'), '');
  await page.keyboard.press('Escape');
  await navigate('recall');
  await page.fill('#ask textarea', 'KOOK 记忆库现在是 0.4.1 吗？');
  await page.click('#ask .primary');
  await page.waitForSelector('#answers h3');
  assert.match(await page.innerText('#answers'), /当前运行版本 · v\d+\.\d+\.\d+/);
  assert.doesNotMatch(await page.innerText('#answers'), /0\.4\.1/);
  await page.fill('#ask textarea', '为什么关闭 Embedding？');
  await page.click('#ask .primary');
  await page.locator('.trace summary').last().click();
  assert.match(await page.innerText('.trace pre'), /<kook_memory>/);
  await page.selectOption('#ask [name=mode]', 'simulate');
  await page.click('#ask .primary');
  await page.getByText(/DSH 模拟 · HTTP/).waitFor();
  await page.click('#ask .primary');
  await page.getByText(/本轮不重复注入/).waitFor();
  await page.selectOption('#ask [name=mode]', 'devices');
  await page.click('#ask .primary');
  await page.getByText(/路径不存在不能证明文件被删除/).waitFor();
  assert.match(await page.innerText('#answers'), /来源未知/);
  await page.selectOption('#ask [name=mode]', 'related');
  await page.click('#ask .primary');
  await page.locator('.trace summary').first().click();
  await page.locator('.trace-row').first().click();
  await action('locate');
  await page.waitForSelector('.graph-pin:visible');
  await action('unpin');

  await navigate('library');
  await page.selectOption('#type', 'unverified');
  await page.locator('#results .memory-list h3').first().waitFor();
  await page.locator('#results .row-main').first().click();
  await page.locator('.evidence-card [data-action="evidence"]').first().click();
  await action('apply-evidence');
  await page.waitForSelector('dialog', { state: 'hidden' });
  await page.selectOption('#type', 'all');
  await page.getByText('已关联来源', { exact: true }).first().click();
  await page.getByRole('button', { name: '撤销来源关联' }).click();
  await action('apply-evidence');
  await page.waitForSelector('dialog', { state: 'hidden' });
  await action('add');
  await page.fill('#write textarea', initialText);
  await page.fill('#write [name=privateTags]', '#project/星座');
  await page.click('#write details.validity summary');
  await page.fill('#write [name=stateKey]', 'atlas/database');
  await page.click('#write .primary');
  await page.waitForSelector('dialog', { state: 'hidden' });
  await page.fill('#query', '尾部关键字');
  await page.waitForFunction(() =>
    document.querySelector('#results .summary-line')?.innerText.includes('共 1 条'),
  );
  await page.locator('#results .row-main').first().click();
  await page.waitForSelector('dialog .prose');
  assert.equal(await page.innerText('dialog .prose'), initialText);
  assert.equal(await total.innerText(), String(count + 1));
  assert.equal(await page.locator('dialog .prose b').count(), 0);
  await action('edit');
  assert.equal(await page.inputValue('#write [name=stateKey]'), 'atlas/database');
  await page.fill('#write textarea', '演示回归已修改。');
  await page.click('#write .primary');
  await page.waitForSelector('dialog', { state: 'hidden' });
  await page.fill('#query', '');
  await page.getByText('演示回归已修改。', { exact: true }).click();
  await action('delete');
  await action('forget');
  await page.waitForSelector('dialog', { state: 'hidden' });
  await navigate('sync');
  await action('preview');
  await page.click('[data-action=rebuild]:enabled');
  await action('apply-rebuild');
  await page.waitForSelector('dialog', { state: 'hidden' });
  await page.waitForSelector('[data-action=rebuild]:disabled');
  await action('preview-recent');
  await page.getByText(/近期合并/).waitFor();
  await page.click('[data-action=rebuild]:enabled');
  await action('apply-rebuild');
  await page.waitForSelector('dialog', { state: 'hidden' });
  assert.equal(await total.innerText(), String(count));

  await page.setViewportSize({ width: 390, height: 844 });
  for (const name of [
    'library',
    'timeline',
    'entities',
    'recall',
    'reflect',
    'models',
    'settings',
    'sync',
    'graph',
  ]) {
    await page.click('header [data-action=menu]');
    await navigate(name);
    assert.ok(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth), name);
  }
  await page.reload();
  await page.waitForSelector('#login');
  assert.deepEqual(errors, []);
  console.log('✓ 浏览器登录、图谱、召回解释、来源关联与撤销、记忆增改删、全量与近期合并、手机布局');
} finally {
  await browser?.close();
  lines.close();
  if (service.exitCode === null && !service.signalCode) {
    const exited = once(service, 'exit');
    service.kill('SIGTERM');
    await exited;
  }
}
