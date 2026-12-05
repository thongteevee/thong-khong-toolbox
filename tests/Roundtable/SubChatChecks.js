// Dev-mode sub-chats: each AI has its own thread (task, build, thinking, reviews it got and gave, fixes, user notes).
// Checks the routing, the history budget, and steering: a note the user writes to one AI during a run goes into that
// AI's next prompt (not a new process), it answers in its sub-chat, and later prompts carry its own trimmed history.
// All AIs are a fake CLI. Only files under this test's own fixture folder are created.
// Run: node tests/Roundtable/SubChatChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { subChatFor, trimHistory, subChatMemory, SUB_CHAT_BUDGET } = require(path.join(appSource, 'dev-mode.js'));

// ---------- 1) routing: which messages belong in an AI's sub-chat ----------
const names = { claude: 'Claude', gpt: 'GPT', gemini: 'Gemini' };
const messages = [
  { id: 'u1', who: 'user', text: 'Build it' },
  { id: 'p1', who: 'claude', dev: 'plan', text: 'Plan: Claude takes A, GPT takes B.' },
  { id: 't1', who: 'gpt', dev: 'thinking', text: 'build', thinking: 'reading b.txt', thinkingTokens: 40 },
  { id: 'b1', who: 'gpt', dev: 'build', task: 'Write B', text: 'Wrote b.txt.' },
  { id: 'b2', who: 'claude', dev: 'build', task: 'Write A', text: 'Wrote a.txt.' },
  { id: 'r1', who: 'claude', dev: 'review', task: 'Write B', owner: 'gpt', verdict: 'changes', text: 'VERDICT: CHANGES\n1. b.txt should say B2' },
  { id: 'r2', who: 'gpt', dev: 'review', task: 'Write A', owner: 'claude', verdict: 'approve', text: 'VERDICT: APPROVE' },
  { id: 's1', who: 'user', dev: 'steer', to: 'gpt', text: 'Use lowercase please', delivered: 0 },
  { id: 's2', who: 'user', dev: 'steer', to: 'claude', text: 'Claude only' },
  { id: 'h1', who: 'dev', dev: 'handover', from: 'gpt', to: 'gemini', text: 'GPT made no changes. Gemini takes it over.' },
  { id: 'n1', who: 'dev', dev: 'note', text: 'Left out: junk.log' },
  { id: 'f1', who: 'gemini', dev: 'fix', task: 'Write B', text: 'Fixed b.txt.' },
  { id: 'c1', who: 'claude', text: 'A normal chat reply, not part of a dev run' },
];
const ids = (id) => subChatFor(messages, id).map((m) => m.id);
assert.deepEqual(ids('gpt'), ['t1', 'b1', 'r1', 'r2', 's1', 'h1'], 'GPT: its thinking and build, the review it got and the one it gave, its note, the handover');
assert.deepEqual(ids('claude'), ['p1', 'b2', 'r1', 'r2', 's2'], 'Claude: plan, build, the review it gave and the one it got, its note');
assert.deepEqual(ids('gemini'), ['h1', 'f1'], 'Gemini: the handover to it and its fix');
assert.deepEqual(subChatFor(messages, 'grok'), [], 'an AI with no messages has an empty sub-chat');
assert.deepEqual(subChatFor(undefined, 'gpt'), []);

// ---------- 2) history budget: newest first kept, oldest cut ----------
const entries = Array.from({ length: 20 }, (_, i) => `entry ${i} ` + 'x'.repeat(490));
const kept = trimHistory(entries, 2000);
assert(kept.join('\n').length <= 2000, 'kept history fits the budget');
assert.equal(kept.at(-1), entries.at(-1), 'the newest entry is always kept whole when it fits');
assert(kept.length >= 3 && kept.length <= 5, 'only the newest few fit: ' + kept.length);
assert.deepEqual(kept.filter((e) => !e.startsWith('…')), entries.slice(-kept.filter((e) => !e.startsWith('…')).length), 'whole entries are the newest, in order');
assert.deepEqual(trimHistory(['a', 'b', 'c'], 100), ['a', 'b', 'c'], 'everything fits: nothing is cut');
assert.deepEqual(trimHistory([], 100), []);
const huge = trimHistory(['y'.repeat(50000)], 1000);
assert.equal(huge.length, 1, 'one entry larger than the budget is cut, not dropped');
assert(huge[0].startsWith('…') && huge[0].length <= 1000, 'the cut entry keeps its end');
assert.equal(SUB_CHAT_BUDGET, 6000);

const memory = subChatMemory(messages, 'gpt', names, { skip: ['s1'] });
assert(!memory.some((l) => l.includes('reading b.txt')), 'thinking is not part of memory');
assert(!memory.some((l) => l.includes('Use lowercase')), 'a note given separately is skipped');
assert(memory.includes('You (build "Write B"): Wrote b.txt.'));
assert(memory.some((l) => l.startsWith('Claude reviewed your work "Write B": VERDICT: CHANGES')), 'the review it got, named');
assert(memory.some((l) => l.startsWith('You reviewed Claude\'s work "Write A"')), 'the review it gave');
const long = Array.from({ length: 60 }, (_, i) => ({ id: 'L' + i, who: 'gpt', dev: 'build', task: 'T', text: `round ${i} ` + 'z'.repeat(400) }));
const longMemory = subChatMemory(long, 'gpt', names);
assert(longMemory.join('\n').length <= SUB_CHAT_BUDGET, 'memory stays within the budget');
assert(longMemory.at(-1).includes('round 59') && !longMemory.some((l) => l.includes('round 0 ')), 'the newest rounds are remembered, the oldest dropped');

// ---------- 3) a mock dev run: steering and memory through the server ----------
const fixture = path.resolve(__dirname, '../../dist/SubChatChecks', crypto.randomUUID());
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
    if (input.includes('The round is finished')) console.log('VERDICT: DONE' + (answer ? '\\n' + answer : ''));
    else if (input.includes('plan the work')) console.log((answer ? answer + '\\n' : '') + 'Plan.\\n\\x60\\x60\\x60json\\n' + JSON.stringify({ tasks: [
      { owner: 'claude', kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A in a.txt' },
      { owner: 'gpt', kind: 'server', title: 'Write B', files: ['b.txt'], details: 'Put B in b.txt' }], commitMessage: 'a and b' }) + '\\n\\x60\\x60\\x60');
    else if (input.includes('VERDICT') && !input.includes('Your task:')) console.log('VERDICT: APPROVE' + (answer ? '\\n' + answer : ''));
    else if (input.includes('Your task:')) {
      const owned = (input.match(/You own these files: (.+?)\\. Edit only/) || [, ''])[1].split(', ').filter(Boolean);
      for (const f of owned) fs.writeFileSync(f, f + ' ' + Date.now());
      console.log((answer ? answer + '\\n' : '') + 'Wrote ' + owned.join(', ') + '.');
    } else console.log('Plain reply.');
  }, input.includes('Your task:') ? 2500 : 300);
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
  const steerRoute = '/api/chats/' + chat.id + '/dev/steer';

  // Bad notes are refused and change nothing.
  assert.equal((await call(steerRoute, 'POST', { to: 'grok', text: 'hi' })).status, 400, 'only AIs on the team have a sub-chat');
  assert.equal((await call(steerRoute, 'POST', { to: 'gpt', text: '   ' })).status, 400, 'an empty note is refused');

  // A note written before any run waits, then goes with that AI's first step.
  const early = await api(steerRoute, 'POST', { to: 'claude', text: 'PRENOTE keep it short' });
  assert.equal(early.running, false);
  assert.equal(early.message.dev, 'steer'); assert.equal(early.message.to, 'claude'); assert.equal(early.message.delivered, 0);

  // A note written during the run, while GPT is building, waits for GPT's next step.
  assert.equal((await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'Add the two files' })).status, 202);
  for (let i = 0; i < 100; i++) { const c = await api('/api/chats/' + chat.id); if (c.dev.status === 'building' && c.dev.waiting.includes('gpt')) break; await delay(); }
  await delay(400);
  const mid = await api(steerRoute, 'POST', { to: 'gpt', text: 'MIDNOTE use lowercase names' });
  assert.equal(mid.running, true, 'the note reached the running dev run');
  const runningChat = await api('/api/chats/' + chat.id);
  assert(runningChat.messages.some((m) => m.id === mid.message.id && !m.delivered), 'the note is saved in the chat and waits');
  const done = await settle(chat.id);
  assert.equal(done.dev.status, 'ready', 'the run finished: ' + done.dev.status);

  const log = prompts();
  const claudeFirst = log.find((p) => p.id === 'claude');
  assert.equal(kind(claudeFirst), 'plan');
  assert(claudeFirst.text.includes('The user wrote to you directly:\n- PRENOTE keep it short'), 'the early note went into Claude\'s first prompt');
  assert.equal(log.filter((p) => p.text.includes('PRENOTE') && p.text.includes('The user wrote to you directly')).length, 1, 'a note is delivered once');
  const gptPrompts = log.filter((p) => p.id === 'gpt');
  assert.equal(kind(gptPrompts[0]), 'build');
  assert(!gptPrompts[0].text.includes('MIDNOTE'), 'the build already running did not get the note');
  const gotIt = gptPrompts.findIndex((p) => p.text.includes('The user wrote to you directly:\n- MIDNOTE use lowercase names'));
  assert.equal(gotIt, 1, 'the note went into GPT\'s very next prompt');
  assert.equal(kind(gptPrompts[1]), 'review');
  assert(gptPrompts[1].text.includes('answer it in your reply after the VERDICT line'), 'a reviewer answers after its verdict');
  assert.equal(log.filter((p) => p.text.includes('- MIDNOTE')).length, 1, 'the mid-run note is delivered once');
  assert.equal(log.filter((p) => p.mode === 'auth').length, 0);

  // GPT answered in its sub-chat: the reply is marked as answering the note, which is now delivered.
  const note = done.messages.find((m) => m.id === mid.message.id);
  assert(note.delivered > 0, 'the note is marked as sent');
  const answer = done.messages.find((m) => m.answers?.includes(mid.message.id));
  assert(answer && answer.who === 'gpt' && answer.dev === 'review' && answer.text.includes('Noted: MIDNOTE'), 'GPT answered in its sub-chat');
  assert.equal(answer.verdict, 'approve', 'the answer does not break the review verdict');
  assert(subChatFor(done.messages, 'gpt').some((m) => m.id === answer.id) && subChatFor(done.messages, 'gpt').some((m) => m.id === note.id));
  assert(!subChatFor(done.messages, 'claude').some((m) => m.id === note.id), 'a note to GPT is not in Claude\'s sub-chat');
  assert(done.messages.find((m) => m.answers?.includes(early.message.id))?.dev === 'plan', 'Claude answered the early note with its plan');

  // Memory: the next run's prompts carry each AI's own trimmed thread from the first run.
  assert.equal((await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'Second pass' })).status, 202);
  await settle(chat.id);
  const second = prompts().slice(log.length);
  const gptBuild2 = second.find((p) => p.id === 'gpt' && kind(p) === 'build');
  assert(gptBuild2.text.startsWith('Your own thread on this dev session so far (oldest first, trimmed):\n'), 'the thread comes first, as context');
  const [thread, step] = gptBuild2.text.split('Your own thread on this dev session so far (oldest first, trimmed):\n')[1].split('(End of your thread. Your current step follows.)');
  assert(thread && step.includes('Your task: Write B'), 'GPT\'s build prompt has its own thread, then the step');
  assert(thread.includes('You (build "Write B"): Wrote b.txt.'), 'its first build is remembered');
  assert(thread.includes('The user to you: MIDNOTE use lowercase names'), 'the note it got is remembered');
  assert(thread.includes('Claude reviewed your work "Write B": VERDICT: APPROVE'), 'the review it got is remembered');
  assert(!thread.includes('PRENOTE'), 'another AI\'s note is not in its memory');
  assert(thread.length <= SUB_CHAT_BUDGET + 10, 'the thread is within the budget');

  console.log('Sub-chat checks passed: routing, history budget, steering into the next prompt, answers and memory.');
  console.log('Preserved fixture:', fixture);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { try { server?.kill(); } catch { } });
