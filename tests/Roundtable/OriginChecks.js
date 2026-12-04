// Other websites must not reach the Roundtable server through the user's browser.
// Run: node tests/Roundtable/OriginChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net'), http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/OriginChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js')) fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);

const send = (port, { method = 'GET', p = '/api/projects', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let text = ''; res.on('data', (d) => (text += d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on('error', reject);
  if (body !== undefined) req.write(body);
  req.end();
});

let server;
(async () => {
  const listener = net.createServer(); await new Promise((r) => listener.listen(0, '127.0.0.1', r));
  const port = listener.address().port; await new Promise((r) => listener.close(r));
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '' } });
  for (let i = 0; i < 100; i++) { try { await send(port, { p: '/' }); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const self = `http://127.0.0.1:${port}`;
  const memory = (headers) => send(port, { method: 'POST', p: '/api/memory/append', body: JSON.stringify({ text: 'injected' }), headers });

  // A domain re-pointed at 127.0.0.1 keeps its own Host name.
  assert.equal((await send(port, { headers: { Host: `attacker.example:${port}` } })).status, 403, 'foreign Host was served');
  // A page on another site posting a "simple" request (text/plain body, no preflight).
  assert.equal((await memory({ Origin: 'https://attacker.example', 'Content-Type': 'text/plain' })).status, 403, 'cross-origin write accepted');
  assert.equal((await memory({ Origin: 'null', 'Content-Type': 'text/plain' })).status, 403, 'opaque-origin write accepted');
  assert.equal((await memory({ Origin: 'http://localhost:5173' })).status, 403, 'another local port could write');
  assert.equal((await send(port, { p: '/api/projects', headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403, 'cross-site API read accepted');
  assert.equal((await send(port, { method: 'POST', p: '/api/shutdown', headers: { Origin: 'https://attacker.example' } })).status, 403, 'cross-origin shutdown accepted');
  assert.ok(!fs.existsSync(path.join(data, 'memory.md')) || !fs.readFileSync(path.join(data, 'memory.md'), 'utf8').includes('injected'), 'memory was changed');

  // Roundtable's own page and the Toolbox launcher (no Origin header) still work.
  const own = await memory({ Origin: self, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(own.status, 200, 'own page could not write: ' + own.text);
  assert.equal((await send(port, { p: '/api/projects' })).status, 200, 'launcher-style read failed');
  assert.equal((await send(port, { headers: { Host: `localhost:${port}` } })).status, 200, 'localhost Host was refused');
  assert.equal((await send(port, { method: 'POST', p: '/api/shutdown' })).status, 200, 'launcher Stop was refused');
  await new Promise(resolve => server.once('close', resolve));
  const publicOrigin = 'https://roundtable.example';
  const code = crypto.randomUUID();
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: code, ROUNDTABLE_PUBLIC_ORIGIN: publicOrigin } });
  for (let i = 0; i < 100; i++) { try { await send(port, { p: '/' }); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  const proxy = { Host: new URL(publicOrigin).host, Origin: publicOrigin };
  assert.equal((await send(port, { headers: proxy })).status, 401, 'phone should be prompted to sign in');
  const login = await send(port, { method: 'POST', p: '/api/login', headers: proxy, body: JSON.stringify({ code }) });
  assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  assert(login.headers['set-cookie'][0].includes('; Secure'));
  for (const headers of [proxy, { Host: 'ROUNDTABLE.EXAMPLE:443', Origin: publicOrigin }, { Origin: publicOrigin, 'X-Forwarded-For': '192.0.2.1' }]) {
    assert.equal((await send(port, { headers: { ...headers, Cookie: cookie } })).status, 200);
    assert.equal((await send(port, { method: 'POST', p: '/api/chats', headers: { ...headers, Cookie: cookie }, body: '{}' })).status, 200);
    const voice = await send(port, { method: 'POST', p: '/api/calls/guest',
      headers: { ...headers, Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ callId: 'finished-fixture-call' }) });
    assert.equal(voice.status, 410, 'authenticated podcast request should reach the call handler');
  }
  assert.equal((await send(port, { method: 'POST', p: '/api/shutdown' })).status, 200);
  console.log('Passed origin controls, local launcher access and phone sign-in, chat and podcast routing through both proxy Host configurations.');
})().catch((error) => { console.error(error.message); process.exitCode = 1; })
  .finally(() => { if (server && server.exitCode === null) server.kill(); });
