// Workspace folder reading & writing across adapters, plus sidebar tool placement check.
// Runs in an isolated fixture copy under dist/WorkspaceChecks (never touches user data).
// Run: node tests/Roundtable/WorkspaceChecks.js
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/WorkspaceChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const data = path.join(fixture, 'data');
const bin = path.join(fixture, 'bin');
const temp = path.join(fixture, 'temp');
const ws = path.join(fixture, 'linked-folder');
fs.mkdirSync(data);
fs.mkdirSync(bin);
fs.mkdirSync(temp);
fs.mkdirSync(ws);
fs.writeFileSync(path.join(ws, 'notes.txt'), 'WORKSPACE_FILE_CONTENT\n');

for (const name of fs.readdirSync(appSource)) {
  if (name.endsWith('.js')) fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
}
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });

const win = process.platform === 'win32';
for (const [id, cmd] of [['claude', 'claude'], ['gpt', 'codex'], ['gemini', 'agy'], ['grok', 'grok'], ['copilot', 'copilot'], ['kilo', 'kilo']]) {
  fs.writeFileSync(path.join(bin, cmd + (win ? '.cmd' : '')), win
    ? `@echo off\r\n"${process.execPath}" "${path.join(fixture, 'fake-cli.js')}" ${id} %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${path.join(fixture, 'fake-cli.js')}" ${id} "$@"\n`, { mode: 0o755 });
}

fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const fs = require('fs'), path = require('path');
const id = process.argv[2], args = process.argv.slice(3);
const logFile = ${JSON.stringify(path.join(fixture, 'calls.jsonl'))};
if (args[0] === 'auth' || args[0] === 'login' || args[0] === 'about' || args[0] === 'models' || args[0] === 'usage') {
  console.log(JSON.stringify({ loggedIn: true, authenticated: true, account: 'fixture', models: [] }));
  process.exit(0);
}
const readFlag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
let stdin = '';
process.stdin.on('data', d => stdin += d);
process.stdin.on('end', () => {
  const settingsPath = readFlag('--settings');
  const settings = settingsPath && fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : null;
  const promptFile = readFlag('--prompt-file');
  const pFlag = id === 'copilot' ? readFlag('-p') : null;
  const pMatch = pFlag && pFlag.match(/Read the file (.+?) and follow it/);
  const resolvedPrompt = promptFile || (pMatch && pMatch[1]);
  const promptText = resolvedPrompt && fs.existsSync(resolvedPrompt) ? fs.readFileSync(resolvedPrompt, 'utf8') : stdin;
  fs.appendFileSync(logFile, JSON.stringify({ id, cwd: process.cwd(), args, settings, promptText }) + '\\n');
  const outIdx = args.indexOf('-o');
  if (outIdx >= 0 && args[outIdx + 1]) fs.writeFileSync(args[outIdx + 1], id + ' ok');
  if (id === 'gemini') {
    console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'gemini ok' } }));
  } else if (id === 'claude') {
    console.log(JSON.stringify({ type: 'result', result: 'claude ok' }));
  } else if (id === 'gpt') {
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'gpt ok' } }));
  } else if (id === 'grok') {
    console.log(JSON.stringify({ type: 'result', result: 'grok ok' }));
  } else if (id === 'copilot') {
    console.log(JSON.stringify({ type: 'assistant.message', data: { content: 'copilot ok' } }));
  } else if (id === 'kilo') {
    console.log(JSON.stringify({ type: 'text', part: { type: 'text', text: 'kilo ok' } }));
    console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 10, output: 2, cache: { read: 0 } } } }));
  }
});
`);

const delay = (ms = 80) => new Promise((r) => setTimeout(r, ms));
let server;
(async () => {
  // Check sidebar navigation placement: Automations / Build with AIs / Settings sit inside .side-nav before #historySearch (like Antigravity).
  const html = fs.readFileSync(path.join(appSource, 'public/index.html'), 'utf8');
  const navPos = html.indexOf('class="side-nav"');
  const searchPos = html.indexOf('id="historySearch"');
  assert(navPos > 0 && searchPos > navPos, 'Sidebar tools nav should appear above #historySearch like Antigravity');
  assert(html.indexOf('id="openAuto"') > navPos && html.indexOf('id="openDev"') > navPos && html.indexOf('id="openAppSettings"') > navPos);

  const listener = net.createServer();
  await new Promise((r) => listener.listen(0, '127.0.0.1', r));
  const port = listener.address().port;
  await new Promise((r) => listener.close(r));
  const env = {
    ...process.env,
    HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '',
    TMPDIR: temp, TEMP: temp, TMP: temp, GROK_API_KEY: 'fixture', COPILOT_GITHUB_TOKEN: 'fixture',
  };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  env[pathKey] = bin + path.delimiter + env[pathKey];
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  const api = async (route, method = 'GET', body) => {
    const r = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, body: json, text };
  };
  for (let i = 0; i < 80; i++) { try { if ((await api('/api/meta')).status === 200) break; } catch {} await delay(); }

  const chat = (await api('/api/chats', 'POST', {})).body;
  // Cannot enable workspaceWrite without linking a folder first.
  assert.equal((await api('/api/chats/' + chat.id, 'PATCH', { workspaceWrite: true })).status, 400);

  // Link workspace folder (read-only by default).
  const linked = await api('/api/chats/' + chat.id, 'PATCH', {
    workspaceFolder: ws,
    settings: {
      mode: 'everyone',
      seats: 6,
      maxReplies: 6,
      participants: {
        claude: { enabled: true }, gpt: { enabled: true }, gemini: { enabled: true }, grok: { enabled: true }, copilot: { enabled: true }, kilo: { enabled: true },
      },
    },
  });
  assert.equal(linked.status, 200);
  assert.equal(linked.body.workspaceWrite, undefined);

  const health = await api('/api/health');
  assert.equal(health.body.kilo?.ok, true, 'Kilo shows signed in / ready on /api/health');

  const turn1 = await api('/api/chats/' + chat.id + '/send', 'POST', { text: 'Read notes.txt and summarize' });
  assert.equal(turn1.status, 200);

  const calls1 = fs.readFileSync(path.join(fixture, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls1.length, 6, 'All 6 workspace-enabled CLIs ran in read-only chat');
  for (const c of calls1) {
    assert.equal(c.cwd, ws, `${c.id} should run with cwd inside linked workspace folder`);
    assert.ok(!c.promptText.includes('cannot open files'), `${c.id} prompt must not claim it cannot open files`);
    assert.ok(c.promptText.includes('read-only'), `${c.id} prompt should indicate read-only`);
  }
  const gemRead = calls1.find((c) => c.id === 'gemini');
  assert.ok(gemRead.args.includes('--add-dir') && gemRead.args.includes(ws));
  assert.ok(gemRead.settings?.permissions?.allow.includes('read_file'));
  assert.ok(!gemRead.settings?.permissions?.allow.includes('write_to_file'));
  assert.ok(!calls1.some((c) => c.promptText.includes('agy-settings.json')), 'Internal .agy-settings.json must never leak as a chat attachment');
  const grokRead = calls1.find((c) => c.id === 'grok');
  assert.equal(grokRead.args[grokRead.args.indexOf('--cwd') + 1], ws);
  const copilotRead = calls1.find((c) => c.id === 'copilot');
  assert.ok(copilotRead.args.includes('--allow-tool') && copilotRead.args.includes('read'));
  const kiloRead = calls1.find((c) => c.id === 'kilo');
  assert.equal(kiloRead.args[kiloRead.args.indexOf('--agent') + 1], 'ask');
  assert.equal(kiloRead.args[kiloRead.args.indexOf('--dir') + 1], ws);
  assert.equal(kiloRead.args[kiloRead.args.indexOf('-m') + 1], 'kilo/kilo-auto/free');

  // Enable workspaceWrite + set parallel mode (server must serialize writes & grant write tools only to sandboxed CLIs).
  fs.writeFileSync(path.join(fixture, 'calls.jsonl'), '');
  const enabledWrite = await api('/api/chats/' + chat.id, 'PATCH', {
    workspaceWrite: true,
    settings: { mode: 'parallel', seats: 6 },
  });
  assert.equal(enabledWrite.body.workspaceWrite, true);
  const turn2 = await api('/api/chats/' + chat.id + '/send', 'POST', { text: 'Create output.txt in this folder' });
  assert.equal(turn2.status, 200);

  const calls2 = fs.readFileSync(path.join(fixture, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const claudeW = calls2.find((c) => c.id === 'claude');
  const gptW = calls2.find((c) => c.id === 'gpt');
  const gemW = calls2.find((c) => c.id === 'gemini');
  const grokW = calls2.find((c) => c.id === 'grok');
  const copilotW = calls2.find((c) => c.id === 'copilot');
  assert.ok(claudeW.args.includes('Read,Glob,Grep,Edit,Write'));
  assert.equal(gptW.args[gptW.args.indexOf('--sandbox') + 1], 'workspace-write');
  assert.equal(gemW.args[gemW.args.indexOf('--mode') + 1], 'accept-edits');
  assert.ok(gemW.settings?.permissions?.allow.includes('write_to_file'));
  assert.ok(!grokW.args.includes('--always-approve'), 'Grok stays read-only even when chat enables writes');
  assert.ok(copilotW.args.includes('write') && copilotW.args[copilotW.args.indexOf('--deny-tool') + 1] !== 'read', 'Copilot keeps --deny-tool write');

  // Unlinking workspaceFolder clears workspaceWrite.
  const cleared = await api('/api/chats/' + chat.id, 'PATCH', { workspaceFolder: '' });
  assert.equal(cleared.body.workspaceFolder, '');
  assert.equal(cleared.body.workspaceWrite, false);

  console.log('Passed WorkspaceChecks: all CLI folder read/write permissions, prompts, serialization, and sidebar placement.');
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => { try { server?.kill(); } catch {} });
