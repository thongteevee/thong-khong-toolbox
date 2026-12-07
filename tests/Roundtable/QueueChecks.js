// Dev-mode queue: a message sent while a dev run works is not refused. It waits in a queue, each AI reads it at its own
// next step (once), it can be cancelled until an AI reads it, and if no AI read it by the end of the run it starts the
// next run. After a stop it waits and goes with the next run you start.
// All AIs are a fake CLI. Only files under this test's own fixture folder are created.
// Run: node tests/Roundtable/QueueChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { subChatFor, subChatMemory } = require(path.join(appSource, 'dev-mode.js'));

// ---------- 1) a queued message is in the thread of every AI that read it ----------
const names = { claude: 'Claude', gpt: 'GPT' };
const sample = [{ id: 'q1', who: 'user', dev: 'queued', text: 'Use tabs', takenBy: ['gpt'] }, { id: 'q2', who: 'user', dev: 'queued', text: 'Unread', takenBy: [] }];
assert.deepEqual(subChatFor(sample, 'gpt').map((m) => m.id), ['q1'], 'GPT read it: it is in its thread');
assert.deepEqual(subChatFor(sample, 'claude'), [], 'Claude has not read it yet');
assert.deepEqual(subChatMemory(sample, 'gpt', names), ['The user to the team: Use tabs']);

// ---------- 2) through the server ----------
const fixture = path.resolve(__dirname, '../../dist/QueueChecks', crypto.randomUUID());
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
  claude:{name:'Claude',short:'Cl',color:'#123',strengths:'test',models:['default'],efforts:['default'],cmd:'fixture-claude',args:({write,workdir})=>[write?'write':'read',workdir?'dev':'chat']},
  gpt:{name:'GPT',short:'GPT',color:'#456',strengths:'test',models:['default'],efforts:['default'],cmd:'fixture-gpt',args:({write,workdir})=>[write?'write':'read',workdir?'dev':'chat']}};`);
// The fake AI logs every prompt. Builds take a moment (so a note can arrive mid-run), and any note it got is answered.
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const fs=require('fs'), path=require('path');
const [id, mode] = process.argv.slice(2);
if (mode==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  fs.appendFileSync(path.join(${JSON.stringify(fixture)},'prompts.log'), id+' '+mode+'\\n'+input+'\\n=====\\n');
  const notes = (input.split('The user wrote to you directly:')[1] || '').split('\\n').filter(l => l.startsWith('- ')).map(l => l.slice(2));
  const answer = notes.length ? 'Noted: ' + notes.join('; ') : '';
  setTimeout(() => {
    if (input.includes('The round is finished')) {
      const qSec = input.split('The user queued these messages while the team worked:')[1] || '';
      const doneQ = [...qSec.matchAll(/^Q(\\d+)\\.\\s*(.+)$/gm)].filter((m) => m[2].includes('QNOTE')).map((m) => 'Q' + m[1]);
      console.log('VERDICT: DONE\\nQUEUED DONE: ' + (doneQ.length ? doneQ.join(', ') : 'none') + (answer ? '\\n' + answer : ''));
    }
    else if (input.includes('plan the work')) console.log((answer ? answer + '\\n' : '') + 'Plan.\\n\\x60\\x60\\x60json\\n' + JSON.stringify({ tasks: [
      { owner: 'claude', kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A in a.txt' },
      { owner: 'gpt', kind: 'server', title: 'Write B', files: ['b.txt'], details: 'Put B in b.txt' }], commitMessage: 'a and b' }) + '\\n\\x60\\x60\\x60');
    else if (input.includes('VERDICT') && !input.includes('Your task:')) console.log('VERDICT: APPROVE' + (answer ? '\\n' + answer : ''));
    else if (input.includes('Your task:')) {
      const owned = (input.match(/You own these files: (.+?)\\. Edit only/) || [, ''])[1].split(', ').filter(Boolean);
      for (const f of owned) fs.writeFileSync(f, f + ' ' + Date.now());
      console.log((answer ? answer + '\\n' : '') + 'Wrote ' + owned.join(', ') + '.');
    } else console.log('Plain reply.');
  }, input.includes('Your task:') ? 2500 : input.includes('The round is finished') ? 2000 : 300);
});`);
const repo = path.join(fixture, 'repo'); fs.mkdirSync(repo);
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
gitIn(repo, 'init', '-q', '-b', 'main');
gitIn(repo, 'config', 'user.email', 'fixture@example.invalid'); gitIn(repo, 'config', 'user.name', 'Fixture');
fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'init');

const delay = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
const prompts = () => fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8').split('=====\n').filter(Boolean)
  .map((e) => { const [head, ...rest] = e.split('\n'); const [id, mode] = head.split(' '); return { id, mode, text: rest.join('\n') }; });
const kind = (p) => p.text.includes('The round is finished') ? 'check' : p.text.includes('plan the work') ? 'plan' : p.text.includes('Your task:') ? 'build' : p.text.includes('VERDICT') ? 'review' : 'other';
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
  const call = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const api = async (route, method, body) => { const r = await call(route, method, body); assert(r.status < 300, route + ': ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
  for (let i = 0; i < 80; i++) { try { await api('/api/meta'); break; } catch { await delay(); } }
  const settle = async (id) => { for (let i = 0; i < 400; i++) { const c = await api('/api/chats/' + id); if (!c.running) return c; await delay(); } throw new Error('dev run did not finish'); };

  const chat = await api('/api/dev', 'POST', { repo, builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  const runRoute = '/api/chats/' + chat.id + '/dev/run', unqueueRoute = '/api/chats/' + chat.id + '/dev/unqueue';
  const waitFor = async (test, what) => { for (let i = 0; i < 300; i++) { const c = await api('/api/chats/' + chat.id); if (test(c)) return c; await delay(50); } throw new Error('timed out waiting for ' + what); };

  // While GPT builds, a message is queued instead of refused.
  assert.equal((await call(runRoute, 'POST', { text: 'Add the two files' })).status, 202);
  await waitFor((c) => c.dev.status === 'building' && c.dev.waiting.includes('gpt'), 'the build');
  await delay(300);
  const q = await call(runRoute, 'POST', { text: 'QNOTE use tabs' });
  assert.equal(q.status, 202); assert.equal(q.body.queued, true, 'queued, not refused');
  assert.equal(q.body.message.dev, 'queued'); assert.deepEqual(q.body.message.takenBy, []);
  const qk = await call(runRoute, 'POST', { text: 'QKEEP read but not done' });
  assert.equal(qk.status, 202); assert.equal(qk.body.queued, true, 'second message queued, not refused');
  assert.equal(qk.body.message.dev, 'queued'); assert.deepEqual(qk.body.message.takenBy, []);
  assert.equal((await call(runRoute, 'POST', { text: '   ' })).status, 400, 'an empty message is refused');
  // One more, cancelled before any AI reads it.
  const c2 = (await call(runRoute, 'POST', { text: 'QCANCEL drop me' })).body.message;
  const cancelled = await api(unqueueRoute, 'POST', { id: c2.id });
  assert(cancelled.message.cancelled > 0, 'cancelled');
  assert.equal((await call(unqueueRoute, 'POST', { id: 'nope' })).status, 404);

  // Late: queued while only Claude's final check runs, so no AI reads it during this run.
  await waitFor((c) => c.dev.status === 'checking', 'the final check');
  await delay(700); // the check step has started (it takes 2 s), so nobody reads the next message in this run
  const late = (await call(runRoute, 'POST', { text: 'LATER add a third file' })).body.message;
  assert(late && late.dev === 'queued');
  const firstLog = prompts().length;

  // The run ends, then the late message starts the next run on its own.
  const next = await waitFor((c) => c.messages.find((m) => m.id === late.id)?.started && c.messages.some((m) => m.who === 'dev' && /Starting the next run/.test(m.text)), 'the next run to start');
  assert(next.running, 'the next run is running');
  const after = await settle(chat.id);
  assert.equal(after.dev.status, 'ready', 'the second run finished: ' + after.dev.status);

  const log = prompts();
  const first = log.slice(0, firstLog), second = log.slice(firstLog);
  for (const id of ['claude', 'gpt']) {
    const got = first.filter((p) => p.id === id && p.text.includes('The user wrote to the whole team while you were working:\n- QNOTE use tabs\n- QKEEP read but not done'));
    assert.equal(got.length, 1, id + ' read the queued messages at one step, once');
  }
  const gptFirst = first.filter((p) => p.id === 'gpt');
  assert(!gptFirst[0].text.includes('QNOTE') && !gptFirst[0].text.includes('QKEEP'), 'the build already running did not get them');
  assert(gptFirst[1].text.includes('QNOTE') && gptFirst[1].text.includes('QKEEP'), 'GPT got both notes at its very next step');
  assert(!log.some((p) => p.text.includes('QCANCEL')), 'a cancelled message never reaches an AI');
  assert(!first.some((p) => p.text.includes('LATER')), 'the late message was not in the first run');
  const plan2 = second.find((p) => kind(p) === 'plan');
  assert(plan2?.text.includes('LATER add a third file'), 'the late message is in the goal of the next run');
  assert(plan2?.text.includes('QKEEP read but not done'), 'read-but-not-done message is in the goal of the next run');
  const qnote = after.messages.find((m) => m.id === q.body.message.id);
  assert.deepEqual([...qnote.takenBy].sort(), ['claude', 'gpt'], 'both AIs read it');
  assert(!qnote.started, 'a message the AIs read does not start another run');
  assert(subChatFor(after.messages, 'gpt').some((m) => m.id === qnote.id), 'it is in GPT\'s thread');
  assert.equal((await call(unqueueRoute, 'POST', { id: qnote.id })).status, 409, 'it cannot be cancelled once read');
  const qkeep = after.messages.find((m) => m.id === qk.body.message.id);
  assert.deepEqual([...qkeep.takenBy].sort(), ['claude', 'gpt'], 'both AIs read QKEEP');
  assert(qkeep.started > 0, 'read-but-not-done message starts the next run');
  assert(subChatFor(after.messages, 'gpt').some((m) => m.id === qkeep.id), 'QKEEP is in GPT\'s thread');
  assert.equal((await call(unqueueRoute, 'POST', { id: qkeep.id })).status, 409, 'QKEEP cannot be cancelled once read');

  // After a stop, a queued message waits, then goes with the next run you start.
  assert.equal((await call(runRoute, 'POST', { text: 'Third pass' })).status, 202);
  await waitFor((c) => c.dev.status === 'building', 'the third build'); // builds take 2.5 s: nobody reads it before the stop
  const stopQ = (await call(runRoute, 'POST', { text: 'AFTERSTOP keep this' })).body.message;
  assert(stopQ && stopQ.dev === 'queued');
  await api('/api/chats/' + chat.id + '/dev/stop', 'POST');
  const stopped = await settle(chat.id);
  await delay(500);
  const still = await api('/api/chats/' + chat.id);
  assert(!still.running, 'a stopped run does not start another');
  assert(!still.messages.find((m) => m.id === stopQ.id).started, 'the message still waits');
  assert.equal(stopped.dev.status, 'stopped');
  const beforeFourth = prompts().length;
  assert.equal((await call(runRoute, 'POST', { text: 'FOURTH go' })).status, 202);
  const fourth = await settle(chat.id);
  const plan4 = prompts().slice(beforeFourth).find((p) => kind(p) === 'plan');
  assert(plan4.text.includes('AFTERSTOP keep this') && plan4.text.includes('FOURTH go'), 'the waiting message went with the next run');
  assert(fourth.messages.find((m) => m.id === stopQ.id).started > 0);

  console.log('Queue checks passed: queued while running, read once per AI at its next step, cancel, next run from leftovers, stop.');
  console.log('Preserved fixture:', fixture);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { try { server?.kill(); } catch { } });
