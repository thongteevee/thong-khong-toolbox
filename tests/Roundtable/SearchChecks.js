// Message search finds words across chats, skips errors, and requires every word.
// Run: node tests/Roundtable/SearchChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net'), http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/SearchChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js')) fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);

const request = (port, method, p, body) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
    let text = ''; res.on('data', (d) => (text += d)); res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
  });
  req.on('error', reject); if (body) req.write(JSON.stringify(body)); req.end();
});

let server;
(async () => {
  const listener = net.createServer(); await new Promise((r) => listener.listen(0, '127.0.0.1', r));
  const port = listener.address().port; await new Promise((r) => listener.close(r));
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '' } });
  for (let i = 0; i < 100; i++) { try { await request(port, 'GET', '/api/chats'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const a = (await request(port, 'POST', '/api/chats', {})).body, b = (await request(port, 'POST', '/api/chats', {})).body;
  const fileOf = (id) => [path.join(data, 'chats', id + '.json'), path.join(data, id + '.json')].find((f) => fs.existsSync(f));
  const seed = (c, title, messages) => { const f = fileOf(c.id); const j = JSON.parse(fs.readFileSync(f, 'utf8')); Object.assign(j, { title, messages }); fs.writeFileSync(f, JSON.stringify(j)); };
  seed(a, 'Signals', [{ id: 'a1', who: 'user', text: 'Fourier transform of a rectangular pulse?' }, { id: 'a2', who: 'claude', text: 'It is a sinc function of frequency.' }]);
  seed(b, 'Travel', [{ id: 'b1', who: 'gemini', text: 'Rate limit: sinc failed', error: true }, { id: 'b2', who: 'gpt', text: 'Montreal in the fall.' }]);
  const search = async (q) => (await request(port, 'GET', '/api/search?q=' + encodeURIComponent(q))).body;
  assert.deepEqual((await search('SINC')).map((h) => h.messageId), ['a2'], 'case-insensitive match that skips error replies');
  assert.deepEqual((await search('rectangular fourier')).map((h) => [h.chatId, h.who]), [[a.id, 'user']], 'all words must match');
  assert.deepEqual(await search('sinc montreal'), [], 'words spread over two messages do not match');
  assert.deepEqual(await search('x'), [], 'single characters are ignored');
  assert.equal((await search('montreal'))[0].title, 'Travel');
  await request(port, 'POST', '/api/shutdown');
  console.log('Passed message search: case, every-word matching, error replies skipped, short queries ignored.');
})().catch((error) => { console.error(error.message); process.exitCode = 1; })
  .finally(() => { if (server && server.exitCode === null) server.kill(); });
