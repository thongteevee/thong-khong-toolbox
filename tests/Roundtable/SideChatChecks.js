// Side chats: split off from a message, nest under the main chat, and report the latest answers back.
// Run: node tests/Roundtable/SideChatChecks.js
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net'), http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/SideChatChecks', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
for (const name of fs.readdirSync(appSource)) if (name.endsWith('.js')) fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);

const request = (port, method, p, body) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: p,
    headers: { Host: `127.0.0.1:${port}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) } }, (res) => {
    let text = ''; res.on('data', (d) => (text += d));
    res.on('end', () => { let json = null; try { json = text ? JSON.parse(text) : null; } catch {} resolve({ status: res.statusCode, body: json }); });
  });
  req.on('error', reject);
  if (body !== undefined) req.write(JSON.stringify(body));
  req.end();
});

let server;
(async () => {
  const listener = net.createServer(); await new Promise((r) => listener.listen(0, '127.0.0.1', r));
  const port = listener.address().port; await new Promise((r) => listener.close(r));
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '', ROUNDTABLE_PUBLIC_ORIGIN: '' } });
  for (let i = 0; i < 100; i++) { try { await request(port, 'GET', '/api/chats'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const file = (id) => path.join(data, 'chats', id + '.json');
  const edit = (id, change) => { const c = JSON.parse(fs.readFileSync(file(id), 'utf8')); change(c); fs.writeFileSync(file(id), JSON.stringify(c)); };

  const main = (await request(port, 'POST', '/api/chats', {})).body;
  edit(main.id, (c) => { c.title = 'Trip plan'; c.messages = [
    { id: 'm1', who: 'user', text: 'Plan a weekend in Boston', t: 1 },
    { id: 'm2', who: 'claude', text: 'Day 1: Freedom Trail...', t: 2 },
    { id: 'm3', who: 'user', text: 'What about food?', t: 3 }] });

  // Split off at m2: the side chat starts with the conversation up to there and links back.
  const side = (await request(port, 'POST', `/api/chats/${main.id}/branch`, { messageId: 'm2', side: true })).body;
  assert.equal(side.parentId, main.id);
  assert.equal(side.splitAt, 2);
  assert.equal(side.title, 'Trip plan (side chat)');
  assert.deepEqual(side.messages.map((m) => m.id), ['m1', 'm2']);
  const plainBranch = (await request(port, 'POST', `/api/chats/${main.id}/branch`, { messageId: 'm2' })).body;
  assert.equal(plainBranch.parentId, undefined, 'An ordinary branch must not become a side chat');
  const listed = (await request(port, 'GET', '/api/chats')).body;
  assert.equal(listed.find((c) => c.id === side.id).parentId, main.id);
  assert.equal(listed.find((c) => c.id === main.id).parentId, null);

  // Nothing asked in the side chat yet: the copied messages are not a report.
  const empty = await request(port, 'POST', `/api/chats/${side.id}/report`);
  assert.equal(empty.status, 400);
  assert.equal((await request(port, 'POST', `/api/chats/${main.id}/report`)).status, 404, 'A main chat has nothing to report to');

  edit(side.id, (c) => c.messages.push(
    { id: 's1', who: 'user', text: 'Compare two train options', t: 10 },
    { id: 's2', who: 'claude', text: 'Old answer that should not be reported', t: 11 },
    { id: 's3', who: 'user', text: 'Which train is cheaper?', t: 12 },
    { id: 's4', who: 'claude', text: 'Amtrak Northeast Regional, about $60.', t: 13 },
    { id: 's5', who: 'gpt', text: 'Rate limit reached', error: true, t: 14 },
    { id: 's6', who: 'gemini', text: 'Agree: Northeast Regional.', t: 15 }));

  const mainBefore = JSON.parse(fs.readFileSync(file(main.id), 'utf8'));
  const done = await request(port, 'POST', `/api/chats/${side.id}/report`);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.parentId, main.id);
  const after = (await request(port, 'GET', `/api/chats/${main.id}`)).body;
  assert.equal(after.messages.length, mainBefore.messages.length + 1, 'Exactly one report message is added');
  const report = after.messages.at(-1);
  assert.equal(report.who, 'report'); assert.equal(report.from, side.id);
  assert.match(report.text, /^Asked: Which train is cheaper\?/);
  assert.match(report.text, /\*\*Claude:\*\*\nAmtrak Northeast Regional/);
  assert.match(report.text, /\*\*Gemini:\*\*\nAgree/);
  assert.doesNotMatch(report.text, /Old answer|Rate limit/, 'Only the latest round, without failed replies, is reported');
  assert.deepEqual(after.messages.slice(0, 3).map((m) => m.id), ['m1', 'm2', 'm3'], 'The main chat history is unchanged');
  assert.ok((await request(port, 'GET', `/api/chats/${side.id}`)).body.reportedAt);

  // The main chat's AIs see the report by name in their prompt history.
  const search = (await request(port, 'GET', '/api/search?q=Northeast%20Regional')).body;
  assert.ok(search.some((hit) => hit.id === main.id || hit.chatId === main.id), 'Report text is searchable in the main chat');

  // Deleting the main chat keeps the side chat; reporting then explains why it can't.
  await request(port, 'DELETE', `/api/chats/${main.id}`);
  assert.equal((await request(port, 'GET', `/api/chats/${side.id}`)).status, 200);
  const orphan = await request(port, 'POST', `/api/chats/${side.id}/report`);
  assert.equal(orphan.status, 404); assert.match(orphan.body.error, /no longer exists/);

  // Page wiring.
  const page = fs.readFileSync(path.join(appSource, 'public', 'index.html'), 'utf8');
  for (const marker of ['Split off to a side chat', 'function splitOff', 'Report back', 'function renderReport', "chat-item' + (nested ? ' side'"])
    assert.ok(page.includes(marker), 'Page is missing ' + marker);

  await request(port, 'POST', '/api/shutdown');
  console.log('Passed side chats: split off with link back, nesting data, latest-round report without failed replies, unchanged main history, and deleted main chat handling.');
})().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => { if (server && server.exitCode === null) server.kill(); });
