const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { grokAdapter, parseGrokLine, readGrokAuthFile, parseGrokAbout, checkGrokAuth } = require('../../src/Features/Roundtable/App/grok-adapter');
const { isLimitError } = require('../../src/Features/Roundtable/App/failover');
const { usageFromEvent } = require('../../src/Features/Roundtable/App/usage-metrics');
const { readQuota } = require('../../src/Features/Roundtable/App/quota-reader');

(async () => {
  assert.equal(grokAdapter.cmd, 'grok');
  assert.equal(grokAdapter.name, 'Grok');
  assert.equal(grokAdapter.short, 'Gr');
  assert.deepEqual(grokAdapter.listModels, ['models']);

  // Verified live against Grok 1.0.100: -p takes the prompt as an argument, so Roundtable passes a prompt file;
  // its --sandbox is not enforced on Windows, so read-only mode limits tools to reading and write mode uses path-scoped --allow rules.
  assert.equal(grokAdapter.promptFile, true);
  const readOnlyArgs = grokAdapter.args({ model: 'default', workdir: undefined, write: false, promptFile: 'C:\\tmp\\prompt.md' });
  assert.deepEqual(readOnlyArgs, ['--no-auto-update', '--prompt-file', 'C:\\tmp\\prompt.md', '--output-format', 'streaming-messages-json', '--permission-mode', 'plan', '--tools', 'read_file,list_dir,grep', '--disallowed-tools', 'use_tool,search_tool', '--no-subagents', '--no-memory', '--disable-web-search']);
  assert.ok(!readOnlyArgs.join(' ').includes('run_terminal'), 'Grok must not get its terminal tool.');
  assert.equal(grokAdapter.devTeam, true, 'Grok may join dev teams only with worktree-scoped rules');

  const devTurnArgs = grokAdapter.args({ model: 'grok-4.7', workdir: 'C:\\worktree', write: true, promptFile: 'p.md' });
  assert.deepEqual(devTurnArgs, ['--no-auto-update', '--prompt-file', 'p.md', '--output-format', 'stream-json', '--allow', 'Edit(C:\\worktree\\**)', '--allow', 'Write(C:\\worktree\\**)', '--allow', 'Read', '--no-subagents', '--no-memory', '--disable-web-search', '--cwd', 'C:\\worktree', '-m', 'grok-4.7']);
  assert.ok(!devTurnArgs.includes('--permission-mode'), 'Grok write mode must not pass --permission-mode.');
  assert.ok(!devTurnArgs.includes('--sandbox'), 'Grok write mode must not pass --sandbox.');
  assert.ok(devTurnArgs.every((a) => !/bash|shell/i.test(String(a))), 'Grok write mode must not pass any Bash/shell rule.');
  const folderArgs = grokAdapter.args({ model: 'default', folder: 'C:\\proj', promptFile: 'p.md' });
  assert.equal(folderArgs[folderArgs.indexOf('--cwd') + 1], 'C:\\proj', 'Grok uses --cwd for linked workspace folders');
  const folderWriteArgs = grokAdapter.args({ model: 'default', folder: 'C:\\proj', write: true, promptFile: 'p.md' });
  assert.deepEqual(
    folderWriteArgs.flatMap((v, i) => (v === '--allow' ? [folderWriteArgs[i + 1]] : [])),
    ['Edit(C:\\proj\\**)', 'Write(C:\\proj\\**)', 'Read'],
    'Grok write mode scopes Edit/Write rules to linked workspace folders'
  );
  assert.equal(grokAdapter.canReadFolder, true);
  assert.deepEqual(parseGrokLine({ type: 'text', data: 'Hi' }), { delta: 'Hi' }, 'Grok streaming-json text events');
  assert.deepEqual(parseGrokLine({ type: 'assistant', message: { content: [{ type: 'text', text: "I'll inspect the files first." }, { type: 'tool_use', name: 'read_file' }] } }), undefined, 'Pre-tool narration is withheld from final text');
  assert.deepEqual(parseGrokLine({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Checked diff' }, { type: 'text', text: 'VERDICT: APPROVE\n1. Looks good.' }] } }), { delta: 'VERDICT: APPROVE\n1. Looks good.', thinking: 'Checked diff\n\n' }, 'Final assistant turn keeps verdict on line 1');
  assert.equal(parseGrokLine({ type: 'thought', data: 'thinking' }), undefined, 'Grok thoughts stay hidden');
  assert.ok(!devTurnArgs.includes('--always-approve'), 'Grok adapter must never pass --always-approve.');

  assert.deepEqual(parseGrokLine({ delta: 'Hello ' }), { delta: 'Hello ' });
  assert.deepEqual(parseGrokLine({ event: { delta: { type: 'text_delta', text: 'world' } } }), { delta: 'world' });
  assert.deepEqual(parseGrokLine({ text_delta: '!' }), { delta: '!' });
  assert.deepEqual(parseGrokLine({ type: 'result', result: 'Done' }), { final: 'Done' });
  assert.deepEqual(parseGrokLine({ text: 'Done JSON', sessionId: 's1', stopReason: 'end_turn' }), { final: 'Done JSON' });
  assert.deepEqual(parseGrokLine({ type: 'error', error: { message: 'Rate limited' } }), { error: 'Rate limited' });
  assert.deepEqual(parseGrokLine({ type: 'error', error: {} }), { error: 'Grok error' });
  assert.ok(isLimitError("You've reached your free Grok Build usage limit for now. Please try again in 2 hours."), 'Grok usage limit stderr is detected');

  assert.deepEqual(usageFromEvent('grok', { type: 'result', usage: { prompt_tokens: 120, completion_tokens: 45, cached_input_tokens: 30 } }), {
    input: 120,
    output: 45,
    cached: 30,
  });

  // A missing provider CLI must leave account quotas unavailable.
  const quota = await readQuota('grok', (cmd) => {
    assert.equal(cmd, 'grok');
    const child = new (require('node:events').EventEmitter)();
    const { PassThrough } = require('node:stream');
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    process.nextTick(() => child.emit('error', new Error('CLI unavailable'))); return child;
  });
  assert.deepEqual(quota.windows, []);
  assert.match(quota.status, /unavailable/i);

  // Auth checks in an isolated fixture directory (never touching real ~/.grok).
  const fixtureHome = path.resolve(__dirname, '../../dist/GrokChecks', crypto.randomUUID());
  fs.mkdirSync(path.join(fixtureHome, '.grok'), { recursive: true });
  assert.equal(readGrokAuthFile(fixtureHome), null);
  assert.equal(parseGrokAbout(JSON.stringify({ authenticated: true, account: 'student@example.edu' })), true);
  assert.equal(parseGrokAbout(JSON.stringify({ authenticated: false })), false);

  fs.writeFileSync(path.join(fixtureHome, '.grok', 'auth.json'), JSON.stringify({ token: 'fixture-only' }), 'utf8');
  assert.deepEqual(readGrokAuthFile(fixtureHome), { token: 'fixture-only' });
  assert.equal(await checkGrokAuth({ env: {}, homeDir: fixtureHome }), true);
  assert.equal(await checkGrokAuth({ env: { XAI_API_KEY: 'fixture' }, homeDir: os.tmpdir() }), true);

  console.log('Passed Grok CLI adapter args, stream parsing, usage extraction, quota safeguard, and auth checks.');
  console.log('Preserved fixture:', fixtureHome);
})();
