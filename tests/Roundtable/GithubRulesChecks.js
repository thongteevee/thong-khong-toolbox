// Rules from GitHub repos: preview lists only agent rule files, install fetches them on the server (never trusting page text),
// installed rules reach every chat prompt, can be turned off or removed, and only this PC may change them.
// GitHub is a fake local server; the AI is a fake CLI that records its prompt. Nothing real is fetched or installed.
// Run: node tests/Roundtable/GithubRulesChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net'), http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { parseRepo } = require(path.join(appSource, 'github-rules.js'));

assert.deepEqual(parseRepo('https://github.com/DietrichGebert/ponytail'), { owner: 'DietrichGebert', repo: 'ponytail' });
assert.deepEqual(parseRepo('github.com/a-b/c.d/tree/main/skills'), { owner: 'a-b', repo: 'c.d' });
assert.deepEqual(parseRepo('owner/repo.git'), { owner: 'owner', repo: 'repo' });
for (const bad of ['', 'https://gitlab.com/a/b', 'just-a-name', '../etc', 'https://github.com/../x']) assert.throws(() => parseRepo(bad), /Paste a GitHub repo/, bad);

const fixture = path.resolve(__dirname, '../../dist/GithubRulesChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);
for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js') && name !== 'adapters.js') fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
const bin = path.join(fixture, 'bin'); fs.mkdirSync(bin);
const temp = path.join(fixture, 'temp'); fs.mkdirSync(temp);
const win = process.platform === 'win32';
fs.writeFileSync(path.join(bin, 'fixture-claude' + (win ? '.cmd' : '')), win
  ? '@echo off\r\n"' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" %*\r\n'
  : '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" "$@"\n', { mode: 0o755 });
fs.writeFileSync(path.join(fixture, 'adapters.js'), "module.exports={claude:{name:'Claude',short:'Cl',color:'#123',strengths:'test',models:['default'],efforts:['default'],cmd:'fixture-claude',args:()=>[]}};");
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), String.raw`
let input = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => { require('fs').appendFileSync(require('path').join(__dirname, 'prompts.log'), JSON.stringify(input) + '\n'); console.log('ok'); });
`);
const lastPrompt = () => JSON.parse(fs.readFileSync(path.join(fixture, 'prompts.log'), 'utf8').trim().split('\n').at(-1));

// fake GitHub: one repo with rule files, a README (not offered) and a deep file (too deep)
const files = {
  'AGENTS.md': '# Lazy rules\nWrite the least code. MARKER-AGENTS\n',
  'skills/review/SKILL.md': '---\nname: review\n---\nReview like a senior. MARKER-SKILL\n',
  'README.md': 'Readme text MARKER-README\n',
  'a/b/c/d/SKILL.md': 'too deep\n',
};
const hits = [];
const fake = http.createServer((req, res) => {
  hits.push(req.url);
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
  if (req.url === '/api/repos/acme/agent-rules') return send(200, { full_name: 'acme/agent-rules', html_url: 'https://github.com/acme/agent-rules', description: 'Rules for agents', stargazers_count: 1234, license: { spdx_id: 'MIT' }, default_branch: 'trunk' });
  if (req.url === '/api/repos/acme/agent-rules/git/trees/trunk?recursive=1') return send(200, { tree: Object.entries(files).map(([p, t]) => ({ path: p, type: 'blob', size: t.length })).concat({ path: 'skills', type: 'tree' }) });
  const raw = req.url.match(/^\/raw\/acme\/agent-rules\/trunk\/(.+)$/);
  if (raw && files[decodeURIComponent(raw[1])]) return send(200, files[decodeURIComponent(raw[1])], 'text/plain');
  if (req.url === '/api/repos/acme/busy') return send(403, { message: 'rate limited' });
  send(404, { message: 'Not Found' });
});

const delay = (ms = 100) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => { const l = net.createServer(); await new Promise((r) => l.listen(0, '127.0.0.1', r)); const p = l.address().port; await new Promise((r) => l.close(r)); return p; };
let server;
(async () => {
  const ghPort = await freePort(); await new Promise((r) => fake.listen(ghPort, '127.0.0.1', r));
  const port = await freePort();
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '',
    TMPDIR: temp, TEMP: temp, TMP: temp, CLAUDE_QUOTA_PROBE_MS: '0',
    GITHUB_API_BASE: `http://127.0.0.1:${ghPort}/api`, GITHUB_RAW_BASE: `http://127.0.0.1:${ghPort}/raw` };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  env[pathKey] = bin + path.delimiter + env[pathKey];
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  const call = async (route, method = 'GET', body, headers = {}) => {
    const r = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const api = async (route, method, body) => { const r = await call(route, method, body); assert(r.status < 300, route + ': ' + r.status + ' ' + JSON.stringify(r.body)); return r.body; };
  for (let i = 0; i < 80; i++) { try { await api('/api/meta'); break; } catch { await delay(); } }
  const chat = await api('/api/chats', 'POST', { settings: { mode: 'everyone', autoMemory: false, autoTopic: false, useMemory: false } });
  const ask = async (text) => { const r = await fetch(url + '/api/chats/' + chat.id + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }); await r.text(); return lastPrompt(); };

  // preview: rule files only, shallow first, with repo facts
  const p = await api('/api/rules/preview', 'POST', { url: 'https://github.com/acme/agent-rules' });
  assert.deepEqual(p.files.map((f) => f.path), ['AGENTS.md', 'skills/review/SKILL.md'], 'README and too-deep files are not offered');
  assert.equal(p.repo.license, 'MIT'); assert.equal(p.repo.stars, 1234); assert.equal(p.repo.ref, 'trunk');
  assert.match(p.files[0].preview, /MARKER-AGENTS/);
  assert.match((await call('/api/rules/preview', 'POST', { url: 'acme/missing' })).body.error, /not found, or it is private/);
  assert.match((await call('/api/rules/preview', 'POST', { url: 'acme/busy' })).body.error, /limiting requests/);

  // nothing installed yet: prompts carry no GitHub rules
  assert(!/installed from GitHub/.test(await ask('hello')));

  // install: the server fetches the text itself; page-sent text and non-rule paths are ignored
  assert.match((await call('/api/rules', 'POST', { url: 'acme/agent-rules', paths: ['README.md', '../secret/AGENTS.md'] })).body.error, /Pick at least one file/);
  const inst = await api('/api/rules', 'POST', { url: 'acme/agent-rules', paths: ['AGENTS.md', 'skills/review/SKILL.md', 'README.md'], text: 'INJECTED' });
  assert.equal(inst.installed.length, 2);
  assert.deepEqual(inst.rules.map((r) => [r.repo, r.path, r.enabled]), [['acme/agent-rules', 'AGENTS.md', true], ['acme/agent-rules', 'skills/review/SKILL.md', true]]);
  assert(!JSON.stringify(inst).includes('MARKER-AGENTS'), 'the list does not send full rule text back');
  let prompt = await ask('second question');
  assert(prompt.includes('installed from GitHub') && prompt.includes('MARKER-AGENTS') && prompt.includes('MARKER-SKILL'), 'installed rules reach the prompt');
  assert(prompt.includes('--- From github.com/acme/agent-rules (AGENTS.md) ---'));
  assert(!prompt.includes('MARKER-README') && !prompt.includes('INJECTED'));

  // reinstalling replaces, not duplicates
  assert.equal((await api('/api/rules', 'POST', { url: 'acme/agent-rules', paths: ['AGENTS.md'] })).rules.length, 2);

  // turn off and remove
  const agents = inst.rules.find((r) => r.path === 'AGENTS.md');
  await api('/api/rules/' + agents.id, 'PATCH', { enabled: false });
  prompt = await ask('third');
  assert(!prompt.includes('MARKER-AGENTS') && prompt.includes('MARKER-SKILL'), 'a turned-off rule leaves the prompt');
  const skill = inst.rules.find((r) => r.path !== 'AGENTS.md');
  assert.equal((await api('/api/rules/' + skill.id, 'DELETE')).rules.length, 1);

  // only this PC may change rules; anyone signed in may read the list
  const remote = { 'X-Forwarded-For': '203.0.113.9' };
  for (const [route, method, body] of [['/api/rules/preview', 'POST', { url: 'acme/agent-rules' }], ['/api/rules', 'POST', { url: 'acme/agent-rules', paths: ['AGENTS.md'] }],
    ['/api/rules/' + agents.id, 'PATCH', { enabled: true }], ['/api/rules/' + agents.id, 'DELETE']]) {
    assert.equal((await call(route, method, body, remote)).status, 403, route + ' from a phone');
  }
  assert.equal((await api('/api/rules')).rules.length, 1, 'nothing changed');
  assert(hits.every((h) => h.startsWith('/api/repos/acme/') || h.startsWith('/raw/acme/agent-rules/')), 'only the fake GitHub was contacted');
  console.log('GitHub rules checks passed.');
})().catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => { server?.kill(); fake.close(); console.log('Preserved fixture: ' + fixture); });
