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
    assert.equal(adapter.devTeam, false, `${id} must stay off dev write teams`);
    assert.ok(typeof EXTRA_SIGNIN_HINTS[id] === 'string' && EXTRA_SIGNIN_HINTS[id].length > 0, `Missing sign-in hint for ${id}`);
    for (const writeFlag of [false, true]) {
      const args = adapter.args({ model: 'default', effort: 'default', write: writeFlag });
      assert.ok(Array.isArray(args));
      assert.ok(!args.includes('--always-approve') && !args.includes('--allow-all-tools') && !args.includes('--force') && !args.includes('--yolo') && !args.includes('--trust-all-tools') && !args.includes('--auto'));
    }

    // Ensure quota reader short-circuits without spawning agy/codex.
    const quota = await readQuota(id, () => { throw new Error(`Should not launch CLI for ${id}`); });
    assert.deepEqual(quota.windows, []);
    assert.ok(quota.status.length > 0);
  }

  // Verify specific CLI shapes and stream parsers:
  assert.ok(EXTRA_ADAPTERS.grok.models.includes('grok-4.7'));
  assert.equal(EXTRA_ADAPTERS.cursor.cmd, 'cursor-agent', '`cursor` on PATH is the editor; the agent CLI is cursor-agent');
  assert.deepEqual(EXTRA_ADAPTERS.cursor.args({ model: 'default', write: true }), ['-p', '--output-format', 'stream-json', '--stream-partial-output']);
  assert.deepEqual(EXTRA_ADAPTERS.ollama.args({ model: 'default' }), ['run', 'llama3.2']);
  assert.deepEqual(EXTRA_ADAPTERS.ollama.args({ model: 'qwen2.5-coder:7b' }), ['run', 'qwen2.5-coder:7b']);
  assert.deepEqual(EXTRA_ADAPTERS.opencode.args({ model: 'default', workdir: 'C:\\repo' }), ['run', '--format', 'json', '--dir', 'C:\\repo']);
  assert.deepEqual(EXTRA_ADAPTERS.qwen.args({ model: 'default', write: true }), ['-p', '--output-format', 'stream-json']);
  assert.deepEqual(EXTRA_ADAPTERS.kiro.args({ model: 'default', write: false }), ['chat', '--no-interactive']);
  assert.deepEqual(EXTRA_ADAPTERS.kilo.args({ model: 'default', write: true }), ['run']);

  assert.deepEqual(parseStreamEvent({ type: 'text', part: { text: 'OpenCode chunk' } }), { delta: 'OpenCode chunk' });
  assert.deepEqual(parseStreamEvent({ type: 'content', chunk: 'Qwen chunk' }), { delta: 'Qwen chunk' });
  assert.deepEqual(parseStreamEvent({ type: 'assistant', message: { content: [{ text: 'Cursor chunk' }] } }), { delta: 'Cursor chunk' });
  assert.deepEqual(parseStreamEvent({ type: 'error', data: { message: 'Auth failed' } }), { error: 'Auth failed' });

  assert.deepEqual(usageFromEvent('opencode', { type: 'step_finish', part: { usage: { input_tokens: 40, output_tokens: 12, cached_input_tokens: 5 } } }), {
    input: 40,
    output: 12,
    cached: 5,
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
