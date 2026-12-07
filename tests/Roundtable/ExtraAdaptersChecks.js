const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { EXTRA_ADAPTERS, EXTRA_SIGNIN_HINTS, parseStreamEvent, checkExtraSignIn } = require('../../src/Features/Roundtable/App/cli-adapters');
const { readQuota } = require('../../src/Features/Roundtable/App/quota-reader');
const { usageFromEvent } = require('../../src/Features/Roundtable/App/usage-metrics');

(async () => {
  const expectedIds = ['grok', 'copilot', 'cursor', 'ollama', 'opencode', 'qwen', 'kiro', 'kilo'];
  assert.deepEqual(Object.keys(EXTRA_ADAPTERS), expectedIds);

  for (const id of expectedIds) {
    const adapter = EXTRA_ADAPTERS[id];
    assert.ok(adapter.name && adapter.short && adapter.color && adapter.cmd, `Missing metadata for ${id}`);
    assert.equal(adapter.devTeam, id === 'grok' || id === 'copilot', (id === 'grok' || id === 'copilot') ? `${id} may join dev teams only with workspace-scoped rules` : `${id} must stay off dev write teams`);
    assert.ok(typeof EXTRA_SIGNIN_HINTS[id] === 'string' && EXTRA_SIGNIN_HINTS[id].length > 0, `Missing sign-in hint for ${id}`);
    for (const writeFlag of [false, true]) {
      const args = adapter.args({ model: 'default', effort: 'default', write: writeFlag });
      assert.ok(Array.isArray(args));
      assert.ok(!args.includes('--always-approve') && !args.includes('--allow-all-tools') && !args.includes('--force') && !args.includes('--yolo') && !args.includes('--trust-all-tools') && !args.includes('--auto'));
    }

    if (id === 'copilot' || id === 'grok') continue;
    // Tools with manual-only quotas should not start a CLI.
    const quota = await readQuota(id, () => { throw new Error(`Should not launch CLI for ${id}`); });
    assert.deepEqual(quota.windows, []);
    assert.ok(quota.status.length > 0);
  }

  const { PassThrough } = require('node:stream');
  const { EventEmitter } = require('node:events');
  for (const id of ['grok', 'copilot']) {
    const result = await readQuota(id, (command, args) => {
      assert.equal(command, id);
      const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
      process.nextTick(() => {
        if (id === 'grok') {
          assert.deepEqual(args, ['usage', '--json']); child.stdout.write(JSON.stringify({ name: 'Plan', remainingPercent: 65 })); child.emit('close', 0);
        } else {
          assert(args.includes('--stdio'));
          const payload = JSON.stringify({ id: 1, result: { quotaSnapshots: { premium_interactions: { remainingPercentage: 65, resetDate: '2030-01-01' } } } });
          child.stdout.write('Content-Length: ' + Buffer.byteLength(payload) + '\r\n\r\n' + payload.slice(0, 6)); child.stdout.write(payload.slice(6));
        }
      }); return child;
    });
    assert.equal(result.windows[0].usedPercent, 35);
  }
  assert.deepEqual(usageFromEvent('copilot', { data: { modelMetrics: { a: { usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 3 } }, b: { usage: { outputTokens: 2 } } } } }), { input: 10, output: 6, cached: 3 });

  // Verify specific CLI shapes and stream parsers:
  assert.ok(EXTRA_ADAPTERS.grok.models.includes('grok-4.7'));
  assert.equal(EXTRA_ADAPTERS.cursor.cmd, 'cursor-agent', '`cursor` on PATH is the editor; the agent CLI is cursor-agent');
  assert.deepEqual(EXTRA_ADAPTERS.cursor.args({ model: 'default', write: true }), ['-p', '--output-format', 'stream-json', '--stream-partial-output']);
  assert.deepEqual(EXTRA_ADAPTERS.ollama.args({ model: 'default' }), ['run', 'llama3.2']);
  assert.deepEqual(EXTRA_ADAPTERS.ollama.args({ model: 'qwen2.5-coder:7b' }), ['run', 'qwen2.5-coder:7b']);
  assert.deepEqual(EXTRA_ADAPTERS.opencode.args({ model: 'default', workdir: 'C:\\repo' }), ['run', '--format', 'json', '--dir', 'C:\\repo']);
  assert.deepEqual(EXTRA_ADAPTERS.qwen.args({ model: 'default', write: true }), ['-p', '--output-format', 'stream-json']);
  assert.deepEqual(EXTRA_ADAPTERS.kiro.args({ model: 'default', write: false }), ['chat', '--no-interactive']);
  assert.deepEqual(EXTRA_ADAPTERS.kilo.args({ model: 'default', write: true }), ['run', '--format', 'json', '--agent', 'ask', '-m', 'kilo/kilo-auto/free']);
  assert.deepEqual(EXTRA_ADAPTERS.kilo.args({ model: 'kilo/openrouter/free', effort: 'high', folder: 'C:\\repo', write: true }), ['run', '--format', 'json', '--agent', 'ask', '--dir', 'C:\\repo', '-m', 'kilo/openrouter/free', '--variant', 'high']);

  assert.deepEqual(parseStreamEvent({ type: 'text', part: { text: 'OpenCode chunk' } }), { delta: 'OpenCode chunk' });
  assert.deepEqual(parseStreamEvent({ type: 'content', chunk: 'Qwen chunk' }), { delta: 'Qwen chunk' });
  assert.deepEqual(parseStreamEvent({ type: 'assistant', message: { content: [{ text: 'Cursor chunk' }] } }), { delta: 'Cursor chunk' });
  assert.deepEqual(parseStreamEvent({ type: 'error', data: { message: 'Auth failed' } }), { error: 'Auth failed' });
  assert.deepEqual(parseStreamEvent({ type: 'error', error: { name: 'APIError', data: { message: 'You need to sign in to use this model.' } } }), { error: 'You need to sign in to use this model.' });
  assert.deepEqual(parseStreamEvent({ type: 'error' }, 'Grok error'), { error: 'Grok error' });
  assert.deepEqual(parseStreamEvent({ type: 'error', error: {} }, 'Grok error'), { error: 'Grok error' });
  assert.equal(parseStreamEvent({ type: 'assistant.message', data: { content: '' } }), undefined);

  assert.deepEqual(usageFromEvent('opencode', { type: 'step_finish', part: { usage: { input_tokens: 40, output_tokens: 12, cached_input_tokens: 5 } } }), {
    input: 40,
    output: 12,
    cached: 5,
  });
  assert.deepEqual(usageFromEvent('kilo', { type: 'step_finish', part: { tokens: { input: 256, output: 10, cache: { read: 11136, write: 0 } } } }), {
    input: 256,
    output: 10,
    cached: 11136,
  });

  // Verify checkExtraSignIn isolated fixtures:
  const fixtureHome = path.resolve(__dirname, '../../dist/ExtraAdaptersChecks', crypto.randomUUID());
  fs.mkdirSync(path.join(fixtureHome, '.cursor'), { recursive: true });
  fs.writeFileSync(path.join(fixtureHome, '.cursor', 'cli-config.json'), JSON.stringify({ authInfo: { email: 'student@example.edu' } }), 'utf8');
  assert.equal(await checkExtraSignIn('cursor', { env: {}, homeDir: fixtureHome }), true);
  assert.equal(await checkExtraSignIn('opencode', { env: {}, homeDir: fixtureHome }), true);
  assert.equal(await checkExtraSignIn('kilo', { env: { KILO_API_KEY: 'fixture-kilo' }, homeDir: os.tmpdir() }), true);
  assert.equal(await checkExtraSignIn('ollama', { env: {}, homeDir: os.tmpdir(), runExec: async () => 'NAME ID SIZE MODIFIED\nllama3.2:latest abc 2.0 GB now\n' }), true);
  assert.equal(await checkExtraSignIn('ollama', { env: {}, homeDir: os.tmpdir(), runExec: async () => 'NAME ID SIZE MODIFIED\n' }), false);

  console.log('Passed unified extra CLI adapters, stream event parsing, usage extraction, quota safeguard, and sign-in checks.');
  console.log('Preserved fixture:', fixtureHome);
})();
