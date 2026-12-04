const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/MemoryIntegration', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);
const manual = path.join(data, 'memory.md'); fs.writeFileSync(manual, 'Existing manual fixture note.');
for (const name of ['server.js', 'automatic-memory.js', 'automatic-topic.js', 'usage-metrics.js', 'quota-reader.js', 'model-catalog.js']) fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
fs.writeFileSync(path.join(fixture, 'adapters.js'), `module.exports={claude:{name:'Claude',short:'Cl',color:'#123',strengths:'test',models:['default'],efforts:['default','low'],cmd:'node',args:()=>[require('path').join(__dirname,'fake-cli.js')]}};`);
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>console.log(input.includes('Select up to 3 durable facts')?'["User prefers concise explanations."]':input.includes('Create a concise 3-7 word chat topic')?'{"title":"Concise Explanation Preferences"}':'Fixture reply.'));`);
const delay = () => new Promise((resolve) => setTimeout(resolve, 100));
let server;
(async () => {
  const listener = net.createServer(); await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise((resolve) => listener.close(resolve));
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '' }, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    assert(response.ok, route + ': ' + response.status); return response.json();
  };
  for (let i = 0; i < 50; i++) { try { await api('/api/meta'); break; } catch { await delay(); if (i === 49) throw new Error('Fixture server did not start'); } }
  const chat = await api('/api/chats', 'POST', { settings: { mode: 'everyone', callOn: false, autoMemory: true, useMemory: true } });
  const response = await fetch(url + '/api/chats/' + chat.id + '/send', { method: 'POST', body: JSON.stringify({ text: 'I prefer concise explanations.' }) });
  assert(response.ok); const events = await response.text(); assert(events.includes('Fixture reply.'), events);
  let memory;
  for (let i = 0; i < 50; i++) { memory = await api('/api/memory'); if (memory.automatic.length) break; await delay(); }
  assert.equal(memory.automatic.length, 1, 'Normal conversation did not learn memory');
  assert.equal(memory.manual, 'Existing manual fixture note.');
  assert(memory.text.includes('User prefers concise explanations.'));
  let updatedChat;
  for (let i = 0; i < 50; i++) { updatedChat = await api('/api/chats/' + chat.id); if (updatedChat.title === 'Concise Explanation Preferences') break; await delay(); }
  assert.equal(updatedChat.title, 'Concise Explanation Preferences', 'Chat title did not update from the actual topic');
  const usage = await api('/api/usage');
  assert.equal(usage.totals.claude.calls, 3, 'Replies and background helpers were not all counted');
  assert.equal(usage.totals.claude.helperCalls, 2);
  assert.equal(usage.totals.claude.input, null, 'Unreported tokens were invented');
  const models = await api('/api/model-catalog/claude');
  assert(models.some((model) => model.id === 'default'));
  await api('/api/memory/forget', 'POST', { id: memory.automatic[0].id });
  assert.equal((await api('/api/memory')).automatic.length, 0);
  assert.equal(fs.readFileSync(manual, 'utf8'), 'Existing manual fixture note.');
  assert((await (await fetch(url)).text()).includes('Start conversation'));
  assert((await (await fetch(url + '/conversation.js')).text()).includes('createConversation'));
  await api('/api/shutdown', 'POST');
  console.log('Passed HTTP conversation-to-memory extraction using a fake CLI, shared retrieval, Forget, preserved notes and served voice UI. No paid AI calls.');
  console.log('Preserved fixture: ' + fixture);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { if (server && server.exitCode === null) server.kill(); });
