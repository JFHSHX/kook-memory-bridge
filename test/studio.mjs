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
  assert.match(await page.innerText('dialog'), /模型分块[\s\S]*观察证据/);
  await page.keyboard.press('Escape');
  const modelEndpoint = '**/v1/tools/kook_mental_model';
  const maintenanceRequests = [];
  let activePlan = 0;
  const modelMaintenance = async (route) => {
    const args = route.request().postDataJSON();
    if (args.action !== 'maintain') return route.continue();
    maintenanceRequests.push(args);
    if (args.dryRun) {
      return route.fulfill({ json: {
        ok: true,
        preview: true,
        automatic: false,
        planId: 'plan-' + ++activePlan,
        items: [{ action: 'create', reason: 'new', tag: '#演示主题', facts: 4, documents: 3 }],
      } });
    }
    return route.fulfill(maintenanceRequests.filter((r) => !r.dryRun).length === 1
      ? { status: 409, json: { ok: false, error: '主题预览已过期，请重新预检。' } }
      : { json: { ok: true } });
  };
  await page.route(modelEndpoint, modelMaintenance);
  for (const plan of [1, 2, 3]) {
    await action('maintain-models');
    await page.getByText('#演示主题', { exact: true }).waitFor();
    assert.match(await page.innerText('dialog'), /4 条事实 · 3 份文档/);
    assert.deepEqual(maintenanceRequests.at(-1), { action: 'maintain', bank: 'default', dryRun: true });
    if (plan === 1) {
      await page.keyboard.press('Escape');
      assert.equal(maintenanceRequests.length, 1);
      continue;
    }
    await action('apply-maintenance');
    await page.waitForSelector('dialog', { state: 'hidden' });
    assert.deepEqual(maintenanceRequests.at(-1), {
      action: 'maintain', bank: 'default', dryRun: false, expectedPlan: 'plan-' + plan,
    });
    await page.getByText(plan === 2 ? '主题预览已过期，请重新预检。' : '主题维护完成', { exact: true }).waitFor();
  }
  await page.unroute(modelEndpoint, modelMaintenance);
  const workspaceEndpoint = /\/v1\/workspace\?projection=(graph|detail)/;
  const managedWorkspace = async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.model) data.model.managed = true;
    if (data.models) {
      data.features.llm = true;
      data.models[0].managed = true;
    }
    await route.fulfill({ response, json: data });
  };
  await page.route(workspaceEndpoint, managedWorkspace);
  await action('reload');
  await page.getByText(/自动摘要 · /).waitFor();
  await action('model');
  await page.getByText(/自动摘要由「维护主题」更新/).waitFor();
  assert.equal(await page.locator('dialog [data-action=refresh-model]').count(), 0);
  await action('delete-model');
  assert.match(await page.innerText('dialog'), /主题维护可重新创建/);
  await page.keyboard.press('Escape');
  await page.unroute(workspaceEndpoint, managedWorkspace);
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
  const diagnostics = page.getByRole('region', { name: '全量预检诊断' });
  await diagnostics.getByText('Hindsight 页', { exact: true }).waitFor();
  assert.match(await diagnostics.innerText(), /与当前路由不同[\s\S]*分块断号/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await diagnostics.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1360, height: 830 });
  await page.click('[data-action=rebuild]:enabled');
  await action('apply-rebuild');
  await page.waitForSelector('dialog', { state: 'hidden' });
  await page.waitForSelector('[data-action=rebuild]:disabled');
  await action('preview-recent');
  await page.getByText(/近期合并/).waitFor();
  assert.equal(await diagnostics.count(), 0);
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
