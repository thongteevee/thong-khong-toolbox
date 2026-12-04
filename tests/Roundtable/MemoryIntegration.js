const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const appSource = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const fixture = path.resolve(__dirname, '../../dist/MemoryIntegration', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const data = path.join(fixture, 'data'); fs.mkdirSync(data);
const manual = path.join(data, 'memory.md'); fs.writeFileSync(manual, 'Existing manual fixture note.');
for (const name of ['server.js', 'automatic-memory.js', 'automatic-topic.js', 'usage-metrics.js', 'quota-reader.js', 'live-call.js', 'model-catalog.js']) fs.copyFileSync(path.join(appSource, name), path.join(fixture, name));
fs.cpSync(path.join(appSource, 'public'), path.join(fixture, 'public'), { recursive: true });
const bin = path.join(fixture, 'bin'); fs.mkdirSync(bin);
const temp = path.join(fixture, 'temp'); fs.mkdirSync(temp);
for (const id of ['claude', 'gpt']) {
  const win = process.platform === 'win32';
  const script = win ? '@echo off\r\n"' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' %*\r\n'
    : '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(fixture, 'fake-cli.js') + '" ' + id + ' "$@"\n';
  fs.writeFileSync(path.join(bin, 'fixture-' + id + (win ? '.cmd' : '')), script, { mode: 0o755 });
}
fs.writeFileSync(path.join(fixture, 'adapters.js'), `module.exports=Object.fromEntries(['claude','gpt'].map(id=>[id,{
  name:id==='claude'?'Claude':'GPT',short:id,color:'#123',strengths:'test',models:['default','fixture-fast'],efforts:['default','low','high'],
  cmd:'fixture-'+id,args:({model,effort})=>[model||'default',effort||'default']} ]));`);
fs.writeFileSync(path.join(fixture, 'fake-cli.js'), `
const [id,model,effort] = process.argv.slice(2);
if (model==='auth') { console.log(JSON.stringify({loggedIn:true})); process.exit(0); }
if (model==='login') {
  const signedIn = require('fs').existsSync(require('path').join(__dirname,'signed-in'));
  console.error(signedIn?'Logged in using ChatGPT':'Not logged in'); process.exit(signedIn?0:1);
}
let input=''; process.stdin.on('data',d=>input+=d); process.stdin.on('end',()=>{
  if (input.includes('Select up to 3 durable facts')) console.log('["User prefers concise explanations."]');
  else if (input.includes('Create a concise 3-7 word chat topic')) console.log('{"title":"Concise Explanation Preferences"}');
  else if (input.includes('Route the task.')) {
    require('fs').writeFileSync(require('path').join(__dirname,'last-router.json'), JSON.stringify({id,model,effort}));
    console.log(JSON.stringify({mode:'single',plan:[{id:'gpt',model:'fixture-fast',effort:'low'}]}));
  }
  else if (input.includes('Independently solve') && input.includes('Fixture reply.')) console.log('Reviewed the draft.');
  else console.log('Fixture reply. '+model+' '+effort);
});`);
const delay = () => new Promise((resolve) => setTimeout(resolve, 100));
let server;
(async () => {
  const listener = net.createServer(); await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise((resolve) => listener.close(resolve));
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ACCESS_CODE: '',
    CODEX_HOME: path.join(fixture, 'codex'), TMPDIR: temp, TEMP: temp, TMP: temp };
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH');
  env[pathKey] = bin + path.delimiter + env[pathKey];
  server = spawn(process.execPath, ['server.js'], { cwd: fixture, windowsHide: true, env, stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port;
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    assert(response.ok, route + ': ' + response.status); return response.json();
  };
  for (let i = 0; i < 50; i++) { try { await api('/api/meta'); break; } catch { await delay(); if (i === 49) throw new Error('Fixture server did not start'); } }
  const chat = await api('/api/chats', 'POST', { settings: { mode: 'everyone', callOn: false, autoMemory: true, useMemory: true, participants: { gpt: { enabled: false } } } });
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
  const first = await api('/api/health');
  assert(first.claude.ok && !first.gpt.ok && first.gpt.info.includes('Signed out'));
  fs.writeFileSync(path.join(fixture, 'signed-in'), 'Simulated login on this PC');
  assert((await api('/api/health')).gpt.ok);
  const auto = await api('/api/chats', 'POST', { settings: { autoMemory: false, autoTopic: false } });
  assert.equal(auto.settings.mode, 'auto');
  assert.equal(auto.settings.moderator.id, 'auto');
  const lastRouter = () => JSON.parse(fs.readFileSync(path.join(fixture, 'last-router.json'), 'utf8'));
  const turn = async text => {
    const response = await fetch(url + '/api/chats/' + auto.id + '/send', { method: 'POST', body: JSON.stringify({ text }) });
    return (await response.text()).trim().split('\n').map(JSON.parse).filter(event => event.type === 'end').map(event => event.message);
  };
  const simple = await turn('Hello!');
  assert.deepEqual(lastRouter(), { id: 'claude', model: 'haiku', effort: 'low' });
  assert.equal(simple.length, 1); assert.equal(simple[0].who, 'gpt'); assert.equal(simple[0].text, 'Fixture reply. fixture-fast low');
  const checked = await turn('Please cross-check this homework.');
  assert.equal(checked.length, 2); assert.equal(checked[0].who, 'gpt'); assert.equal(checked[1].who, 'claude');
  assert.equal(checked[1].reviewOf, checked[0].id); assert.equal(checked[1].text, 'Reviewed the draft.');
  await api('/api/chats/' + auto.id, 'PATCH', { settings: { participants: { gpt: { model: 'my-pinned-model', effort: 'high' }, claude: { enabled: false } } } });
  const alone = await turn('Check this research.');
  assert.deepEqual(lastRouter(), { id: 'gpt', model: 'default', effort: 'low' });
  assert.equal(alone.length, 1); assert.equal(alone[0].reviewOf, undefined);
  assert.equal(alone[0].text, 'Fixture reply. my-pinned-model high');
  await api('/api/chats/' + auto.id, 'PATCH', { settings: { moderator: { id: 'gpt', model: 'fixture-fast', effort: 'high' }, participants: { claude: { enabled: true } } } });
  await turn('Hello again!');
  assert.deepEqual(lastRouter(), { id: 'gpt', model: 'fixture-fast', effort: 'high' });
  await api('/api/shutdown', 'POST');
  console.log('Passed automatic memory and topics, account status before and after sign-in, Auto single response, two-provider homework review, and pinned model/effort with one provider. All providers were simulated.');
  console.log('Preserved fixture: ' + fixture);
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => { if (server && server.exitCode === null) server.kill(); });
