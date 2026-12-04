const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { createApiKeyStore, maskSecret } = require('../../src/Features/Roundtable/App/api-keys-store');

const fixtureDir = path.resolve(__dirname, '../../dist/ApiKeysChecks', crypto.randomUUID());
fs.mkdirSync(fixtureDir, { recursive: true });
const file = path.join(fixtureDir, 'api-keys.json');

assert.equal(maskSecret('xai-1234567890abcdef'), 'xai-…cdef');
assert.equal(maskSecret('short'), '*****');

const store = createApiKeyStore(file);
assert.equal(store.status().grok.hint, '');
assert.deepEqual(store.envFor('grok'), {});

const saved = store.set('grok', { key: '  xai-supersecret9999  ' });
assert.equal(saved.storedLocally, true);
assert.equal(saved.configured, true);
assert.equal(saved.mode, 'cli');
assert.equal(saved.hint, 'xai-…9999');
assert.ok(!saved.hint.includes('supersecret'), 'Status hint must mask full API key.');
assert.deepEqual(store.envFor('grok'), { XAI_API_KEY: 'xai-supersecret9999', GROK_CODE_XAI_API_KEY: 'xai-supersecret9999' });

// Verify global & per-provider CLI <-> API toggle:
assert.equal(store.connectionMode(), 'cli');
assert.equal(store.setConnectionMode('api'), 'api');
assert.equal(store.effectiveMode('gpt'), 'api');
assert.equal(store.set('gpt', { mode: 'cli' }).mode, 'cli');
assert.equal(store.effectiveMode('gpt'), 'cli');
assert.equal(store.rawConfig('grok').mode, 'api');
assert.equal(store.rawConfig('grok').key, 'xai-supersecret9999');

// Verify persistence across new store instance and preservation on unreadable JSON:
const reloaded = createApiKeyStore(file);
assert.equal(reloaded.connectionMode(), 'api');
assert.equal(reloaded.effectiveMode('gpt'), 'cli');
assert.equal(reloaded.status().grok.hint, 'xai-…9999');
assert.equal(reloaded.remove('grok'), true);
assert.equal(reloaded.status().grok.storedLocally, false);

const damagedFile = path.join(fixtureDir, 'damaged-keys.json');
fs.writeFileSync(damagedFile, '{corrupt', 'utf8');
assert.throws(() => createApiKeyStore(damagedFile).status(), /preserved/);
assert.equal(fs.readFileSync(damagedFile, 'utf8'), '{corrupt');

console.log('Passed API key store masking, env injection, persistence, deletion, and damaged-file preservation.');
console.log('Preserved fixture:', fixtureDir);
