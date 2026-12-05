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

// DPAPI: keys on disk are encrypted for the current Windows user. Only files this test creates are read or written.
if (process.platform === 'win32') {
  const { DPAPI_PREFIX } = require('../../src/Features/Roundtable/App/api-keys-store');
  const sealedFile = path.join(fixtureDir, 'sealed-keys.json');
  const sealed = createApiKeyStore(sealedFile);
  sealed.set('grok', { key: 'xai-sealedsecret4242', baseUrl: 'https://example.invalid/v1' });
  const onDisk = fs.readFileSync(sealedFile, 'utf8');
  assert.ok(!onDisk.includes('sealedsecret'), 'the key is never written in plain text');
  const diskEntry = JSON.parse(onDisk).grok;
  assert.ok(diskEntry.keyProtected.startsWith(DPAPI_PREFIX), 'the key is stored as DPAPI ciphertext');
  assert.equal(diskEntry.key, undefined);
  assert.equal(diskEntry.baseUrl, 'https://example.invalid/v1', 'non-secret fields stay readable');
  const reopened = createApiKeyStore(sealedFile);
  assert.equal(reopened.rawConfig('grok').key, 'xai-sealedsecret4242', 'a new store decrypts it');
  assert.equal(reopened.status().grok.hint, 'xai-…4242');

  // An old plaintext file is moved over to the encrypted form when it is read, keeping every other field.
  const legacyFile = path.join(fixtureDir, 'legacy-keys.json');
  fs.writeFileSync(legacyFile, JSON.stringify({ _connectionMode: 'api', copilot: { key: 'github_pat_legacy7777', baseUrl: '', mode: 'cli', updatedAt: 1 } }), 'utf8');
  const legacy = createApiKeyStore(legacyFile);
  assert.deepEqual(legacy.envFor('copilot'), { COPILOT_GITHUB_TOKEN: 'github_pat_legacy7777', GH_TOKEN: 'github_pat_legacy7777' });
  const migrated = fs.readFileSync(legacyFile, 'utf8');
  assert.ok(!migrated.includes('github_pat_legacy7777'), 'plaintext keys are encrypted on first read');
  assert.equal(JSON.parse(migrated)._connectionMode, 'api');
  assert.equal(JSON.parse(migrated).copilot.mode, 'cli');
  assert.equal(createApiKeyStore(legacyFile).rawConfig('copilot').key, 'github_pat_legacy7777');

  // Ciphertext that can't be decrypted (another user or PC, or damage) is refused and the file is kept as it was.
  const foreignFile = path.join(fixtureDir, 'foreign-keys.json');
  const foreign = JSON.stringify({ grok: { keyProtected: DPAPI_PREFIX + Buffer.from('not real dpapi data').toString('base64') } });
  fs.writeFileSync(foreignFile, foreign, 'utf8');
  assert.throws(() => createApiKeyStore(foreignFile).status(), /could not be decrypted.*preserved/);
  assert.equal(fs.readFileSync(foreignFile, 'utf8'), foreign);
}

// Without a protector (not Windows) the store keeps working as before, in plain text.
const plainFile = path.join(fixtureDir, 'plain-keys.json');
createApiKeyStore(plainFile, { protector: null }).set('grok', { key: 'xai-plain0001' });
assert.equal(JSON.parse(fs.readFileSync(plainFile, 'utf8')).grok.key, 'xai-plain0001');

console.log('Passed API key store masking, env injection, persistence, deletion, damaged-file preservation, and DPAPI encryption with migration.');
console.log('Preserved fixture:', fixtureDir);
