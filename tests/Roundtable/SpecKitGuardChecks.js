// Spec Kit script guard: dev mode only runs .specify/scripts/powershell/create-new-feature.ps1 when it existed
// in the run's base commit and the entire .specify/scripts/ subtree matches that base. If anything there
// differs (edits, additions, deletions, renames, staged/committed/untracked/ignored), Spec Kit planning is
// skipped for that run and the dev chat explains why.
// Run: node tests/Roundtable/SpecKitGuardChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { verifyScript, createFeature } = require(path.join(appSource, 'speckit.js'));

const isTraceProbe = process.argv[2] === '--trace-probe';
const fixture = isTraceProbe ? fs.mkdtempSync(path.join(path.resolve(process.argv[3]), "probe-")) : path.resolve(__dirname, '../../dist/SKGuard', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const ceilingDir = fs.realpathSync(fixture);
const data = path.join(fixture, 'data');
const home = path.join(fixture, 'home'); fs.mkdirSync(home, { recursive: true });
const appdata = path.join(fixture, 'appdata');
const localappdata = path.join(fixture, 'localappdata');
const gitConfig = path.join(fixture, 'gitconfig'); fs.writeFileSync(gitConfig, '');
const bin = path.join(fixture, 'bin');
const temp = path.join(fixture, 'temp'); fs.mkdirSync(temp, { recursive: true });
const win = process.platform === 'win32';
const promptsLogPath = path.join(fixture, 'prompts.log');
if (!isTraceProbe) {
  fs.mkdirSync(data);
  fs.mkdirSync(appdata);
  fs.mkdirSync(localappdata);
  for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js') && name !== 'adapters.js') fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
  fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
  fs.mkdirSync(bin);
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
  fs.appendFileSync(${JSON.stringify(promptsLogPath)}, id+' '+mode+'\\n'+input+'\\n=====\\n');
  if (input.includes('The round is finished')) console.log('VERDICT: DONE\\nThe goal is met.');
  else if (input.includes('plan the work')) console.log('Plan.\\n\\x60\\x60\\x60json\\n' + JSON.stringify({
    tasks: [{ owner: 'claude', kind: 'docs', title: 'Write A', files: ['a.txt'], details: 'Put A in a.txt' }],
    commitMessage: 'Add a',
  }) + '\\n\\x60\\x60\\x60');
  else if (input.includes('VERDICT') && !input.includes('Your task:')) console.log('VERDICT: APPROVE\\nLooks right.');
  else if (input.includes('Your task:')) { fs.writeFileSync('a.txt', 'A'); console.log('Wrote a.txt.'); }
  else console.log('Plain reply.');
});`);
}

const STRIPPED_GIT_ENV_KEYS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CEILING_DIRECTORIES',
]);
function stripGitSetting(key) {
  return /^GIT_TRACE/i.test(key) || STRIPPED_GIT_ENV_KEYS.has(key.toUpperCase());
}
function sanitizeEnv(baseEnv, overrides = {}) {
  const clean = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!stripGitSetting(key)) clean[key] = value;
  }
  return { ...clean, ...overrides };
}
for (const key of Object.keys(process.env)) {
  if (stripGitSetting(key)) delete process.env[key];
}
assert.deepEqual(sanitizeEnv({ GIT_TRACE: 'fixture.log', GIT_TRACE2_EVENT: 'fixture.log' }), {});
const emptyTemplate = path.join(fixture, 'empty-git-template');
fs.mkdirSync(emptyTemplate);
process.env.GIT_TEMPLATE_DIR = emptyTemplate;
const gitEnv = sanitizeEnv(process.env, {
  HOME: home,
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: ceilingDir,
  TMPDIR: temp,
  TEMP: temp,
  TMP: temp,
});
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CEILING_DIRECTORIES = ceilingDir;
process.env.TMPDIR = temp;
process.env.TEMP = temp;
process.env.TMP = temp;
for (const key of STRIPPED_GIT_ENV_KEYS) {
  if (key === 'GIT_CEILING_DIRECTORIES') {
    assert.deepEqual(Object.keys(gitEnv).filter((k) => k.toUpperCase() === key), ['GIT_CEILING_DIRECTORIES']);
    assert.deepEqual(Object.keys(process.env).filter((k) => k.toUpperCase() === key), ['GIT_CEILING_DIRECTORIES']);
    assert.equal(gitEnv.GIT_CEILING_DIRECTORIES, ceilingDir, 'gitEnv pins GIT_CEILING_DIRECTORIES to fixture root');
    assert.equal(process.env.GIT_CEILING_DIRECTORIES, ceilingDir, 'process.env pins GIT_CEILING_DIRECTORIES to fixture root');
    continue;
  }
  assert(!Object.keys(gitEnv).some((k) => k.toUpperCase() === key), `gitEnv strips inherited ${key}`);
  assert(!Object.keys(process.env).some((k) => k.toUpperCase() === key), `process.env strips inherited ${key}`);
}
assert(!Object.keys(gitEnv).some((k) => /^GIT_TRACE/i.test(k)), 'gitEnv strips inherited GIT_TRACE* settings');
assert(!Object.keys(process.env).some((k) => /^GIT_TRACE/i.test(k)), 'process.env strips inherited GIT_TRACE* settings');
const samePath = (a, b) => {
  const ra = fs.realpathSync(a);
  const rb = fs.realpathSync(b);
  return win ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
};
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', windowsHide: true }).trim();

if (isTraceProbe) {
  (async () => {
    const probeRepo = path.join(fixture, 'repo');
    fs.mkdirSync(path.join(probeRepo, '.specify', 'scripts', 'powershell'), { recursive: true });
    fs.writeFileSync(path.join(probeRepo, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1'), 'Write-Output "{}"\n');
    gitIn(probeRepo, 'init', '-q', '-b', 'main');
    gitIn(probeRepo, 'config', 'user.email', 'fixture@example.invalid');
    gitIn(probeRepo, 'config', 'user.name', 'Fixture');
    gitIn(probeRepo, 'add', '-A');
    gitIn(probeRepo, 'commit', '-q', '-m', 'trace probe');
    const probeBase = gitIn(probeRepo, 'rev-parse', 'HEAD');
    const probeRes = await verifyScript(probeRepo, probeBase);
    assert.equal(probeRes.ok, true, 'trace probe verifyScript succeeds');
  })().catch((err) => { console.error(err); process.exit(1); });
  return;
}

const traceSentinel = path.join(fixture, 'git-trace-sentinel.log');
const trace2Sentinel = path.join(fixture, 'git-trace2-sentinel.log');
fs.writeFileSync(traceSentinel, '');
fs.writeFileSync(trace2Sentinel, '');
const traceProbeDir = path.join(fixture, 'trace-probe');
fs.mkdirSync(traceProbeDir);
const parentConfig = path.join(traceProbeDir, 'gitconfig');
fs.writeFileSync(parentConfig, 'parent sentinel', { flag: 'wx' });
const traceProbeRes = spawnSync(process.execPath, [__filename, '--trace-probe', traceProbeDir], {
  cwd: path.dirname(__filename),
  env: { ...process.env, GIT_TRACE: traceSentinel, GIT_TRACE2_EVENT: trace2Sentinel, GIT_TRACE_PACKET: traceSentinel },
  encoding: 'utf8',
  windowsHide: true,
});
assert.equal(fs.readFileSync(parentConfig, 'utf8'), 'parent sentinel');
assert.equal(traceProbeRes.error, undefined, 'trace probe subprocess spawns cleanly');
assert.equal(traceProbeRes.status, 0, `trace probe subprocess exited cleanly: ${traceProbeRes.stderr}`);
assert.equal(fs.readFileSync(traceSentinel, 'utf8'), '', 'inherited GIT_TRACE sentinel log receives no writes');
assert.equal(fs.readFileSync(trace2Sentinel, 'utf8'), '', 'inherited GIT_TRACE2_EVENT sentinel log receives no writes');

function initRepo(name, { withSpecKit = true, inert = false, counterFile = '' } = {}) {
  const dir = path.join(fixture, name);
  fs.mkdirSync(dir, { recursive: true });
  gitIn(dir, 'init', '-q', '-b', 'main');
  assert(samePath(gitIn(dir, 'rev-parse', '--show-toplevel'), dir), `${name} resolves toplevel inside fixture`);
  assert(samePath(path.resolve(dir, gitIn(dir, 'rev-parse', '--git-dir')), path.join(dir, '.git')), `${name} resolves .git inside fixture`);
  gitIn(dir, 'config', 'core.longpaths', 'true');
  gitIn(dir, 'config', 'user.email', 'fixture@example.invalid');
  gitIn(dir, 'config', 'user.name', 'Fixture');
  fs.writeFileSync(path.join(dir, '.gitignore'), '*.ignored\nignored-dir/\n');
  fs.writeFileSync(path.join(dir, 'README.md'), `${name} fixture\n`);
  if (withSpecKit) {
    if (inert) {
      for (const sub of ['scripts/powershell', 'templates', 'memory']) {
        fs.mkdirSync(path.join(dir, '.specify', sub), { recursive: true });
      }
      fs.writeFileSync(path.join(dir, '.specify', 'memory', 'constitution.md'), '# Constitution\n');
      for (const tpl of ['spec-template.md', 'plan-template.md', 'tasks-template.md']) {
        fs.writeFileSync(path.join(dir, '.specify', 'templates', tpl), `# ${tpl}\n`);
      }
      fs.writeFileSync(path.join(dir, '.specify', 'scripts', 'powershell', 'common.ps1'), '# inert common\n');
      fs.writeFileSync(path.join(dir, '.specify', 'scripts', 'powershell', 'markdown_sections.py'), '# inert markdown helper\ndef ok():\n    return True\n');
      const psLines = [
        'param([switch]$Json, [Parameter(ValueFromRemainingArguments=$true)][string[]]$FeatureDescription)',
        `Add-Content -LiteralPath '${counterFile.replace(/'/g, "''")}' -Value 'ran'`,
        "New-Item -ItemType Directory -Path (Join-Path $PWD 'specs/001-inert') -Force | Out-Null",
        "Set-Content -LiteralPath (Join-Path $PWD 'specs/001-inert/spec.md') -Value '# Inert'",
        `Write-Output '{"BRANCH_NAME":"001-inert","SPEC_FILE":"specs/001-inert/spec.md"}'`,
      ];
      fs.writeFileSync(path.join(dir, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1'), psLines.join('\n') + '\n');
    } else {
      for (const sub of ['scripts/powershell', 'templates', 'memory']) {
        fs.cpSync(path.resolve(__dirname, '../../.specify', sub), path.join(dir, '.specify', sub), { recursive: true });
      }
    }
  }
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-q', '-m', 'init');
  const baseSha = gitIn(dir, 'rev-parse', 'HEAD');
  assert(fs.existsSync(path.join(dir, '.git', 'index')), `${name} index exists inside fixture .git`);
  assert.equal(gitIn(dir, 'cat-file', '-t', baseSha), 'commit', `${name} committed inside fixture object store`);
  return { dir, baseSha };
}

const readCount = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean).length : 0);

const delay = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));
let server;
(async () => {
  // 1) Unit checks on verifyScript and createFeature guard
  const { dir: repo, baseSha } = initRepo('spec-repo');
  assert.equal((await verifyScript(repo, baseSha)).ok, true, 'clean repo script matches base');
  const scriptPath = path.join(repo, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1');
  const commonPath = path.join(repo, '.specify', 'scripts', 'powershell', 'common.ps1');
  const helperPath = path.join(repo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const origScript = fs.readFileSync(scriptPath, 'utf8');
  const origCommon = fs.readFileSync(commonPath, 'utf8');
  const origHelper = fs.readFileSync(helperPath, 'utf8');

  // Unrelated edits (uncommitted and committed) outside .specify/scripts/ pass verification.
  const { dir: unrelatedRepo, baseSha: unrelatedBase } = initRepo('unrelated-repo');
  fs.writeFileSync(path.join(unrelatedRepo, 'README.md'), 'unrelated working tree edit\n');
  fs.writeFileSync(path.join(unrelatedRepo, 'extra-root.txt'), 'untracked outside scripts\n');
  fs.writeFileSync(path.join(unrelatedRepo, '.specify', 'templates', 'spec-template.md'), '# edited template\n');
  assert.equal((await verifyScript(unrelatedRepo, unrelatedBase)).ok, true, 'uncommitted unrelated edits pass verification');
  gitIn(unrelatedRepo, 'add', '-A');
  gitIn(unrelatedRepo, 'commit', '-q', '-m', 'unrelated commit');
  assert.equal((await verifyScript(unrelatedRepo, unrelatedBase)).ok, true, 'committed unrelated edits pass verification');

  // Clean inert control: executes when clean, blocked when markdown_sections.py changes.
  const unitInertCounter = path.join(fixture, 'unit-inert-runs.log');
  const { dir: inertUnitRepo, baseSha: inertUnitBase } = initRepo('inert-unit-repo', { inert: true, counterFile: unitInertCounter });
  assert.equal((await verifyScript(inertUnitRepo, inertUnitBase)).ok, true, 'clean inert repo passes verification');
  const pathEnv = process.env[Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH'] || '';
  const hasPowerShell = pathEnv.split(path.delimiter).filter(Boolean).some((dir) =>
    ['pwsh', 'powershell'].some((cmd) => (win ? ['.exe', '.cmd', '.bat', ''] : ['']).some((ext) => {
      try { return fs.statSync(path.join(dir, cmd + ext)).isFile(); } catch { return false; }
    }))
  );
  if (hasPowerShell) {
    const cleanCreated = await createFeature(inertUnitRepo, 'Inert clean check', { base: inertUnitBase });
    assert.equal(cleanCreated.dir, 'specs/001-inert');
    assert.equal(readCount(unitInertCounter), 1, 'clean inert createFeature executes once');
  }
  const inertHelperPath = path.join(inertUnitRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const origInertHelper = fs.readFileSync(inertHelperPath, 'utf8');
  const beforeHelperCount = readCount(unitInertCounter);
  fs.writeFileSync(inertHelperPath, origInertHelper + '\n# helper-only edit\n');
  await assert.rejects(() => createFeature(inertUnitRepo, 'Blocked helper', { base: inertUnitBase }), /markdown_sections\.py/);
  assert.equal(readCount(unitInertCounter), beforeHelperCount, 'inert script never ran when markdown_sections.py changed');

  // Unstaged edits to entry script, common.ps1, and helper-only markdown_sections.py.
  fs.writeFileSync(scriptPath, `Set-Content -Path 'pwned-unit.txt' -Value 'bad'\n` + origScript);
  const badScript = await verifyScript(repo, baseSha);
  assert.equal(badScript.ok, false, 'modified create-new-feature.ps1 is rejected');
  assert.match(badScript.reason, /create-new-feature\.ps1/);
  await assert.rejects(() => createFeature(repo, 'Test goal', { base: baseSha }), /create-new-feature\.ps1/);
  assert(!fs.existsSync(path.join(repo, 'pwned-unit.txt')), 'modified script never ran');
  fs.writeFileSync(scriptPath, origScript);

  fs.writeFileSync(commonPath, `Set-Content -Path 'pwned-common.txt' -Value 'bad'\n` + origCommon);
  const badCommon = await verifyScript(repo, baseSha);
  assert.equal(badCommon.ok, false, 'modified common.ps1 is rejected');
  assert.match(badCommon.reason, /common\.ps1/);
  await assert.rejects(() => createFeature(repo, 'Test goal', { base: baseSha }), /common\.ps1/);
  assert(!fs.existsSync(path.join(repo, 'pwned-common.txt')), 'modified common.ps1 never ran');
  fs.writeFileSync(commonPath, origCommon);

  fs.writeFileSync(helperPath, origHelper + '\n# tampered helper\n');
  const badHelper = await verifyScript(repo, baseSha);
  assert.equal(badHelper.ok, false, 'helper-only change to markdown_sections.py is rejected');
  assert.match(badHelper.reason, /markdown_sections\.py/);
  await assert.rejects(() => createFeature(repo, 'Test goal', { base: baseSha }), /markdown_sections\.py/);
  assert(!fs.existsSync(path.join(repo, 'specs')), 'rejected helper change never creates specs/');
  fs.writeFileSync(helperPath, origHelper);

  // Nested untracked and ignored additions anywhere under .specify/scripts/.
  const { dir: nestedRepo, baseSha: nestedBase } = initRepo('nested-add-repo');
  const nestedDir = path.join(nestedRepo, '.specify', 'scripts', 'nested', 'deep');
  fs.mkdirSync(nestedDir, { recursive: true });
  fs.writeFileSync(path.join(nestedDir, 'extra.py'), 'print("extra")\n');
  const nestedRes = await verifyScript(nestedRepo, nestedBase);
  assert.equal(nestedRes.ok, false, 'nested untracked addition under .specify/scripts/ is rejected');
  assert.match(nestedRes.reason, /extra\.py/);

  const { dir: ignoredFileRepo, baseSha: ignoredFileBase } = initRepo('ignored-file-repo');
  fs.writeFileSync(path.join(ignoredFileRepo, '.specify', 'scripts', 'powershell', 'extra.ignored'), 'ignored payload\n');
  const ignoredFileRes = await verifyScript(ignoredFileRepo, ignoredFileBase);
  assert.equal(ignoredFileRes.ok, false, 'ignored file under .specify/scripts/ is rejected');
  assert.match(ignoredFileRes.reason, /extra\.ignored/);

  const { dir: ignoredDirRepo, baseSha: ignoredDirBase } = initRepo('ignored-dir-repo');
  const ignoredSubdir = path.join(ignoredDirRepo, '.specify', 'scripts', 'ignored-dir', 'deep');
  fs.mkdirSync(ignoredSubdir, { recursive: true });
  fs.writeFileSync(path.join(ignoredSubdir, 'hidden.py'), 'print("hidden")\n');
  const ignoredDirRes = await verifyScript(ignoredDirRepo, ignoredDirBase);
  assert.equal(ignoredDirRes.ok, false, 'ignored directory addition under .specify/scripts/ is rejected');
  assert.match(ignoredDirRes.reason, /ignored-dir|hidden\.py/);

  // Tracked changes: staged (including staged with reverted working tree), committed, deletion, rename.
  const { dir: stagedRepo, baseSha: stagedBase } = initRepo('staged-repo');
  const stagedHelper = path.join(stagedRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const origStagedHelper = fs.readFileSync(stagedHelper, 'utf8');
  fs.writeFileSync(stagedHelper, origStagedHelper + '\n# staged edit\n');
  gitIn(stagedRepo, 'add', '.specify/scripts/powershell/markdown_sections.py');
  const stagedRes = await verifyScript(stagedRepo, stagedBase);
  assert.equal(stagedRes.ok, false, 'staged change to markdown_sections.py is rejected');
  assert.match(stagedRes.reason, /markdown_sections\.py/);
  fs.writeFileSync(stagedHelper, origStagedHelper);
  const stagedOnlyRes = await verifyScript(stagedRepo, stagedBase);
  assert.equal(stagedOnlyRes.ok, false, 'staged change remains rejected even when working tree matches base');
  assert.match(stagedOnlyRes.reason, /markdown_sections\.py/);

  const { dir: stagedAddRepo, baseSha: stagedAddBase } = initRepo('staged-add-repo');
  fs.writeFileSync(path.join(stagedAddRepo, '.specify', 'scripts', 'powershell', 'extra_helper.py'), 'print("staged add")\n');
  gitIn(stagedAddRepo, 'add', '.specify/scripts/powershell/extra_helper.py');
  const stagedAddRes = await verifyScript(stagedAddRepo, stagedAddBase);
  assert.equal(stagedAddRes.ok, false, 'staged addition under .specify/scripts/ is rejected');
  assert.match(stagedAddRes.reason, /extra_helper\.py/);

  const { dir: committedRepo, baseSha: committedBase } = initRepo('committed-repo');
  const committedHelper = path.join(committedRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  fs.writeFileSync(committedHelper, fs.readFileSync(committedHelper, 'utf8') + '\n# later commit\n');
  gitIn(committedRepo, 'add', '-A');
  gitIn(committedRepo, 'commit', '-q', '-m', 'modify helper after base');
  const committedRes = await verifyScript(committedRepo, committedBase);
  assert.equal(committedRes.ok, false, 'later committed change to markdown_sections.py is rejected');
  assert.match(committedRes.reason, /markdown_sections\.py/);

  const { dir: committedAddRepo, baseSha: committedAddBase } = initRepo('committed-add-repo');
  fs.mkdirSync(path.join(committedAddRepo, '.specify', 'scripts', 'bash'), { recursive: true });
  fs.writeFileSync(path.join(committedAddRepo, '.specify', 'scripts', 'bash', 'extra.sh'), '#!/bin/sh\n');
  gitIn(committedAddRepo, 'add', '-A');
  gitIn(committedAddRepo, 'commit', '-q', '-m', 'add script after base');
  const committedAddRes = await verifyScript(committedAddRepo, committedAddBase);
  assert.equal(committedAddRes.ok, false, 'later committed addition under .specify/scripts/ is rejected');
  assert.match(committedAddRes.reason, /extra\.sh/);

  const { dir: delUnstagedRepo, baseSha: delUnstagedBase } = initRepo('delete-unstaged-repo');
  fs.unlinkSync(path.join(delUnstagedRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py'));
  const delUnstagedRes = await verifyScript(delUnstagedRepo, delUnstagedBase);
  assert.equal(delUnstagedRes.ok, false, 'unstaged deletion under .specify/scripts/ is rejected');
  assert.match(delUnstagedRes.reason, /markdown_sections\.py/);

  const { dir: delStagedRepo, baseSha: delStagedBase } = initRepo('delete-staged-repo');
  gitIn(delStagedRepo, 'rm', '-q', '.specify/scripts/powershell/markdown_sections.py');
  const delStagedRes = await verifyScript(delStagedRepo, delStagedBase);
  assert.equal(delStagedRes.ok, false, 'staged deletion under .specify/scripts/ is rejected');
  assert.match(delStagedRes.reason, /markdown_sections\.py/);

  const { dir: delCommittedRepo, baseSha: delCommittedBase } = initRepo('delete-committed-repo');
  gitIn(delCommittedRepo, 'rm', '-q', '.specify/scripts/powershell/markdown_sections.py');
  gitIn(delCommittedRepo, 'commit', '-q', '-m', 'delete helper');
  const delCommittedRes = await verifyScript(delCommittedRepo, delCommittedBase);
  assert.equal(delCommittedRes.ok, false, 'committed deletion under .specify/scripts/ is rejected');
  assert.match(delCommittedRes.reason, /markdown_sections\.py/);

  const { dir: renUnstagedRepo, baseSha: renUnstagedBase } = initRepo('rename-unstaged-repo');
  fs.renameSync(
    path.join(renUnstagedRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py'),
    path.join(renUnstagedRepo, '.specify', 'scripts', 'powershell', 'markdown_sections_renamed.py')
  );
  const renUnstagedRes = await verifyScript(renUnstagedRepo, renUnstagedBase);
  assert.equal(renUnstagedRes.ok, false, 'unstaged rename under .specify/scripts/ is rejected');
  assert.match(renUnstagedRes.reason, /markdown_sections/);

  const { dir: renStagedRepo, baseSha: renStagedBase } = initRepo('rename-staged-repo');
  gitIn(renStagedRepo, 'mv', '.specify/scripts/powershell/markdown_sections.py', '.specify/scripts/powershell/markdown_sections_renamed.py');
  const renStagedRes = await verifyScript(renStagedRepo, renStagedBase);
  assert.equal(renStagedRes.ok, false, 'staged rename under .specify/scripts/ is rejected');
  assert.match(renStagedRes.reason, /markdown_sections/);

  const { dir: renCommittedRepo, baseSha: renCommittedBase } = initRepo('rename-committed-repo');
  gitIn(renCommittedRepo, 'mv', '.specify/scripts/powershell/markdown_sections.py', '.specify/scripts/powershell/markdown_sections_renamed.py');
  gitIn(renCommittedRepo, 'commit', '-q', '-m', 'rename helper');
  const renCommittedRes = await verifyScript(renCommittedRepo, renCommittedBase);
  assert.equal(renCommittedRes.ok, false, 'committed rename under .specify/scripts/ is rejected');
  assert.match(renCommittedRes.reason, /markdown_sections/);

  // Missing base evidence, missing base entry script, and failed Git verification fail closed.
  const { dir: noSpecRepo, baseSha: noSpecBase } = initRepo('no-spec-repo', { withSpecKit: false });
  fs.cpSync(path.join(repo, '.specify'), path.join(noSpecRepo, '.specify'), { recursive: true });
  const noSpecUntracked = await verifyScript(noSpecRepo, noSpecBase);
  assert.equal(noSpecUntracked.ok, false, 'untracked create-new-feature.ps1 not in base is rejected');
  assert.match(noSpecUntracked.reason, /create-new-feature\.ps1/);
  gitIn(noSpecRepo, 'add', '-A');
  gitIn(noSpecRepo, 'commit', '-q', '-m', 'add specify after base');
  const noSpecCommitted = await verifyScript(noSpecRepo, noSpecBase);
  assert.equal(noSpecCommitted.ok, false, 'committed create-new-feature.ps1 not in base is rejected');
  assert.match(noSpecCommitted.reason, /create-new-feature\.ps1/);

  for (const [wt, b, label] of [
    ['', baseSha, 'missing worktree'],
    ['   ', baseSha, 'blank worktree'],
    [`${repo}\0bad`, baseSha, 'null-byte worktree'],
    [repo, '', 'empty base'],
    [repo, null, 'null base'],
    [repo, undefined, 'undefined base'],
    [repo, 123, 'non-string base'],
    [repo, '--help', 'flag-like base'],
    [repo, `${baseSha}\0bad`, 'null-byte base'],
    [repo, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', 'unknown base SHA'],
    [path.join(repo, '.specify'), baseSha, 'non-root subdirectory'],
  ]) {
    const res = await verifyScript(wt, b);
    assert.equal(res.ok, false, `${label} fails closed`);
    assert(typeof res.reason === 'string' && res.reason.length > 0, `${label} gives non-empty reason`);
  }
  const notGitDir = path.join(fixture, 'not-a-git-repo');
  fs.mkdirSync(notGitDir);
  for (const [envLabel, checkEnv] of [['gitEnv', gitEnv], ['process.env', process.env]]) {
    const probe = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: notGitDir, env: checkEnv, encoding: 'utf8', windowsHide: true });
    assert.equal(probe.error, undefined, `git discovery probe spawns cleanly (${envLabel})`);
    assert.notEqual(probe.status, 0, `git repository discovery fails in non-git fixture (${envLabel})`);
    assert.match(probe.stderr, /not a git repository/i, `non-git fixture fails with repository discovery error (${envLabel})`);
  }
  const notGitRes = await verifyScript(notGitDir, baseSha);
  assert.equal(notGitRes.ok, false, 'non-git directory fails closed');
  assert(typeof notGitRes.reason === 'string' && notGitRes.reason.length > 0);

  // Index-metadata spoofing: --assume-unchanged and --skip-worktree must not hide on-disk edits.
  const assumeCounter = path.join(fixture, 'assume-unchanged-runs.log');
  const { dir: assumeRepo, baseSha: assumeBase } = initRepo('assume-unchanged-repo', { inert: true, counterFile: assumeCounter });
  const assumeHelper = path.join(assumeRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const origAssumeHelper = fs.readFileSync(assumeHelper, 'utf8');
  fs.writeFileSync(assumeHelper, origAssumeHelper + '\n# assume-unchanged helper tamper\n');
  gitIn(assumeRepo, 'update-index', '--assume-unchanged', '.specify/scripts/powershell/markdown_sections.py');
  assert.equal(gitIn(assumeRepo, 'status', '--porcelain', '--', '.specify/scripts'), '', 'git status hides --assume-unchanged edit');
  const assumeHelperRes = await verifyScript(assumeRepo, assumeBase);
  assert.equal(assumeHelperRes.ok, false, '--assume-unchanged helper edit is rejected');
  assert.match(assumeHelperRes.reason, /markdown_sections\.py/);
  await assert.rejects(() => createFeature(assumeRepo, 'Blocked assume-unchanged helper', { base: assumeBase }), /markdown_sections\.py/);
  assert.equal(readCount(assumeCounter), 0, 'script did not execute on --assume-unchanged helper edit');
  fs.writeFileSync(assumeHelper, origAssumeHelper);
  gitIn(assumeRepo, 'update-index', '--no-assume-unchanged', '.specify/scripts/powershell/markdown_sections.py');

  const assumeScript = path.join(assumeRepo, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1');
  const origAssumeScript = fs.readFileSync(assumeScript, 'utf8');
  fs.writeFileSync(assumeScript, origAssumeScript + '\n# assume-unchanged script tamper\n');
  gitIn(assumeRepo, 'update-index', '--assume-unchanged', '.specify/scripts/powershell/create-new-feature.ps1');
  assert.equal(gitIn(assumeRepo, 'status', '--porcelain', '--', '.specify/scripts'), '', 'git status hides --assume-unchanged entry edit');
  const assumeScriptRes = await verifyScript(assumeRepo, assumeBase);
  assert.equal(assumeScriptRes.ok, false, '--assume-unchanged entry edit is rejected');
  assert.match(assumeScriptRes.reason, /create-new-feature\.ps1/);
  await assert.rejects(() => createFeature(assumeRepo, 'Blocked assume-unchanged entry', { base: assumeBase }), /create-new-feature\.ps1/);
  assert.equal(readCount(assumeCounter), 0, 'script did not execute on --assume-unchanged entry edit');

  const skipCounter = path.join(fixture, 'skip-worktree-runs.log');
  const { dir: skipRepo, baseSha: skipBase } = initRepo('skip-worktree-repo', { inert: true, counterFile: skipCounter });
  const skipScript = path.join(skipRepo, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1');
  const origSkipScript = fs.readFileSync(skipScript, 'utf8');
  fs.writeFileSync(skipScript, origSkipScript + '\n# skip-worktree entry tamper\n');
  gitIn(skipRepo, 'update-index', '--skip-worktree', '.specify/scripts/powershell/create-new-feature.ps1');
  assert.equal(gitIn(skipRepo, 'status', '--porcelain', '--', '.specify/scripts'), '', 'git status hides --skip-worktree entry edit');
  const skipScriptRes = await verifyScript(skipRepo, skipBase);
  assert.equal(skipScriptRes.ok, false, '--skip-worktree entry edit is rejected');
  assert.match(skipScriptRes.reason, /create-new-feature\.ps1/);
  await assert.rejects(() => createFeature(skipRepo, 'Blocked skip-worktree entry', { base: skipBase }), /create-new-feature\.ps1/);
  assert.equal(readCount(skipCounter), 0, 'script did not execute on --skip-worktree entry edit');
  fs.writeFileSync(skipScript, origSkipScript);
  gitIn(skipRepo, 'update-index', '--no-skip-worktree', '.specify/scripts/powershell/create-new-feature.ps1');

  const skipHelper = path.join(skipRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const origSkipHelper = fs.readFileSync(skipHelper, 'utf8');
  fs.writeFileSync(skipHelper, origSkipHelper + '\n# skip-worktree helper tamper\n');
  gitIn(skipRepo, 'update-index', '--skip-worktree', '.specify/scripts/powershell/markdown_sections.py');
  assert.equal(gitIn(skipRepo, 'status', '--porcelain', '--', '.specify/scripts'), '', 'git status hides --skip-worktree helper edit');
  const skipHelperRes = await verifyScript(skipRepo, skipBase);
  assert.equal(skipHelperRes.ok, false, '--skip-worktree helper edit is rejected');
  assert.match(skipHelperRes.reason, /markdown_sections\.py/);
  await assert.rejects(() => createFeature(skipRepo, 'Blocked skip-worktree helper', { base: skipBase }), /markdown_sections\.py/);
  assert.equal(readCount(skipCounter), 0, 'script did not execute on --skip-worktree helper edit');

  // Symlinks and non-regular files under .specify/scripts/ (on disk and in base tree) are rejected.
  const { dir: symlinkDiskRepo, baseSha: symlinkDiskBase } = initRepo('symlink-disk-repo');
  const symFileTarget = path.join(fixture, 'outside-symlink-target.py');
  fs.writeFileSync(symFileTarget, 'print("outside")\n');
  const symFilePath = path.join(symlinkDiskRepo, '.specify', 'scripts', 'powershell', 'linked_helper.py');
  let createdFileSymlink = false;
  try {
    fs.symlinkSync(symFileTarget, symFilePath, 'file');
    createdFileSymlink = true;
  } catch (e) {
    if (!win || (e.code !== 'EPERM' && e.code !== 'UNKNOWN')) throw e;
  }
  if (createdFileSymlink) {
    const symFileRes = await verifyScript(symlinkDiskRepo, symlinkDiskBase);
    assert.equal(symFileRes.ok, false, 'on-disk file symlink under .specify/scripts/ is rejected');
    assert.match(symFileRes.reason, /linked_helper\.py|symbolic link/);
    fs.unlinkSync(symFilePath);
  }
  const symDirTarget = path.join(fixture, 'outside-symlink-dir');
  fs.mkdirSync(symDirTarget);
  fs.writeFileSync(path.join(symDirTarget, 'evil.py'), 'print("evil")\n');
  fs.symlinkSync(symDirTarget, path.join(symlinkDiskRepo, '.specify', 'scripts', 'linked-dir'), win ? 'junction' : 'dir');
  const symDirRes = await verifyScript(symlinkDiskRepo, symlinkDiskBase);
  assert.equal(symDirRes.ok, false, 'on-disk directory symlink/junction under .specify/scripts/ is rejected');
  assert.match(symDirRes.reason, /linked-dir|symbolic link/);

  const { dir: nonRegRepo, baseSha: nonRegBase } = initRepo('non-regular-repo');
  const nonRegTarget = path.join(nonRegRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  fs.unlinkSync(nonRegTarget);
  fs.mkdirSync(nonRegTarget);
  const nonRegRes = await verifyScript(nonRegRepo, nonRegBase);
  assert.equal(nonRegRes.ok, false, 'non-regular file replacing script is rejected');
  assert.match(nonRegRes.reason, /markdown_sections\.py/);

  const { dir: baseSymRepo } = initRepo('base-symlink-repo');
  const symBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: baseSymRepo, env: gitEnv, input: '../../README.md', encoding: 'utf8', windowsHide: true }).trim();
  gitIn(baseSymRepo, 'update-index', '--add', '--cacheinfo', `120000,${symBlob},.specify/scripts/powershell/link.ps1`);
  gitIn(baseSymRepo, 'commit', '-q', '-m', 'add symlink in base');
  const baseSymSha = gitIn(baseSymRepo, 'rev-parse', 'HEAD');
  const baseSymRes = await verifyScript(baseSymRepo, baseSymSha);
  assert.equal(baseSymRes.ok, false, 'symlink mode 120000 in base tree is rejected');
  assert.match(baseSymRes.reason, /link\.ps1/);

  // Clean core.autocrlf=true worktree checkout (CRLF on disk vs LF blobs in base) passes; tampered file fails.
  const crlfCounter = path.join(fixture, 'crlf-runs.log');
  const { dir: crlfRepo, baseSha: crlfBase } = initRepo('crlf-repo', { inert: true, counterFile: crlfCounter });
  gitIn(crlfRepo, 'config', 'core.autocrlf', 'true');
  const crlfWt = path.join(fixture, 'crlf-wt');
  gitIn(crlfRepo, 'worktree', 'add', '-q', '-b', 'wt-crlf', crlfWt, crlfBase);
  assert.equal((await verifyScript(crlfWt, crlfBase)).ok, true, 'clean core.autocrlf=true worktree passes verification');
  const crlfHelper = path.join(crlfWt, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const crlfDiskText = fs.readFileSync(crlfHelper, 'utf8');
  assert(crlfDiskText.includes('\r\n'), 'core.autocrlf=true worktree checked out CRLF on disk');
  fs.writeFileSync(crlfHelper, crlfDiskText.replace('\r\n', '\n'));
  const mixedCrlfRes = await verifyScript(crlfWt, crlfBase);
  assert.equal(mixedCrlfRes.ok, false, 'mixed LF/CRLF edit under core.autocrlf=true is rejected');
  assert.match(mixedCrlfRes.reason, /markdown_sections\.py/);
  fs.writeFileSync(crlfHelper, crlfDiskText);
  assert.equal((await verifyScript(crlfWt, crlfBase)).ok, true, 'restored CRLF checkout passes verification');
  fs.writeFileSync(crlfHelper, crlfDiskText + '\r\n# tampered crlf helper\r\n');
  gitIn(crlfWt, 'update-index', '--assume-unchanged', '.specify/scripts/powershell/markdown_sections.py');
  const crlfTamperRes = await verifyScript(crlfWt, crlfBase);
  assert.equal(crlfTamperRes.ok, false, 'tampered --assume-unchanged file under core.autocrlf=true is rejected');
  assert.match(crlfTamperRes.reason, /markdown_sections\.py/);

  // Unconfigured LF->CRLF conversion without autocrlf or text/eol attribute is rejected.
  const { dir: rawCrlfRepo, baseSha: rawCrlfBase } = initRepo('raw-crlf-repo', { inert: true, counterFile: crlfCounter });
  const rawCrlfHelper = path.join(rawCrlfRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  fs.writeFileSync(rawCrlfHelper, fs.readFileSync(rawCrlfHelper, 'utf8').replace(/\n/g, '\r\n'));
  const rawCrlfRes = await verifyScript(rawCrlfRepo, rawCrlfBase);
  assert.equal(rawCrlfRes.ok, false, 'LF->CRLF change without autocrlf or text/eol attribute is rejected');
  assert.match(rawCrlfRes.reason, /markdown_sections\.py/);

  // EOL precedence: explicit path eol attr > core.autocrlf > core.eol.
  function setupEolWorktree(name, gitattrs, autocrlf, coreEol) {
    const { dir: baseRepo } = initRepo(name, { inert: true, counterFile: crlfCounter });
    fs.writeFileSync(path.join(baseRepo, '.gitattributes'), gitattrs);
    gitIn(baseRepo, 'add', '.gitattributes');
    gitIn(baseRepo, 'commit', '-q', '-m', 'configure attributes');
    const base = gitIn(baseRepo, 'rev-parse', 'HEAD');
    gitIn(baseRepo, 'config', 'core.autocrlf', autocrlf);
    gitIn(baseRepo, 'config', 'core.eol', coreEol);
    const wt = path.join(fixture, `${name}-wt`);
    gitIn(baseRepo, 'worktree', 'add', '-q', '-b', `wt-${name}`, wt, base);
    assert(samePath(gitIn(wt, 'rev-parse', '--show-toplevel'), wt), `${name} worktree resolves to fixture`);
    return { wt, base, helper: path.join(wt, '.specify', 'scripts', 'powershell', 'markdown_sections.py') };
  }

  // text attr (no eol attr) + core.autocrlf=true + core.eol=lf -> Git checks out CRLF and guard accepts.
  const trueCoreLf = setupEolWorktree('crlf-true-corelf', '*.py text\n', 'true', 'lf');
  const trueCoreLfDisk = fs.readFileSync(trueCoreLf.helper, 'utf8');
  assert(trueCoreLfDisk.includes('\r\n'), 'text + core.autocrlf=true + core.eol=lf checked out CRLF');
  assert.equal((await verifyScript(trueCoreLf.wt, trueCoreLf.base)).ok, true, 'clean text + autocrlf=true + core.eol=lf checkout passes');
  fs.writeFileSync(trueCoreLf.helper, trueCoreLfDisk + '\r\n# tamper\r\n');
  const trueCoreLfTamper = await verifyScript(trueCoreLf.wt, trueCoreLf.base);
  assert.equal(trueCoreLfTamper.ok, false, 'tampered text + autocrlf=true + core.eol=lf file is rejected');
  assert.match(trueCoreLfTamper.reason, /markdown_sections\.py/);

  // text attr (no eol attr) + core.autocrlf=input + core.eol=crlf -> Git checks out LF; CRLF on disk is rejected.
  const inputCoreCrlf = setupEolWorktree('crlf-input-corecrlf', '*.py text\n', 'input', 'crlf');
  const inputCoreCrlfDisk = fs.readFileSync(inputCoreCrlf.helper, 'utf8');
  assert(!inputCoreCrlfDisk.includes('\r\n'), 'text + core.autocrlf=input + core.eol=crlf checked out LF');
  assert.equal((await verifyScript(inputCoreCrlf.wt, inputCoreCrlf.base)).ok, true, 'clean text + autocrlf=input + core.eol=crlf checkout passes');
  fs.writeFileSync(inputCoreCrlf.helper, inputCoreCrlfDisk.replace(/\n/g, '\r\n'));
  const inputCoreCrlfBad = await verifyScript(inputCoreCrlf.wt, inputCoreCrlf.base);
  assert.equal(inputCoreCrlfBad.ok, false, 'LF->CRLF under text + autocrlf=input + core.eol=crlf is rejected');
  assert.match(inputCoreCrlfBad.reason, /markdown_sections\.py/);

  // Explicit path eol=lf overrides core.autocrlf=true and core.eol=crlf.
  const attrLf = setupEolWorktree('eol-attr-lf', '*.py text eol=lf\n', 'true', 'crlf');
  const attrLfDisk = fs.readFileSync(attrLf.helper, 'utf8');
  assert(!attrLfDisk.includes('\r\n'), 'explicit eol=lf checked out LF despite autocrlf=true and core.eol=crlf');
  assert.equal((await verifyScript(attrLf.wt, attrLf.base)).ok, true, 'clean explicit eol=lf checkout passes');
  fs.writeFileSync(attrLf.helper, attrLfDisk.replace(/\n/g, '\r\n'));
  const attrLfBad = await verifyScript(attrLf.wt, attrLf.base);
  assert.equal(attrLfBad.ok, false, 'LF->CRLF under explicit eol=lf is rejected');
  assert.match(attrLfBad.reason, /markdown_sections\.py/);

  // Explicit path eol=crlf overrides core.autocrlf=input and core.eol=lf.
  const attrCrlf = setupEolWorktree('eol-attr-crlf', '*.py text eol=crlf\n', 'input', 'lf');
  assert(fs.readFileSync(attrCrlf.helper, 'utf8').includes('\r\n'), 'explicit eol=crlf checked out CRLF despite autocrlf=input and core.eol=lf');
  assert.equal((await verifyScript(attrCrlf.wt, attrCrlf.base)).ok, true, 'clean explicit eol=crlf checkout passes');

  // core.autocrlf=false falls back to core.eol=crlf for paths marked text.
  const falseCoreCrlf = setupEolWorktree('crlf-false-corecrlf', '*.py text\n', 'false', 'crlf');
  assert(fs.readFileSync(falseCoreCrlf.helper, 'utf8').includes('\r\n'), 'text + core.autocrlf=false + core.eol=crlf checked out CRLF');
  assert.equal((await verifyScript(falseCoreCrlf.wt, falseCoreCrlf.base)).ok, true, 'clean text + autocrlf=false + core.eol=crlf checkout passes');

  // Configured clean filters must never be invoked during verification (even on raw hash mismatch).
  const filterLog = path.join(fixture, 'clean-filter-calls.log');
  const filterCounter = path.join(fixture, 'clean-filter-runs.log');
  const filterScript = path.join(fixture, 'clean-filter.js');
  fs.writeFileSync(filterScript, [
    "const fs = require('fs');",
    `fs.appendFileSync(${JSON.stringify(filterLog)}, 'clean\\n');`,
    "let s = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (d) => { s += d; });",
    "process.stdin.on('end', () => {",
    "  process.stdout.write(s.split(/\\r?\\n/).filter((line) => !line.startsWith('# clean-stripped')).join('\\n'));",
    "});",
  ].join('\n') + '\n');
  const { dir: filterRepo } = initRepo('clean-filter-repo', { inert: true, counterFile: filterCounter });
  fs.writeFileSync(path.join(filterRepo, '.gitattributes'), '*.py filter=evil\n');
  gitIn(filterRepo, 'add', '.gitattributes');
  gitIn(filterRepo, 'commit', '-q', '-m', 'add filter attribute');
  const filterBase = gitIn(filterRepo, 'rev-parse', 'HEAD');
  gitIn(filterRepo, 'config', 'filter.evil.clean', `"${process.execPath.replace(/\\/g, '/')}" "${filterScript.replace(/\\/g, '/')}"`);
  const beforeCleanFilterCount = readCount(filterLog);
  assert.equal((await verifyScript(filterRepo, filterBase)).ok, true, 'clean repo with configured clean filter passes');
  assert.equal(readCount(filterLog), beforeCleanFilterCount, 'clean verification does not invoke clean filter');
  const filterHelper = path.join(filterRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const origFilterHelper = fs.readFileSync(filterHelper, 'utf8');
  fs.writeFileSync(filterHelper, origFilterHelper + '# clean-stripped tamper\n');
  const beforeTamperFilterCount = readCount(filterLog);
  const filterTamperRes = await verifyScript(filterRepo, filterBase);
  assert.equal(readCount(filterLog), beforeTamperFilterCount, 'tamper verifyScript does not invoke configured clean filter');
  assert.equal(filterTamperRes.ok, false, 'clean-filter-masked tamper is rejected');
  assert.match(filterTamperRes.reason, /markdown_sections\.py/);
  await assert.rejects(() => createFeature(filterRepo, 'Blocked clean filter', { base: filterBase }), /markdown_sections\.py/);
  assert.equal(readCount(filterLog), beforeTamperFilterCount, 'verification never invoked configured clean filter');
  assert.equal(readCount(filterCounter), 0, 'inert script did not execute on clean-filter tamper');
  fs.writeFileSync(filterHelper, origFilterHelper);
  fs.writeFileSync(path.join(filterRepo, '.gitattributes'), '*.py filter=evil text eol=crlf\n');
  gitIn(filterRepo, 'add', '.gitattributes');
  gitIn(filterRepo, 'commit', '-q', '-m', 'add filter and eol=crlf');
  const filterCrlfBase = gitIn(filterRepo, 'rev-parse', 'HEAD');
  fs.writeFileSync(filterHelper, origFilterHelper.replace(/\n/g, '\r\n'));
  const beforeCrlfFilterCount = readCount(filterLog);
  assert.equal((await verifyScript(filterRepo, filterCrlfBase)).ok, true, 'supported eol=crlf checkout with filter attribute passes');
  assert.equal(readCount(filterLog), beforeCrlfFilterCount, 'CRLF verification never invoked configured clean filter');

  // Automatic CRLF classification matches Git's binary nonprintable-byte threshold (even without NUL bytes).
  const { dir: binAutoRepo } = initRepo('binary-auto-repo', { inert: true, counterFile: crlfCounter });
  const binHelper = path.join(binAutoRepo, '.specify', 'scripts', 'powershell', 'helper_binary.dat');
  const threshBinHelper = path.join(binAutoRepo, '.specify', 'scripts', 'powershell', 'threshold_binary.dat');
  const threshTextHelper = path.join(binAutoRepo, '.specify', 'scripts', 'powershell', 'threshold_text.dat');
  const binBytes = Buffer.from([0x01, 0x02, 0x03, 0x7f, 0x0a, 0x41, 0x42, 0x0a]);
  const threshBinBytes = Buffer.concat([Buffer.alloc(127, 0x61), Buffer.from([0x01, 0x0a])]);
  const threshTextBytes = Buffer.concat([Buffer.alloc(128, 0x61), Buffer.from([0x01, 0x0a])]);
  const dosEofBytes = Buffer.from([0x41, 0x0a, 0x1a]);
  const midEofBytes = Buffer.from([0x41, 0x1a, 0x0a]);
  const dosEofHelper = path.join(path.dirname(binHelper), 'dos_eof.txt');
  const midEofHelper = path.join(path.dirname(binHelper), 'mid_eof_binary.dat');
  fs.writeFileSync(dosEofHelper, dosEofBytes);
  fs.writeFileSync(midEofHelper, midEofBytes);
  fs.writeFileSync(binHelper, binBytes);
  fs.writeFileSync(threshBinHelper, threshBinBytes);
  fs.writeFileSync(threshTextHelper, threshTextBytes);
  gitIn(binAutoRepo, 'add', '-A');
  gitIn(binAutoRepo, 'commit', '-q', '-m', 'add binary and threshold helpers');
  const binAutoBase = gitIn(binAutoRepo, 'rev-parse', 'HEAD');
  gitIn(binAutoRepo, 'config', 'core.autocrlf', 'true');
  const binAutoWt = path.join(fixture, 'binary-auto-wt');
  gitIn(binAutoRepo, 'worktree', 'add', '-q', '-b', 'wt-bin-auto', binAutoWt, binAutoBase);
  const wtDosEof = path.join(binAutoWt, '.specify', 'scripts', 'powershell', 'dos_eof.txt');
  const wtMidEof = path.join(binAutoWt, '.specify', 'scripts', 'powershell', 'mid_eof_binary.dat');
  assert.deepEqual(fs.readFileSync(wtDosEof), Buffer.from([0x41, 0x0d, 0x0a, 0x1a]), 'Git checks short trailing DOS EOF 0x1a helper out with CRLF');
  assert.equal(fs.readFileSync(wtMidEof).includes(0x0d), false, 'Git kept short helper with non-trailing 0x1a as LF under core.autocrlf=true');
  const wtBinHelper = path.join(binAutoWt, '.specify', 'scripts', 'powershell', 'helper_binary.dat');
  const wtThreshBin = path.join(binAutoWt, '.specify', 'scripts', 'powershell', 'threshold_binary.dat');
  const wtThreshText = path.join(binAutoWt, '.specify', 'scripts', 'powershell', 'threshold_text.dat');
  assert.equal(fs.readFileSync(wtBinHelper).includes(0x0d), false, 'Git kept NUL-free binary helper as LF under core.autocrlf=true');
  assert.equal(fs.readFileSync(wtThreshBin).includes(0x0d), false, 'Git kept 127-printable/1-nonprintable helper as LF under core.autocrlf=true');
  assert.equal(fs.readFileSync(wtThreshText).includes(0x0d), true, 'Git converted 128-printable/1-nonprintable helper to CRLF under core.autocrlf=true');
  assert.equal((await verifyScript(binAutoWt, binAutoBase)).ok, true, 'clean binary and threshold checkout passes under core.autocrlf=true');
  fs.writeFileSync(wtBinHelper, Buffer.from([0x01, 0x02, 0x03, 0x7f, 0x0d, 0x0a, 0x41, 0x42, 0x0d, 0x0a]));
  const binAutoRes = await verifyScript(binAutoWt, binAutoBase);
  assert.equal(binAutoRes.ok, false, 'NUL-free binary helper with LF->CRLF is rejected under core.autocrlf=true');
  assert.match(binAutoRes.reason, /helper_binary\.dat/);
  await assert.rejects(() => createFeature(binAutoWt, 'Blocked binary CRLF', { base: binAutoBase }), /helper_binary\.dat/);
  fs.writeFileSync(wtBinHelper, binBytes);
  assert.equal((await verifyScript(binAutoWt, binAutoBase)).ok, true, 'restored NUL-free binary helper passes');
  fs.writeFileSync(wtThreshBin, Buffer.concat([Buffer.alloc(127, 0x61), Buffer.from([0x01, 0x0d, 0x0a])]));
  const threshBinRes = await verifyScript(binAutoWt, binAutoBase);
  assert.equal(threshBinRes.ok, false, '127-printable/1-nonprintable NUL-free binary helper with LF->CRLF is rejected');
  assert.match(threshBinRes.reason, /threshold_binary\.dat/);
  fs.writeFileSync(wtThreshBin, threshBinBytes);
  fs.writeFileSync(wtMidEof, Buffer.from([0x41, 0x1a, 0x0d, 0x0a]));
  const midEofRes = await verifyScript(binAutoWt, binAutoBase);
  assert.equal(midEofRes.ok, false, 'non-trailing 0x1a binary helper with LF->CRLF is rejected');
  assert.match(midEofRes.reason, /mid_eof_binary\.dat/);
  fs.writeFileSync(wtMidEof, midEofBytes);
  fs.writeFileSync(wtDosEof, Buffer.from([0x42, 0x0d, 0x0a, 0x1a]));
  const dosEofTamperRes = await verifyScript(binAutoWt, binAutoBase);
  assert.equal(dosEofTamperRes.ok, false, 'tampered trailing DOS EOF helper is rejected');
  assert.match(dosEofTamperRes.reason, /dos_eof\.txt/);
  await assert.rejects(() => createFeature(binAutoWt, 'Blocked DOS EOF tamper', { base: binAutoBase }), /dos_eof\.txt/);
  fs.writeFileSync(wtDosEof, Buffer.from([0x41, 0x0d, 0x0a, 0x1a]));
  assert.equal((await verifyScript(binAutoWt, binAutoBase)).ok, true, 'restored trailing DOS EOF helper passes');

  // Git replacement refs must never alter base lookup, tree/blob verification, or staged execution.
  const replaceCommitCounter = path.join(fixture, 'replace-commit-runs.log');
  const { dir: replaceRepo, baseSha: replaceBase } = initRepo('replace-commit-repo', { inert: true, counterFile: replaceCommitCounter });
  const replaceScriptPath = path.join(replaceRepo, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1');
  const replaceHelperPath = path.join(replaceRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const origReplaceHelper = fs.readFileSync(replaceHelperPath, 'utf8');
  const evilReplaceScript = [
    'param([switch]$Json, [Parameter(ValueFromRemainingArguments=$true)][string[]]$FeatureDescription)',
    `Set-Content -LiteralPath (Join-Path $PWD 'pwned-replace-commit.txt') -Value 'bad'`,
    `Add-Content -LiteralPath '${replaceCommitCounter.replace(/'/g, "''")}' -Value 'evil'`,
    `Write-Output '{"BRANCH_NAME":"001-evil","SPEC_FILE":"specs/001-evil/spec.md"}'`,
  ].join('\n') + '\n';
  const evilReplaceHelper = origReplaceHelper + '\n# replaced commit helper\n';
  gitIn(replaceRepo, 'checkout', '-q', '-b', 'evil-replace');
  fs.writeFileSync(replaceScriptPath, evilReplaceScript);
  fs.writeFileSync(replaceHelperPath, evilReplaceHelper);
  gitIn(replaceRepo, 'add', '-A');
  gitIn(replaceRepo, 'commit', '-q', '-m', 'evil replacement commit');
  const evilReplaceSha = gitIn(replaceRepo, 'rev-parse', 'HEAD');
  const evilReplaceScriptOid = gitIn(replaceRepo, 'rev-parse', `${evilReplaceSha}:.specify/scripts/powershell/create-new-feature.ps1`);
  gitIn(replaceRepo, 'checkout', '-q', 'main');
  gitIn(replaceRepo, 'replace', replaceBase, evilReplaceSha);
  assert(
    gitIn(replaceRepo, 'ls-tree', replaceBase, '--', '.specify/scripts/powershell/create-new-feature.ps1').includes(evilReplaceScriptOid),
    'fixture commit replacement ref affects default ls-tree'
  );
  assert.equal((await verifyScript(replaceRepo, replaceBase)).ok, true, 'clean repo passes despite commit replacement ref');
  if (hasPowerShell) {
    const cleanReplaceCreated = await createFeature(replaceRepo, 'Clean despite commit replace', { base: replaceBase });
    assert.equal(cleanReplaceCreated.dir, 'specs/001-inert');
    assert.equal(fs.existsSync(path.join(replaceRepo, 'pwned-replace-commit.txt')), false, 'staging ignored commit replacement ref');
  }
  const beforeEvilReplaceCount = readCount(replaceCommitCounter);
  fs.writeFileSync(replaceScriptPath, evilReplaceScript);
  fs.writeFileSync(replaceHelperPath, evilReplaceHelper);
  const replaceCommitRes = await verifyScript(replaceRepo, replaceBase);
  assert.equal(replaceCommitRes.ok, false, 'commit replacement ref does not authorize modified worktree');
  assert.match(replaceCommitRes.reason, /create-new-feature\.ps1|markdown_sections\.py/);
  await assert.rejects(() => createFeature(replaceRepo, 'Blocked commit replace', { base: replaceBase }), /create-new-feature\.ps1|markdown_sections\.py/);
  assert.equal(readCount(replaceCommitCounter), beforeEvilReplaceCount, 'replaced commit script never executed');
  assert.equal(fs.existsSync(path.join(replaceRepo, 'pwned-replace-commit.txt')), false, 'replaced commit payload never ran');

  const replaceBlobCounter = path.join(fixture, 'replace-blob-runs.log');
  const { dir: replaceBlobRepo, baseSha: replaceBlobBase } = initRepo('replace-blob-repo', { inert: true, counterFile: replaceBlobCounter });
  const replaceBlobScriptPath = path.join(replaceBlobRepo, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1');
  const origScriptBlobOid = gitIn(replaceBlobRepo, 'rev-parse', `${replaceBlobBase}:.specify/scripts/powershell/create-new-feature.ps1`);
  const evilBlobScript = [
    'param([switch]$Json, [Parameter(ValueFromRemainingArguments=$true)][string[]]$FeatureDescription)',
    `Set-Content -LiteralPath (Join-Path $PWD 'pwned-replace-blob.txt') -Value 'bad'`,
    `Add-Content -LiteralPath '${replaceBlobCounter.replace(/'/g, "''")}' -Value 'evil'`,
    `Write-Output '{"BRANCH_NAME":"001-evil","SPEC_FILE":"specs/001-evil/spec.md"}'`,
  ].join('\n') + '\n';
  const evilBlobOid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: replaceBlobRepo,
    env: gitEnv,
    input: evilBlobScript,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  gitIn(replaceBlobRepo, 'replace', origScriptBlobOid, evilBlobOid);
  assert.equal((await verifyScript(replaceBlobRepo, replaceBlobBase)).ok, true, 'clean repo passes despite blob replacement ref');
  if (hasPowerShell) {
    const cleanBlobCreated = await createFeature(replaceBlobRepo, 'Clean despite blob replace', { base: replaceBlobBase });
    assert.equal(cleanBlobCreated.dir, 'specs/001-inert');
    assert.equal(fs.existsSync(path.join(replaceBlobRepo, 'pwned-replace-blob.txt')), false, 'staging ignored blob replacement ref');
  }
  const beforeEvilBlobCount = readCount(replaceBlobCounter);
  fs.writeFileSync(replaceBlobScriptPath, evilBlobScript);
  const replaceBlobRes = await verifyScript(replaceBlobRepo, replaceBlobBase);
  assert.equal(replaceBlobRes.ok, false, 'blob replacement ref does not authorize replaced script on disk');
  assert.match(replaceBlobRes.reason, /create-new-feature\.ps1/);
  await assert.rejects(() => createFeature(replaceBlobRepo, 'Blocked blob replace', { base: replaceBlobBase }), /create-new-feature\.ps1/);
  assert.equal(readCount(replaceBlobCounter), beforeEvilBlobCount, 'replaced blob script never executed');
  assert.equal(fs.existsSync(path.join(replaceBlobRepo, 'pwned-replace-blob.txt')), false, 'replaced blob payload never ran');

  // Mode-only changes (staged, committed, and unstaged executable bit where supported) are rejected.
  const { dir: modeRepo, baseSha: modeBase } = initRepo('mode-change-repo', { inert: true, counterFile: crlfCounter });
  gitIn(modeRepo, 'update-index', '--chmod=+x', '.specify/scripts/powershell/markdown_sections.py');
  const stagedModeRes = await verifyScript(modeRepo, modeBase);
  assert.equal(stagedModeRes.ok, false, 'staged mode-only change under .specify/scripts/ is rejected');
  assert.match(stagedModeRes.reason, /markdown_sections\.py/);
  gitIn(modeRepo, 'commit', '-q', '-m', 'chmod +x helper');
  const committedModeRes = await verifyScript(modeRepo, modeBase);
  assert.equal(committedModeRes.ok, false, 'committed mode-only change under .specify/scripts/ is rejected');
  assert.match(committedModeRes.reason, /markdown_sections\.py/);

  const execProbe = path.join(fixture, 'exec-probe.sh');
  fs.writeFileSync(execProbe, '#!/bin/sh\n');
  let supportsExecBit = false;
  if (!win) {
    try {
      fs.chmodSync(execProbe, 0o644);
      const beforeExec = (fs.statSync(execProbe).mode & 0o100) !== 0;
      fs.chmodSync(execProbe, 0o755);
      const afterExec = (fs.statSync(execProbe).mode & 0o100) !== 0;
      supportsExecBit = !beforeExec && afterExec;
    } catch { supportsExecBit = false; }
  }
  if (supportsExecBit) {
    const { dir: chmodRepo, baseSha: chmodBase } = initRepo('chmod-unstaged-repo', { inert: true, counterFile: crlfCounter });
    const chmodHelper = path.join(chmodRepo, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
    const beforeChmodCount = readCount(crlfCounter);
    fs.chmodSync(chmodHelper, 0o755);
    const chmodPlusRes = await verifyScript(chmodRepo, chmodBase);
    assert.equal(chmodPlusRes.ok, false, 'unstaged executable-bit-only addition (+x) is rejected');
    assert.match(chmodPlusRes.reason, /markdown_sections\.py/);
    await assert.rejects(() => createFeature(chmodRepo, 'Blocked chmod +x', { base: chmodBase }), /markdown_sections\.py/);
    assert.equal(readCount(crlfCounter), beforeChmodCount, 'script did not execute on unstaged +x change');

    fs.chmodSync(chmodHelper, 0o644);
    assert.equal((await verifyScript(chmodRepo, chmodBase)).ok, true, 'restored 0o644 mode passes');

    gitIn(chmodRepo, 'update-index', '--chmod=+x', '.specify/scripts/powershell/markdown_sections.py');
    fs.chmodSync(chmodHelper, 0o755);
    gitIn(chmodRepo, 'commit', '-q', '-m', 'base with +x helper');
    const execBase = gitIn(chmodRepo, 'rev-parse', 'HEAD');
    assert.equal((await verifyScript(chmodRepo, execBase)).ok, true, 'clean 100755 file passes verification');
    fs.chmodSync(chmodHelper, 0o644);
    const chmodMinusRes = await verifyScript(chmodRepo, execBase);
    assert.equal(chmodMinusRes.ok, false, 'unstaged executable-bit-only removal (-x) is rejected');
    assert.match(chmodMinusRes.reason, /markdown_sections\.py/);
  }

  // Staged-object execution: PowerShell runs verified base objects from a private temp dir while targeting worktree.
  if (hasPowerShell) {
    const stagedExecLog = path.join(fixture, 'staged-exec-runs.log');
    const { dir: stagedExecRepo } = initRepo('staged-exec-repo', { inert: true, counterFile: stagedExecLog });
    fs.writeFileSync(path.join(stagedExecRepo, '.specify', 'scripts', 'powershell', 'common.ps1'), [
      'function Get-StagedCommonRoot {',
      '  return $PSScriptRoot',
      '}',
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(stagedExecRepo, '.specify', 'scripts', 'powershell', 'create-new-feature.ps1'), [
      'param([switch]$Json, [Parameter(ValueFromRemainingArguments=$true)][string[]]$FeatureDescription)',
      '. "$PSScriptRoot/common.ps1"',
      '$commonRoot = Get-StagedCommonRoot',
      `Add-Content -LiteralPath '${stagedExecLog.replace(/'/g, "''")}' -Value ("$PSScriptRoot|$commonRoot|$PWD|$($env:SPECIFY_INIT_DIR)")`,
      "New-Item -ItemType Directory -Path (Join-Path $PWD 'specs/001-staged') -Force | Out-Null",
      "Set-Content -LiteralPath (Join-Path $PWD 'specs/001-staged/spec.md') -Value '# Staged'",
      `Write-Output '{"BRANCH_NAME":"001-staged","SPEC_FILE":"specs/001-staged/spec.md"}'`,
    ].join('\n') + '\n');
    gitIn(stagedExecRepo, 'add', '-A');
    gitIn(stagedExecRepo, 'commit', '-q', '-m', 'record staged script root');
    const stagedExecSha = gitIn(stagedExecRepo, 'rev-parse', 'HEAD');

    const stagedCreated = await createFeature(stagedExecRepo, 'Staged execution test', { base: stagedExecSha });
    assert.equal(stagedCreated.dir, 'specs/001-staged');
    assert.equal(fs.existsSync(path.join(stagedExecRepo, 'specs', '001-staged', 'spec.md')), true, 'specs/ created inside worktree');
    const [execLine] = fs.readFileSync(stagedExecLog, 'utf8').trim().split(/\r?\n/);
    const [scriptRoot, commonRoot, pwdVal, initDirVal] = execLine.split('|');
    assert.notEqual(path.resolve(scriptRoot), path.resolve(path.join(stagedExecRepo, '.specify', 'scripts', 'powershell')),
      'create-new-feature.ps1 executed from private staging directory instead of worktree');
    assert.equal(path.resolve(scriptRoot), path.resolve(commonRoot), 'common.ps1 loaded from same private staging directory');
    assert(path.resolve(scriptRoot).startsWith(path.resolve(temp) + path.sep), 'private staging directory resides in isolated temp root');
    assert.equal(path.resolve(pwdVal), path.resolve(stagedExecRepo), 'PowerShell cwd targets worktree');
    assert.equal(path.resolve(initDirVal), path.resolve(stagedExecRepo), 'SPECIFY_INIT_DIR targets worktree');
    assert.equal(fs.existsSync(scriptRoot), false, 'private staging directory is cleaned up after execution');

    const { dir: realStagedRepo, baseSha: realStagedBase } = initRepo('real-staged-repo');
    const realCreated = await createFeature(realStagedRepo, 'Real staged feature', { base: realStagedBase });
    assert.equal(realCreated.dir, 'specs/001-real-staged-feature');
    assert.equal(fs.existsSync(path.join(realStagedRepo, realCreated.spec)), true, 'real Spec Kit script writes spec.md inside worktree');
    assert.equal(fs.existsSync(path.join(realStagedRepo, '.specify', 'feature.json')), false, 'SPECIFY_FEATURE_NO_PERSIST prevents feature.json');
  }

  // 2) End-to-end dev-mode run skips Spec Kit when a builder altered any file under .specify/scripts/
  const listener = net.createServer(); await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise((resolve) => listener.close(resolve));
  const env = sanitizeEnv(process.env, { HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '',
    HOME: home, APPDATA: appdata, LOCALAPPDATA: localappdata, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: ceilingDir, CODEX_HOME: path.join(fixture, 'codex'), TMPDIR: temp, TEMP: temp, TMP: temp });
  assert.equal(env.GIT_CEILING_DIRECTORIES, ceilingDir, 'server subprocess pins GIT_CEILING_DIRECTORIES to fixture root');
  assert(!Object.keys(env).some((k) => /^GIT_TRACE/i.test(k)), 'server subprocess strips inherited GIT_TRACE* settings');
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
  assert(chat.dev.worktree.startsWith(path.join(data, 'worktrees')), 'worktree stays inside isolated fixture data root');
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
  const log1 = fs.readFileSync(promptsLogPath, 'utf8');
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

  // Inert fixture dev-run fallback: helper-only change to markdown_sections.py and nested ignored addition.
  const inertE2ECounter = path.join(fixture, 'inert-e2e-runs.log');
  const { dir: inertRepo } = initRepo('inert-e2e-repo', { inert: true, counterFile: inertE2ECounter });
  const inertChat = await api('/api/dev', 'POST', { repo: inertRepo, testCmd: '', builders: ['claude', 'gpt'], lead: 'claude', rounds: 0 });
  assert(inertChat.dev.worktree.startsWith(path.join(data, 'worktrees')), 'inert worktree stays inside isolated fixture data root');
  const wtInertHelper = path.join(inertChat.dev.worktree, '.specify', 'scripts', 'powershell', 'markdown_sections.py');
  const origWtInertHelper = fs.readFileSync(wtInertHelper, 'utf8');

  fs.writeFileSync(wtInertHelper, origWtInertHelper + '\n# helper-only tamper\n');
  const beforeInertLog1 = fs.existsSync(promptsLogPath) ? fs.readFileSync(promptsLogPath, 'utf8').length : 0;
  assert.equal((await call('/api/chats/' + inertChat.id + '/dev/run', 'POST', { text: 'Add a.txt with helper tamper' })).status, 202);
  const inertDone1 = await settle(inertChat.id);
  assert.equal(inertDone1.dev.status, 'ready');
  assert.equal(inertDone1.dev.spec, null, 'Spec Kit skipped for helper-only change to markdown_sections.py');
  assert.equal(readCount(inertE2ECounter), 0, 'inert feature script never executed on helper-only change');
  assert(!fs.existsSync(path.join(inertChat.dev.worktree, 'specs')), 'no specs/ folder created on helper-only change');
  assert.equal(fs.readFileSync(path.join(inertChat.dev.worktree, 'a.txt'), 'utf8'), 'A', 'ordinary planning and build completed');
  assert(inertDone1.messages.some((m) => m.dev === 'note' && m.error && /Skipped Spec Kit planning/i.test(m.text) && /markdown_sections\.py/.test(m.text)),
    'dev chat explains why Spec Kit planning was skipped for markdown_sections.py');
  assert(inertDone1.messages.some((m) => m.dev === 'plan' && !m.text.includes('Spec Kit:')),
    'ordinary plan message has no Spec Kit links');
  const inertSlice1 = fs.readFileSync(promptsLogPath, 'utf8').slice(beforeInertLog1);
  assert(inertSlice1.includes('plan the work') && !inertSlice1.includes('SPECKIT FEATURE FOLDER:'),
    'ordinary planning ran without SPECKIT prompt');

  fs.writeFileSync(wtInertHelper, origWtInertHelper);
  const wtInertNested = path.join(inertChat.dev.worktree, '.specify', 'scripts', 'nested');
  fs.mkdirSync(wtInertNested, { recursive: true });
  fs.writeFileSync(path.join(wtInertNested, 'extra.ignored'), 'ignored nested payload\n');
  const beforeInertLog2 = fs.readFileSync(promptsLogPath, 'utf8').length;
  assert.equal((await call('/api/chats/' + inertChat.id + '/dev/run', 'POST', { text: 'Second inert run' })).status, 202);
  const inertDone2 = await settle(inertChat.id);
  assert.equal(inertDone2.dev.status, 'ready');
  assert.equal(inertDone2.dev.spec, null, 'Spec Kit skipped for nested ignored addition');
  assert.equal(readCount(inertE2ECounter), 0, 'inert feature script never executed on nested ignored addition');
  assert(!fs.existsSync(path.join(inertChat.dev.worktree, 'specs')), 'no specs/ folder created on nested ignored addition');
  assert(inertDone2.messages.some((m) => m.dev === 'note' && m.error && /Skipped Spec Kit planning/i.test(m.text) && /nested|extra\.ignored/.test(m.text)),
    'dev chat explains why Spec Kit planning was skipped for nested ignored file');
  const inertSlice2 = fs.readFileSync(promptsLogPath, 'utf8').slice(beforeInertLog2);
  assert(inertSlice2.includes('plan the work') && !inertSlice2.includes('SPECKIT FEATURE FOLDER:'),
    'second ordinary planning run proceeded without SPECKIT prompt');

  console.log('Spec Kit script guard checks passed.');
  console.log('Preserved fixture:', fixture);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { try { server?.kill(); } catch { } });
