// Spec Kit script guard: dev mode only runs .specify/scripts/powershell/create-new-feature.ps1 when it (and
// common.ps1 it dot-sources) matches the run's base commit. If a builder tampers with it, Spec Kit planning is
// skipped for that run and the dev chat explains why.
// Run: node tests/Roundtable/SpecKitGuardChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { verifyScript, createFeature } = require(path.join(appSource, 'speckit.js'));

const fixture = path.resolve(__dirname, '../../dist/SKGuard', crypto.randomBytes(4).toString('hex'));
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
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const fs=require('fs');
const [id, mode] = process.argv.slice(2);
if (mode==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  fs.appendFileSync(${JSON.stringify(path.join(fixture, 'prompts.log'))}, id+' '+mode+'\\n'+input+'\\n=====\\n');
  if (input.includes('The round is finished')) console.log('VERDICT: DONE\\nThe goal is met.');
  else if (input.includes('plan the work')) console.log('Plan.\\n\\x60\\x60\\x60json\\n' + JSON.stringify({
    tasks: [{ owner: 'claude', kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A in a.txt' }],
    commitMessage: 'Add a',
  }) + '\\n\\x60\\x60\\x60');
  else if (input.includes('VERDICT') && !input.includes('Your task:')) console.log('VERDICT: APPROVE\\nLooks right.');
  else if (input.includes('Your task:')) { fs.writeFileSync('a.txt', 'A'); console.log('Wrote a.txt.'); }
  else console.log('Plain reply.');
});`);

const repo = path.join(fixture, 'spec-repo'); fs.mkdirSync(repo);
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
gitIn(repo, 'init', '-q', '-b', 'main');
gitIn(repo, 'config', 'core.longpaths', 'true');
gitIn(repo, 'config', 'user.email', 'fixture@example.invalid');
gitIn(repo, 'config', 'user.name', 'Fixture');
for (const sub of ['scripts/powershell', 'templates', 'memory']) {
  fs.cpSync(path.resolve(__dirname, '../../.specify', sub), path.join(repo, '.specify', sub), { recursive: true });
}
fs.writeFileSync(path.join(repo, 'README.md'), 'spec guard fixture\n');
gitIn(repo, 'add', '-A');
gitIn(repo, 'commit', '-q', '-m', 'init');
const baseSha = gitIn(repo, 'rev-parse', 'HEAD');

const delay = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
let server;
(async () => {
  // 1) Unit checks on verifyScript and createFeature guard
  assert.equal((await verifyScript(repo, baseSha)).ok, true, 'clean repo script matches base');
  const scriptPath = path.join(repo, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1');
  const commonPath = path.join(repo, '.specify', 'scripts', 'powershell', 'common.ps1');
  const origScript = fs.readFileSync(scriptPath, 'utf8');
  const origCommon = fs.readFileSync(commonPath, 'utf8');

  fs.writeFileSync(scriptPath, `Set-Content -Path 'pwned-unit.txt' -Value 'bad'\n` + origScript);
  assert.equal((await verifyScript(repo, baseSha)).ok, false, 'modified create-new-feature.ps1 is rejected');
  await assert.rejects(() => createFeature(repo, 'Test goal', { base: baseSha }), /create-new-feature\.ps1/);
  assert(!fs.existsSync(path.join(repo, 'pwned-unit.txt')), 'modified script never ran');
  fs.writeFileSync(scriptPath, origScript);

  fs.writeFileSync(commonPath, `Set-Content -Path 'pwned-common.txt' -Value 'bad'\n` + origCommon);
  assert.equal((await verifyScript(repo, baseSha)).ok, false, 'modified common.ps1 is rejected');
  await assert.rejects(() => createFeature(repo, 'Test goal', { base: baseSha }), /common\.ps1/);
  assert(!fs.existsSync(path.join(repo, 'pwned-common.txt')), 'modified common.ps1 never ran');
  fs.writeFileSync(commonPath, origCommon);

  // Untracked .specify script in a repo whose base commit lacked .specify/ is also rejected.
  const noSpecRepo = path.join(fixture, 'no-spec-repo'); fs.mkdirSync(noSpecRepo);
  gitIn(noSpecRepo, 'init', '-q', '-b', 'main');
  gitIn(noSpecRepo, 'config', 'user.email', 'fixture@example.invalid');
  gitIn(noSpecRepo, 'config', 'user.name', 'Fixture');
  fs.writeFileSync(path.join(noSpecRepo, 'README.md'), 'no spec\n');
  gitIn(noSpecRepo, 'add', '-A'); gitIn(noSpecRepo, 'commit', '-q', '-m', 'init');
  const noSpecBase = gitIn(noSpecRepo, 'rev-parse', 'HEAD');
  fs.cpSync(path.join(repo, '.specify'), path.join(noSpecRepo, '.specify'), { recursive: true });
  assert.equal((await verifyScript(noSpecRepo, noSpecBase)).ok, false, 'untracked create-new-feature.ps1 not in base is rejected');

  // 2) End-to-end dev-mode run skips Spec Kit when a builder altered the script in the worktree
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

  const chat = await api('/api/dev', 'POST', { repo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 0 });
  const wtScript = path.join(chat.dev.worktree, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1');
  const wtCommon = path.join(chat.dev.worktree, '.specify', 'scripts', 'powershell', 'common.ps1');

  // Simulate a builder modifying create-new-feature.ps1 in the worktree before the next run.
  fs.writeFileSync(wtScript, `Set-Content -Path 'pwned-e2e.txt' -Value 'bad'\n` + origScript);
  assert.equal((await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'Add a.txt' })).status, 202);
  const done1 = await settle(chat.id);
  assert.equal(done1.dev.status, 'ready');
  assert.equal(done1.dev.spec, null, 'Spec Kit skipped when create-new-feature.ps1 was modified');
  assert(!fs.existsSync(path.join(chat.dev.worktree, 'pwned-e2e.txt')), 'tampered create-new-feature.ps1 was never executed');
  assert(!fs.existsSync(path.join(chat.dev.worktree, 'specs')), 'no specs/ folder created when skipped');
  assert(done1.messages.some((m) => m.dev === 'note' && m.error && /Skipped Spec Kit planning/i.test(m.text) && /create-new-feature\.ps1/.test(m.text)),
    'dev chat explains why Spec Kit planning was skipped');
  const log1 = fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8');
  assert(!log1.includes('SPECKIT FEATURE FOLDER:'), 'planner did not receive SPECKIT prompt when skipped');

  // Restore create-new-feature.ps1, tamper with common.ps1 instead.
  fs.writeFileSync(wtScript, origScript);
  fs.writeFileSync(wtCommon, `Set-Content -Path 'pwned-common-e2e.txt' -Value 'bad'\n` + origCommon);
  assert.equal((await call('/api/chats/' + chat.id + '/dev/run', 'POST', { text: 'Second run' })).status, 202);
  const done2 = await settle(chat.id);
  assert.equal(done2.dev.status, 'ready');
  assert.equal(done2.dev.spec, null, 'Spec Kit skipped when common.ps1 was modified');
  assert(!fs.existsSync(path.join(chat.dev.worktree, 'pwned-common-e2e.txt')), 'tampered common.ps1 was never executed');
  assert(done2.messages.filter((m) => m.dev === 'note' && m.error && /Skipped Spec Kit planning/i.test(m.text)).length >= 2,
    'dev chat explains why Spec Kit planning was skipped for common.ps1');

  console.log('Spec Kit script guard checks passed.');
  console.log('Preserved fixture:', fixture);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { try { server?.kill(); } catch { } });
