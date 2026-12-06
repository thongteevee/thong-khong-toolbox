// Roundtable keeps going through interruptions:
// 1) network retry: an AI call that fails because the internet dropped (or the PC slept) waits and is tried again;
// 2) a chat reply keeps running when the page disconnects, and is saved to the chat;
// 3) an AI call that fails with a network error mid-chat is retried, with no error in the chat;
// 4) a dev run is paused (not stopped) when Roundtable closes, and picks up when it opens again, without re-planning;
// 5) a dev run cut off by a crash (server killed) picks up too;
// 6) a run cut off too many times in a row stops resuming on its own.
// All AIs are a fake CLI. Only files under this test's own fixture folder are created.
// Run: node tests/Roundtable/ResilienceChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { withNetworkRetry, isNetworkError, createWakeWatch } = require(path.join(appSource, 'network-retry.js'));
const delay = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  // ---------- 1) network retry, without a network ----------
  assert(isNetworkError(new Error('Claude exited 1: getaddrinfo ENOTFOUND api.anthropic.com')));
  assert(isNetworkError('stream disconnected before completion'));
  assert(isNetworkError('API Error: Connection error.'));
  assert(!isNetworkError(new Error('Claude timed out after 180s')), 'a timeout alone is not a network error');
  assert(!isNetworkError(new Error('You have hit your usage limit')));
  const noWait = async () => {};
  let tries = 0, onlineChecks = 0, waited = 0;
  const flaky = await withNetworkRetry(async () => { if (++tries < 3) throw new Error('fetch failed'); return 'answer'; },
    { online: async () => ++onlineChecks > 1, wait: noWait, onWaiting: () => waited++ });
  assert.equal(flaky, 'answer'); assert.equal(tries, 3, 'tried again until it worked'); assert.equal(waited, 2);
  assert(onlineChecks >= 3, 'it waited for the internet before trying again');
  tries = 0;
  await assert.rejects(withNetworkRetry(async () => { tries++; throw new Error('Bad prompt'); }, { online: async () => true, wait: noWait }), /Bad prompt/);
  assert.equal(tries, 1, 'other errors are not retried');
  tries = 0;
  await assert.rejects(withNetworkRetry(async () => { tries++; throw new Error('ECONNRESET'); }, { online: async () => true, wait: noWait, tries: 2 }), /ECONNRESET/);
  assert.equal(tries, 3, 'at most tries + 1 attempts');
  const ac = new AbortController(); tries = 0;
  await assert.rejects(withNetworkRetry(async () => { tries++; ac.abort(); throw new Error('ECONNRESET'); }, { signal: ac.signal, online: async () => true, wait: noWait }));
  assert.equal(tries, 1, 'a stop is never retried');
  let clock = 0; tries = 0;
  await assert.rejects(withNetworkRetry(async () => { tries++; throw new Error('ENOTFOUND'); },
    { online: async () => false, wait: async () => { clock += 5000; }, now: () => clock, maxWaitMs: 20000 }), /ENOTFOUND/);
  assert.equal(tries, 1, 'it gives up when the internet stays down');
  tries = 0;
  const slept = await withNetworkRetry(async () => { if (++tries === 1) throw new Error('Claude timed out after 180s'); return 'ok'; },
    { online: async () => true, wait: noWait, sleptSince: () => tries === 1 });
  assert.equal(slept, 'ok', 'a call the PC slept through is tried again');
  let t = 1000; const watch = createWakeWatch({ tickMs: 10, now: () => t }); watch.stop();
  t += 10; watch._tick(); assert(!watch.sleptSince(0), 'normal ticks are not a sleep');
  t += 5000; watch._tick(); assert(watch.sleptSince(1500), 'a jump in the clock is a sleep');
  assert(!watch.sleptSince(t + 1), 'calls started after waking did not sleep');

  // ---------- fixture server with fake AIs ----------
  const fixture = path.resolve(__dirname, '../../dist/ResilienceChecks', crypto.randomUUID());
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
  // The fake AI logs each call. If the file netfail-once exists, the next chat call fails like a dropped connection.
  fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const fs=require('fs'), path=require('path');
const [id, mode, where] = process.argv.slice(2);
if (mode==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
const root=${JSON.stringify(fixture)};
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  const kind = input.includes('The round is finished') ? 'check' : input.includes('plan the work') ? 'plan' : input.includes('Your task:') ? 'build' : input.includes('VERDICT') ? 'review' : where;
  fs.appendFileSync(path.join(root,'calls.log'), id+' '+kind+'\\n');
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
    const newChat = () => api('/api/chats', 'POST', { settings: { mode: 'everyone', callOn: false, autoTopic: false, autoMemory: false } });

    // ---------- 2) the page disconnects mid-reply: the reply goes on and is saved ----------
    const chat = await newChat();
    const page = new AbortController();
    const stream = fetch(url + '/api/chats/' + chat.id + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'DISCONNECT test' }), signal: page.signal }).then((r) => r.text()).catch(() => 'aborted');
    await delay(500); page.abort(); assert.equal(await stream, 'aborted');
    const after = await waitFor(chat.id, (c) => !c.running, 'the reply to finish');
    const replies = after.messages.filter((m) => m.who !== 'user' && !m.error);
    assert(replies.some((m) => m.text.includes('SLOWREPLY')), 'the reply was saved after the page went away: ' + JSON.stringify(after.messages.map((m) => m.text)));

    // ---------- 3) a dropped connection mid-chat: tried again, no error in the chat ----------
    const chat2 = await newChat();
    fs.writeFileSync(path.join(fixture, 'netfail-once'), '');
    const text = await (await fetch(url + '/api/chats/' + chat2.id + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'NET test' }) })).text();
    assert(calls().some((l) => l.endsWith(' netfail')), 'the fake AI failed once like a dropped connection');
    assert(!fs.existsSync(path.join(fixture, 'netfail-once')));
    const done2 = await api('/api/chats/' + chat2.id);
    assert(!done2.messages.some((m) => m.error), 'no error in the chat: ' + text.slice(-400));
    assert(done2.messages.filter((m) => m.who !== 'user').every((m) => m.text.includes('SLOWREPLY')), 'every AI answered');

    // ---------- 4) Roundtable closes mid-run: paused, then picks up on open, without planning again ----------
    const dev = await api('/api/dev', 'POST', { repo, builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
    assert.equal((await call('/api/chats/' + dev.id + '/dev/run', 'POST', { text: 'Add the two files' })).status, 202);
    await waitFor(dev.id, (c) => c.dev.status === 'building', 'the build');
    await delay(400);
    await api('/api/shutdown', 'POST'); await exited();
    const paused = chatFile(dev.id);
    assert.equal(paused.dev.status, 'paused', 'closing Roundtable pauses the run: ' + paused.dev.status);
    assert(paused.messages.some((m) => /Paused while Roundtable is closed/.test(m.text)));
    assert(!paused.messages.some((m) => /^Stopped\./.test(m.text)), 'it is not a stop');
    const plansBefore = calls().filter((l) => l.endsWith(' plan')).length;
    await delay(3000); // fake builds cut off by the close may still finish writing
    const mark = calls().length;
    await startServer();
    const resumed = await waitFor(dev.id, (c) => !c.running && c.dev.status !== 'paused' && c.dev.status !== 'building', 'the resumed run');
    assert.equal(resumed.dev.status, 'ready', 'the resumed run finished: ' + resumed.dev.status);
    assert(resumed.messages.some((m) => m.text === 'Picking up where the run stopped.'));
    const sinceOpen = calls().slice(mark);
    assert.equal(calls().filter((l) => l.endsWith(' plan')).length, plansBefore, 'no new plan: it went on with the same tasks');
    assert(sinceOpen.includes('claude build') && sinceOpen.includes('gpt build'), 'the cut-off builds ran again: ' + sinceOpen);
    assert.deepEqual(resumed.dev.tasks.map((t) => t.status).sort(), ['approved', 'approved']);
    assert.equal(resumed.dev.resumes, 0, 'a finished run resets the resume count');

    // ---------- 5) a crash mid-run (the server is killed): it picks up when Roundtable opens ----------
    assert.equal((await call('/api/chats/' + dev.id + '/dev/run', 'POST', { text: 'Crash test' })).status, 202);
    await waitFor(dev.id, (c) => c.dev.status === 'building', 'the second build');
    server.kill(); await exited();
    assert.equal(chatFile(dev.id).dev.status, 'building', 'a crash leaves the run mid-stage');
    await delay(3000);
    await startServer();
    const afterCrash = await waitFor(dev.id, (c) => !c.running && c.dev.status === 'ready', 'the run after the crash');
    assert(afterCrash.messages.filter((m) => m.text === 'Picking up where the run stopped.').length === 2);

    // ---------- 6) cut off too many times: it stops resuming on its own ----------
    await api('/api/shutdown', 'POST'); await exited();
    const loop = chatFile(dev.id);
    loop.dev.status = 'building'; loop.dev.resumes = 3;
    fs.writeFileSync(path.join(data, 'chats', dev.id + '.json'), JSON.stringify(loop));
    const mark2 = calls().length;
    await startServer();
    await delay(1500);
    const gaveUp = await api('/api/chats/' + dev.id);
    assert.equal(gaveUp.dev.status, 'stopped'); assert(!gaveUp.running);
    assert(gaveUp.messages.some((m) => /cut off 3 times in a row/.test(m.text)));
    assert.equal(calls().length, mark2, 'no AI was called');

    console.log('Resilience checks passed: network retry, page disconnect, pause on close and resume on open, crash resume, resume limit.');
    console.log('Preserved fixture:', fixture);
  } finally { try { server?.kill(); } catch { } }
})().catch((error) => { console.error(error); process.exitCode = 1; });
