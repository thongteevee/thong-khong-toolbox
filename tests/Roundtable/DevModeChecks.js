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
for (const id of ['claude', 'gpt', 'gemini']) {
  fs.writeFileSync(path.join(bin, 'fixture-' + id + (win ? '.cmd' : '')), win
    ? '@echo off\r\n"' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' %*\r\n'
    : '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' "$@"\n', { mode: 0o755 });
}
fs.writeFileSync(path.join(fixture, 'adapters.js'), `module.exports={
  claude:{name:'Claude',short:'Cl',color:'#123',strengths:'test',models:['default'],efforts:['default'],cmd:'fixture-claude',args:({write,workdir})=>[write?'write':'read',workdir?'dev':'chat']},
  gpt:{name:'GPT',short:'GPT',color:'#456',strengths:'test',models:['default'],efforts:['default'],cmd:'fixture-gpt',args:({write,workdir})=>[write?'write':'read',workdir?'dev':'chat']},
  gemini:{name:'Gemini',short:'Gem',color:'#789',strengths:'test',models:['default'],efforts:['default'],cmd:'fixture-gemini',args:({write,workdir})=>[write?'write':'read',workdir?'dev':'chat']}};`);
// The fake AI: plans (Claude owns a.txt, GPT owns b.txt), claims, writes the files it owns, reviews (asks GPT for one fix), fixes.
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const fs=require('fs'), path=require('path');
const [id, mode] = process.argv.slice(2);
if (mode==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  fs.appendFileSync(path.join(${JSON.stringify(fixture)},'prompts.log'), id+' '+mode+' cwd='+process.cwd()+'\\n'+input+'\\n=====\\n');
  const waitBuild = input.includes('WAITBUILD') && input.includes('Your task:') && !input.includes('This is a fix pass');
  const slow = input.includes('SLOWBUILD') ? input.includes('Your task:') : input.includes('SLOW');
  const wait = waitBuild ? 2000 : slow ? 4000 : 0;
  const late = slow ? setTimeout(() => fs.writeFileSync('late-write.txt', 'still alive'), 1200) : null;
  setTimeout(() => {
    clearTimeout(late);
    if (input.includes('The round is finished')) {
      if (mode !== 'read') { console.log('the check should be read-only'); return; }
      const b = fs.existsSync('b.txt') ? fs.readFileSync('b.txt','utf8').trim() : '';
      const n = (input.match(/^(\\d+)\\. \\[[^\\]]+\\] [^\\n]*b\\.txt/m) || [, '2'])[1];
      if (b === 'B1') console.log('VERDICT: NUDGE\\nb.txt is not finished.\\n\\x60\\x60\\x60json\\n' + JSON.stringify({ nudges: [{ task: Number(n), instructions: 'b.txt must say B2' }] }) + '\\n\\x60\\x60\\x60');
      else if (input.includes('DEFERQ')) console.log('VERDICT: DONE\\nThe goal is met.\\nQUEUED DONE: none');
      else console.log('VERDICT: DONE\\nThe goal is met.');
    } else if (input.includes('plan the work') || (input.includes('SPECKIT FEATURE FOLDER:') && !input.includes('Your task:') && !input.includes('The round is finished'))) {
      const specMatch = input.match(/SPECKIT FEATURE FOLDER:\\s*([^\\r\\n]+)/);
      if (specMatch) {
        if (mode !== 'write') { console.log('spec kit planner should have write access'); return; }
        const specDir = specMatch[1].trim();
        fs.mkdirSync(specDir, { recursive: true });
        fs.writeFileSync(path.join(specDir, 'spec.md'), '# Feature Spec\\n\\n## Acceptance Scenarios\\n- Acceptance: a.txt says A1 and b.txt says B2.\\n\\n## Success Criteria\\n- SC-001: a.txt says A1 and b.txt says B2.\\n');
        fs.writeFileSync(path.join(specDir, 'plan.md'), '# Implementation Plan\\n\\nWrite a.txt and b.txt.\\n');
        fs.writeFileSync(path.join(specDir, 'tasks.md'), '# Tasks\\n\\n- [ ] T001 [P] [US1] Write a.txt\\n- [ ] T002 [US1] Write b.txt\\n');
      } else if (mode !== 'read') { console.log('planner should be read-only'); return; }
      const claim = input.includes('Leave "owner" out');
      const tasks = claim
        ? [{ kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A1 in a.txt' }, { kind: 'server', title: 'Write B', files: ['b.txt'], details: 'Put B1 in b.txt' }]
        : [{ owner: 'claude', kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A1 in a.txt', ...(specMatch ? { specTasks: ['T001'] } : {}) },
           { owner: 'gpt', kind: 'server', title: 'Write B', files: ['b.txt', '../escape.txt'], details: 'Put B1 in b.txt', ...(specMatch ? { specTasks: ['T002'] } : {}) },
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
      else if (input.includes('changed none of these files')) console.log('VERDICT: CHANGES\\n1. Nothing was changed.');
      else if (input.includes("reviewing GPT's work") && b.trim() === 'B1') console.log('VERDICT: CHANGES\\n1. b.txt: should say B2');
      else console.log('VERDICT: APPROVE\\nLooks right.');
    } else if (input.includes('Your task:')) {
      if (mode !== 'write') { console.log('builder should have write access'); return; }
      const fix = input.includes('This is a fix pass');
      const owned = (input.match(/You own these files: (.+?)\\. Edit only/) || [, ''])[1].split(', ').filter(Boolean);
      const mark = (input.match(/MARK(\\w+)/) || [])[1];
      const lazy = id === 'gpt' && (input.includes('STUBBORNGPT') || (input.includes('LAZYGPT') && !input.includes('has changed yet')));
      if (!input.includes('NOCHANGE') && !lazy) for (const f of owned) fs.writeFileSync(f, mark ? f[0].toUpperCase() + '-' + mark + (fix ? '-fixed' : '') : f === 'a.txt' ? 'A1' : fix ? 'B2' : 'B1');
      if (input.includes('JUNK')) { fs.mkdirSync('junk', { recursive: true }); fs.writeFileSync('junk/out-' + id + '.log', 'scratch'); }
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
  // One run at a time: a second message waits in the queue (QueueChecks.js covers it). Cancel it so this run is unchanged.
  const again = await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'again' });
  assert.equal(again.status, 202); assert.equal(again.body.queued, true, 'one run at a time: the message is queued');
  assert.equal((await call('/api/chats/' + chat.id + '/dev/unqueue', 'POST', { id: again.body.message.id })).status, 200);
  const done = await settle(chat.id);
  const stages = done.messages.filter((m) => m.dev !== 'queued').map((m) => (m.dev ? m.who + ':' + m.dev : m.who));
  assert.deepEqual(stages.slice(0, 2), ['user', 'claude:plan']);
  for (const want of ['claude:build', 'gpt:build', 'dev:test', 'gpt:review', 'claude:review', 'gpt:fix', 'dev:summary']) assert(stages.includes(want), 'missing ' + want + ' in ' + stages);
  assert.equal(done.messages.filter(m => m.dev === 'review' && m.owner === 'claude').length, 1, 'unchanged task review reused');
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

  // 3b) A repo without .specify/: plan prompt has no SPECKIT FEATURE FOLDER, no specs/ folder, and plan message has no Spec Kit: line.
  const nonSpecPlans = log.split('=====\n').filter((e) => e.includes('cwd=' + dev.worktree) && e.includes('plan the work'));
  assert(nonSpecPlans.length >= 1 && nonSpecPlans.every((e) => !e.includes('SPECKIT FEATURE FOLDER')), 'repo without .specify/ has no SPECKIT FEATURE FOLDER');
  assert(!fs.existsSync(path.join(dev.worktree, 'specs')), 'repo without .specify/ creates no specs/ folder');
  const nonSpecPlanMsg = done.messages.find((m) => m.dev === 'plan');
  assert(nonSpecPlanMsg && !nonSpecPlanMsg.text.includes('Spec Kit:'), 'repo without .specify/ has no Spec Kit: line in plan message');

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
  // A merge that can't happen says why in one plain sentence and changes nothing.
  fs.writeFileSync(path.join(repo, 'b.txt'), 'mine');
  const dirty = await call('/api/chats/' + chat.id + '/dev/merge', 'POST');
  assert.equal(dirty.status, 409);
  assert.match(dirty.body.error, /^Your checkout has unsaved changes in b\.txt, and this merge changes it too\..*Nothing was changed\.$/, dirty.body.error);
  assert(!/warning:|Aborting|strategy/.test(dirty.body.error), 'no raw git output');
  assert.equal(fs.readFileSync(path.join(repo, 'b.txt'), 'utf8'), 'mine', 'your file is untouched');
  fs.rmSync(path.join(repo, 'b.txt'));
  fs.writeFileSync(path.join(repo, 'a.txt'), 'main side'); gitIn(repo, 'add', 'a.txt'); gitIn(repo, 'commit', '-q', '-m', 'main also adds a.txt');
  const clash = await call('/api/chats/' + chat.id + '/dev/merge', 'POST');
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /both changed a\.txt, so it can't merge on its own\..*Nothing was changed\.$/, clash.body.error);
  assert.equal(gitIn(repo, 'status', '--porcelain'), '', 'no half-done merge left in your checkout');
  gitIn(repo, 'reset', '-q', '--hard', mainHead); // this test's own fixture repo: back to before the clash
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

  const promptsLog = path.join(fixture, 'prompts.log');
  const waitForPrompt = async (needle, label) => {
    for (let i = 0; i < 100; i++) {
      if (fs.existsSync(promptsLog) && fs.readFileSync(promptsLog, 'utf8').includes(needle)) return;
      await delay(50);
    }
    throw new Error('slow CLI did not start before ' + label);
  };

  // 5) Stop during a slow run, then discard what was left.
  await api('/api/chats/' + chat.id + '/dev', 'PATCH', { testCmd: '', rounds: 0 });
  await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'SLOW change' });
  await waitForPrompt('SLOW change', 'stop');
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
  await waitForPrompt('cwd=' + delChat.dev.worktree, 'delete');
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
  const recordCount = () => fs.readFileSync(path.join(data, 'dev-record.jsonl'), 'utf8').trim().split('\n').length;
  const beforeClaim = recordCount(); // the race and stale runs above add their own lines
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
  assert.equal(fs.readFileSync(path.join(data, 'dev-record.jsonl'), 'utf8').trim().split('\n').length, beforeClaim + 2, 'claim run adds to the record');
  const afterClaim = recordCount();

  // 6b) Blank or malformed reviews never count as approval, and the summary says so.
  const blankChat = await api('/api/dev', 'POST', { repo, testCmd: 'node check.js', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  assert.equal((await call('/api/chats/' + blankChat.id + '/dev/run', 'POST', { text: 'BLANKREVIEW change b MARKX' })).status, 202);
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
  assert.equal(fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8').split('=====\n').filter((e) => e.includes('BLANKREVIEW') && e.includes('was not counted')).length, 2, 'each invalid reviewer is asked once more');
  assert(!blank.messages.some((m) => m.dev === 'fix'), 'no fix round without actionable review notes');
  const blankSummary = blank.messages.find((m) => m.dev === 'summary').text;
  assert(!blankSummary.includes('Every task was approved'), blankSummary);
  assert(blankSummary.includes('No valid approving review for'), blankSummary);
  assert(blankSummary.includes('Commit to branch'), 'commit/discard line kept');
  const blankRecord = fs.readFileSync(path.join(data, 'dev-record.jsonl'), 'utf8').trim().split('\n').slice(afterClaim).map((l) => JSON.parse(l));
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

  // 6d) Attachments: files sent with a goal are stored like chat uploads, shown on the goal message, and every AI step
  //     gets them (copied next to its run, full paths in its prompt). Files never uploaded to this chat are dropped.
  const attChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 0 });
  const upSpec = await api('/api/chats/' + attChat.id + '/upload', 'POST', { name: 'spec.txt', type: 'text/plain', data: Buffer.from('ATTACHED SPEC').toString('base64') });
  const upShot = await api('/api/chats/' + attChat.id + '/upload', 'POST', { name: 'shot.png', type: 'image/png', data: Buffer.from('png bytes').toString('base64') });
  assert.equal(fs.readFileSync(path.join(data, 'uploads', attChat.id, upSpec.file), 'utf8'), 'ATTACHED SPEC', 'stored like a chat upload');
  assert.equal((await call('/api/chats/' + attChat.id + '/dev/run', 'POST', { text: '', attachments: [] })).status, 400, 'no text and no files is refused');
  assert.equal((await call('/api/chats/' + attChat.id + '/dev/run', 'POST',
    { text: 'ATTACHGOAL NOCHANGE', attachments: [upSpec, upShot, { name: 'x.txt', file: 'never-uploaded.txt' }] })).status, 202);
  const attDone = await settle(attChat.id);
  const attGoal = attDone.messages.find((m) => m.who === 'user' && !m.dev);
  assert.deepEqual((attGoal.attachments || []).map((f) => f.name), ['spec.txt', 'shot.png'], 'the goal message keeps its uploads (shown in the dev chat)');
  assert.deepEqual(attDone.dev.goalFiles.map((f) => f.file), [upSpec.file, upShot.file]);
  const attPrompts = fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8').split('=====\n').filter((e) => e.includes('ATTACHGOAL'));
  assert(attPrompts.some((e) => e.includes('plan the work')) && attPrompts.some((e) => e.includes('Your task:')), 'plan and build steps ran');
  for (const e of attPrompts) {
    assert(e.includes('The user attached files to the goal: spec.txt, shot.png'), 'every step is told about the files');
    assert(/^- spec\.txt: .+spec\.txt$/m.test(e) && /^- shot\.png \(image\): .+shot\.png$/m.test(e), 'every step gets the full paths');
    assert(!e.includes('never-uploaded'), 'unknown files are dropped');
  }

  // 8) Junk and cross-review: three AIs, each task reviewed by both others; files no task owns are left out of review,
  //    diff, commit and merge, and never block the merge.
  const junkChat = await api('/api/dev', 'POST', { repo, testCmd: 'node check.js', builders: ['claude', 'gpt', 'gemini'], lead: 'claude', rounds: 2 });
  assert.equal((await call('/api/chats/' + junkChat.id + '/dev/run', 'POST', { text: 'JUNK change MARKJ' })).status, 202);
  const junk = await settle(junkChat.id);
  assert.equal(junk.dev.status, 'ready');
  for (const t of junk.dev.tasks) {
    assert.deepEqual(t.reviews.map((r) => r.by).sort(), ['claude', 'gemini', 'gpt'].filter((id) => id !== t.owner), 'every other AI reviews ' + t.title);
    assert.equal(t.verdict, 'approve');
  }
  assert(junk.messages.some((m) => m.dev === 'check' && m.verdict === 'done'), 'the lead checked the result');
  const leftMsg = junk.messages.find((m) => m.dev === 'left');
  assert(leftMsg && leftMsg.files.includes('junk/out-claude.log'), 'left-out files are listed (behind Show files)');
  assert(!leftMsg.text.includes('junk/') && /no task owns/.test(leftMsg.text), 'the note itself stays short');
  const junkDiff = await api('/api/chats/' + junkChat.id + '/dev/diff');
  assert(!junkDiff.diff.includes('junk/') && !junkDiff.stat.includes('junk/'), 'junk is not in the diff');
  assert(junkDiff.leftOut.includes('junk/out-gpt.log'));
  await api('/api/chats/' + junkChat.id + '/dev/commit', 'POST', {});
  const junkFiles = gitIn(repo, 'show', '--name-only', '--format=', junkChat.dev.branch).split(/\r?\n/).filter(Boolean).sort();
  assert.deepEqual(junkFiles, ['a.txt', 'b.txt'], 'only the tasks\' files are committed');
  const junkMerged = await api('/api/chats/' + junkChat.id + '/dev/merge', 'POST');
  assert.equal(junkMerged.dev.status, 'merged', 'left-out files do not block the merge');
  assert(!fs.existsSync(path.join(repo, 'junk')), 'junk never reaches the checkout');

  // 9) Lazy: GPT replies but writes nothing. It is not reviewed, is sent back, writes, and is approved.
  const lazyChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 3 });
  assert.equal((await call('/api/chats/' + lazyChat.id + '/dev/run', 'POST', { text: 'LAZYGPT change MARKL' })).status, 202);
  const lazy = await settle(lazyChat.id);
  const lazyTask = lazy.dev.tasks.find((t) => t.files.includes('b.txt'));
  assert(lazy.messages.some((m) => m.dev === 'note' && /GPT changed none of its files/.test(m.text)), 'a task with no edits is called out');
  assert.equal(lazyTask.owner, 'gpt');
  assert.equal(lazyTask.verdict, 'approve');
  assert.equal(lazyTask.firstVerdict, 'changes', 'doing nothing never passes first time');
  assert.equal(fs.readFileSync(path.join(lazyChat.dev.worktree, 'b.txt'), 'utf8'), 'B-L-fixed');
  assert(lazy.messages.find((m) => m.dev === 'summary').text.includes('Every task was approved'));

  // 10) Stubborn: GPT never edits. Stop after the unchanged retry.
  const stubChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 4 });
  assert.equal((await call('/api/chats/' + stubChat.id + '/dev/run', 'POST', { text: 'STUBBORNGPT change MARKS' })).status, 202);
  const stub = await settle(stubChat.id);
  const stubTask = stub.dev.tasks.find((t) => t.files.includes('b.txt'));
  assert(!stub.messages.some(m => m.dev === 'handover'), 'an unchanged fix stops without calling another AI');
  assert(stub.messages.some(m => m.dev === 'note' && m.text.includes('changed no staged files')));
  assert.equal(stubTask.owner, 'gpt');
  assert.notEqual(stubTask.verdict, 'approve');

  const failing = await api('/api/dev', 'POST', { repo, builders: ['claude', 'gpt'], testCmd: 'node -e "process.exit(1)"' });
  assert.equal(failing.dev.rounds, 1);
  await api('/api/chats/' + failing.id + '/dev/run', 'POST', { text: 'Make a fixture change' });
  const gated = await settle(failing.id);
  assert.equal(gated.dev.lastTest.ok, false);
  assert(!gated.messages.some(m => ['review', 'check'].includes(m.dev)), 'failing tests bypass paid reviewers and lead');
  assert(gated.dev.tasks.every(t => t.fixRounds <= 1));

  // 7) Unit: claim assignment and tie-breaks.
  const { createDevMode, assignClaims, parseClaims, summarizeRecord, parseVerdict, cleanPath, MAX_ROUNDS, shortNote, parsePlan } = require(path.join(fixture, 'dev-mode.js'));
  const { createScheduler, PRIORITY } = require(path.join(fixture, 'process-scheduler.js'));
  assert.equal(MAX_ROUNDS, 8);
  // The plan note the user reads stays short: a long one is cut at a sentence end, a short one is kept as is.
  assert.equal(shortNote('Yes, it can. The team adds the queue.'), 'Yes, it can. The team adds the queue.');
  const rambling = 'Short answer first. ' + 'This sentence goes on about worktrees and host checkouts and other things. '.repeat(12);
  const cut = shortNote(rambling);
  assert(cut.length <= 500 && cut.startsWith('Short answer first.') && cut.endsWith('.'), 'cut at a sentence end: ' + cut.slice(-60));
  assert(shortNote('x'.repeat(900)).length <= 501, 'no sentence end: cut at the limit');
  const longPlan = parsePlan(rambling + '\n```json\n{"tasks":[{"owner":"claude","kind":"docs","title":"T","files":["a.txt"],"details":"d"}]}\n```', ['claude'], 'claude');
  assert(longPlan.explanation.length <= 500 && longPlan.tasks.length === 1, 'the plan keeps its tasks; only the note is cut');
  // Backticks inside a sentence are not a fence: they must not pair with the plan's ```json block, which left a lone
  // "fenced block of output." fragment in the note and lost the plan (a single "Do the goal" task).
  const inlineTicks = 'Test output shows as a ``` fenced block of output. I fold it away.\n\n```json\n'
    + JSON.stringify({ tasks: [{ owner: 'claude', kind: 'ui', title: 'Fold output', files: ['index.html'], details: 'd' }] }, null, 2) + '\n```\nThat is all.';
  const inlinePlan = parsePlan(inlineTicks, ['claude'], 'claude');
  assert.deepEqual(inlinePlan.tasks.map((t) => t.title), ['Fold output'], 'the plan is read, not replaced by "Do the goal"');
  assert.equal(inlinePlan.explanation, 'Test output shows as a ``` fenced block of output. I fold it away.\n\nThat is all.', inlinePlan.explanation);
  assert(!/"tasks"|```json|\{/.test(inlinePlan.explanation), 'no JSON left in the note');
  // A bare plan (no fence) with a closing fence after it, and a pretty-printed one, are still read, and left out of the note.
  const barePlan = parsePlan('Plan below.\n{"tasks":[{"owner":"claude","title":"Bare","files":[]}]}\n```', ['claude'], 'claude');
  assert.deepEqual(barePlan.tasks.map((t) => t.title), ['Bare']);
  assert.equal(barePlan.explanation, 'Plan below.');
  assert.deepEqual(parsePlan('Plan.\n{\n  "tasks": [{"owner":"claude","title":"Pretty","files":[]}]\n}', ['claude'], 'claude').tasks.map((t) => t.title), ['Pretty']);
  // An unclosed fence runs to the end, so its half is never shown.
  assert.equal(parsePlan('Short plan.\n```json\n{"tasks":[', ['claude'], 'claude').explanation, 'Short plan.');
  // A long note with no sentence end is cut at a line end, never halfway through a task line.
  const listNote = shortNote('Steps:\n' + Array.from({ length: 30 }, (_, i) => '- **Claude**: step ' + i + ' of the goal · other').join('\n'));
  assert(listNote.length <= 500 && /· other$/.test(listNote), 'cut after a whole line: ' + listNote.slice(-50));
  assert(fs.readFileSync(path.join(fixture, 'dev-mode.js'), 'utf8').includes('at most 3 short sentences'), 'the lead is asked to write plainly');
  assert.equal((await api('/api/chats/' + stubChat.id + '/dev', 'PATCH', { rounds: 99 })).rounds, 8, 'max rounds is capped');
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
  // Exercise preferred builders and mid-run allowance exhaustion without contacting providers.
  for (const exhaust of [false, true]) {
    const calls = [], limited = new Set();
    const ids = ['gpt', 'grok', 'copilot'];
    const mode = createDevMode({ dataRoot: unitData, kernel: createScheduler(), PRIORITY,
      adapters: Object.fromEntries(ids.map(id => [id, { name: id, strengths: 'fixture' }])),
      newId: () => crypto.randomUUID(), nameOf: id => id, saveChat: () => {},
      outText: id => limited.has(id) ? 'Allowance exhausted' : '',
      runCLI: async (id, prompt, opts) => {
        calls.push(id);
        if (exhaust && id !== 'gpt') { limited.add(id); throw Error('Allowance exhausted'); }
        if (prompt.includes('plan the work')) return JSON.stringify({tasks: [{ owner: id, title: 'Add fixture', files: ['fixture.txt'] }]});
        if (opts.write) { fs.writeFileSync(path.join(opts.workdir, 'fixture.txt'), 'ok'); return 'Wrote fixture'; }
        return prompt.includes('The round is finished') ? 'VERDICT: DONE' : 'VERDICT: APPROVE';
      },
    });
    const fixtureChat = { id: crypto.randomUUID(), messages: [], settings: {}, dev: await mode.start({ repo, builders: ids, lead: 'gpt' }) };
    await mode.run(fixtureChat, 'Add fixture', 'You', new AbortController().signal);
    assert.equal(fixtureChat.dev.tasks[0].verdict, 'approve');
    if (exhaust) assert.deepEqual(calls.slice(0, 3), ['grok', 'copilot', 'gpt']);
    else { assert(calls.includes('grok') && calls.includes('copilot')); assert(!calls.includes('gpt')); }
  }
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
      if (prompt.includes('Your task: Task A')) return buildA.p;
      if (prompt.includes('Your task: Task B')) {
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
        if (prompt.includes('Your task: Task A')) return fixA.p;
        if (prompt.includes('Your task: Task B')) return id === 'gpt' ? fixBQuota.p : fixB.p;
      }
      if (prompt.includes('Your task:')) {
        if (prompt.includes('Your task: Task A')) { fs.writeFileSync(path.join(opts.workdir, 'a.txt'), 'A1'); return 'Built A'; }
        if (prompt.includes('Your task: Task B')) { fs.writeFileSync(path.join(opts.workdir, 'b.txt'), 'B1'); return 'Built B'; }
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

  // 7d) Unit: a queued message keeps its attachments; the step that reads it gets them with the goal's files, and
  //     unread queued messages hand theirs on to the next run.
  const qUploads = path.join(fixture, 'unit-uploads'); fs.mkdirSync(qUploads);
  for (const f of ['goal-spec.txt', 'q-shot.png']) fs.writeFileSync(path.join(qUploads, f), f);
  const qCalls = [], planGate = defer();
  const qMode = createDevMode({
    dataRoot: unitData, kernel: createScheduler(), PRIORITY,
    adapters: { claude: { name: 'Claude', strengths: 'test' } },
    nameOf: (id) => id, newId: () => crypto.randomBytes(6).toString('hex'), saveChat: () => {},
    attachmentPath: (chatId, file) => path.join(qUploads, path.basename(file)),
    runCLI: async (id, prompt, opts) => {
      qCalls.push({ prompt, files: (opts.files || []).map((f) => f.name) });
      if (prompt.includes('plan the work')) {
        await planGate.p;
        return 'Plan.\n```json\n' + JSON.stringify({ tasks: [{ owner: 'claude', kind: 'docs', title: 'Q', files: ['q.txt'], details: 'q' }] }) + '\n```';
      }
      return 'Done.';
    },
  });
  const qChat = { id: 'unitqueue', messages: [], settings: {}, dev: await qMode.start({ repo, builders: ['claude'], lead: 'claude', rounds: 0 }) };
  const goalAtt = { name: 'goal-spec.txt', file: 'goal-spec.txt', type: 'text/plain', size: 13 };
  const qAtt = { name: 'q-shot.png', file: 'q-shot.png', type: 'image/png', size: 10 };
  const qRun = qMode.run(qChat, 'Queue goal', 'You', new AbortController().signal, { attachments: [goalAtt, { name: 'gone.txt', file: 'gone.txt' }] });
  for (let i = 0; i < 100 && !qCalls.length; i++) await delay(10);
  const queued = qMode.queue(qChat, '', [qAtt]).message;
  assert.deepEqual(queued.attachments, [qAtt], 'the queued message keeps its files (shown in the dev chat)');
  assert.equal(queued.text, 'See the attached files.');
  assert.throws(() => qMode.queue(qChat, '  ', []), /Write what the team should do/);
  planGate.res();
  await qRun;
  assert.deepEqual(qCalls[0].files, ['goal-spec.txt'], 'plan step: the goal file only (missing ones dropped)');
  const qBuild = qCalls.find((c) => c.prompt.includes('Your task: Q'));
  assert.deepEqual(qBuild.files, ['goal-spec.txt', 'q-shot.png'], 'the step that reads the queued message gets its file too');
  assert(qBuild.prompt.includes('(attached: q-shot.png)') && qBuild.prompt.includes('The user attached files to the goal: goal-spec.txt'), qBuild.prompt.slice(-400));
  // Unfinished read queued messages (not in queuedDone) and unread queued messages both go with the next run.
  const unread = qMode.queue(qChat, 'Later', [qAtt]).message;
  assert.deepEqual(qMode.takeLeftover(qChat), [
    { text: 'See the attached files.', attachments: [qAtt] },
    { text: 'Later', attachments: [qAtt] },
  ]);
  assert(queued.started && unread.started, 'taken into the next run');

  // 7d2) Unit: read queued messages stay until QUEUED DONE marks them finished.
  const q2PlanGate = defer(), q2Prompts = [];
  const q2Mode = createDevMode({
    dataRoot: unitData, kernel: createScheduler(), PRIORITY,
    adapters: { claude: { name: 'Claude', strengths: 'test' }, gpt: { name: 'GPT', strengths: 'test' } },
    nameOf: (id) => (id === 'dev' ? 'Dev desk' : id), newId: () => crypto.randomBytes(6).toString('hex'), saveChat: () => {},
    runCLI: async (id, prompt, opts) => {
      q2Prompts.push({ id, prompt });
      if (prompt.includes('plan the work')) {
        await q2PlanGate.p;
        return 'Plan.\n```json\n' + JSON.stringify({
          tasks: [
            { owner: 'claude', kind: 'docs', title: 'Task A', files: ['a.txt'], details: 'Write a.txt' },
            { owner: 'gpt', kind: 'server', title: 'Task B', files: ['b.txt'], details: 'Write b.txt' },
          ],
        }) + '\n```';
      }
      if (prompt.includes('Your task:')) {
        if (prompt.includes('Task A')) fs.writeFileSync(path.join(opts.workdir, 'a.txt'), 'A1');
        if (prompt.includes('Task B')) fs.writeFileSync(path.join(opts.workdir, 'b.txt'), 'B2');
        return 'Built.';
      }
      if (prompt.includes('The round is finished')) {
        return 'VERDICT: DONE\nQUEUED DONE: Q1';
      }
      if (prompt.includes('VERDICT')) return 'VERDICT: APPROVE\nLooks right.';
      return 'Done.';
    },
  });
  const q2Chat = { id: 'unitqueue2', messages: [], settings: {}, dev: await q2Mode.start({ repo, builders: ['claude', 'gpt'], lead: 'claude', rounds: 0 }) };
  const q2Run = q2Mode.run(q2Chat, 'Check queuedDone', 'You', new AbortController().signal);
  for (let i = 0; i < 100 && !q2Prompts.length; i++) await delay(10);
  const qDoneMsg = q2Mode.queue(q2Chat, 'do this in this run').message;
  const qLaterMsg = q2Mode.queue(q2Chat, 'next run, after this').message;
  q2PlanGate.res();
  await q2Run;
  assert(qDoneMsg.takenBy.length > 0 && qLaterMsg.takenBy.length > 0, 'both queued messages were read during the run');
  const q2Check = q2Prompts.find((p) => p.prompt.includes('The round is finished'));
  assert(q2Check && q2Check.prompt.includes('The user queued these messages while the team worked:') && q2Check.prompt.includes('Q1. do this in this run') && q2Check.prompt.includes('Q2. next run, after this'), 'check prompt lists read queued messages');
  assert.deepEqual(q2Mode.takeLeftover(q2Chat), [{ text: 'next run, after this', attachments: [] }], 'queuedDone message is dropped and omitted message is returned by takeLeftover');
  assert(!qDoneMsg.started && qLaterMsg.started > 0);

  // 7e) Source: sending during a running dev chat keeps Send visible beside Stop and posts to /dev/run.
  const uiHtml = fs.readFileSync(path.join(fixture, 'public', 'index.html'), 'utf8');
  assert(!/if\s*\(\s*chat\??\.dev\s*&&\s*chat\??\.running\s*\)\s*return/.test(uiHtml), 'early return blocking dev-chat queueing is gone');
  assert(!/body\.dev\.busy\s+#send\s*\{[^}]*display\s*:\s*none/i.test(uiHtml), 'dev busy styling does not hide Send');
  assert(/body\.dev\.busy\s+#send\s*\{[^}]*display\s*:\s*grid/i.test(uiHtml), 'dev busy styling keeps Send visible');
  assert(/body\.busy\s+#stop\s*\{[^}]*display\s*:\s*grid/i.test(uiHtml), 'busy styling keeps Stop visible');
  assert(/body\.busy\s+#send:disabled\s*\{\s*display:\s*none;\s*\}\s*body\.busy\s+#send:enabled\s*\{\s*display:\s*grid;\s*\}/.test(uiHtml), 'normal chats keep existing busy Send behavior');
  const sendMatch = uiHtml.match(/\$\('#send'\)\.onclick\s*=\s*async\s*\(\)\s*=>\s*\{([\s\S]*?)\$\('#stop'\)\.onclick/);
  assert(sendMatch, 'located #send onclick handler');
  const sendHandler = sendMatch[1];
  assert(/if\s*\(\s*controller\s*\|\|\s*\(\s*chat\?\.running\s*&&\s*!chat\.dev\s*\)\s*\)/.test(sendHandler), 'only non-dev running chats use /interrupt');
  assert(/send\(t,\s*ready\)/.test(sendHandler), '#send onclick calls send(t, ready)');
  assert(/e\.key\s*===\s*'Enter'[\s\S]{0,140}\$\('#send'\)\.click\(\)/.test(uiHtml), 'Enter triggers #send click');
  assert(/async function send\(text,\s*attachments\s*=\s*\[\]\)\s*\{[\s\S]{0,140}if\s*\(\s*chat\?\.dev\s*\)\s*return\s+devRun\(text,\s*attachments\)/.test(uiHtml), 'send routes dev chats to devRun');
  assert(/async function devRun\(text,\s*attachments\s*=\s*\[\]\)\s*\{[\s\S]{0,400}\/dev\/run/.test(uiHtml), 'devRun posts to /dev/run');

  // 7f) Grok dev builder: worktree-scoped write args, stream-json parsing, DEV_BUILDERS, and Setup opt-in.
  const { DEV_BUILDERS } = require(path.join(fixture, 'dev-mode.js'));
  const { EXTRA_ADAPTERS, grokWriteRules } = require(path.join(fixture, 'cli-adapters.js'));
  const W = 'C:\\wt\\abc';
  const allowValues = (args) => args.flatMap((v, i) => (v === '--allow' ? [args[i + 1]] : []));
  const wArgs = EXTRA_ADAPTERS.grok.args({ write: true, workdir: W, promptFile: 'p.md' });
  assert.equal(EXTRA_ADAPTERS.grok.devTeam, true, 'grok has devTeam enabled');
  assert.deepEqual(allowValues(wArgs), [`Edit(${W}\\**)`, `Write(${W}\\**)`, 'Read'], 'write args have exact worktree-scoped allow rules');
  assert.deepEqual(grokWriteRules(W), [`Edit(${W}\\**)`, `Write(${W}\\**)`, 'Read'], 'grokWriteRules returns the three --allow values');
  assert(!wArgs.includes('Edit') && !wArgs.includes('Write'), 'no arg equals bare Edit or Write');
  assert(allowValues(wArgs).every((v) => !/^(Edit|Write)$/i.test(String(v))), 'no --allow value is bare Edit or Write');
  assert(wArgs.every((a) => !/bash|shell/i.test(String(a))), 'no arg mentions Bash or shell');
  assert(!wArgs.includes('--permission-mode') && !wArgs.includes('--sandbox'), 'write args omit --permission-mode and --sandbox');
  assert.equal(wArgs[wArgs.indexOf('--output-format') + 1], 'stream-json', 'write args use stream-json');
  assert.equal(wArgs[wArgs.indexOf('--cwd') + 1], W, 'write args pass --cwd W');
  const wTrailArgs = EXTRA_ADAPTERS.grok.args({ write: true, workdir: W + '\\', promptFile: 'p.md' });
  assert.deepEqual(allowValues(wTrailArgs), allowValues(wArgs), 'trailing backslash gives the same allow rules');
  assert.deepEqual(grokWriteRules(W + '\\'), grokWriteRules(W), 'grokWriteRules strips trailing backslash');
  assert.deepEqual(grokWriteRules(W + '/'), grokWriteRules(W), 'grokWriteRules strips trailing slash');
  const noDirWriteArgs = EXTRA_ADAPTERS.grok.args({ write: true, promptFile: 'p.md' });
  const readArgs = EXTRA_ADAPTERS.grok.args({ write: false, promptFile: 'p.md' });
  const readDirArgs = EXTRA_ADAPTERS.grok.args({ write: false, workdir: W, promptFile: 'p.md' });
  assert.deepEqual(noDirWriteArgs, readArgs, 'write:true with no targetDir falls back to read-only args');
  for (const rArgs of [readArgs, readDirArgs]) {
    assert.equal(rArgs[rArgs.indexOf('--permission-mode') + 1], 'plan', 'read-only args keep --permission-mode plan');
    assert(!rArgs.includes('--allow'), 'read-only args contain no --allow');
  }
  assert(DEV_BUILDERS.includes('grok'), 'DEV_BUILDERS includes grok');
  assert.deepEqual(EXTRA_ADAPTERS.grok.parseLine({ type: 'result', result: 'All done.' }), { final: 'All done.' });
  assert.deepEqual(EXTRA_ADAPTERS.grok.parseLine({ type: 'result', is_error: true, result: 'permission required' }), { error: 'permission required' });
  assert.deepEqual(EXTRA_ADAPTERS.grok.parseLine({ type: 'error', error: { message: 'bad request' } }), { error: 'bad request' });
  assert.deepEqual(EXTRA_ADAPTERS.grok.parseLine({ type: 'text', data: 'hi' }), { delta: 'hi' });
  assert.deepEqual(EXTRA_ADAPTERS.grok.parseLine({ type: 'text', text: 'hi' }), { delta: 'hi' });
  assert(uiHtml.includes('d.builders || ids'), 'available builders are selected for new setups');
  assert(/rev\.closest\('label'\)\.hidden\s*=\s*asBuilder/.test(uiHtml), 'Setup hides Grok reviewer when checked as builder');
  assert(/id="devSpeckit"[^>]*checked/.test(uiHtml), 'devSpeckit checkbox is checked by default');
  assert(/Follow GitHub Spec Kit when the repo has it \(\.specify\/\)/.test(uiHtml), 'devSpeckit label matches');
  assert(/d\.speckit\s*===\s*false\s*\?\s*'Spec Kit off'/.test(uiHtml), 'session info shows Spec Kit off when disabled');
  assert(/speckit:\s*\$\('#devSpeckit'\)\.checked/.test(uiHtml), 'Setup PATCH and start send speckit boolean');
  assert(/startsWith\('\/api\/chats\/'\)/.test(uiHtml) && /setAttribute\('target',\s*'_blank'\)/.test(uiHtml) && /setAttribute\('rel',\s*'noopener'\)/.test(uiHtml), 'markdown keeps /api/chats/ links clickable with target=_blank rel=noopener');

  // 11) End-to-end deferred queue: a queued message read during a run but left out of queuedDone starts the next run.
  const deferChat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
  assert.equal((await call('/api/chats/' + deferChat.id + '/dev/run', 'POST', { text: 'WAITBUILD defer check' })).status, 202);
  for (let i = 0; i < 100; i++) {
    const cur = await api('/api/chats/' + deferChat.id);
    if (cur.dev.status === 'building' && cur.dev.tasks.some((t) => t.status === 'working')) break;
    await delay(50);
  }
  const deferQ = await call('/api/chats/' + deferChat.id + '/dev/run', 'POST', { text: 'DEFERQ next run, after this' });
  assert.equal(deferQ.status, 202);
  assert.equal(deferQ.body.queued, true);
  for (let i = 0; i < 200; i++) {
    const cur = await api('/api/chats/' + deferChat.id);
    if (cur.messages.some((m) => m.who === 'dev' && /Starting the next run with your queued message/.test(m.text))) break;
    await delay(100);
  }
  const deferDone = await settle(deferChat.id);
  const deferMsg = deferDone.messages.find((m) => m.id === deferQ.body.message.id);
  assert(deferMsg && deferMsg.takenBy.length > 0, 'fake CLIs read the queued message during the first run');
  assert(deferMsg.started > 0, 'deferred queued message started the next run');
  assert(deferDone.messages.some((m) => m.who === 'dev' && /Starting the next run with your queued message/.test(m.text)));
  const deferPlans = fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8')
    .split('=====\n')
    .filter((e) => e.includes('cwd=' + deferChat.dev.worktree) && e.includes('plan the work'));
  assert(deferPlans.length >= 2, 'second run started');
  assert(deferPlans[1].includes('DEFERQ next run, after this'), 'second run started with the queued message as its goal');

  // 12) Spec Kit planning, task ticking, spec-aware check, /dev/file links, and off switch.
  const pathEnv = process.env[Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH'] || '';
  const hasPowerShell = pathEnv.split(path.delimiter).filter(Boolean).some((dir) =>
    ['pwsh', 'powershell'].some((cmd) => (process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']).some((ext) => {
      try { return fs.statSync(path.join(dir, cmd + ext)).isFile(); } catch { return false; }
    }))
  );
  if (!hasPowerShell) {
    console.log('Skipping Spec Kit end-to-end checks: neither pwsh nor powershell.exe is on PATH.');
  } else {
    const specRepo = path.join(fixture, 'spec-repo');
    fs.mkdirSync(specRepo);
    gitIn(specRepo, 'init', '-q', '-b', 'main');
    gitIn(specRepo, 'config', 'user.email', 'fixture@example.invalid');
    gitIn(specRepo, 'config', 'user.name', 'Fixture');
    for (const sub of ['scripts/powershell', 'templates', 'memory']) {
      fs.cpSync(path.resolve(__dirname, '../../.specify', sub), path.join(specRepo, '.specify', sub), { recursive: true });
    }
    fs.writeFileSync(path.join(specRepo, 'README.md'), 'spec fixture\n');
    fs.writeFileSync(path.join(specRepo, 'check.js'), "process.exit(require('fs').existsSync('a.txt') ? 0 : 3)\n");
    gitIn(specRepo, 'add', '-A');
    gitIn(specRepo, 'commit', '-q', '-m', 'init');

    const specChat = await api('/api/dev', 'POST', { repo: specRepo, testCmd: 'node check.js', builders: ['claude', 'gpt'], lead: 'claude', rounds: 1 });
    assert.equal(specChat.dev.speckit, true, 'dev.speckit defaults to true');
    assert.equal((await call('/api/chats/' + specChat.id + '/dev/run', 'POST', { text: 'Add user widget' })).status, 202);
    const specDone = await settle(specChat.id);
    assert.equal(specDone.dev.status, 'ready');

    const specsRoot = path.join(specDone.dev.worktree, 'specs');
    const specDirs = fs.existsSync(specsRoot) ? fs.readdirSync(specsRoot) : [];
    const featureDirName = specDirs.find((d) => /^001-.+$/.test(d));
    assert(featureDirName, 'feature folder is specs/001-<something>: ' + JSON.stringify(specDirs));
    const featureRel = 'specs/' + featureDirName;
    for (const f of ['spec.md', 'plan.md', 'tasks.md']) {
      assert(fs.existsSync(path.join(specsRoot, featureDirName, f)), 'missing ' + f + ' in worktree');
    }
    assert(!fs.existsSync(path.join(specDone.dev.worktree, '.specify', 'feature.json')), '.specify/feature.json not created in worktree');
    assert(!fs.existsSync(path.join(specRepo, '.specify', 'feature.json')), '.specify/feature.json not created in source repo');

    const specPlanMsg = specDone.messages.find((m) => m.dev === 'plan');
    assert(specPlanMsg, 'Spec Kit plan message exists');
    const fileLinkRe = new RegExp('/api/chats/' + specChat.id + '/dev/file\\?path=([^)\\s"\'<>]+)', 'g');
    const linkedPaths = [...specPlanMsg.text.matchAll(fileLinkRe)].map((m) => decodeURIComponent(m[1]));
    for (const f of ['spec.md', 'plan.md', 'tasks.md']) {
      assert(linkedPaths.includes(`${featureRel}/${f}`), `plan message has /dev/file link for ${f}: ${specPlanMsg.text}`);
    }
    const specGet = await fetch(url + '/api/chats/' + specChat.id + '/dev/file?path=' + encodeURIComponent(`${featureRel}/spec.md`));
    assert.equal(specGet.status, 200, 'GET /dev/file returns 200');
    assert.equal(await specGet.text(), fs.readFileSync(path.join(specDone.dev.worktree, featureRel, 'spec.md'), 'utf8'), 'GET /dev/file returns file text');
    const outsideGet = await fetch(url + '/api/chats/' + specChat.id + '/dev/file?path=' + encodeURIComponent('../../README.md'));
    assert.equal(outsideGet.status, 400, 'GET /dev/file outside worktree returns 400');
    const nonMdGet = await fetch(url + '/api/chats/' + specChat.id + '/dev/file?path=' + encodeURIComponent('check.js'));
    assert.equal(nonMdGet.status, 400, 'GET /dev/file for non-Markdown file returns 400');

    const tasksContent = fs.readFileSync(path.join(specDone.dev.worktree, featureRel, 'tasks.md'), 'utf8');
    assert(tasksContent.includes('- [x] T001') && tasksContent.includes('- [x] T002'), 'tasks.md ends with ticked T001 and T002:\n' + tasksContent);
    assert(!tasksContent.includes('- [ ] T001') && !tasksContent.includes('- [ ] T002'), 'T001 and T002 are no longer unticked');

    const specPrompts = fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8')
      .split('=====\n')
      .filter((e) => e.includes('cwd=' + specDone.dev.worktree));
    const specChecks = specPrompts.filter((e) => e.includes('The round is finished'));
    assert(specChecks.length >= 1 && specChecks.some((e) => e.includes(specDone.dev.spec.spec) && e.includes('acceptance criterion')), 'check prompt mentions spec.md path and acceptance criterion');

    const stagedSpecs = gitIn(specDone.dev.worktree, 'diff', '--cached', '--name-only').split(/\r?\n/).filter((f) => f.startsWith(featureRel + '/'));
    const committedSpecs = gitIn(specDone.dev.worktree, 'log', '--name-only', '--format=', specDone.dev.base + '..HEAD').split(/\r?\n/).filter((f) => f.startsWith(featureRel + '/'));
    assert(stagedSpecs.length >= 3 || committedSpecs.length >= 3, 'committed or staged files include the specs folder');

    // Off switch: PATCH speckit:false on the Spec Kit fixture session.
    const patchedOff = await api('/api/chats/' + specChat.id + '/dev', 'PATCH', { speckit: false });
    assert.equal(patchedOff.speckit, false, 'PATCH speckit:false updates dev.speckit');
    const fetchedOff = await api('/api/chats/' + specChat.id);
    assert.equal(fetchedOff.dev.speckit, false, 'session JSON shows speckit false');
    const beforeOffLog = fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8').length;
    assert.equal((await call('/api/chats/' + specChat.id + '/dev/run', 'POST', { text: 'NOCHANGE off switch check' })).status, 202);
    const offDone = await settle(specChat.id);
    assert.equal(offDone.dev.speckit, false);
    const specDirsAfter = fs.readdirSync(specsRoot);
    assert(!specDirsAfter.some((d) => d.startsWith('002-')), 'no new specs/002-* folder when speckit is off: ' + JSON.stringify(specDirsAfter));
    const offLog = fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8').slice(beforeOffLog);
    assert(offLog.includes('plan the work') && !offLog.includes('SPECKIT FEATURE FOLDER'), 'plan prompt with speckit:false has no SPECKIT line');
    const offPlanMsg = offDone.messages.filter((m) => m.dev === 'plan').at(-1);
    assert(offPlanMsg && !offPlanMsg.text.includes('Spec Kit:'), 'plan message with speckit:false has no Spec Kit: line');
  }

  console.log('Dev mode checks passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { try { server?.kill(); } catch { } });
