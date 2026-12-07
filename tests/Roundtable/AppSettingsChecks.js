// App-wide settings: instructions reach every reply, the global learning switch stops automatic memory,
// and a damaged settings file falls back to defaults without being overwritten. All AIs are simulated.
// Run: node tests/Roundtable/AppSettingsChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/AppSettingsChecks', crypto.randomUUID());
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
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const [id,model] = process.argv.slice(2);
if (model==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  require('fs').appendFileSync(require('path').join(__dirname,'prompts.log'), input + '\\n=====\\n');
  if (input.includes('Select up to 3 durable facts')) console.log('["User likes tea."]');
  else if (input.includes('Create a concise 3-7 word chat topic')) console.log('{"title":"Fixture topic"}');
  else console.log('Fixture reply.');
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
  const start = () => { server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env, stdio: 'ignore' }); };
  start();
  const url = 'http://127.0.0.1:' + port;
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    assert(response.ok, route + ': ' + response.status); return response.json();
  };
  const ready = async () => { for (let i = 0; i < 80; i++) { try { await api('/api/meta'); return; } catch { await delay(); } } throw new Error('Fixture server did not start'); };
  await ready();
  const settingsFile = path.join(data, 'app-settings.json');
  const log = path.join(fixture, 'prompts.log');
  const prompts = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';

  assert.deepEqual(await api('/api/app-settings'), { instructions: '', autoMemory: true, autoSideChats: true }, 'Defaults changed');
  assert(!fs.existsSync(settingsFile), 'Reading settings must not create a file');

  // 1) Instructions reach the reply prompt (autoMemory off here so step 1 never queues a background memory job).
  await api('/api/app-settings', 'PUT', { instructions: 'Always call me Fixture Person.' });
  const send = async (chatId, text) => { const r = await fetch(url + '/api/chats/' + chatId + '/send', { method: 'POST', body: JSON.stringify({ text }) }); assert(r.ok); return r.text(); };
  const chat1 = await api('/api/chats', 'POST', { settings: { mode: 'everyone', callOn: false, autoTopic: false, autoMemory: false } });
  assert((await send(chat1.id, 'Hello there.')).includes('Fixture reply.'));
  assert(prompts().includes('for every chat (follow them):\nAlways call me Fixture Person.'), 'Instructions were not sent to the AI');

  // 2) The global switch stops automatic memory even when the chat allows it.
  const chat2 = await api('/api/chats', 'POST', { settings: { mode: 'everyone', callOn: false, autoTopic: false } });
  await api('/api/app-settings', 'PUT', { autoMemory: false });
  fs.writeFileSync(log, '');
  await send(chat2.id, 'I really like tea.');
  // Drain the FIFO background queue deterministically by queuing an auto-topic job after step 2.
  const barrier = await api('/api/chats', 'POST', { settings: { mode: 'everyone', callOn: false, autoTopic: true, autoMemory: false } });
  await send(barrier.id, 'Check background queue.');
  let barrierTitle;
  for (let i = 0; i < 60; i++) {
    barrierTitle = (await api('/api/chats/' + barrier.id)).title;
    if (barrierTitle === 'Fixture topic') break;
    await delay();
  }
  assert.equal(barrierTitle, 'Fixture topic', 'Background queue barrier chat did not update its topic');
  assert(!prompts().includes('Select up to 3 durable facts'), 'Memory extraction ran with learning turned off');
  assert.equal((await api('/api/memory')).automatic.length, 0);
  // ...and turning it back on resumes learning.
  await api('/api/app-settings', 'PUT', { autoMemory: true });
  await send(chat2.id, 'I really like tea.');
  let memory; for (let i = 0; i < 60; i++) { memory = await api('/api/memory'); if (memory.automatic.length) break; await delay(); }
  assert.equal(memory.automatic.length, 1, 'Learning did not resume');
  assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).instructions, 'Always call me Fixture Person.', 'Instructions lost on a partial update');

  // 3) A damaged settings file falls back to defaults and is left untouched by reads.
  fs.writeFileSync(settingsFile, '{ not json');
  assert.deepEqual(await api('/api/app-settings'), { instructions: '', autoMemory: true, autoSideChats: true });
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), '{ not json', 'A read overwrote the damaged file');
  await api('/api/app-settings', 'PUT', { instructions: 'Recovered.' });
  const kept = fs.readdirSync(data).filter((name) => /^app-settings\.damaged-\d+\.json$/.test(name));
  assert.equal(kept.length, 1, 'Saving over a damaged file did not keep a copy');
  assert.equal(fs.readFileSync(path.join(data, kept[0]), 'utf8'), '{ not json');
  assert.equal((await api('/api/app-settings')).instructions, 'Recovered.');

  // 4) The page has both settings surfaces.
  const page = await (await fetch(url)).text();
  assert(page.includes('id="appSettings"') && page.includes('id="openAppSettings"') && page.includes('This chat only'));
  await api('/api/shutdown', 'POST').catch(() => {});
  console.log('Passed app-wide instructions in prompts, global learning switch (off and back on), partial updates, damaged-file fallback and backup.');
})().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; })
  .finally(() => { if (server && server.exitCode === null) server.kill(); });
