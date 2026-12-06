// Dev mode: AIs plan, build in parallel inside a git worktree, run tests, review each other, fix, and hand the diff to
// the user to commit or discard. All AIs are simulated by a fake CLI that edits files in its working folder.
// Run: node tests/Roundtable/DevModeChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/DevModeChecks', crypto.randomUUID());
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
// The fake AI: plans (Claude owns a.txt, GPT owns b.txt), claims, writes the files it owns, reviews (asks GPT for one fix), fixes.
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const fs=require('fs'), path=require('path');
const [id, mode] = process.argv.slice(2);
if (mode==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  fs.appendFileSync(path.join(${JSON.stringify(fixture)},'prompts.log'), id+' '+mode+' cwd='+process.cwd()+'\\n'+input+'\\n=====\\n');
  const slow = input.includes('SLOWBUILD') ? input.includes('Your task:') : input.includes('SLOW');
  const wait = slow ? 4000 : 0;
  const late = slow ? setTimeout(() => fs.writeFileSync('late-write.txt', 'still alive'), 1200) : null;
  setTimeout(() => {
    clearTimeout(late);
    if (input.includes('plan the work')) {
      if (mode !== 'read') { console.log('planner should be read-only'); return; }
      const claim = input.includes('Leave "owner" out');
      const tasks = claim
        ? [{ kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A1 in a.txt' }, { kind: 'server', title: 'Write B', files: ['b.txt'], details: 'Put B1 in b.txt' }]
        : [{ owner: 'claude', kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A1 in a.txt' },
           { owner: 'gpt', kind: 'server', title: 'Write B', files: ['b.txt', '../escape.txt'], details: 'Put B1 in b.txt' },
           { owner: 'nobody', title: 'Ignored', files: ['c.txt'] }];
      console.log('Claude takes a.txt, GPT takes b.txt.\\n\\x60\\x60\\x60json\\n' + JSON.stringify({ tasks, commitMessage: 'Add a and b' }) + '\\n\\x60\\x60\\x60');
    } else if (input.includes('Claim the tasks you would do best')) {
      if (mode !== 'read') { console.log('claims should be read-only'); return; }
      const claims = id === 'gpt' ? [{ task: 1, confidence: 0.9, why: 'small text file' }] : [{ task: 1, confidence: 0.7 }, { task: 2, confidence: 0.6 }];
      console.log('My picks.\\n\\x60\\x60\\x60json\\n' + JSON.stringify({ claims }) + '\\n\\x60\\x60\\x60');
    } else if (input.includes('VERDICT') && !input.includes('Your task:')) {
      const b = fs.existsSync('b.txt') ? fs.readFileSync('b.txt','utf8') : '';
      // BLANKREVIEW goal: Claude replies with an empty line, GPT puts its verdict on a later line. Neither is approval.
      if (input.includes('BLANKREVIEW')) console.log(id === 'claude' ? '' : 'Looks fine to me.\\nVERDICT: APPROVE');
      else if (input.includes("reviewing GPT's work") && b.trim() === 'B1') console.log('VERDICT: CHANGES\\n1. b.txt: should say B2');
      else console.log('VERDICT: APPROVE\\nLooks right.');
    } else if (input.includes('Your task:')) {
      if (mode !== 'write') { console.log('builder should have write access'); return; }
      const fix = input.includes('This is a fix pass');
      const owned = (input.match(/You own these files: (.+?)\\. Edit only/) || [, ''])[1].split(', ').filter(Boolean);
      if (!input.includes('NOCHANGE')) for (const f of owned) fs.writeFileSync(f, f === 'a.txt' ? 'A1' : fix ? 'B2' : 'B1');
      console.log((fix ? 'Fixed ' : 'Wrote ') + owned.join(', ') + '.' + (id === 'gpt' ? '\\n@Claude: b.txt is ready for you to import.' : ''));
    } else console.log('Plain reply.');
  }, wait);
});`);
// A small repository with a test command.
const repo = path.join(fixture, 'repo'); fs.mkdirSync(repo);
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
gitIn(repo, 'init', '-q', '-b', 'main');
gitIn(repo, 'config', 'user.email', 'fixture@example.invalid'); gitIn(repo, 'config', 'user.name', 'Fixture');
fs.writeFileSync(path.join(repo, 'check.js'), "process.exit(require('fs').existsSync('a.txt') ? 0 : 3)\n");
fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'init');
const mainHead = gitIn(repo, 'rev-parse', 'HEAD');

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
  const call = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const api = async (route, method, body) => { const r = await call(route, method, body); assert(r.status < 300, route + ': ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
  for (let i = 0; i < 80; i++) { try { await api('/api/meta'); break; } catch { await delay(); } }
  const settle = async (id) => { for (let i = 0; i < 300; i++) { const c = await api('/api/chats/' + id); if (!c.running) return c; await delay(); } throw new Error('dev run did not finish'); };

  // 1) A folder that is not a git repository is refused.
  const plain = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'rt-plain-')); // outside any git repo
  assert.equal((await call('/api/dev', 'POST', { repo: plain })).status, 400);

  // 2) Start: a worktree on a new branch under the data folder; the user's checkout is untouched.
  const chat = await api('/api/dev', 'POST', { repo, testCmd: 'node check.js', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  const dev = chat.dev;
  assert.match(dev.branch, /^roundtable\/dev-[a-f0-9]+$/);
  assert(dev.worktree.startsWith(path.join(data, 'worktrees')), 'worktree lives in the data folder');
  assert(fs.existsSync(path.join(dev.worktree, 'check.js')), 'worktree has the code');
  assert.equal((await call('/api/chats/' + chat.id + '/send', 'POST', { text: 'hi' })).status, 400, 'normal send is refused in a dev session');

  // 3) A run: plan, build in parallel, test, review, one fix round, review again, summary.
  assert.equal((await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'Add the two files' })).status, 202);
  assert.equal((await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'again' })).status, 409, 'one run at a time');
  const done = await settle(chat.id);
  const stages = done.messages.map((m) => (m.dev ? m.who + ':' + m.dev : m.who));
  assert.deepEqual(stages.slice(0, 2), ['user', 'claude:plan']);
  for (const want of ['claude:build', 'gpt:build', 'dev:test', 'gpt:review', 'claude:review', 'gpt:fix', 'dev:summary']) assert(stages.includes(want), 'missing ' + want + ' in ' + stages);
  assert.equal(done.dev.status, 'ready');
  assert.deepEqual(done.dev.tasks.map((t) => [t.owner, t.files.join(','), t.status]), [['claude', 'a.txt', 'approved'], ['gpt', 'b.txt', 'approved']], 'bad owner and ../ path dropped');
  assert.equal(done.dev.tasks.find((t) => t.owner === 'gpt').reviewer, 'claude', 'reviewed by a different AI');
  assert(done.dev.notes.some((n) => n.from === 'gpt' && n.to === 'claude'), '@Claude note recorded');
  assert.equal(done.dev.lastTest.ok, true);
  assert.equal(fs.readFileSync(path.join(dev.worktree, 'b.txt'), 'utf8'), 'B2', 'fix applied');
  assert(!fs.existsSync(path.join(repo, 'a.txt')) && !fs.existsSync(path.join(repo, 'b.txt')), 'user checkout untouched');
  assert(!fs.existsSync(path.join(fixture, 'escape.txt')));
  const log = fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8');
  assert(log.includes('cwd=' + dev.worktree), 'AIs run inside the worktree');
  assert(/gpt write dev[\s\S]*Messages for you|claude write dev[\s\S]*b\.txt is ready/.test(log) || log.includes('b.txt is ready for you'), 'notes are passed on');
  assert(!done.messages.some((m) => m.dev === 'note' && /Heads up/.test(m.text)), 'no checkout-changed warning');
  assert(done.messages.find((m) => m.dev === 'summary').text.includes('Every task was approved'), 'summary says every task was approved');
  // Track record: one line per task, summarized per AI and kind.
  assert.deepEqual(done.dev.tasks.map((t) => [t.kind, t.firstVerdict, t.fixRounds]), [['docs', 'approve', 0], ['server', 'changes', 1]]);
  const recordLines = fs.readFileSync(path.join(data, 'dev-record.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(recordLines.map((r) => [r.ai, r.kind, r.firstPass, r.testsOk, r.fixRounds]), [['claude', 'docs', true, true, 0], ['gpt', 'server', false, true, 1]]);
  assert.deepEqual(done.dev.record.find((r) => r.ai === 'gpt'), { ai: 'gpt', kind: 'server', tasks: 1, firstPass: 0, testsOk: 1, testsTotal: 1, avgFixes: 1 });

  // 4) Diff, then commit to the session branch, run tests on demand, and merge into the repo checkout.
  assert.equal((await call('/api/chats/' + chat.id + '/dev/merge', 'POST')).status, 409, 'merge requires committed changes');
  const diff = await api('/api/chats/' + chat.id + '/dev/diff');
  assert(diff.diff.includes('a.txt') && diff.diff.includes('+B2'));
  const committed = await api('/api/chats/' + chat.id + '/dev/commit', 'POST', {});
  assert.match(committed.sha, /^[0-9a-f]{40}$/);
  assert.equal(gitIn(repo, 'rev-parse', 'HEAD'), mainHead, 'main branch unchanged');
  assert.equal(gitIn(repo, 'log', '-1', '--format=%s', dev.branch), 'Add a and b');
  assert.equal((await call('/api/chats/' + chat.id + '/dev/commit', 'POST', {})).status, 409, 'nothing new to commit');
  const onDemandTest = await api('/api/chats/' + chat.id + '/dev/test', 'POST');
  assert.equal(onDemandTest.ok, true, 'on-demand dev test pass succeeds');
  assert.equal(onDemandTest.dev.status, 'committed');
  const merged = await api('/api/chats/' + chat.id + '/dev/merge', 'POST');
  assert.equal(merged.dev.status, 'merged');
  const mergedTest = await api('/api/chats/' + chat.id + '/dev/test', 'POST');
  assert.equal(mergedTest.ok, true, 'on-demand dev test on merged session succeeds');
  assert.equal(mergedTest.dev.status, 'merged', 'dev test on merged session preserves merged status');
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'A1', 'merged changes reach main repo checkout');
  assert.equal(fs.readFileSync(path.join(repo, 'b.txt'), 'utf8'), 'B2');
  const inspectInfo = await api('/api/workspace/inspect?folder=' + encodeURIComponent(repo));
  assert.equal(inspectInfo.isGitRepo, true);
  assert.equal((await api('/api/workspace/inspect?folder=' + encodeURIComponent(plain))).isGitRepo, false);

  // 5) Stop during a slow run, then discard what was left.
  await api('/api/chats/' + chat.id + '/dev', 'PATCH', { testCmd: '', rounds: 0 });
  await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'SLOW change' });
  await delay(600);
  await api('/api/chats/' + chat.id + '/dev/stop', 'POST');
  const halted = await settle(chat.id);
  assert.equal(halted.dev.status, 'stopped');
  assert.deepEqual(halted.dev.waiting, []);
  await delay(1500);
  assert(!fs.existsSync(path.join(dev.worktree, 'late-write.txt')), 'stopped CLI must not keep running or write files');

  // 5b) Stop while tasks are working: in-flight working tasks become stopped and dev.waiting clears.
  await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'SLOWBUILD change' });
  for (let i = 0; i < 100; i++) {
    const cur = await api('/api/chats/' + chat.id);
    if (cur.dev.status === 'building' && cur.dev.tasks.some((t) => t.status === 'working')) break;
    await delay(50);
  }
  await api('/api/chats/' + chat.id + '/dev/stop', 'POST');
  const haltedBuild = await settle(chat.id);
  assert.equal(haltedBuild.dev.status, 'stopped');
  assert.deepEqual(haltedBuild.dev.waiting, [], 'stop clears dev.waiting');
  assert(haltedBuild.dev.tasks.length > 0 && haltedBuild.dev.tasks.every((t) => t.status === 'stopped'), 'in-flight working tasks are marked stopped');
  await delay(1500);
  assert(!fs.existsSync(path.join(dev.worktree, 'late-write.txt')), 'stopped build CLIs must not write files');

  fs.writeFileSync(path.join(dev.worktree, 'scratch.txt'), 'leftover');
  await api('/api/chats/' + chat.id + '/dev/discard', 'POST');
  assert(!fs.existsSync(path.join(dev.worktree, 'scratch.txt')), 'discard cleans the worktree');
  assert(fs.existsSync(path.join(dev.worktree, 'a.txt')), 'committed work stays');

  // 5c) Deleting a running chat aborts it and does not resurrect its file.
  const delChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 0 });
  const delFile = path.join(data, 'chats', delChat.id + '.json');
  assert(fs.existsSync(delFile), 'chat file created before delete');
  assert.equal((await call('/api/chats/' + delChat.id + '/dev/run', 'POST', { text: 'SLOW delete' })).status, 202);
  await delay(400);
  await api('/api/chats/' + delChat.id, 'DELETE');
  assert.equal((await call('/api/chats/' + delChat.id)).status, 404, 'deleted chat returns 404 immediately');
  assert(!fs.existsSync(delFile), 'deleted chat file is removed');
  await delay(1500);
  assert(!fs.existsSync(delFile), 'stopped run must not resurrect deleted chat file');
  assert(!fs.existsSync(path.join(delChat.dev.worktree, 'late-write.txt')), 'deleted running chat aborts its CLI');

  // 5d) Dev endpoint lifecycle guards: overlapping readBody requests see updated running / deleted state.
  const openBody = (route, method, firstChunk) => {
    let resolveResp, rejectResp;
    const done = new Promise((resolve, reject) => { resolveResp = resolve; rejectResp = reject; });
    const req = http.request(url + route, { method, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let raw = '';
      res.on('data', (d) => { raw += d; });
      res.on('end', () => {
        try { resolveResp({ status: res.statusCode, body: JSON.parse(raw || '{}') }); }
        catch (err) { rejectResp(err); }
      });
    });
    req.on('error', rejectResp);
    req.write(firstChunk);
    return { sendRest: (tail) => { req.end(tail); return done; } };
  };

  const raceChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  const slowPatch = openBody('/api/chats/' + raceChat.id + '/dev', 'PATCH', '{"rounds":');
  const slowRun = openBody('/api/chats/' + raceChat.id + '/dev/run', 'POST', '{"text":');
  const slowCommit = openBody('/api/chats/' + raceChat.id + '/dev/commit', 'POST', '{"message":');
  await delay(100);
  assert.equal((await call('/api/chats/' + raceChat.id + '/dev/run', 'POST', { text: 'SLOW race' })).status, 202);
  assert.equal((await slowPatch.sendRest('3}')).status, 409, 'PATCH /dev re-checks running after readBody');
  assert.equal((await slowRun.sendRest('"second"}')).status, 409, 'POST /dev/run re-checks running after readBody');
  assert.equal((await slowCommit.sendRest('"msg"}')).status, 409, 'POST /dev/commit re-checks running after readBody');
  await api('/api/chats/' + raceChat.id + '/dev/stop', 'POST');
  const raced = await settle(raceChat.id);
  assert.equal(raced.dev.rounds, 1, 'rejected PATCH /dev did not mutate dev settings');

  const raceDelChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  const raceDelFile = path.join(data, 'chats', raceDelChat.id + '.json');
  const delPatch = openBody('/api/chats/' + raceDelChat.id + '/dev', 'PATCH', '{"rounds":');
  const delRun = openBody('/api/chats/' + raceDelChat.id + '/dev/run', 'POST', '{"text":');
  const delCommit = openBody('/api/chats/' + raceDelChat.id + '/dev/commit', 'POST', '{"message":');
  await delay(100);
  await api('/api/chats/' + raceDelChat.id, 'DELETE');
  assert.equal((await delPatch.sendRest('3}')).status, 404, 'PATCH /dev returns 404 if chat deleted during readBody');
  assert.equal((await delRun.sendRest('"after delete"}')).status, 404, 'POST /dev/run returns 404 if chat deleted during readBody');
  assert.equal((await delCommit.sendRest('"msg"}')).status, 404, 'POST /dev/commit returns 404 if chat deleted during readBody');
  assert.equal((await call('/api/chats/' + raceDelChat.id + '/dev/diff')).status, 404, 'GET /dev/diff returns 404 on deleted chat');
  assert(!fs.existsSync(raceDelFile), 'deleted chat file stays absent after late /dev bodies');

  const staleChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  const staleRun = openBody('/api/chats/' + staleChat.id + '/dev/run', 'POST', '{"text":');
  await delay(100);
  const patched = await api('/api/chats/' + staleChat.id + '/dev', 'PATCH', { rounds: 3 });
  assert.equal(patched.rounds, 3, 'PATCH /dev updated rounds while run body was open');
  assert.equal((await staleRun.sendRest('"NOCHANGE stale check"}')).status, 202, 'POST /dev/run succeeds after reloadReady');
  const staleDone = await settle(staleChat.id);
  assert.equal(staleDone.dev.rounds, 3, 'POST /dev/run preserves updated rounds rather than overwriting with stale snapshot');

  // 6) Claim mode: the lead writes tasks without owners, each AI bids, the highest confidence wins, one task per AI.
  const claimChat = await api('/api/dev', 'POST', { repo, testCmd: 'node check.js', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1, pick: 'claim' });
  assert.equal(claimChat.dev.pick, 'claim');
  assert(claimChat.dev.record.length >= 2, 'a new session starts with the saved track record');
  assert.equal((await call('/api/chats/' + claimChat.id + '/dev/run', 'POST', { text: 'Add the two files again' })).status, 202);
  const claimed = await settle(claimChat.id);
  const claimStages = claimed.messages.map((m) => (m.dev ? m.who + ':' + m.dev : m.who));
  assert.deepEqual(claimStages.slice(0, 3), ['user', 'claude:plan', 'dev:claim'], claimStages.join(' '));
  assert.deepEqual(claimed.dev.tasks.map((t) => [t.owner, t.files.join(',')]), [['gpt', 'a.txt'], ['claude', 'b.txt']], 'GPT won task 1 on confidence; Claude got task 2');
  assert.match(claimed.messages.find((m) => m.dev === 'claim').text, /90% sure: small text file/);
  assert.equal(claimed.dev.status, 'ready');
  const claimLog = fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8');
  const bidders = claimLog.split('=====\n').filter((entry) => entry.includes('Claim the tasks you would do best')).map((entry) => entry.split(' cwd=')[0].trim());
  assert.deepEqual(bidders.sort(), ['claude read', 'gpt read'], 'both AIs bid, read-only');
  assert(claimLog.includes('Your track record from earlier dev runs'), 'bids see the track record');
  assert.equal(fs.readFileSync(path.join(data, 'dev-record.jsonl'), 'utf8').trim().split('\n').length, 4, 'claim run adds to the record');

  // 6b) Blank or malformed reviews never count as approval, and the summary says so.
  const blankChat = await api('/api/dev', 'POST', { repo, testCmd: 'node check.js', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  assert.equal((await call('/api/chats/' + blankChat.id + '/dev/run', 'POST', { text: 'BLANKREVIEW change b' })).status, 202);
  const blank = await settle(blankChat.id);
  assert.equal(blank.dev.status, 'ready');
  for (const t of blank.dev.tasks) {
    assert(['invalid', 'failed'].includes(t.verdict), 'no approval from a blank/late verdict: ' + t.verdict);
    assert(['review invalid', 'review failed'].includes(t.status), 'task stays unapproved: ' + t.status);
    assert.notEqual(t.firstVerdict, 'approve');
  }
  assert.equal(blank.dev.tasks.find((t) => t.owner === 'claude').verdict, 'invalid', 'a verdict on a later line is invalid');
  const blankReviews = blank.messages.filter((m) => m.dev === 'review');
  assert(blankReviews.length >= 2 && blankReviews.every((m) => m.error && m.verdict === undefined), 'invalid reviews are flagged, not labelled approve');
  assert(!blank.messages.some((m) => m.dev === 'fix'), 'no fix round without actionable review notes');
  const blankSummary = blank.messages.find((m) => m.dev === 'summary').text;
  assert(!blankSummary.includes('Every task was approved'), blankSummary);
  assert(blankSummary.includes('No valid approving review for'), blankSummary);
  assert(blankSummary.includes('Commit to branch'), 'commit/discard line kept');
  const blankRecord = fs.readFileSync(path.join(data, 'dev-record.jsonl'), 'utf8').trim().split('\n').slice(4).map((l) => JSON.parse(l));
  assert.deepEqual(blankRecord.map((r) => [r.firstPass, r.approved]), [[false, false], [false, false]]);

  // 6c) Nothing changed: the summary must not claim approval.
  const idleChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  assert.equal((await call('/api/chats/' + idleChat.id + '/dev/run', 'POST', { text: 'NOCHANGE please' })).status, 202);
  const idle = await settle(idleChat.id);
  assert.equal(idle.dev.status, 'ready');
  assert(idle.messages.some((m) => m.dev === 'note' && m.text === 'No files changed.'));
  assert(!idle.messages.some((m) => m.dev === 'review'), 'nothing to review');
  const idleSummary = idle.messages.find((m) => m.dev === 'summary').text;
  assert(idleSummary.includes('No files changed, so nothing was reviewed or approved.'), idleSummary);
  assert(!idleSummary.includes('Every task was approved'), idleSummary);
  assert(idle.dev.tasks.every((t) => t.verdict !== 'approve'));

  // 7) Unit: claim assignment and tie-breaks.
  const { createDevMode, assignClaims, parseClaims, summarizeRecord, parseVerdict, cleanPath } = require(path.join(fixture, 'dev-mode.js'));
  const { createScheduler, PRIORITY } = require(path.join(fixture, 'process-scheduler.js'));
  // Strict verdicts: only an explicit first nonempty line counts.
  for (const [raw, want] of [
    ['VERDICT: APPROVE\nLooks right.', 'approve'], ['VERDICT: CHANGES\n1. fix', 'changes'], ['﻿\r\n  \r\nverdict:approve', 'approve'],
    ['**VERDICT: APPROVE**', 'approve'], ['# VERDICT: CHANGES', 'changes'], ['> VERDICT: **APPROVE**.', 'approve'], ['`VERDICT: APPROVE`', 'approve'],
    ['VERDICT: APPROVE\nVERDICT: CHANGES', 'approve'], ['VERDICT: CHANGES\nVERDICT: APPROVE', 'changes'],
    [null, 'invalid'], [undefined, 'invalid'], ['', 'invalid'], ['  \n\t\n', 'invalid'], ['Looks good.', 'invalid'],
    ['Looks good.\nVERDICT: APPROVE', 'invalid'], ['Notes first\nVERDICT: CHANGES', 'invalid'], ['VERDICT: MAYBE', 'invalid'],
    ['VERDICT: APPROVE but fix X', 'invalid'], ['VERDICT: APPROVED', 'invalid'], ['I APPROVE', 'invalid'], ['VERDICT:', 'invalid'],
  ]) assert.equal(parseVerdict(raw), want, 'parseVerdict(' + JSON.stringify(raw) + ')');
  // cleanPath: no colons (drive letters, alternate data streams).
  for (const p of ['a.txt:hidden', 'dir/a.txt:hidden:$DATA', 'a.txt::$DATA', 'C:/Windows/x', 'c:x', 'sub\\b.txt:s', ':x']) {
    assert.equal(cleanPath(p), null, 'cleanPath rejects ' + JSON.stringify(p));
  }
  assert.equal(cleanPath('src/a.js'), 'src/a.js');
  assert.equal(cleanPath('./b.txt'), 'b.txt');
  assert.equal(cleanPath('dir\\c.txt'), 'dir/c.txt');
  const tasks = [{ title: 'UI', kind: 'ui', files: [] }, { title: 'API', kind: 'server', files: [] }, { title: 'Docs', kind: 'docs', files: [] }];
  const rows = summarizeRecord([{ ai: 'gpt', kind: 'ui', firstPass: true }, { ai: 'gpt', kind: 'ui', firstPass: true }, { ai: 'claude', kind: 'ui', firstPass: false }]);
  const tie = assignClaims(tasks, { claude: [{ task: 0, confidence: 0.8 }], gpt: [{ task: 0, confidence: 0.8 }] }, ['claude', 'gpt'], rows);
  assert.equal(tie[0].owner, 'gpt', 'equal confidence: the better UI record wins');
  assert.equal(tie[1].owner, 'claude', 'unclaimed task goes to the free AI');
  assert.match(tie[2].claim, /added to its other task/, 'more tasks than AIs: merged into an AI that already has one');
  assert.deepEqual(parseClaims('```json\n{"claims":[{"task":2,"confidence":3},{"task":9},{"task":2}]}\n```', 3), [{ task: 1, confidence: 1, why: '' }]);
  assert.equal((await call('/api/dev', 'POST', { repo, builders: ['nobody'] })).status, 400, 'unknown or unsandboxed AIs cannot build');

  // 7b) Unit: building waiting deduplicates, updates onSwap, and keeps shared owner while another task is still working.
  const unitData = path.join(fixture, 'unit-data');
  fs.mkdirSync(unitData, { recursive: true });
  const unitOut = { claude: '', gpt: '' };
  const buildingWaits = [];
  const defer = () => { let res, rej; const p = new Promise((r, j) => { res = r; rej = j; }); return { p, res, rej }; };
  const buildA = defer(), buildB = defer();
  const unitMode = createDevMode({
    dataRoot: unitData,
    kernel: createScheduler(),
    PRIORITY,
    adapters: { claude: { name: 'Claude', strengths: 'test' }, gpt: { name: 'GPT', strengths: 'test' } },
    nameOf: (id) => (id === 'dev' ? 'Dev desk' : id),
    newId: () => crypto.randomBytes(6).toString('hex'),
    outText: (id) => unitOut[id] || '',
    saveChat: (c) => { if (c.dev?.status === 'building') buildingWaits.push([...c.dev.waiting]); },
    runCLI: async (id, prompt) => {
      if (prompt.includes('plan the work')) {
        return 'Plan.\n```json\n' + JSON.stringify({
          tasks: [
            { owner: 'claude', kind: 'docs', title: 'Task A', files: ['a.txt'], details: 'A' },
            { owner: 'gpt', kind: 'server', title: 'Task B', files: ['b.txt'], details: 'B' },
          ],
          commitMessage: 'Test',
        }) + '\n```';
      }
      if (prompt.includes('Task A')) return buildA.p;
      if (prompt.includes('Task B')) {
        if (id === 'gpt') { unitOut.gpt = 'GPT out of quota'; throw new Error('quota'); }
        return buildB.p;
      }
      return 'Plain';
    },
  });
  const unitChat = {
    id: 'unitbuild',
    messages: [],
    settings: {},
    dev: await unitMode.start({ repo, builders: ['claude', 'gpt'], lead: 'claude', rounds: 0 }),
  };
  const unitRun = unitMode.run(unitChat, 'Build both', 'You', new AbortController().signal);
  for (let i = 0; i < 100; i++) {
    if (unitChat.dev.status === 'building' && unitChat.dev.tasks.every((t) => t.owner === 'claude')) break;
    await delay(20);
  }
  assert.equal(unitChat.dev.tasks.length, 2);
  assert.deepEqual(unitChat.dev.tasks.map((t) => t.owner), ['claude', 'claude'], 'Task B failed over to claude');
  assert.deepEqual(unitChat.dev.waiting, ['claude'], 'waiting deduplicates shared owner after onSwap');
  buildB.res('Built B');
  for (let i = 0; i < 100; i++) {
    if (unitChat.dev.tasks[1].status === 'built') break;
    await delay(10);
  }
  assert.deepEqual(unitChat.dev.waiting, ['claude'], 'waiting keeps claude while Task A is still working');
  buildA.res('Built A');
  await unitRun;
  assert.equal(unitChat.dev.status, 'ready');
  assert.deepEqual(unitChat.dev.waiting, []);
  assert(buildingWaits.some((w) => w.length === 2 && w.includes('claude') && w.includes('gpt')), 'initial building waiting has both owners');
  assert(!buildingWaits.some((w) => w.length !== new Set(w).size), 'building waiting never contains duplicate owners');

  // 7c) Unit: fixing waiting sets fixing/fixRounds before Promise.all, keeps later owners on sync onSwap, and deduplicates shared owners.
  const fixOut = { claude: '', gpt: '', gemini: '' };
  const fixingWaits = [];
  const fixA = defer(), fixB = defer(), fixBQuota = defer();
  const fixMode = createDevMode({
    dataRoot: unitData,
    kernel: createScheduler(),
    PRIORITY,
    adapters: { claude: { name: 'Claude', strengths: 'test' }, gpt: { name: 'GPT', strengths: 'test' }, gemini: { name: 'Gemini', strengths: 'test' } },
    nameOf: (id) => (id === 'dev' ? 'Dev desk' : id),
    newId: () => crypto.randomBytes(6).toString('hex'),
    outText: (id) => fixOut[id] || '',
    saveChat: (c) => { if (c.dev?.status === 'fixing') fixingWaits.push([...c.dev.waiting]); },
    runCLI: async (id, prompt, opts) => {
      if (prompt.includes('plan the work')) {
        return 'Plan.\n```json\n' + JSON.stringify({
          tasks: [
            { owner: 'claude', kind: 'docs', title: 'Task A', files: ['a.txt'], details: 'A' },
            { owner: 'gpt', kind: 'server', title: 'Task B', files: ['b.txt'], details: 'B' },
          ],
          commitMessage: 'Test fix',
        }) + '\n```';
      }
      if (prompt.includes('VERDICT') && !prompt.includes('Your task:')) {
        if (prompt.includes('Built A') || prompt.includes('Built B')) {
          if (id === 'claude') fixOut.claude = 'Claude out of quota';
          return 'VERDICT: CHANGES\n1. Fix it.';
        }
        return 'VERDICT: APPROVE\nLooks right.';
      }
      if (prompt.includes('This is a fix pass')) {
        if (prompt.includes('Task A')) return fixA.p;
        if (prompt.includes('Task B')) return id === 'gpt' ? fixBQuota.p : fixB.p;
      }
      if (prompt.includes('Your task:')) {
        if (prompt.includes('Task A')) { fs.writeFileSync(path.join(opts.workdir, 'a.txt'), 'A1'); return 'Built A'; }
        if (prompt.includes('Task B')) { fs.writeFileSync(path.join(opts.workdir, 'b.txt'), 'B1'); return 'Built B'; }
      }
      return 'Plain';
    },
  });
  const fixChat = {
    id: 'unitfix',
    messages: [],
    settings: {},
    dev: await fixMode.start({ repo, builders: ['claude', 'gpt', 'gemini'], lead: 'claude', rounds: 1 }),
  };
  const fixRun = fixMode.run(fixChat, 'Fix both', 'You', new AbortController().signal);
  for (let i = 0; i < 100; i++) {
    if (fixChat.dev.status === 'fixing' && fixChat.dev.tasks[0].owner === 'gemini') break;
    await delay(20);
  }
  assert.equal(fixChat.dev.status, 'fixing');
  assert.deepEqual(fixChat.dev.tasks.map((t) => [t.status, t.fixRounds, t.owner]), [['fixing', 1, 'gemini'], ['fixing', 1, 'gpt']], 'both tasks enter fixing before onSwap and Task A swaps synchronously');
  assert.deepEqual(fixChat.dev.waiting, ['gemini', 'gpt'], 'fixing waiting keeps second task owner after sync onSwap');
  assert(fixingWaits.every((w) => w.includes('gpt')), 'second task owner gpt was never dropped from fixing waiting');
  fixOut.gpt = 'GPT out of quota';
  fixBQuota.rej(new Error('quota'));
  for (let i = 0; i < 100; i++) {
    if (fixChat.dev.tasks.every((t) => t.owner === 'gemini')) break;
    await delay(10);
  }
  assert.deepEqual(fixChat.dev.waiting, ['gemini'], 'fixing waiting deduplicates shared owner after Task B failover');
  fixB.res('Fixed B');
  for (let i = 0; i < 100; i++) {
    if (fixChat.dev.tasks[1].status === 'built') break;
    await delay(10);
  }
  assert.deepEqual(fixChat.dev.waiting, ['gemini'], 'fixing waiting keeps gemini while Task A is still fixing');
  fixA.res('Fixed A');
  await fixRun;
  assert.equal(fixChat.dev.status, 'ready');
  assert.deepEqual(fixChat.dev.waiting, []);
  assert(!fixingWaits.some((w) => w.length !== new Set(w).size), 'fixing waiting never contains duplicate owners');

  console.log('Dev mode checks passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { try { server?.kill(); } catch { } });
