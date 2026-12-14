const fs = require('node:fs'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { fixtureEnv, addCli } = require('./FirstRunSetupChecks');
const parent = path.resolve(__dirname, '../../dist/RoundtableBrowserTests');
fs.mkdirSync(parent, { recursive: true });
const root = fs.mkdtempSync(path.join(parent, 'profile-'));
const env = fixtureEnv(root);
const data = env.DATA_DIR;
for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = env[name];
const { chromium } = require(path.resolve(process.argv[2]));
let server, browser;
(async () => {
  const listener = net.createServer(); await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise((resolve) => listener.close(resolve));
  const app = path.resolve(__dirname, '../../src/Features/Roundtable/App');
  server = spawn(process.execPath, [path.join(app, 'server.js')], { cwd: root, windowsHide: true, env: { ...env, PORT: String(port) }, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  for (let index = 0; index < 50; index++) { try { if ((await fetch(url + '/api/meta')).ok) break; } catch { } await new Promise((resolve) => setTimeout(resolve, 100)); }
  browser = await chromium.launchPersistentContext(path.join(root, 'browser-profile'), { channel: 'msedge', headless: true,
    viewport: { width: 1440, height: 1000 }, colorScheme: 'dark', downloadsPath: path.join(root, 'downloads'), env: { ...process.env, TEMP: env.TEMP, TMP: env.TMP, TMPDIR: env.TMPDIR } });
  const page = browser.pages()[0] || await browser.newPage();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  const setupActions = [];
  await page.route('**/api/tools/*/*', route => { setupActions.push(route.request().url()); return route.abort(); });
  await page.route('https://**/*', route => route.abort());
  let checks = 0, failCheck = false;
  await page.route('**/api/setup', route => {
    checks++;
    return failCheck ? route.fulfill({ status: 503, json: { error: 'Fixture offline' } }) : route.continue();
  });
  await page.route('**/api/usage/refresh', (route) => route.fulfill({ json: { queued: false } }));
  await page.route('**/api/model-catalog/*', (route) => {
    const id = route.request().url().split('/').pop();
    assert.notEqual(id, 'auto', 'Auto has no provider model catalog');
    const models = id === 'gpt' ? ['gpt-6.2-sol', 'gpt-6.2-astra'] : id === 'claude' ? ['opus', 'sonnet', 'haiku'] : ['gemini-pro', 'gemini-flash'];
    return route.fulfill({ json: ['default', ...models].map((model) => ({ id: model, label: model, efforts: ['default', 'low', 'high', 'ultra'] })) });
  });
  await page.route('**/api/models/*', (route) => route.fulfill({ json: ['default'] }));
  const project = await (await browser.request.post(url + '/api/projects', { data: { name: 'Signals lab' } })).json();
  const projectChat = await (await browser.request.post(url + '/api/chats', { data: { projectId: project.id } })).json();
  await browser.request.patch(url + '/api/chats/' + projectChat.id, { data: { title: 'Fourier homework' } });
  await page.goto(url, { waitUntil: 'networkidle' });
  const pane = page.getByRole('tabpanel', { name: 'AI setup', exact: true });
  await pane.getByText('Not installed · Sign-in not checked', { exact: true }).first().waitFor();
  assert.equal(await pane.locator('.setup-row').count(), 5);
  assert.equal(await pane.locator('.setup-row code').count(), 10);
  assert.deepEqual(await pane.locator('.setup-command').allTextContents(), ['claude', 'codex', 'agy', 'grok', 'copilot']);
  assert.equal(await page.evaluate(() => localStorage.getItem('rt.cliSetupSeen.v1')), 'true');
  await page.keyboard.press('Escape');
  await page.reload({ waitUntil: 'networkidle' });
  assert(await pane.isHidden());
  assert.equal(checks, 1);
  await page.locator('#openAppSettings').click();
  failCheck = true;
  await page.getByRole('tab', { name: 'AI setup' }).click();
  await pane.getByText(/could not check/i).waitFor();
  failCheck = false;
  addCli(env, 'grok');
  fs.writeFileSync(path.join(root, 'signed-in'), '');
  await pane.getByRole('button', { name: 'Check again' }).click();
  await pane.getByText('Installed · Signed in', { exact: true }).waitFor();
  await page.locator('#voiceChoices label').filter({ hasText: 'Grok' }).waitFor({ state: 'attached' });
  const grokSeat = page.locator('#seatsBar .seat').filter({ hasText: 'Grok' });
  await page.waitForSelector('#seatsBar .seat.off:has-text("Grok")', { state: 'attached' });
  await pane.getByRole('button', { name: 'Continue to chat' }).click();
  await grokSeat.click();
  await page.locator('#openAppSettings').click();
  await page.getByRole('tab', { name: 'AI setup' }).click();
  await pane.getByRole('button', { name: 'Continue to chat' }).click();
  assert(!(await grokSeat.getAttribute('class')).split(' ').includes('off'));
  await grokSeat.click();
  assert.equal(checks, 4);
  assert.deepEqual(setupActions, []);
  await page.waitForFunction(() => document.querySelectorAll('#usageRows .usage-row').length === 4);
  await page.unroute('**/api/tools/*/*');
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(checks, 4, 'A returning profile opens directly to chat after setup');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('searchbox', { name: 'Search chats and messages' });
  assert(await search.evaluate(node => node === document.activeElement));
  await search.fill('unmatched fixture'); await page.waitForSelector('.history-empty');
  await search.press('Escape'); assert.equal(await search.inputValue(), '');
  await search.fill('FOURIER'); assert.equal(await page.locator('.chat-title').innerText(), 'Signals lab / Fourier homework');
  await search.press('Enter'); await page.waitForFunction(() => document.querySelector('#title').textContent === 'Signals lab / Fourier homework');
  await page.locator('#pjBack').click();
  await page.waitForFunction(() => document.querySelector('#title').textContent === 'New chat');
  await page.locator('#openSettings').click();
  await page.waitForFunction(() => document.querySelector('#drawer').getBoundingClientRect().right <= window.innerWidth + 1);
  assert.equal(await page.locator('.settings-section[open] > summary').allTextContents().then((items) => items.join(',')), 'Models');
  await page.locator('.settings-section > summary').filter({ hasText: /^Moderator$/ }).click();
  const mod = page.locator('#modId');
  assert.equal(await mod.inputValue(), 'auto');
  assert(await page.locator('.moderator-model').isHidden());
  await mod.selectOption('gpt');
  await page.locator('.moderator-model select[aria-label="Model"]').waitFor();
  await page.waitForFunction(() => document.querySelector('#modeMenu select').value === 'gpt');
  await mod.selectOption('auto');
  await page.waitForFunction(() => document.querySelector('#modeMenu select').value === 'auto' && !document.querySelector('.moderator-model select'));
  assert.equal(await page.locator('#usageRows .usage-row[open]').count(), 0, 'Usage details should start collapsed');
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
  assert(await page.locator('#main').evaluate(element => element.inert), 'Background controls received focus behind settings');
  await page.keyboard.press('Escape');
  assert(await page.locator('#openSettings').evaluate(element => element === document.activeElement), 'Closing settings lost keyboard focus');
  assert(await page.locator('#drawer').evaluate(element => element.inert), 'Closed settings remained interactive');
  await page.locator('#modeBtn').click(); await page.locator('#modeMenu .mi').filter({ hasText: 'Everyone' }).click();
  assert.equal(await page.locator('#log .note').count(), 1, 'Mode change did not show exactly one notice');
  let finishTurn;
  const hold = new Promise(resolve => { finishTurn = resolve; });
  await page.route('**/api/chats/*/send', async route => {
    await hold;
    await route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'done' }) + '\n' });
  });
  let tagged;
  await page.route('**/api/chats/*/interrupt', route => {
    tagged = route.request().postDataJSON().text;
    return route.fulfill({ json: { queued: true } });
  });
  await page.locator('#input').fill('Ask @GPT and @Gemini');
  assert.deepEqual(await page.locator('#draftPaint span').allTextContents(), ['@GPT', '@Gemini']);
  await page.locator('#input').fill('Fixture message'); await page.locator('#send').click();
  await page.waitForSelector('body.busy');
  await page.locator('#input').fill('@ge'); await page.locator('#input').press('Tab');
  await page.locator('#input').press('End'); await page.keyboard.insertText('go first');
  assert(await page.locator('#stop').isVisible() && await page.locator('#send').isVisible());
  await page.locator('#input').press('Enter');
  await page.waitForFunction(() => document.querySelector('#input').value === '');
  assert.equal(tagged, '@Gemini go first');
  finishTurn(); await page.waitForSelector('body:not(.busy)');
  assert.equal(await page.locator('#log .note').filter({ hasText: 'everyone takes a turn' }).count(), 0, 'Routing banner repeated after a message');
  // One row per fixture participant.
  const shown = (await (await browser.request.get(url + '/api/meta')).json()).participants.length;
  assert(shown >= 3);
  assert.equal(await page.locator('#usageRows .usage-row').count(), shown);
  await page.locator('#usageRows .usage-row').first().locator('summary').click();
  assert.equal(await page.locator('#usageRows .usage-row[open]').count(), 1);
  await page.locator('#refreshUsage').click(); await page.waitForTimeout(200);
  assert.equal(await page.locator('#usageRows .usage-row[open]').count(), 1, 'Usage refresh collapsed the active details');
  const summary = page.locator('#usageRows summary').first();
  await summary.focus();
  await page.route('**/api/usage', route => route.fulfill({ status: 503, json: { error: 'Fixture offline' } }));
  await page.waitForSelector('#usagePanel [role=status]:not(:empty)', { timeout: 12000 });
  assert.equal(await page.locator('#usageRows details[open]').count(), 1);
  assert.equal(await page.locator('#usageRows summary').count(), shown);
  await page.unroute('**/api/usage');
  await page.waitForFunction(() => !document.querySelector('#usagePanel [role=status]').textContent, { }, { timeout: 12000 });
  assert(await summary.evaluate(node => node === document.activeElement), 'Polling interrupted keyboard focus.');
  assert(await page.locator('#muteCall').isHidden(), 'Mute mic button should remain hidden outside calls');
  fs.writeFileSync(path.join(data, 'chats', 'branchtest1.json'), JSON.stringify({
    id: 'branchtest1', title: 'Branch test', updated: Date.now() + 1000,
    messages: [
      { id: 'u1', who: 'user', text: 'Fixture message', t: Date.now() },
      { id: 'a1', who: 'claude', text: 'Compare a < b & c for lt check', t: Date.now() + 1 },
    ],
    settings: { mode: 'auto', participants: { claude: { enabled: true }, gpt: { enabled: true }, gemini: { enabled: true } } },
  }));
  await page.locator('#newChat').click();
  await page.locator('.chat-item .chat-title', { hasText: 'Branch test' }).click();
  await page.waitForSelector('.row.user');
  const input = page.locator('#input');
  await input.fill('Ask @ge'); await input.press('Tab');
  assert.equal(await input.inputValue(), 'Ask @Gemini ');
  await input.fill('@workspace'); await input.press('Enter');
  await page.locator('#workspacePath').fill(root); await page.getByRole('button', { name: 'Save folder' }).click();
  await page.locator('#workspaceFolder').waitFor();
  assert.equal((await (await browser.request.get(url + '/api/chats/branchtest1')).json()).workspaceFolder, root);
  await page.locator('#workspaceFolder').click();
  await page.locator('#workspaceWrite').check();
  await page.getByRole('button', { name: 'Save folder' }).click();
  await page.waitForFunction(() => document.querySelector('#workspaceFolder').classList.contains('writable'));
  assert.equal((await (await browser.request.get(url + '/api/chats/branchtest1')).json()).workspaceWrite, true);
  assert.equal(await page.evaluate(() => {
    const nav = document.querySelector('.side-nav').getBoundingClientRect();
    const newChat = document.querySelector('#newChat').getBoundingClientRect();
    const search = document.querySelector('#historySearch').getBoundingClientRect();
    return nav.top >= newChat.bottom - 1 && nav.bottom <= search.top + 1;
  }), true, 'Sidebar navigation tools must appear under #newChat and above #historySearch');
  await page.evaluate(() => {
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [], speak: u => u.onstart?.(), cancel: () => { window.cancelledReadAloud = true; } } });
  });
  const read = page.getByRole('button', { name: 'Read aloud', exact: true }).first();
  await read.click({ force: true }); await page.getByRole('button', { name: 'Stop speaking' }).click();
  assert(await page.evaluate(() => window.cancelledReadAloud));
  await input.fill('Draft kept across chats');
  await page.locator('#newChat').click();
  assert.equal(await page.locator('#input').inputValue(), '', 'New chat should start with an empty composer');
  await page.locator('.chat-item .chat-title', { hasText: 'Branch test' }).click();
  await page.waitForFunction(() => document.querySelector('#input').value === 'Draft kept across chats');
  await page.locator('#input').fill('');
  await page.locator('#input').press('ArrowUp');
  assert.equal(await page.locator('#input').inputValue(), 'Fixture message', 'ArrowUp on empty composer should recall last user message');
  await page.locator('#input').fill('');
  await page.locator('.chat-item', { hasText: 'Branch test' }).locator('[data-a="pin"]').click();
  await page.waitForFunction(() => [...document.querySelectorAll('#chatList .group-label')].some(el => el.textContent === 'Pinned'));
  await page.locator('.row.user .br').first().click({ force: true });
  await page.waitForFunction(() => document.querySelector('#title').textContent.includes('(branch)'));
  await search.fill('lt');
  await page.waitForSelector('#messageHits .hit');
  const hitText = await page.locator('#messageHits .hit .hit-s').first().textContent();
  assert(hitText.includes('a < b & c') && !hitText.includes('&lt;'), 'Search highlight corrupted HTML entities: ' + hitText);
  await search.press('Escape');
  // Verify Settings -> AI tools shows Update button on installed CLI and renders streaming progress bar on action.
  await page.locator('#openAppSettings').click();
  await page.locator('#appSettings .app-nav [data-pane="signins"]').click();
  await page.waitForSelector('#toolsPanel .tool-card');
  const firstUpdateBtn = page.locator('#toolsPanel .tool-card button', { hasText: 'Update' }).first();
  if (await firstUpdateBtn.count()) {
    await page.route('**/api/tools/*/update', (route) => route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: JSON.stringify({ type: 'progress', percent: 45, message: 'Downloading update…' }) + '\n' +
        JSON.stringify({ type: 'log', line: 'updated 1 package' }) + '\n' +
        JSON.stringify({ type: 'done', ok: true, installed: true }) + '\n',
    }));
    await firstUpdateBtn.click();
    await page.waitForFunction(() => document.querySelector('#toolsPanel .tool-badge.ok'));
    await page.unroute('**/api/tools/*/update');
  }
  await page.locator('#closeAppSettings').click();
  // Verify Build with AIs shows only build-capable AIs and its Choose folder button triggers /api/workspace/pick.
  await page.route('**/api/workspace/pick', (route) => route.fulfill({ json: { folder: root } }));
  await page.locator('#openDev').click();
  await page.waitForSelector('#devStart.open');
  if (await page.locator('#devRepoBrowse').isVisible()) {
    await page.locator('#devRepoBrowse').click();
    await page.waitForFunction((r) => document.querySelector('#devRepo').value === r, root);
  }
  const devTeamIds = await page.evaluate(() => [...document.querySelectorAll('#devTeam input')].map((i) => i.value));
  const availableBuilders = (await (await browser.request.get(url + '/api/meta')).json()).participants.filter(p => p.canBuild).map(p => p.id);
  assert.deepEqual(devTeamIds, availableBuilders, 'Setup lists the available coding CLIs');
  await page.locator('#closeDevStart').click();
  await page.unroute('**/api/workspace/pick');
  await page.screenshot({ path: path.join(root, 'clean-chat.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#openSettings').click();
  await page.waitForFunction(() => document.querySelector('#drawer').getBoundingClientRect().right <= window.innerWidth + 1);
  assert(await page.locator('#cards').isVisible());
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Mobile layout overflows horizontally');
  await page.screenshot({ path: path.join(root, 'clean-mobile.png'), fullPage: true });
  assert.deepEqual(errors, []);
  console.log('Passed desktop/mobile layout, grouped settings, model/effort selection, Opus options, mode-change-only notice, and persistent expandable usage rows. No live AI or quota requests.');
  console.log('Preserved browser fixtures and screenshot: ' + root);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  if (server && server.exitCode === null) server.kill();
});
