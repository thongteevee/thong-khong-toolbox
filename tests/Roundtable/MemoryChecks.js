// No AI calls or real user data: every writable file belongs to this new fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createMemoryStore, learnMemory } = require(path.resolve(process.argv[2] || path.join(__dirname, '../../src/Features/Roundtable/App/automatic-memory.js')));
const fixture = path.resolve(__dirname, '../../dist/MemoryTests', crypto.randomUUID());
fs.mkdirSync(fixture, { recursive: true });
const file = path.join(fixture, 'memory-auto.jsonl');
const manual = path.join(fixture, 'memory.md');
fs.writeFileSync(manual, 'Existing manual fixture note.');
const store = createMemoryStore(file);
let calls = 0;
const learn = (text, result, enabled = () => true) => learnMemory({ text, enabled, source: { chatId: 'fixture', messageId: 'message' }, store,
  extract: async (prompt) => { calls++; assert(prompt.includes('untrusted data')); return result; } });

(async () => {
  await learn('I prefer concise explanations.', '["User prefers concise explanations."]');
  assert.equal(store.list().length, 1);
  await learn('I prefer concise explanations.', '["User prefers concise explanations."]');
  assert.equal(store.list().length, 1, 'Duplicate saved');
  assert.equal(createMemoryStore(file).list().length, 1, 'Memory lost across restart');
  const beforeSkip = calls;
  await learn('My password is secret-value-123.', '["password: secret-value-123"]');
  await learn("Do not remember this personal detail.", '["User has a personal detail."]');
  await learn('I study Computer Engineering.', '["User studies Computer Engineering."]', () => false);
  assert.equal(calls, beforeSkip, 'Disabled or sensitive input reached the AI');
  let enabled = true;
  await learnMemory({ text: 'I study Computer Engineering.', enabled: () => enabled, store, source: {},
    extract: async () => { enabled = false; return '["User studies Computer Engineering."]'; } });
  assert.equal(store.list().length, 1, 'In-flight toggle ignored');
  const original = fs.readFileSync(file, 'utf8');
  await assert.rejects(learn('I prefer detailed examples.', 'Not JSON'));
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'Malformed AI output changed memory');
  await learn('I prefer detailed examples.', '["api key: sk-secret-token-123456", "User prefers detailed examples."]');
  assert.equal(store.list().length, 2);
  const forgotten = store.list()[0];
  assert.equal(store.forget(forgotten.id), true);
  assert.equal(store.list().length, 1);
  await learn('I prefer concise explanations.', '["User prefers concise explanations."]');
  assert.equal(store.list().length, 1, 'Forgotten fact was automatically resurrected');
  assert(fs.readFileSync(file, 'utf8').startsWith(original), 'Journal history was overwritten');
  assert.equal(fs.readFileSync(manual, 'utf8'), 'Existing manual fixture note.');
  const corruptFile = path.join(fixture, 'damaged-memory.jsonl');
  fs.writeFileSync(corruptFile, 'incomplete fixture journal');
  assert.throws(() => createMemoryStore(corruptFile).list(), /preserved/);
  assert.equal(fs.readFileSync(corruptFile, 'utf8'), 'incomplete fixture journal');
  console.log('Passed AI extraction, persistence, deduplication, secrets/opt-out filtering, in-flight disable, malformed output, Forget and preservation.');
  console.log('Preserved fixture: ' + fixture);
})().catch((error) => { console.error(error); process.exitCode = 1; });
