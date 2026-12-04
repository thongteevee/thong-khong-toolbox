// Chat branching, pinning, and static/proxy edge checks.
// Run: node tests/Roundtable/BranchPinChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net'), http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/BranchPinChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js')) fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
fs.mkdirSync(path.join(fixture, 'public', 'subdir'), { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);

const request = (port, method, p, body, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({
    host: '127.0.0.1', port, method, path: p,
    headers: { Host: `127.0.0.1:${port}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
  }, (res) => {
    let text = ''; res.on('data', (d) => (text += d));
    res.on('end', () => {
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch {}
      resolve({ status: res.statusCode, text, body: json });
    });
  });
  req.on('error', reject);
  if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
  req.end();
});

let server;
(async () => {
  const listener = net.createServer(); await new Promise((r) => listener.listen(0, '127.0.0.1', r));
  const port = listener.address().port; await new Promise((r) => listener.close(r));
  server = spawn(process.execPath, ['server.js'], {
    cwd: fixture, windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '' },
  });
  for (let i = 0; i < 100; i++) { try { await request(port, 'GET', '/api/chats'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

  // 1. Static directory guard: requesting a subdirectory inside public returns 404 without crashing.
  assert.equal((await request(port, 'GET', '/subdir')).status, 404, 'directory in public should return 404');
  assert.equal((await request(port, 'GET', '/podcast.js')).status, 200, 'static JS should still be served');

  // 2. Branching preserves messages up to the selected message, settings, projectId, and copies attachments.
  const project = (await request(port, 'POST', '/api/projects', { name: 'ECE 321' })).body;
  const older = (await request(port, 'POST', '/api/chats', { projectId: project.id })).body;
  const newer = (await request(port, 'POST', '/api/chats', {})).body;
  const upload = (await request(port, 'POST', `/api/chats/${older.id}/upload`, {
    name: 'notes.txt', type: 'text/plain', data: Buffer.from('branch attachment').toString('base64'),
  })).body;

  const chatPath = path.join(data, 'chats', older.id + '.json');
  const stored = JSON.parse(fs.readFileSync(chatPath, 'utf8'));
  stored.title = 'Signals Review';
  stored.messages = [
    { id: 'm1', who: 'user', text: 'First question', attachments: [upload], t: 1000 },
    { id: 'm2', who: 'claude', text: 'First answer', t: 2000 },
    { id: 'm3', who: 'user', text: 'Later tangent', t: 3000 },
  ];
  fs.writeFileSync(chatPath, JSON.stringify(stored));

  const missingBranch = await request(port, 'POST', `/api/chats/${older.id}/branch`, { messageId: 'nonexistent' });
  assert.equal(missingBranch.status, 404);

  const branched = await request(port, 'POST', `/api/chats/${older.id}/branch`, { messageId: 'm2' });
  assert.equal(branched.status, 200);
  assert.notEqual(branched.body.id, older.id);
  assert.equal(branched.body.projectId, project.id);
  assert.equal(branched.body.title, 'Signals Review (branch)');
  assert.deepEqual(branched.body.messages.map((m) => m.id), ['m1', 'm2']);
  assert.equal((await request(port, 'GET', branched.body.messages[0].attachments[0].url)).status, 200, 'branched attachment should be served independently');

  // Deleting original chat keeps the branched chat and its copied attachment intact.
  await request(port, 'DELETE', `/api/chats/${older.id}`);
  assert.equal((await request(port, 'GET', branched.body.messages[0].attachments[0].url)).status, 200, 'branched attachment must survive original chat deletion');

  // 3. Pinning puts pinned chats first in listChats and preserves updated timestamp.
  const oldUpdated = Date.now() - 10 * 24 * 60 * 60 * 1000;
  const oldPath = path.join(data, 'chats', newer.id + '.json');
  const oldChat = JSON.parse(fs.readFileSync(oldPath, 'utf8'));
  oldChat.updated = oldUpdated;
  fs.writeFileSync(oldPath, JSON.stringify(oldChat));
  await request(port, 'PATCH', `/api/chats/${newer.id}`, { pinned: true });
  await request(port, 'POST', '/api/chats', {}); // newer unpinned chat created afterwards
  const listed = (await request(port, 'GET', '/api/chats')).body;
  assert.equal(listed[0].id, newer.id, 'pinned chat must stay first even after newer chats are created');
  assert.equal(listed[0].pinned, true);
  assert.equal(listed[0].updated, oldUpdated, 'pin-only PATCH should preserve original updated timestamp');
  await request(port, 'PATCH', `/api/chats/${newer.id}`, { pinned: false });
  const unpinnedList = (await request(port, 'GET', '/api/chats')).body;
  assert.equal(unpinnedList.find((c) => c.id === newer.id).pinned, false);
  assert.equal(unpinnedList.find((c) => c.id === newer.id).updated, oldUpdated, 'unpin-only PATCH should preserve original updated timestamp');

  await request(port, 'POST', '/api/shutdown');
  console.log('Passed branching, attachment independence, pinning order, and static directory guard.');
})().catch((error) => { console.error(error.message); process.exitCode = 1; })
  .finally(() => { if (server && server.exitCode === null) server.kill(); });
