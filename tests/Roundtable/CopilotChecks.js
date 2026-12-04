const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { copilotAdapter, parseCopilotLine, readCopilotConfig, checkCopilotAuth } = require('../../src/Features/Roundtable/App/copilot-adapter');
const { usageFromEvent } = require('../../src/Features/Roundtable/App/usage-metrics');
const { readQuota } = require('../../src/Features/Roundtable/App/quota-reader');

(async () => {
  assert.equal(copilotAdapter.cmd, 'copilot');
  assert.equal(copilotAdapter.name, 'Copilot');
  assert.equal(copilotAdapter.short, 'Co');

  // Verified live against Copilot CLI 1.0.120: it needs -p <text>, so the prompt goes in prompt.md; no shell, no writes.
  assert.equal(copilotAdapter.promptFile, true);
  const readOnlyArgs = copilotAdapter.args({ model: 'default', effort: 'default', folder: undefined, workdir: undefined, write: false, promptFile: 'prompt.md' });
  assert.deepEqual(readOnlyArgs, ['-p', 'Read the file prompt.md in the current folder and follow it. Reply with your answer only.', '--output-format', 'json', '-s', '--no-ask-user', '--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps', '--no-auto-update']);
  assert.equal(copilotAdapter.devTeam, false, 'Copilot must remain off dev write teams.');

  const devTurnArgs = copilotAdapter.args({ model: 'gpt-5', effort: 'high', workdir: 'C:\\worktree', write: true, promptFile: 'prompt.md' });
  assert.deepEqual(devTurnArgs, ['-p', 'Read the file prompt.md in the current folder and follow it. Reply with your answer only.', '--output-format', 'json', '-s', '--no-ask-user', '--allow-tool', 'read', '--trust-folder', '--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps', '--no-auto-update', '--add-dir', 'C:\\worktree', '--model', 'gpt-5', '--reasoning-effort', 'high']);
  const absPromptArgs = copilotAdapter.args({ model: 'default', effort: 'default', folder: 'C:\\proj', promptFile: 'C:\\temp\\prompt.md' });
  assert.ok(absPromptArgs[1].includes('C:\\temp\\prompt.md'), 'Absolute promptFile passes its full path when cwd is the workspace folder');
  assert.equal(absPromptArgs[absPromptArgs.indexOf('--add-dir') + 1], 'C:\\proj');
  assert.equal(copilotAdapter.canReadFolder, true);
  assert.ok(!devTurnArgs.includes('--allow-all-tools'), 'Copilot adapter must never pass --allow-all-tools.');

  assert.deepEqual(parseCopilotLine({ type: 'assistant.message_delta', data: { deltaContent: 'Hello ' } }), { delta: 'Hello ' });
  assert.deepEqual(parseCopilotLine({ type: 'assistant.message_delta', data: { content: 'world' } }), { delta: 'world' });
  assert.deepEqual(parseCopilotLine({ type: 'assistant.message', data: { content: 'Hello world' } }), { final: 'Hello world' });
  assert.deepEqual(parseCopilotLine({ type: 'result', result: 'Done' }), { final: 'Done' });
  assert.deepEqual(parseCopilotLine({ type: 'error', error: { message: 'Not logged in' } }), { error: 'Not logged in' });

  assert.deepEqual(usageFromEvent('copilot', { type: 'assistant.turn_end', data: { usage: { input_tokens: 80, output_tokens: 25, cache_read_input_tokens: 15 } } }), {
    input: 80,
    output: 25,
    cached: 15,
  });

  // A missing provider CLI must leave account quotas unavailable.
  const quota = await readQuota('copilot', (cmd) => {
    assert.equal(cmd, 'copilot');
    const child = new (require('node:events').EventEmitter)();
    const { PassThrough } = require('node:stream');
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    process.nextTick(() => child.emit('error', new Error('CLI unavailable'))); return child;
  });
  assert.deepEqual(quota.windows, []);
  assert.match(quota.status, /unavailable/i);

  // Auth checks in an isolated fixture directory (never touching real ~/.copilot).
  const fixtureHome = path.resolve(__dirname, '../../dist/CopilotChecks', crypto.randomUUID());
  fs.mkdirSync(path.join(fixtureHome, '.copilot'), { recursive: true });
  assert.equal(readCopilotConfig(fixtureHome), null);

  fs.writeFileSync(path.join(fixtureHome, '.copilot', 'config.json'), JSON.stringify({ last_logged_in_user: { login: 'student' } }), 'utf8');
  assert.deepEqual(readCopilotConfig(fixtureHome), { last_logged_in_user: { login: 'student' } });
  assert.equal(await checkCopilotAuth({ env: {}, homeDir: fixtureHome }), true);
  assert.equal(await checkCopilotAuth({ env: { GITHUB_TOKEN: 'fixture' }, homeDir: os.tmpdir() }), true);
  assert.equal(await checkCopilotAuth({ env: {}, homeDir: os.tmpdir(), runExec: async () => 'Logged in to github.com account student' }), true);

  console.log('Passed Copilot CLI adapter args, JSONL parsing, usage extraction, quota safeguard, and auth checks.');
  console.log('Preserved fixture:', fixtureHome);
})();
