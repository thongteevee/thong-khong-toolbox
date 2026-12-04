const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const {
  CLI_TOOLS,
  refreshWindowsPathSync,
  findCliOnPath,
  encodePowerShell,
  buildInstallScript,
  buildLoginScript,
  getToolsStatus,
  installTool,
  launchToolLogin,
} = require('../../src/Features/Roundtable/App/cli-setup');
const { createApiKeyStore } = require('../../src/Features/Roundtable/App/api-keys-store');

function fakeSpawn(exitCode = 0, outLine = 'Installed OK\n') {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child.unref = () => {};
    process.nextTick(() => {
      if (outLine) child.stdout.emit('data', outLine);
      child.emit('close', exitCode);
    });
    return child;
  };
}

(async () => {
  const expected = ['claude', 'gpt', 'gemini', 'grok', 'copilot', 'cursor', 'ollama', 'opencode', 'qwen', 'kiro', 'kilo'];
  assert.deepEqual(Object.keys(CLI_TOOLS), expected);

  const fixtureRoot = path.resolve(__dirname, '../../dist/CliSetupChecks', crypto.randomUUID());
  const grokBin = path.join(fixtureRoot, '.grok', 'bin');
  fs.mkdirSync(grokBin, { recursive: true });
  const fakeGrok = path.join(grokBin, process.platform === 'win32' ? 'grok.exe' : 'grok');
  fs.writeFileSync(fakeGrok, '');

  const found = findCliOnPath('grok', { env: {}, homeDir: fixtureRoot, platform: 'win32' });
  assert.equal(path.basename(found), 'grok.exe');

  const script = buildInstallScript('grok', [grokBin]);
  assert.ok(script.includes('irm https://x.ai/cli/install.ps1 | iex'));
  assert.equal(Buffer.from(encodePowerShell(script), 'base64').toString('utf16le'), script);
  assert.ok(buildLoginScript('copilot', [grokBin]).includes('copilot'));

  const keyStore = createApiKeyStore(path.join(fixtureRoot, 'api-keys.json'));
  keyStore.set('gpt', { mode: 'api', key: 'sk-fixture1234' });
  const status = getToolsStatus(keyStore, { env: {}, homeDir: fixtureRoot, platform: 'win32' });
  assert.equal(status.connectionMode, 'cli');
  assert.equal(status.tools.find((t) => t.id === 'grok').installed, true);
  assert.equal(status.tools.find((t) => t.id === 'gpt').mode, 'api');
  assert.equal(status.tools.find((t) => t.id === 'gpt').keyHint, 'sk-f…1234');

  // Script installers (irm | iex) must refuse unattended run unless confirmScript: true.
  await assert.rejects(() => installTool('grok', { env: {}, spawnFn: fakeSpawn(0), platform: 'win32' }), /Confirm script installation/);

  const seenLogs = [];
  const res = await installTool('grok', {
    env: {},
    confirmScript: true,
    spawnFn: fakeSpawn(0, 'Downloading grok...\nDone.\n'),
    onLog: (line) => seenLogs.push(line),
    platform: 'win32',
  });
  assert.equal(res.ok, true);
  assert.equal(res.via, 'node');
  assert.deepEqual(seenLogs, ['Downloading grok...', 'Done.']);

  const loginRes = await launchToolLogin('grok', { env: {}, spawnFn: fakeSpawn(0), platform: 'win32' });
  assert.deepEqual(loginRes, { launched: true, via: 'node', command: 'grok' });

  // Verify host-bridge delegation path when ROUNDTABLE_HOST_URL + ROUNDTABLE_HOST_TOKEN are present:
  const bridgeCalls = [];
  const bridgedRes = await installTool('copilot', {
    env: { ROUNDTABLE_HOST_URL: 'http://127.0.0.1:59999', ROUNDTABLE_HOST_TOKEN: 'secret-token' },
    fetchImpl: async (url, init) => {
      bridgeCalls.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
      return { ok: true, status: 200, async json() { return { ok: true, path: 'C:\\npm\\copilot.cmd', logs: ['Host installed copilot'] }; } };
    },
    platform: 'win32',
  });
  assert.equal(bridgedRes.via, 'toolbox-host');
  assert.equal(bridgedRes.path, 'C:\\npm\\copilot.cmd');
  assert.equal(bridgeCalls[0].auth, 'Bearer secret-token');
  assert.deepEqual(bridgeCalls[0].body, { id: 'copilot', confirmScript: false });

  const envObj = { PATH: 'C:\\Existing' };
  const merged = refreshWindowsPathSync({ env: envObj, platform: 'win32', execSyncFn: () => `${grokBin};C:\\Existing` });
  assert.ok(merged.includes(grokBin));

  // Verify unreachable host-bridge network error falls back cleanly to local Node install:
  const fallbackRes = await installTool('copilot', {
    env: { ROUNDTABLE_HOST_URL: 'http://127.0.0.1:59998', ROUNDTABLE_HOST_TOKEN: 'secret-token' },
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
    spawnFn: fakeSpawn(0, 'Fallback OK\n'),
    platform: 'win32',
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.via, 'node');

  // Verify update action uses updateCommand and emits live progress percentages:
  assert.ok(buildInstallScript('claude', [], 'update').includes('@anthropic-ai/claude-code@latest'));
  const progressEvents = [];
  const updateRes = await installTool('claude', {
    action: 'update',
    spawnFn: fakeSpawn(0, 'added 1 package\n'),
    onProgress: (p) => progressEvents.push(p),
    platform: 'win32',
  });
  assert.equal(updateRes.ok, true);
  assert.equal(progressEvents[0].percent, 10);
  assert.equal(progressEvents.at(-1).percent, 100);

  console.log('Passed webapp CLI setup status, installer/login scripts, mock spawn install, and API key store merge.');
  console.log('Preserved fixture:', fixtureRoot);
})();
