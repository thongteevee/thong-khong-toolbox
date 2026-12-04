const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(path.resolve(process.argv[2]));
const root = path.resolve(__dirname, '../../dist/RoundtableBrowserTests', crypto.randomUUID());
fs.mkdirSync(root, { recursive: true });
const data = path.join(root, 'data'); fs.mkdirSync(data);
const temp = path.join(root, 'temp'); fs.mkdirSync(temp);
let server, browser;
(async () => {
  const listener = net.createServer(); await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise((resolve) => listener.close(resolve));
  const app = path.resolve(__dirname, '../../src/Features/Roundtable/App');
  server = spawn(process.execPath, ['server.js'], { cwd: app, windowsHide: true, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ACCESS_CODE: '', DATA_DIR: data, CODEX_HOME: path.join(root, 'codex'), TEMP: temp, TMP: temp }, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  for (let index = 0; index < 50; index++) { try { if ((await fetch(url + '/api/meta')).ok) break; } catch { } await new Promise((resolve) => setTimeout(resolve, 100)); }
  browser = await chromium.launchPersistentContext(path.join(root, 'browser-profile'), { channel: 'msedge', headless: true,
    viewport: { width: 1440, height: 1000 }, downloadsPath: path.join(root, 'downloads'), env: { ...process.env, TEMP: temp, TMP: temp } });
  const page = browser.pages()[0] || await browser.newPage();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/usage/refresh', (route) => route.fulfill({ json: { queued: false } }));
  await page.route('**/api/model-catalog/*', (route) => {
    const id = route.request().url().split('/').pop();
    const models = id === 'gpt' ? ['gpt-6.2-sol', 'gpt-6.2-astra'] : id === 'claude' ? ['opus', 'sonnet', 'haiku'] : ['gemini-pro', 'gemini-flash'];
    return route.fulfill({ json: ['default', ...models].map((model) => ({ id: model, label: model, efforts: ['default', 'low', 'high', 'ultra'] })) });
  });
  await page.route('**/api/models/*', (route) => route.fulfill({ json: ['default'] }));
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.locator('#openSettings').click();
  const gpt = page.locator('#cards > .card').filter({ has: page.locator('.head b', { hasText: 'GPT' }) });
  await gpt.getByLabel('Model', { exact: true }).selectOption('gpt-6.2-sol');
  const refreshed = page.locator('#cards > .card').filter({ has: page.locator('.head b', { hasText: 'GPT' }) });
  await refreshed.getByLabel('Reasoning effort', { exact: true }).selectOption('ultra');
  await page.waitForTimeout(200);
  assert.equal(await refreshed.getByLabel('Model', { exact: true }).inputValue(), 'gpt-6.2-sol');
  assert.equal(await refreshed.getByLabel('Reasoning effort', { exact: true }).inputValue(), 'ultra');
  const claude = page.locator('#cards > .card').filter({ has: page.locator('.head b', { hasText: 'Claude' }) });
  assert((await claude.getByLabel('Model', { exact: true }).locator('option').allTextContents()).includes('opus'));
  await page.screenshot({ path: path.join(root, 'model-picker.png'), fullPage: true });
  await page.locator('#closeSettings').click();
  await page.locator('#modeBtn').click(); await page.locator('#modeMenu .mi').filter({ hasText: 'Everyone' }).click();
  assert.equal(await page.locator('#log .note').count(), 1, 'Mode change did not show exactly one notice');
  await page.route('**/api/chats/*/send', (route) => route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'plan', plan: ['gpt', 'gemini'], reason: 'everyone takes a turn' }) + '\n' + JSON.stringify({ type: 'done' }) + '\n' }));
  await page.locator('#input').fill('Fixture message'); await page.locator('#send').click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#log .note').filter({ hasText: 'everyone takes a turn' }).count(), 0, 'Routing banner repeated after a message');
  assert.equal(await page.locator('#usageRows .usage-row').count(), 3);
  assert.deepEqual(errors, []);
  console.log('Passed real Edge browser model/effort selection, Opus options, mode-change-only notice, and bottom-left usage rows. No live AI or quota requests.');
  console.log('Preserved browser fixtures and screenshot: ' + root);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  if (server && server.exitCode === null) server.kill();
});
