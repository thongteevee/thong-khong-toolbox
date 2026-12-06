// A model the AI refuses (not on this account, renamed, gone): the call goes on with the AI's default model, the user is
// told once, and later calls skip the refused model. Covers normal chats and dev runs. All AIs are a fake CLI.
// Only files under this test's own fixture folder are created.
// Run: node tests/Roundtable/ModelFallbackChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const delay = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  // ---------- fixture server with fake AIs ----------
  const fixture = path.resolve(__dirname, '../../dist/ModelFallbackChecks', crypto.randomUUID());
  fs.mkdirSync(fixture, { recursive: true });
  const data = path.join(fixture, 'data'); fs.mkdirSync(data);
  for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js') && name !== 'adapters.js') fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
  fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
  const bin = path.join(fixture, 'bin'); fs.mkdirSync(bin);
  const temp = path.join(fixture, 'temp'); fs.mkdirSync(temp);
  const win = process.platform === 'win32';
  for (const id of ['claude', 'gpt']) {
    fs.writeFileSync(path.join(bin, 'fixture-' + id + (win ? '.cmd' : '')), win
      ? '@echo off\r\n"' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' %*\r\n'
      : '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' "$@"\n', { mode: 0o755 });
  }
  fs.writeFileSync(path.join(fixture, 'adapters.js'), `module.exports={
  claude:{name:'Claude',short:'Cl',color:'#123',strengths:'test',models:['default','bad-model'],efforts:['default'],cmd:'fixture-claude',args:({write,workdir,model})=>[write?'write':'read',workdir?'dev':'chat',model||'default']},
  gpt:{name:'GPT',short:'GPT',color:'#456',strengths:'test',models:['default','bad-model'],efforts:['default'],cmd:'fixture-gpt',args:({write,workdir,model})=>[write?'write':'read',workdir?'dev':'chat',model||'default']}};`);
  // The fake AI logs each call. If the file netfail-once exists, the next chat call fails like a dropped connection.
  fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const fs=require('fs'), path=require('path');
const [id, mode, where, model] = process.argv.slice(2);
if (mode==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
const root=${JSON.stringify(fixture)};
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  const kind = input.includes('The round is finished') ? 'check' : input.includes('plan the work') ? 'plan' : input.includes('Your task:') ? 'build' : input.includes('VERDICT') ? 'review' : where;
  fs.appendFileSync(path.join(root,'calls.log'), id+' '+kind+' '+model+'\\n');
  if (model==='bad-model') { console.error("ERROR: The 'bad-model' model is not supported when using Codex with a ChatGPT account."); process.exit(1); }
  if (where==='chat') {
    if (input.includes('durable') || input.includes('chat topic')) { console.log('[]'); return; }
    const flag = path.join(root,'netfail-once');
    if (fs.existsSync(flag)) { fs.unlinkSync(flag); fs.appendFileSync(path.join(root,'calls.log'), id+' netfail\\n'); console.error('getaddrinfo ENOTFOUND api.example.invalid'); process.exit(1); }
    setTimeout(() => console.log('SLOWREPLY from '+id), 1500); return;
  }
  setTimeout(() => {
    if (kind==='check') console.log('VERDICT: DONE');
    else if (kind==='plan') console.log('Plan.\\n\\x60\\x60\\x60json\\n' + JSON.stringify({ tasks: [
      { owner: 'claude', kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A in a.txt' },
      { owner: 'gpt', kind: 'server', title: 'Write B', files: ['b.txt'], details: 'Put B in b.txt' }], commitMessage: 'a and b' }) + '\\n\\x60\\x60\\x60');
    else if (kind==='review') console.log('VERDICT: APPROVE');
    else if (kind==='build') {
      const owned = (input.match(/You own these files: (.+?)\\. Edit only/) || [, ''])[1].split(', ').filter(Boolean);
      for (const f of owned) fs.writeFileSync(f, f + ' ' + Date.now());
      console.log('Wrote ' + owned.join(', ') + '.');
    } else console.log('Plain reply.');
  }, kind==='build' ? 2500 : 300);
});`);
  const repo = path.join(fixture, 'repo'); fs.mkdirSync(repo);
  const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
  gitIn(repo, 'init', '-q', '-b', 'main');
  gitIn(repo, 'config', 'user.email', 'fixture@example.invalid'); gitIn(repo, 'config', 'user.name', 'Fixture');
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'init');
  const calls = () => { try { return fs.readFileSync(path.join(fixture, 'calls.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const chatFile = (id) => JSON.parse(fs.readFileSync(path.join(data, 'chats', id + '.json'), 'utf8'));

  let server, url;
  const startServer = async () => {
    const listener = net.createServer(); await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const port = listener.address().port; await new Promise((resolve) => listener.close(resolve));
    const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '',
      CODEX_HOME: path.join(fixture, 'codex'), TMPDIR: temp, TEMP: temp, TMP: temp, ROUNDTABLE_ASSUME_ONLINE: '1' };
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH');
    env[pathKey] = bin + path.delimiter + env[pathKey];
    server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env, stdio: 'ignore' });
    url = 'http://127.0.0.1:' + port;
    for (let i = 0; i < 80; i++) { try { if ((await fetch(url + '/api/meta')).ok) return; } catch { } await delay(); }
    throw new Error('server did not start');
  };
  const exited = () => new Promise((resolve) => { if (server.exitCode !== null) resolve(); else server.once('exit', resolve); });
  const call = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const api = async (route, method, body) => { const r = await call(route, method, body); assert(r.status < 300, route + ': ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
  const waitFor = async (id, test, what, ms = 40000) => { for (const end = Date.now() + ms; Date.now() < end;) { const c = await api('/api/chats/' + id); if (test(c)) return c; await delay(100); } throw new Error('timed out waiting for ' + what); };

  try {
    await startServer();
    const both = { claude: { enabled: true, model: 'default', effort: 'default' }, gpt: { enabled: true, model: 'bad-model', effort: 'default' } };
    const chat = await api('/api/chats', 'POST', { settings: { mode: 'everyone', callOn: false, autoTopic: false, autoMemory: false, participants: both } });
    assert.equal(chat.settings.participants.gpt.model, 'bad-model');
    const send = async (text) => (await fetch(url + '/api/chats/' + chat.id + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })).text();
    const first = await send('Hello one');
    const c1 = await api('/api/chats/' + chat.id);
    const gpt1 = c1.messages.find((m) => m.who === 'gpt');
    assert(gpt1 && !gpt1.error && gpt1.text.includes('SLOWREPLY'), 'GPT still answered: ' + JSON.stringify(gpt1));
    assert.equal(gpt1.model, 'default', 'the reply says which model answered');
    assert.equal((first.match(/can't use bad-model/g) || []).length, 1, 'the user is told once: ' + first.slice(-600));
    assert(first.includes('not supported when using Codex'), 'with the reason');
    const mark = calls().length;
    const second = await send('Hello two');
    assert(!second.includes("can't use bad-model"), 'not told again');
    assert(!calls().slice(mark).some((l) => l.startsWith('gpt') && l.endsWith('bad-model')), 'the refused model is not tried again');
    assert(!(await api('/api/chats/' + chat.id)).messages.some((m) => m.error), 'no errors in the chat');

    // A dev run: the AI whose model is refused still builds and reviews, and the run says so once.
    const dev = await api('/api/dev', 'POST', { repo, builders: ['claude', 'gpt'], lead: 'claude', rounds: 1, settings: { participants: both } });
    assert.equal((await call('/api/chats/' + dev.id + '/dev/run', 'POST', { text: 'Add the two files' })).status, 202);
    const done = await waitFor(dev.id, (c) => !c.running && ['ready', 'failed', 'stopped'].includes(c.dev.status), 'the dev run', 60000);
    assert.equal(done.dev.status, 'ready');
    assert(!done.messages.some((m) => m.who === 'gpt' && m.error), 'no GPT step failed');
    assert(done.dev.tasks.every((t) => t.verdict === 'approve'), 'every task was reviewed and approved');
    const notes = done.messages.filter((m) => m.who === 'dev' && /can't use bad-model/.test(m.text));
    assert.equal(notes.length, 1, 'said once in the dev run');

    console.log('Model fallback checks passed: refused model -> default model, told once, not retried, chat and dev run.');
    console.log('Preserved fixture:', fixture);
  } finally { try { server?.kill(); } catch { } }
})().catch((error) => { console.error(error); process.exitCode = 1; });
