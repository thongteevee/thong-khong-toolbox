const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { execFileSync } = require('node:child_process');
const { copilotAdapter, parseCopilotLine, readCopilotConfig, checkCopilotAuth } = require('../../src/Features/Roundtable/App/copilot-adapter');
const { DEV_BUILDERS, createDevMode } = require('../../src/Features/Roundtable/App/dev-mode');
const { isLimitError } = require('../../src/Features/Roundtable/App/failover');
const { usageFromEvent } = require('../../src/Features/Roundtable/App/usage-metrics');
const { readQuota } = require('../../src/Features/Roundtable/App/quota-reader');

(async () => {
  assert.equal(copilotAdapter.cmd, 'copilot');
  assert.equal(copilotAdapter.name, 'Copilot');
  assert.equal(copilotAdapter.short, 'Co');

  // Read-only mode: no shell, no writes; write mode: -C <targetDir> --allow-tool write --no-ask-user --output-format json.
  assert.equal(copilotAdapter.promptFile, true);
  const readOnlyArgs = copilotAdapter.args({ model: 'default', effort: 'default', folder: undefined, workdir: undefined, write: false, promptFile: 'prompt.md' });
  assert.deepEqual(readOnlyArgs, ['-p', 'Read the file prompt.md in the current folder and follow it. Reply with your answer only.', '--output-format', 'json', '-s', '--no-ask-user', '--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps', '--no-auto-update']);
  assert.equal(copilotAdapter.devTeam, true, 'Copilot may join dev teams with -C worktree scoping.');
  assert.ok(DEV_BUILDERS.includes('copilot'), 'DEV_BUILDERS includes copilot.');

  const devTurnArgs = copilotAdapter.args({ model: 'gpt-5', effort: 'high', workdir: 'C:\\worktree', write: true, promptFile: 'C:\\temp\\prompt.md', usageFile: 'C:\\temp\\usage.json' });
  assert.deepEqual(devTurnArgs, [
    '-C', 'C:\\worktree',
    '-p', 'Read the file C:\\temp\\prompt.md and follow it. Reply with your answer only.',
    '--allow-tool', 'write',
    '--no-ask-user',
    '--output-format', 'json',
    '--usage-output-file', 'C:\\temp\\usage.json',
    '--model', 'gpt-5',
    '--reasoning-effort', 'high',
  ]);
  const minWriteArgs = copilotAdapter.args({ model: 'default', effort: 'default', workdir: 'C:\\worktree', write: true, promptFile: 'C:\\temp\\prompt.md' });
  assert.deepEqual(minWriteArgs, [
    '-C', 'C:\\worktree',
    '-p', 'Read the file C:\\temp\\prompt.md and follow it. Reply with your answer only.',
    '--allow-tool', 'write',
    '--no-ask-user',
    '--output-format', 'json',
  ]);
  for (const wArgs of [devTurnArgs, minWriteArgs]) {
    assert.ok(wArgs.every((a) => !/^--allow-all|^--yolo$/i.test(String(a))), 'Copilot write args must never pass --allow-all* or --yolo.');
    assert.ok(wArgs.every((a) => !/^shell/i.test(String(a))), 'Copilot write args must never pass a shell rule.');
    assert.ok(!wArgs.includes('--deny-tool'), 'Copilot write args must not include --deny-tool write.');
    assert.ok(!wArgs.includes('--add-dir') && !wArgs.includes('--trust-folder') && !wArgs.includes('-s'), 'Copilot write args omit --add-dir, --trust-folder, and -s.');
  }
  const absPromptArgs = copilotAdapter.args({ model: 'default', effort: 'default', folder: 'C:\\proj', promptFile: 'C:\\temp\\prompt.md' });
  assert.ok(absPromptArgs[1].includes('C:\\temp\\prompt.md'), 'Absolute promptFile passes its full path when cwd is the workspace folder');
  assert.equal(absPromptArgs[absPromptArgs.indexOf('--add-dir') + 1], 'C:\\proj');
  assert.equal(copilotAdapter.canReadFolder, true);

  assert.deepEqual(parseCopilotLine({ type: 'assistant.message_delta', data: { deltaContent: 'Hello ' } }), { delta: 'Hello ' });
  assert.deepEqual(parseCopilotLine({ type: 'assistant.message_delta', data: { content: 'world' } }), { delta: 'world' });
  assert.deepEqual(parseCopilotLine({ type: 'assistant.message', data: { content: 'Hello world' } }), { final: 'Hello world' });
  assert.equal(parseCopilotLine({ type: 'assistant.message', data: { content: '' } }), undefined);
  assert.deepEqual(parseCopilotLine({ type: 'result', result: 'Done' }), { final: 'Done' });
  assert.deepEqual(parseCopilotLine({ type: 'error', error: { message: 'Not logged in' } }), { error: 'Not logged in' });
  assert.deepEqual(parseCopilotLine({ type: 'error' }), { error: 'Copilot error' });

  // JSONL stream fixture: session.start -> delta -> assistant.message ('Done.') -> empty trailing message -> result.
  const jsonlLines = [
    JSON.stringify({ type: 'session.start', data: { sessionId: 's1' } }),
    JSON.stringify({ type: 'assistant.message_delta', data: { deltaContent: 'Done.' } }),
    JSON.stringify({ type: 'assistant.message', data: { content: 'Done.' } }),
    JSON.stringify({ type: 'assistant.message', data: { content: '' } }),
    JSON.stringify({ type: 'result', exitCode: 0 }),
  ];
  let jsonlFinal;
  for (const line of jsonlLines) {
    const ev = parseCopilotLine(JSON.parse(line));
    if (ev?.final !== undefined) jsonlFinal = ev.final;
  }
  assert.equal(jsonlFinal, 'Done.');

  // Copilot quota / rate-limit strings trigger failover detection.
  for (const msg of ['Rate limit exceeded: You have exceeded your premium request quota.', '402 You have no quota remaining.', 'API rate limit exceeded. Try again in 15 minutes.']) {
    assert.ok(isLimitError(msg), msg);
  }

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

  // Default dev team excludes copilot and grok (opt-in only), while explicit builders can include copilot.
  const fixtureRepo = path.join(fixtureHome, 'repo');
  fs.mkdirSync(fixtureRepo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: fixtureRepo, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'fixture@example.invalid'], { cwd: fixtureRepo, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: fixtureRepo, windowsHide: true });
  fs.writeFileSync(path.join(fixtureRepo, 'README.md'), 'fixture\n');
  execFileSync('git', ['add', '-A'], { cwd: fixtureRepo, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: fixtureRepo, windowsHide: true });
  const dm = createDevMode({
    dataRoot: path.join(fixtureHome, 'data'),
    runCLI: async () => '',
    kernel: { spawn: () => ({ pid: 1, promise: Promise.resolve('') }), kill: () => {} },
    PRIORITY: { FOREGROUND: 0 },
    saveChat: () => {},
    newId: () => crypto.randomBytes(6).toString('hex'),
    nameOf: (id) => id,
    adapters: { claude: { name: 'Claude' }, gpt: { name: 'GPT' }, gemini: { name: 'Gemini' }, grok: { name: 'Grok' }, copilot: { name: 'Copilot' } },
  });
  const defDev = await dm.start({ repo: fixtureRepo });
  assert.deepEqual(defDev.builders, ['claude', 'gpt', 'gemini'], 'default dev team excludes grok and copilot');
  const optInDev = await dm.start({ repo: fixtureRepo, builders: ['claude', 'copilot'] });
  assert.deepEqual(optInDev.builders, ['claude', 'copilot'], 'copilot can opt in to dev builders');

  console.log('Passed Copilot CLI adapter args, JSONL parsing, usage extraction, quota safeguard, and auth checks.');
  console.log('Preserved fixture:', fixtureHome);
})();
