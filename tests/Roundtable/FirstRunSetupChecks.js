const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const app = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const commands = { claude: 'claude', gpt: 'codex', gemini: 'agy', grok: 'grok', copilot: 'copilot' };
const probes = { claude: 'auth status', codex: 'login status', agy: 'usage --json', grok: 'about --json', gh: 'auth status' };
const win = process.platform === 'win32';

function fixtureEnv(root) {
  const dir = name => path.join(root, name);
  for (const name of ['home', 'bin', 'roaming', 'local', 'tmp']) fs.mkdirSync(dir(name));
  return {
    ...(win ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: '.COM;.EXE;.BAT;.CMD' } : {}),
    HOME: dir('home'), USERPROFILE: dir('home'), APPDATA: dir('roaming'), LOCALAPPDATA: dir('local'),
    PATH: dir('bin'), CODEX_HOME: dir('codex'), TMP: dir('tmp'), TEMP: dir('tmp'), TMPDIR: dir('tmp'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: dir('gitconfig'), GIT_CEILING_DIRECTORIES: root,
    HOST: '127.0.0.1', DATA_DIR: dir('data'), CLAUDE_QUOTA_PROBE_MS: '0', ROUNDTABLE_ASSUME_ONLINE: '1',
    ROUNDTABLE_NETWORK_TRIES: '0', FIXTURE_ROOT: root,
  };
}

function addCli(env, command) {
  // Outside PATH, including a home path with spaces. Both status and chat must use discovery.
  const bin = path.join(env.HOME, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const invocation = '"' + process.execPath + '" "' + __filename + '" --fake-cli ' + command;
  fs.writeFileSync(path.join(bin, command + (win ? '.cmd' : '')), win
    ? '@echo off\r\n' + invocation + ' %*\r\n' : '#!/bin/sh\nexec ' + invocation + ' "$@"\n', { flag: 'wx', mode: 0o755 });
}

async function fakeCli(command, args) {
  const root = process.env.FIXTURE_ROOT;
  fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify([command, ...args]) + '\n');
  if (args.join(' ') === probes[command] || (command === 'grok' && args.join(' ') === '--no-auto-update about --json')) {
    const ok = fs.existsSync(path.join(root, 'signed-in'));
    if (fs.existsSync(path.join(root, 'fail-' + command))) process.exitCode = 2;
    else if (command === 'claude') console.log(JSON.stringify({ loggedIn: ok }));
    else if (command === 'codex') console.log(ok ? 'Logged in' : 'Not logged in');
    else if (command === 'agy') console.log(JSON.stringify(ok ? { remainingPercent: 90 } : {}));
    else if (command === 'grok') console.log(JSON.stringify({ authenticated: ok }));
    else if (command === 'gh' && ok) console.log('Logged in to github.com');
    return;
  }
  if (args.join(' ') === 'models') return console.log('fixture-model-1');
  const isChat = command === 'codex' ? args[0] === 'exec' : command === 'grok' ? args.includes('--prompt-file')
    : command === 'agy' ? args.includes('--input-format') : args.includes('-p');
  if (!isChat) throw new Error('Unexpected fixture invocation ' + command + ' ' + args.join(' '));
  process.stdin.resume();
  await new Promise(resolve => process.stdin.once('end', resolve));
  const reply = 'Fixture reply from ' + command;
  if (command === 'codex') console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: reply } }));
  else if (command === 'agy') console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: reply } }));
  else console.log(JSON.stringify({ type: 'result', result: reply }));
}

async function checkProvider(root, id) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir);
  const env = fixtureEnv(dir);
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, env.HOST, resolve));
  env.PORT = String(listener.address().port);
  await new Promise(resolve => listener.close(resolve));
  const url = 'http://127.0.0.1:' + env.PORT;
  const server = spawn(process.execPath, [__filename, '--fixture-server'], { cwd: dir, env, windowsHide: true, stdio: 'inherit' });
  const closed = new Promise(resolve => server.once('exit', resolve));
  const request = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    assert.equal(response.status, 200, route);
    return response;
  };
  const setup = async () => (await request('/api/setup')).json();
  const command = commands[id];
  try {
    for (let i = 0; i < 80; i++) {
      try { await request('/api/meta'); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    if (id === 'gpt') {
      await request('/api/keys/gpt', 'PUT', { mode: 'api', key: 'fixture-key' });
      const health = await (await request('/api/health')).json();
      assert.equal(health.gpt.ok, true, 'API mode recognizes the saved fixture key');
    }
    const missing = await setup();
    assert.deepEqual(missing.tools.map(t => t.id), Object.keys(commands));
    assert.equal(missing.ready, false);
    const { CLI_TOOLS } = require(path.join(app, 'cli-setup'));
    for (const row of missing.tools) {
      assert.deepEqual(Object.keys(row).sort(), ['id', 'name', 'command', 'installed', 'signIn', 'installCommand', 'signInStep'].sort());
      assert.equal(row.command, commands[row.id]);
      assert.equal(row.name, CLI_TOOLS[row.id].name);
      assert.equal(row.installed, false);
      assert.equal(row.signIn, 'not-checked');
      assert.equal(row.installCommand, CLI_TOOLS[row.id].installCommand);
      assert(row.signInStep.includes(row.command));
    }
    assert.match(missing.tools.at(-1).signInStep, /\/login/);
    assert(!fs.existsSync(path.join(dir, 'calls.jsonl')));
    const sendEvents = async (chatId, text) => {
      const stream = await (await request('/api/chats/' + chatId + '/send', 'POST', { text })).text();
      return stream.trim().split('\n').filter(Boolean).map(s => JSON.parse(s));
    };
    if (id !== 'gpt') {
      const emptyChat = await (await request('/api/chats', 'POST', { settings: { mode: 'best', autoTopic: false, autoMemory: false, useMemory: false } })).json();
      const zeroEvents = await sendEvents(emptyChat.id, 'Say hello');
      assert.equal(zeroEvents.filter(e => e.type === 'end').length, 0);
      assert(zeroEvents.some(e => e.type === 'note' && /Enable an installed AI/i.test(e.text)));
      assert(!fs.existsSync(path.join(dir, 'calls.jsonl')));
    }
    addCli(env, command);
    if (id === 'copilot') addCli(env, 'gh');
    const before = await setup();
    assert.equal(before.ready, false);
    assert.equal(before.tools.find(t => t.id === id).signIn, ['gemini', 'copilot'].includes(id) ? 'unconfirmed' : 'signed-out');
    if (['claude', 'grok'].includes(id)) {
      const callsBefore = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8');
      const signedOutChat = await (await request('/api/chats', 'POST', {
        settings: { mode: 'best', participants: { [id]: { enabled: true } }, autoTopic: false, autoMemory: false, useMemory: false },
      })).json();
      const signedOutEvents = await sendEvents(signedOutChat.id, 'Say hello');
      assert.equal(signedOutEvents.filter(e => e.type === 'end').length, 0);
      assert(signedOutEvents.some(e => e.type === 'note' && /Enable an installed AI/i.test(e.text)));
      assert.equal(fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8'), callsBefore);
    }
    if (id === 'gpt') await request('/api/keys/gpt', 'PUT', { mode: 'cli' });
    fs.writeFileSync(path.join(dir, 'signed-in'), '');
    const after = await setup();
    assert(after.ready);
    assert.deepEqual(after.tools.filter(t => t.installed && t.signIn === 'signed-in').map(t => t.id), [id]);
    assert(after.tools.filter(t => t.id !== id).every(t => !t.installed && t.signIn === 'not-checked'));
    const calls = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    assert(!fs.existsSync(path.join(dir, 'unexpected-action')));
    for (const [name, ...args] of calls) assert.equal(args.filter(arg => arg !== '--no-auto-update').join(' '), probes[name]);
    const meta = await (await request('/api/meta')).json();
    assert(meta.participants.some(t => t.id === id));
    const chat = await (await request('/api/chats', 'POST', { settings: { autoTopic: false, autoMemory: false, useMemory: false } })).json();
    if (id === 'grok' || id === 'copilot') {
      assert.equal(chat.settings.participants[id].enabled, false);
      await request('/api/chats/' + chat.id, 'PATCH', { settings: { participants: { [id]: { enabled: true } } } });
    }
    const replies = (await sendEvents(chat.id, 'Say hello')).filter(e => e.type === 'end');
    assert.deepEqual(replies.map(e => [e.message.who, e.message.text]), [[id, 'Fixture reply from ' + command]]);
    for (const [mode, text] of [['best', 'Write code and search latest'], ['everyone', 'Say hello'], ['parallel', 'Say hello'], ['panel', 'Say hello']]) {
      await request('/api/chats/' + chat.id, 'PATCH', { settings: { mode } });
      const modeReplies = (await sendEvents(chat.id, text)).filter(e => e.type === 'end');
      assert.deepEqual(modeReplies.map(e => [e.message.who, e.message.text]), [[id, 'Fixture reply from ' + command]], `${id} sole chat in ${mode} mode`);
    }
    if (id === 'claude') {
      addCli(env, 'grok');
      fs.writeFileSync(path.join(dir, 'fail-grok'), '');
      const partial = await setup();
      assert(partial.ready);
      assert.equal(partial.tools.find(t => t.id === 'grok').signIn, 'unconfirmed');
      assert.equal(partial.tools[0].signIn, 'signed-in');
      assert(!fs.existsSync(path.join(dir, 'unexpected-action')));
    }
  } finally { server.kill(); await closed; }
}

async function main() {
  const parent = path.resolve(__dirname, '../../dist/FirstRunSetupChecks');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'setup fixture-'));
  console.log('Preserved first-run setup fixture:', root);
  for (const id of Object.keys(commands)) await checkProvider(root, id);
}

module.exports = { fixtureEnv, addCli };
if (require.main === module) {
  if (process.argv[2] === '--fixture-server') {
    // Exercise the key store without invoking Windows account cryptography.
    const store = require(path.join(app, 'api-keys-store'));
    const create = store.createApiKeyStore;
    store.createApiKeyStore = file => create(file, { protector: null });
    const tools = require(path.join(app, 'cli-setup'));
    tools.installTool = tools.launchToolLogin = () => {
      fs.writeFileSync(path.join(process.env.FIXTURE_ROOT, 'unexpected-action'), '');
      throw new Error('Unexpected setup action');
    };
    require(path.join(app, 'server'));
  } else {
    const result = process.argv[2] === '--fake-cli' ? fakeCli(process.argv[3], process.argv.slice(4)) : main();
    result.catch(error => { console.error(error); process.exitCode = 1; });
  }
}
