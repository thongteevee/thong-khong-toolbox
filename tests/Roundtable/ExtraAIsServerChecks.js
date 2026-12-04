// Optional AIs in the server: listed only once installed (or set to an API key), off by default,
// a CLI that reads its prompt from a file gets prompt.md, API key mode streams from the provider's API,
// and installing, signing in and changing keys work from this PC only.
// The main three AIs and Grok are fake CLIs; the API is a fake OpenAI-style server. Nothing is installed.
// Run: node tests/Roundtable/ExtraAIsServerChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net'), http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');

const fixture = path.resolve(__dirname, '../../dist/ExtraAIsServerChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);
for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js') && name !== 'adapters.js') fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
const bin = path.join(fixture, 'bin'); fs.mkdirSync(bin);
const temp = path.join(fixture, 'temp'); fs.mkdirSync(temp);
const win = process.platform === 'win32';
const shim = (name, id) => fs.writeFileSync(path.join(bin, name + (win ? '.cmd' : '')), win
  ? '@echo off\r\n"' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' %*\r\n'
  : '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' "$@"\n', { mode: 0o755 });
for (const id of ['claude', 'gpt', 'gemini']) shim('fixture-' + id, id);
shim('fixture-grok', 'grok');
// The real Grok and Ollama adapters with fixture command names; the main three are fakes reading stdin.
fs.writeFileSync(path.join(fixture, 'adapters.js'), `const { EXTRA_ADAPTERS } = require('./cli-adapters');
module.exports = {
${['claude', 'gpt', 'gemini'].map((id) => `  ${id}: { name: '${id === 'gpt' ? 'GPT' : id[0].toUpperCase() + id.slice(1)}', short: '${id.slice(0, 2)}', color: '#123', strengths: 'test', models: ['default'], efforts: ['default'], cmd: 'fixture-${id}', args: () => [] },`).join('\n')}
  grok: { ...EXTRA_ADAPTERS.grok, cmd: 'fixture-grok' },
  ollama: { ...EXTRA_ADAPTERS.ollama, cmd: 'fixture-ollama-not-installed' },
};`);
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), String.raw`
const fs = require('fs'), path = require('path');
const id = process.argv[2], args = process.argv.slice(3);
if (id === 'grok') {
  // Grok answers from --prompt-file in streaming-json, like Grok CLI 1.0.100
  const at = args.indexOf('--prompt-file');
  const prompt = at >= 0 ? fs.readFileSync(args[at + 1], 'utf8') : '';
  fs.appendFileSync(path.join(__dirname, 'grok.log'), JSON.stringify({ args, cwd: process.cwd(), hasQuestion: prompt.includes('PING-42') }) + '\n');
  console.log(JSON.stringify({ type: 'thought', data: 'hidden' }));
  console.log(JSON.stringify({ type: 'text', data: 'Grok here: ' }));
  console.log(JSON.stringify({ type: 'text', data: prompt.includes('PING-42') ? 'PONG-42' : 'no prompt' }));
  console.log(JSON.stringify({ type: 'end' }));
  return;
}
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => setTimeout(() => console.log(id + ' speaking' + (input.includes('workspace-marker.txt') ? ' with workspace' : '')), id === 'gpt' ? 900 : 0));
`);

const delay = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = async () => { const l = net.createServer(); await new Promise((r) => l.listen(0, '127.0.0.1', r)); const p = l.address().port; await new Promise((r) => l.close(r)); return p; };
let server, fakeApi;
(async () => {
  // fake OpenAI-compatible API for API key mode
  const apiSeen = [];
  fakeApi = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      apiSeen.push({ url: req.url, auth: req.headers.authorization || '', body: JSON.parse(body || '{}') });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'API ' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'answer' } }], usage: { prompt_tokens: 12, completion_tokens: 2 } }) + '\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  const apiPort = await freePort(); await new Promise((r) => fakeApi.listen(apiPort, '127.0.0.1', r));

  const port = await freePort();
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '',
    CODEX_HOME: path.join(fixture, 'codex'), TMPDIR: temp, TEMP: temp, TMP: temp, CLAUDE_QUOTA_PROBE_MS: '0' };
  for (const k of ['ROUNDTABLE_HOST_URL', 'ROUNDTABLE_HOST_TOKEN', 'ROUNDTABLE_CONNECTION_MODE']) delete env[k];
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH');
  env[pathKey] = bin + path.delimiter + env[pathKey];
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  const call = async (route, method = 'GET', body, headers = {}) => {
    const r = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const api = async (route, method, body) => { const r = await call(route, method, body); assert(r.status < 300, route + ': ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
  const send = async (chatId, text) => {
    const r = await fetch(url + '/api/chats/' + chatId + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    return (await r.text()).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  };
  const replies = (events) => events.filter((e) => e.type === 'end').map((e) => e.message.who + ': ' + (e.message.text || e.message.error || ''));
  for (let i = 0; i < 80; i++) { try { await api('/api/meta'); break; } catch { await delay(); } }

  // 1) installed optional AIs are listed, the rest are not; optional ones start off
  let meta = await api('/api/meta');
  assert.deepEqual(meta.participants.map((p) => p.id), ['claude', 'gpt', 'gemini', 'grok'], 'Ollama is not installed, so it is not listed');
  assert.equal(meta.participants.find((p) => p.id === 'grok').optional, true);
  assert.equal(meta.defaults.participants.grok.enabled, false, 'optional AIs are off until turned on');
  assert.equal(meta.defaults.participants.claude.enabled, true);
  const usage = await api('/api/usage');
  assert(!('ollama' in usage.totals), 'usage lists only shown AIs');

  // 2) Grok in a chat: the prompt goes in prompt.md, read-only tools, the thought is hidden
  const only = (id) => Object.fromEntries(['claude', 'gpt', 'gemini', 'grok', 'ollama'].map((x) => [x, { enabled: x === id }]));
  const grokChat = await api('/api/chats', 'POST', { settings: { mode: 'everyone', participants: only('grok'), autoMemory: false, autoTopic: false, useMemory: false } });
  const g = await send(grokChat.id, 'Say PING-42 back');
  assert.deepEqual(replies(g), ['grok: Grok here: PONG-42']);
  const log = fs.readFileSync(path.join(fixture, 'grok.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  assert.equal(log.hasQuestion, true, 'Grok read the question from its prompt file');
  assert(log.args.includes('--prompt-file') && log.args.includes('--tools') && log.args[log.args.indexOf('--tools') + 1] === 'read_file,list_dir,grep');
  assert(!log.args.includes('-p'), 'no -p: the prompt is not on the command line');
  assert(path.resolve(log.cwd).toLowerCase().startsWith(path.resolve(temp).toLowerCase()), 'Grok runs in an empty temp folder');
  assert.equal(fs.readdirSync(temp).filter((n) => n.startsWith('roundtable-')).length, 0, 'the prompt file is cleaned up');

  // A foreground speaker continues while another participant answers a tagged interruption.
  const overlap = await api('/api/chats', 'POST', { settings: { mode: 'everyone', autoMemory: false, autoTopic: false, participants: { grok: { enabled: true } } } });
  fs.writeFileSync(path.join(fixture, 'workspace-marker.txt'), 'fixture');
  await api('/api/chats/' + overlap.id, 'PATCH', { workspaceFolder: fixture });
  assert.equal((await call('/api/chats/' + overlap.id, 'PATCH', { workspaceFolder: path.join(fixture, 'missing') })).status, 400);
  const pathToChat = '/api/chats/' + overlap.id;
  const response = await fetch(url + pathToChat + '/send', { method: 'POST', body: JSON.stringify({ text: '@GPT take your time' }) });
  const events = [];
  for await (const line of require('node:readline').createInterface({ input: require('node:stream').Readable.from(response.body).setEncoding('utf8') })) {
    const event = JSON.parse(line); events.push(event);
    if (event.type === 'start' && event.message.who === 'gpt') await api(pathToChat + '/interrupt', 'POST', { text: '@Gemini go first' });
  }
  assert.deepEqual(replies(events), ['gemini: gemini speaking with workspace', 'gpt: gpt speaking with workspace']);
  assert.deepEqual((await api(pathToChat)).messages.map(m => m.who), ['user', 'gpt', 'user', 'gemini']);
  assert(events.some(e => e.type === 'activity' && e.step.phase === 'Waiting for reply'));
  const fullTable = await send(overlap.id, 'Everyone answer');
  assert.equal(replies(fullTable).length, 4, 'all four enabled seats reply');

  // 3) tools status and keys; the saved key is never sent back
  const tools = await api('/api/tools');
  assert.equal(tools.local, true);
  const grokTool = tools.tools.find((t) => t.id === 'grok');
  assert.equal(grokTool.inChat, true);
  assert.equal(tools.tools.find((t) => t.id === 'cursor').inChat, false, 'Cursor is install-only for now');
  await api('/api/keys/ollama', 'PUT', { key: 'sk-test-local-123456', baseUrl: 'http://127.0.0.1:' + apiPort + '/v1', mode: 'api' });
  const after = await api('/api/tools');
  const ollamaTool = after.tools.find((t) => t.id === 'ollama');
  assert.equal(ollamaTool.mode, 'api');
  assert(!JSON.stringify(after).includes('sk-test-local-123456'), 'the key is masked');

  // 4) API key mode: Ollama (not installed) is now listed and answers through the API
  meta = await api('/api/meta');
  assert(meta.participants.some((p) => p.id === 'ollama'), 'an AI with API key mode is listed without its CLI');
  const apiChat = await api('/api/chats', 'POST', { settings: { mode: 'everyone', participants: only('ollama'), autoMemory: false, autoTopic: false, useMemory: false } });
  const a = await send(apiChat.id, 'hello over the API');
  assert.deepEqual(replies(a), ['ollama: API answer']);
  assert.equal(apiSeen.length, 1);
  assert.equal(apiSeen[0].url, '/v1/chat/completions');
  assert.equal(apiSeen[0].auth, 'Bearer sk-test-local-123456');
  assert(JSON.stringify(apiSeen[0].body.messages).includes('hello over the API'));
  const ledger = fs.readFileSync(path.join(data, 'usage-roundtable.jsonl'), 'utf8');
  assert(/"id":"ollama".*"input":12/.test(ledger), 'API usage is recorded');
  await api('/api/keys/ollama', 'DELETE');
  meta = await api('/api/meta');
  assert(!meta.participants.some((p) => p.id === 'ollama'), 'removing the key hides it again');

  // 5) script installers need a confirmation; changes are refused from anywhere but this PC
  const noConfirm = await call('/api/tools/cursor/install', 'POST', {});
  assert.equal(noConfirm.status, 400);
  assert.match(noConfirm.body.error, /Confirm script installation/);
  const remote = { 'X-Forwarded-For': '203.0.113.9' };
  for (const [route, method, body] of [['/api/tools/grok/install', 'POST', { confirmScript: true }], ['/api/tools/grok/login', 'POST'], ['/api/keys/grok', 'PUT', { key: 'x' }], ['/api/keys/grok', 'DELETE'], ['/api/keys/mode', 'PUT', { mode: 'api' }], ['/api/dev', 'POST', { repo: fixture, testCmd: 'echo phone' }]]) {
    const r = await call(route, method, body, remote);
    assert.equal(r.status, 403, route + ' from a phone: ' + r.status);
  }
  assert.equal((await api('/api/tools')).connectionMode, 'cli', 'nothing changed');

  console.log('Extra AI server checks passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => { server?.kill(); fakeApi?.close(); console.log('Preserved fixture: ' + fixture); });
