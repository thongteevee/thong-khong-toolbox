// Automatic side chats: an AI ends its reply with a [[side chat: title | question]] line, the server opens a
// linked side chat, runs it in the background, and reports the answer back. All AIs are simulated.
// Run: node tests/Roundtable/AutoSideChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/AutoSideChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);
for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js') && name !== 'adapters.js') fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
const bin = path.join(fixture, 'bin'); fs.mkdirSync(bin);
const temp = path.join(fixture, 'temp'); fs.mkdirSync(temp);
const win = process.platform === 'win32';
fs.writeFileSync(path.join(bin, 'fixture-claude' + (win ? '.cmd' : '')), win
  ? '@echo off\r\n"' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" claude %*\r\n'
  : '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" claude "$@"\n', { mode: 0o755 });
fs.writeFileSync(path.join(fixture, 'adapters.js'), `module.exports={claude:{name:'Claude',short:'Cl',color:'#123',strengths:'test',
  models:['default'],efforts:['default'],cmd:'fixture-claude',args:({model,effort})=>[model||'default',effort||'default']}};`);
// The fake AI asks for a side chat when the rule is offered and the user asks to plan; inside the side chat it answers.
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const [id,model] = process.argv.slice(2);
if (model==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  require('fs').appendFileSync(require('path').join(__dirname,'prompts.log'), input + '\\n=====\\n');
  const last = input.slice(input.lastIndexOf('Chat so far:'));
  if (input.includes('Select up to 3 durable facts')) console.log('[]');
  else if (input.includes('Create a concise 3-7 word chat topic')) console.log('{"title":"Fixture topic"}');
  else if (last.includes('(Side question from Claude)')) console.log('Northeast Regional is cheapest, about $60.');
  else if (input.includes('[[side chat:') && last.includes('Plan my Boston trip')) console.log('Day 1: Freedom Trail.\\n[[side chat: Train options | Which train from Newark to Boston is cheapest?]]');
  else console.log('Plain reply.');
});`);
const delay = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
let server;
(async () => {
  const listener = net.createServer(); await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise((resolve) => listener.close(resolve));
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '',
    CODEX_HOME: path.join(fixture, 'codex'), TMPDIR: temp, TEMP: temp, TMP: temp };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH');
  env[pathKey] = bin + path.delimiter + env[pathKey];
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    assert(response.ok, route + ': ' + response.status); return response.json();
  };
  for (let i = 0; i < 80; i++) { try { await api('/api/meta'); break; } catch { await delay(); } }
  const log = path.join(fixture, 'prompts.log');
  const prompts = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  const newChat = () => api('/api/chats', 'POST', { settings: { mode: 'everyone', callOn: false, autoTopic: false, autoMemory: false } });
  const send = async (chat, text) => {
    const r = await fetch(url + '/api/chats/' + chat.id + '/send', { method: 'POST', body: JSON.stringify({ text }) });
    assert(r.ok); return (await r.text()).trim().split('\n').map((line) => JSON.parse(line));
  };

  // 1) The AI asks for a side chat: the marker is removed from its reply and a linked side chat opens.
  const main = await newChat();
  const events = await send(main, 'Plan my Boston trip');
  const sideEvent = events.find((e) => e.type === 'side');
  assert(sideEvent, 'No side chat was opened: ' + JSON.stringify(events.map((e) => e.type)));
  assert.equal(sideEvent.title, 'Train options'); assert.equal(sideEvent.by, 'claude');
  const reply = events.find((e) => e.type === 'end').message;
  assert.equal(reply.text, 'Day 1: Freedom Trail.', 'The side chat line must not stay in the reply');
  assert.equal(reply.sideChat, 'Train options');

  // 2) It runs in the background and reports back into the main chat.
  let stored;
  for (let i = 0; i < 150; i++) { stored = await api('/api/chats/' + main.id); if (stored.messages.some((m) => m.who === 'report')) break; await delay(); }
  const report = stored.messages.find((m) => m.who === 'report');
  assert(report, 'The side chat never reported back');
  assert.equal(report.from, sideEvent.chatId);
  assert.match(report.text, /Northeast Regional is cheapest/);
  assert.match(report.text, /Side question from Claude/);
  assert.equal(stored.sideRunning, 0);
  const side = await api('/api/chats/' + sideEvent.chatId);
  assert.equal(side.parentId, main.id); assert.equal(side.openedBy, 'claude'); assert.equal(side.title, 'Train options');
  assert.equal(side.settings.autoMemory, false, 'An AI-asked question must not be learned as a fact about the user');
  assert.ok(side.reportedAt);

  // 3) No side chats inside side chats: the rule is not offered there.
  const sidePrompts = prompts().split('=====').filter((p) => p.includes('(Side question from Claude)') && p.includes('Chat so far:'));
  assert(sidePrompts.length, 'Side chat prompt not found');
  assert(sidePrompts.every((p) => !p.includes('[[side chat:')), 'The side chat was offered nested side chats');

  // 4) The app-wide switch turns it off.
  await api('/api/app-settings', 'PUT', { autoSideChats: false });
  fs.writeFileSync(log, '');
  const quiet = await newChat();
  const quietEvents = await send(quiet, 'Plan my Boston trip');
  assert(!quietEvents.some((e) => e.type === 'side'), 'A side chat opened with the switch off');
  assert(!prompts().includes('[[side chat:'), 'The side chat rule was offered with the switch off');
  assert.equal(quietEvents.find((e) => e.type === 'end').message.text, 'Plain reply.');

  const page = await (await fetch(url)).text();
  assert(page.includes('id="appAutoSide"') && page.includes("ev.type === 'side'") && page.includes('function watchChat'));
  await api('/api/shutdown', 'POST').catch(() => {});
  console.log('Passed automatic side chats: marker stripped, linked side chat runs in the background and reports back, no nesting, no learning from AI questions, and the off switch.');
})().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; })
  .finally(() => { if (server && server.exitCode === null) server.kill(); });
