// AI failover: when an AI runs out of its usage limit, the others take its seat, the moderator role and its task,
// roles are redrawn in live sessions, and it comes back on its own after the reset.
// All AIs are simulated by a fake CLI. limits.json tells it which calls fail with a limit error.
// Run: node tests/Roundtable/FailoverChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { parseReset, isLimitError, createFailover } = require(path.join(appSource, 'failover.js'));

// ---------- 1) unit checks ----------
const now = Date.parse('2026-12-04T10:00:00');
assert.equal(parseReset("You've hit your usage limit. Try again in 2 hours 15 minutes.", now), now + (2 * 60 + 15) * 60000);
assert.equal(parseReset('Claude AI usage limit reached|1900000000', now), 1900000000 * 1000);
assert.equal(parseReset('5-hour limit reached ∙ resets 3pm', now), Date.parse('2026-12-04T15:00:00'));
assert.equal(parseReset('limit reached, resets 9:30 am', now), Date.parse('2026-12-05T09:30:00'), 'a time already passed today means tomorrow');
assert.equal(parseReset('Rate limit reached. Try again in 3 seconds.', now), now + 3000);
assert.equal(parseReset('RESOURCE_EXHAUSTED', now), now + 3600000, 'no reset time: one hour');
for (const t of [
  '429 Too Many Requests',
  'RESOURCE_EXHAUSTED: quota exceeded',
  "You've hit your usage limit",
  'Your credit balance is too low',
  "You've reached your free Grok Build usage limit for now. Try again in 2 hours.",
  'Rate limit exceeded: You have exceeded your premium request quota.',
  '402 You have no quota remaining.',
]) assert(isLimitError(t), t);
for (const t of ['Claude timed out after 300s', 'stopped', 'Not logged in']) assert(!isLimitError(t), t);
{
  let clock = now;
  const quotaState = { gpt: { windows: [{ usedPercent: 100, resetsAt: (now + 600000) / 1000, label: '5h' }] }, gemini: { windows: [{ usedPercent: 100, resetsAt: (now - 1000) / 1000 }] } };
  const f = createFailover({ quotaState, now: () => clock });
  assert.equal(f.status('gpt').until, now + 600000, 'a full window that has not reset means out');
  assert.equal(f.isOut('gemini'), false, 'a full window that already reset does not count');
  assert.equal(f.fromError('claude', 'Claude timed out'), null);
  assert.equal(f.fromError('claude', 'usage limit reached, try again in 5 minutes').until, now + 300000);
  assert.deepEqual(Object.keys(f.list(['claude', 'gpt', 'gemini'])), ['claude', 'gpt']);
  clock += 300001;
  assert.equal(f.isOut('claude'), false, 'back after the reset');
  f.markOut('gemini', clock + 5000); f.clear('gemini');
  assert.equal(f.isOut('gemini'), false, 'a good reply brings it back');
}

// ---------- fixture server ----------
const fixture = path.resolve(__dirname, '../../dist/FailoverChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);
for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js') && name !== 'adapters.js') fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
const bin = path.join(fixture, 'bin'); fs.mkdirSync(bin);
const temp = path.join(fixture, 'temp'); fs.mkdirSync(temp);
const win = process.platform === 'win32';
const IDS = ['claude', 'gpt', 'gemini', 'grok', 'copilot'];
for (const id of IDS) {
  fs.writeFileSync(path.join(bin, 'fixture-' + id + (win ? '.cmd' : '')), win
    ? '@echo off\r\n"' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' %*\r\n'
    : '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' "$@"\n', { mode: 0o755 });
}
fs.writeFileSync(path.join(fixture, 'adapters.js'), "const { EXTRA_ADAPTERS } = require('./cli-adapters');\nmodule.exports={\n" + IDS.map((id) =>
  `  ${id}:{name:'${id === 'gpt' ? 'GPT' : id[0].toUpperCase() + id.slice(1)}',short:'${id.slice(0, 2)}',color:'#123',strengths:'test',models:['default'],efforts:['default'],cmd:'fixture-${id}',args:()=>[]${id === 'grok' || id === 'copilot' ? `,parseLine:EXTRA_ADAPTERS.${id}.parseLine` : ''}}`).join(',\n') + '\n};');
// The fake AI. limits.json: { id: { from, to, msg } } fails that AI's calls number from..to (1-based, counted in counts.json).
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), String.raw`
const fs = require('fs'), path = require('path');
const id = process.argv[2], dir = __dirname;
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return d; } };
  const counts = read('counts.json', {}); counts[id] = (counts[id] || 0) + 1; fs.writeFileSync(path.join(dir, 'counts.json'), JSON.stringify(counts));
  const rule = read('limits.json', {})[id];
  // Classify by the step itself: a dev prompt starts with the AI's own remembered thread, which may quote earlier steps.
  const step = input.split('(End of your thread. Your current step follows.)').pop();
  const kind = /Redraw the roles/.test(step) ? 'redraw' : /Reply with ONLY JSON: \{"motion"/.test(step) ? 'setup' : /commitMessage/.test(step) ? 'plan'
    : /VERDICT/.test(step) ? 'review' : /You own these files/.test(step) ? 'build' : /Time's up|just ended/.test(step) ? 'judge' : 'reply';
  fs.appendFileSync(path.join(dir, 'calls.log'), id + ' ' + kind + ' ' + counts[id] + '\n');
  if (id === 'copilot' && process.env.COPILOT_ALLOW_ALL) { process.stderr.write('COPILOT_ALLOW_ALL leaked'); process.exit(1); }
  if (rule && counts[id] >= rule.from && counts[id] <= rule.to) { if (rule.stdout) process.stdout.write(rule.stdout); process.stderr.write(rule.msg); process.exit(1); }
  if (kind === 'setup') return console.log(JSON.stringify({ motion: 'Tabs beat spaces', roles: { claude: 'for', gpt: 'against', gemini: 'cross-examiner' } }));
  if (kind === 'redraw') {
    const table = (input.split('The table now:')[1] || '').split('\n')[0];
    const ids = [...table.matchAll(/"(\w+)" \(/g)].map((m) => m[1]);
    return console.log(JSON.stringify({ roles: Object.fromEntries(ids.map((x, i) => [x, 'redrawn role ' + (i + 1)])) }));
  }
  if (kind === 'plan') {
    const owner = step.includes('GROKOUT') ? 'grok' : step.includes('COPILOTOUT') ? 'copilot' : 'claude';
    return console.log('One file. ' + JSON.stringify({ tasks: [{ owner, kind: 'docs', title: 'Add a', files: ['a.txt'], details: 'write A' }], commitMessage: 'Add a' }));
  }
  if (kind === 'build') { fs.writeFileSync(path.join(process.cwd(), 'a.txt'), 'A by ' + id); return console.log('Wrote a.txt'); }
  if (kind === 'review') return console.log('VERDICT: APPROVE');
  console.log(id + ' speaking, call ' + counts[id]);
});
`);
const counts = () => { try { return JSON.parse(fs.readFileSync(path.join(fixture, 'counts.json'), 'utf8')); } catch { return {}; } };
const limits = (rules) => fs.writeFileSync(path.join(fixture, 'limits.json'), JSON.stringify(rules));
const calls = () => { try { return fs.readFileSync(path.join(fixture, 'calls.log'), 'utf8').trim().split('\n'); } catch { return []; } };

const delay = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
let server;
(async () => {
  const listener = net.createServer(); await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise((resolve) => listener.close(resolve));
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '',
    CODEX_HOME: path.join(fixture, 'codex'), TMPDIR: temp, TEMP: temp, TMP: temp, MIN_SESSION_MIN: '0.1', CLOSING_MS: '2500', COPILOT_ALLOW_ALL: '1' };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH');
  env[pathKey] = bin + path.delimiter + env[pathKey];
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  const call = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const api = async (route, method, body) => { const r = await call(route, method, body); assert(r.status < 300, route + ': ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
  // Send a message and collect every streamed event until the turn (or session) ends.
  const sendAll = async (chatId, text) => {
    const r = await fetch(url + '/api/chats/' + chatId + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    return (await r.text()).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  };
  const notes = (events) => events.filter((e) => e.type === 'note').map((e) => e.text);
  const spoke = (events) => events.filter((e) => e.type === 'end').map((e) => e.message.who + (e.message.limit ? '!' : ''));
  for (let i = 0; i < 80; i++) { try { await api('/api/meta'); break; } catch { await delay(); } }
  const everyone = { claude: { enabled: true }, gpt: { enabled: true }, gemini: { enabled: true } };

  // ---------- 2) live debate: Gemini runs out mid-debate, roles are redrawn, it comes back after its reset ----------
  limits({ gemini: { from: (counts().gemini || 0) + 2, to: (counts().gemini || 0) + 2, msg: 'Rate limit reached. Try again in 2 seconds.' } });
  const debate = await api('/api/chats', 'POST', { settings: { mode: 'everyone', participants: everyone, moderator: { id: 'claude', model: 'default', effort: 'default' }, autoMemory: false, autoTopic: false } });
  const ev = await sendAll(debate.id, 'start a 0.25 minute debate about tabs versus spaces');
  const sessionEvents = ev.filter((e) => e.type === 'session');
  assert.equal(sessionEvents[0].state, 'start');
  const redraws = sessionEvents.filter((e) => e.state === 'roles');
  assert(redraws.length >= 2, 'roles redrawn when Gemini leaves and when it comes back: ' + JSON.stringify(sessionEvents));
  assert.deepEqual(redraws[0].gone, ['gemini']);
  assert.deepEqual(Object.keys(redraws[0].roles), ['claude', 'gpt'], 'the role chart has only who is left');
  assert.equal(redraws[0].by, 'claude', 'the moderator redraws the roles');
  assert.deepEqual(redraws[1].back, ['gemini']);
  assert.deepEqual(Object.keys(redraws[1].roles), ['claude', 'gpt', 'gemini']);
  assert(spoke(ev).includes('gemini!'), 'the failed reply is marked as a limit');
  assert(notes(ev).some((t) => /^Gemini is out of its usage limit until .+The others take its seat/.test(t)), notes(ev).join(' | '));
  assert(notes(ev).some((t) => t === 'Gemini is back from its usage limit.'));
  const afterBack = spoke(ev).slice(spoke(ev).lastIndexOf('gemini!') + 1);
  assert(afterBack.includes('gemini'), 'Gemini speaks again after its reset');
  assert(sessionEvents.at(-1).state === 'end');

  // ---------- 3) a normal turn: Claude (the moderator) runs out; Gemini takes its seat, GPT moderates ----------
  limits({ claude: { from: 1, to: 1e9, msg: "You've hit your usage limit. Try again in 2 hours." } });
  const chat = await api('/api/chats', 'POST', { settings: { mode: 'everyone', seats: 2, participants: everyone, moderator: { id: 'claude', model: 'default', effort: 'default' }, autoMemory: false, autoTopic: false } });
  const t1 = await sendAll(chat.id, 'hello');
  assert.deepEqual(spoke(t1), ['claude!', 'gemini', 'gpt'], 'Gemini takes the empty seat, then GPT speaks');
  assert(notes(t1).some((t) => /^Claude is out of its usage limit until .+; GPT takes over as moderator/.test(t)), notes(t1).join(' | '));
  assert(notes(t1).includes("Gemini takes Claude's seat"));
  assert(t1.some((e) => e.type === 'failover' && e.out.claude), 'the page is told who is out');
  const usage = await api('/api/usage');
  assert(Math.abs(usage.out.claude.until - (Date.now() + 2 * 3600000)) < 60000, 'out until the reset in the error');
  const saved = await api('/api/chats/' + chat.id);
  assert(saved.messages.find((m) => m.who === 'claude').limit, 'the limit reply is saved as such');

  // Next turn: Claude has no seat, so it is not even called.
  const before = counts().claude;
  const t2 = await sendAll(chat.id, 'again');
  assert.deepEqual(spoke(t2), ['gpt', 'gemini']);
  assert.equal(counts().claude, before, 'an out AI is skipped, not retried');
  // @Claude while it is out: another AI answers instead.
  const t3 = await sendAll(chat.id, '@Claude what do you think?');
  assert.deepEqual(spoke(t3), ['gpt']);
  assert.equal(counts().claude, before);


  // ---------- 4) dev mode: the lead and builder (Claude) is out, so Gemini plans and builds its task ----------
  limits({ claude: { from: 1, to: 1e9, msg: 'usage limit, try again in 2 hours' } });
  const repo = path.join(fixture, 'repo'); fs.mkdirSync(repo);
  const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
  gitIn(repo, 'init', '-q', '-b', 'main');
  gitIn(repo, 'config', 'user.email', 'fixture@example.invalid'); gitIn(repo, 'config', 'user.name', 'Fixture');
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n'); gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'init');
  const devChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gemini'], lead: 'claude', rounds: 0 });
  assert.equal((await call('/api/chats/' + devChat.id + '/dev/run', 'POST', { text: 'Add a' })).status, 202);
  let done;
  for (let i = 0; i < 300; i++) { done = await api('/api/chats/' + devChat.id); if (!done.running) break; await delay(); }
  const failovers = done.messages.filter((m) => m.dev === 'failover');
  assert(failovers.length >= 1, 'dev failover posted: ' + JSON.stringify(done.messages.map((m) => [m.who, m.dev, m.text.slice(0, 60)])));
  assert(failovers.every((m) => m.from === 'claude'), 'only Claude hands work over');
  assert.equal(done.dev.tasks[0].owner, failovers.at(-1).to, 'the task belongs to whoever built it');
  assert.equal(done.messages.find((m) => m.dev === 'plan').who, 'gemini', 'the plan is credited to who wrote it');
  assert.equal(fs.readFileSync(path.join(done.dev.worktree, 'a.txt'), 'utf8'), 'A by ' + done.dev.tasks[0].owner);
  assert(!calls().some((l) => /^gemini (plan|build) /.test(l)) || failovers.some((m) => m.to === 'gemini'), 'Gemini only works after a handover');

  // ---------- 4b) Grok and Copilot out-of-usage: generic JSON error + real stderr -> show stderr, mark out, skip until back ----------
  const runDev = async (chatId, text) => {
    assert.equal((await call('/api/chats/' + chatId + '/dev/run', 'POST', { text })).status, 202);
    for (let i = 0; i < 300; i++) { const cur = await api('/api/chats/' + chatId); if (!cur.running) return cur; await delay(50); }
    throw new Error('dev run did not settle');
  };
  limits({ grok: { from: (counts().grok || 0) + 1, to: 1e9, stdout: '{"type":"error"}\n', msg: "You've reached your free Grok Build usage limit for now. Try again in 2 hours." } });
  const grokChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['grok', 'gpt'], lead: 'gpt', rounds: 0 });
  const grokRun1 = await runDev(grokChat.id, 'GROKOUT Add a');
  assert(grokRun1.messages.some((m) => m.dev === 'failover' && m.from === 'grok' && m.to === 'gpt' && m.text.includes("You've reached your free Grok Build usage limit for now")), 'Grok failover shows real stderr in dev chat');
  assert((await api('/api/usage')).out.grok?.until > Date.now(), 'Grok is marked out in /api/usage');
  const grokCallsBeforeSkip = counts().grok || 0;
  await runDev(grokChat.id, 'GROKOUT Second pass');
  assert.equal(counts().grok || 0, grokCallsBeforeSkip, 'Grok is skipped while out of usage');
  // The only builder is still out: it is not called again, and the chat says who is out and until when.
  const grokSole = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['grok'], lead: 'grok', rounds: 0 });
  const grokSoleDone = await runDev(grokSole.id, 'GROKOUT Sole');
  assert(grokSoleDone.messages.some((m) => m.error && /Grok is out of its usage limit until \d/.test(m.text)), 'the chat names the builder that is out and when it is back');
  assert.equal(counts().grok || 0, grokCallsBeforeSkip, 'a builder that is out is not called');

  const copStart = (counts().copilot || 0) + 1;
  limits({ copilot: { from: copStart, to: copStart, stdout: '{"type":"result","is_error":true}\n', msg: 'Rate limit exceeded: You have exceeded your premium request quota. Try again in 10 seconds.' } });
  const copChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['copilot', 'gpt'], lead: 'gpt', rounds: 0 });
  const copRun1 = await runDev(copChat.id, 'COPILOTOUT Add a');
  assert(copRun1.messages.some((m) => m.dev === 'failover' && m.from === 'copilot' && m.to === 'gpt' && m.text.includes('You have exceeded your premium request quota')), 'Copilot failover shows real stderr in dev chat');
  assert((await api('/api/usage')).out.copilot?.until > Date.now(), 'Copilot is marked out in /api/usage');
  const copCallsBeforeSkip = counts().copilot || 0;
  await runDev(copChat.id, 'COPILOTOUT Skip while out');
  assert.equal(counts().copilot || 0, copCallsBeforeSkip, 'Copilot is skipped while out of usage');
  await delay(10200); // just past the 10-second reset above
  const copRun3 = await runDev(copChat.id, 'COPILOTOUT Back after reset');
  assert((counts().copilot || 0) > copCallsBeforeSkip, 'Copilot runs again once its reset time passes'); // it works first, so it may plan and check too
  assert(copRun3.messages.some((m) => m.who === 'copilot' && m.dev === 'build' && !m.error), 'Copilot build succeeds after recovery');

  // ---------- 5) everyone out: a clear note, no calls ----------
  limits({ claude: { from: 1, to: 1e9, msg: 'usage limit, try again in 2 hours' }, gpt: { from: 1, to: 1e9, msg: '429 Too Many Requests' }, gemini: { from: 1, to: 1e9, msg: 'RESOURCE_EXHAUSTED' } });
  const t4 = await sendAll(chat.id, 'one more');
  assert.deepEqual(spoke(t4), ['gpt!', 'gemini!']);
  const t5 = await sendAll(chat.id, 'anyone?');
  assert.deepEqual(spoke(t5), []);
  assert(notes(t5).some((t) => /^Every AI at the table is out of its usage limit/.test(t)), notes(t5).join(' | '));
  const solo = await api('/api/chats', 'POST', { settings: { mode: 'everyone', participants: everyone, autoMemory: false, autoTopic: false } });
  const s1 = await sendAll(solo.id, 'start a 1 minute debate about cats');
  assert(notes(s1).some((t) => /needs at least 2 AIs at the table that are within their usage limits/.test(t)));


  console.log('Failover checks passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  server?.kill();
  setTimeout(() => { try { fs.rmSync(fixture, { recursive: true, force: true }); } catch { } }, 300);
});
