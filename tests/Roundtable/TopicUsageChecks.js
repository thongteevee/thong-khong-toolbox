const assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const app = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { updateTopic } = require(path.join(app, 'automatic-topic'));
const { usageFromEvent, codexWindows, codexCredits, claudeQuota, geminiWindows, createUsageLedger } = require(path.join(app, 'usage-metrics'));
const { readQuota } = require(path.join(app, 'quota-reader'));
const { formatQuota } = require(path.join(app, 'public/usage-panel'));
const { readCodexCatalog } = require(path.join(app, 'model-catalog'));
const { choices } = require(path.join(app, 'public/model-picker'));
const clone = (value) => JSON.parse(JSON.stringify(value));

(async () => {
  let chat = { id: 'fixture', title: 'Hello, checking in', settings: {}, messages: [{ id: 'u1', who: 'user', text: 'Help me plan an FPGA project.' }] };
  let calls = 0;
  const update = (extract) => updateTopic({ chatId: chat.id, load: () => clone(chat), save: (next) => { chat = clone(next); }, extract });
  await update(async (prompt) => { calls++; assert(prompt.includes('actual subject')); return '{"title":"FPGA Project Planning"}'; });
  assert.equal(chat.title, 'FPGA Project Planning');
  chat.messages.push({ id: 'u2', who: 'user', text: 'Now help me write my internship resume.' });
  await update(async () => '{"title":"Internship Resume Draft"}');
  assert.equal(chat.title, 'Internship Resume Draft');
  const unchanged = chat.title;
  await update(async () => '{"title":""}'); assert.equal(chat.title, unchanged);
  await assert.rejects(update(async () => 'Not JSON')); assert.equal(chat.title, unchanged);
  await update(async () => { chat.titleManual = true; chat.title = 'My chosen title'; return '{"title":"Overwritten"}'; });
  assert.equal(chat.title, 'My chosen title');
  await update(async () => { throw Error('Manual title triggered a model call'); });
  chat.titleManual = false;
  await update(async () => { chat.messages.push({ id: 'u3', who: 'user', text: 'A different subject.' }); return '{"title":"Stale title"}'; });
  assert.equal(chat.title, 'My chosen title');
  chat.settings.autoTopic = false;
  await update(async () => { throw Error('Disabled topic triggered a model call'); });

  assert.deepEqual(usageFromEvent('gpt', { type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 35, cached_input_tokens: 80 } }), { input: 120, output: 35, cached: 80 });
  assert.equal(usageFromEvent('gemini', { event: 'result', result: {} }), null);
  const windows = codexWindows({ rateLimitsByLimitId: { codex: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1234 } } } });
  assert.equal(windows[0].usedPercent, 25); assert.equal(windows[0].resetsAt, 1234);
  assert.equal(geminiWindows({ models: [{ name: 'Gemini', quotaInfo: { remainingFraction: 0.6, resetTime: '2026-12-04T00:00:00Z' } }] })[0].usedPercent, 40);
  assert.deepEqual(geminiWindows({ unfamiliar: 123 }), []);
  assert(formatQuota({ windows: [] }).includes('not checked'));
  // Claude CLI format since late 2026: numbers under unifiedWindows. The older top-level form still works.
  const claude = claudeQuota({ status: 'allowed', rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false,
    unifiedWindows: { seven_day: { utilization: 0.27, resetsAt: 1796842800 }, five_hour: { utilization: 0.51, resetsAt: 1796388600 } } });
  assert.deepEqual(claude.windows.map((w) => [w.label, Math.round(w.usedPercent), w.resetsAt]),
    [['Current session', 51, 1796388600], ['This week', 27, 1796842800]]);
  assert.equal(claude.credits, 'Extra usage off');
  assert.equal(claudeQuota({ utilization: 0.4, rateLimitType: 'five_hour', resetsAt: 5 }).windows[0].label, 'Current session');
  assert.equal(claudeQuota({ utilization: 0.4, rateLimitType: 'seven_day_sonnet', resetsAt: 1796388600000 }).windows[0].resetsAt, 1796388600);
  assert.equal(claudeQuota({ status: 'allowed' }), null);
  const codexFull = { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 }, secondary: { usedPercent: 47, windowDurationMins: 10080 },
    credits: { hasCredits: true, unlimited: false, balance: '2241.05' } }, rateLimitResetCredits: { credits: [{ status: 'available' }, { status: 'used' }] } };
  assert.deepEqual(codexWindows(codexFull).map((w) => w.label), ['Current session', 'This week']);
  assert.equal(codexCredits(codexFull), '2,241 credits left · 1 free limit reset');
  assert.equal(codexCredits({ rateLimitsByLimitId: { first: {}, codex: { credits: { balance: '42' } } } }), '42 credits left');
  assert.equal(codexCredits({ rateLimits: {} }), null);
  assert(formatQuota({ windows: claude.windows, credits: 'Extra usage off' }).endsWith('Extra usage off'));
  assert(formatQuota({ windows: [{ label: 'Current session', usedPercent: 50, resetsAt: 1 }] }).includes('0% used'));
  assert(formatQuota({ windows: [{ label: 'Current session', usedPercent: 50, resetsAt: 0 }] }).includes('50% used'));
  const fixture = path.resolve(__dirname, '../../dist/TopicUsageTests', crypto.randomUUID()); fs.mkdirSync(fixture, { recursive: true });
  const file = path.join(fixture, 'usage.jsonl');
  const modelFile = path.join(fixture, 'models-cache.json');
  fs.writeFileSync(modelFile, JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }] },
    { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2 Astra', supported_reasoning_levels: [{ effort: 'high' }] }] }));
  const catalog = readCodexCatalog(modelFile);
  assert(catalog.some((model) => model.id === 'gpt-6.2-sol' && model.efforts.includes('ultra')));
  assert(catalog.some((model) => model.id === 'gpt-6.2-astra'));
  assert.equal(choices(catalog, 'custom-model').at(-1).id, 'custom-model');
  assert.equal(choices(catalog, 'gpt-6.2-sol').length, 2);
  assert.deepEqual(readCodexCatalog(path.join(fixture, 'missing-cache.json')), []);
  const ledger = createUsageLedger(file);
  ledger.record({ id: 'gpt', purpose: 'reply', input: 120, output: 35, durationMs: 500 });
  ledger.record({ id: 'gpt', purpose: 'topic', durationMs: 200 });
  const totals = createUsageLedger(file).totals(['gpt', 'gemini']);
  assert.equal(totals.gpt.calls, 2); assert.equal(totals.gpt.helperCalls, 1); assert.equal(totals.gpt.reportedCalls, 1);
  assert.equal(totals.gpt.input, 120); assert.equal(totals.gemini.input, null);

  let requested = [];
  const fakeLaunch = (command, args) => {
    requested.push([command, args]);
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdin = new EventEmitter(); child.stdin.end = () => {}; child.kill = () => {};
    child.stdin.write = (line) => {
      const message = JSON.parse(line);
      if (message.id === 1) setImmediate(() => child.stdout.emit('data', JSON.stringify({ id: 1, result: {} }) + '\n'));
      if (message.id === 2) setImmediate(() => child.stdout.emit('data', JSON.stringify({ id: 2, result: { rateLimits: { primary: { usedPercent: 12, resetsAt: 2345 } } } }) + '\n'));
    };
    return child;
  };
  const quota = await readQuota('gpt', fakeLaunch);
  assert.equal(quota.windows[0].usedPercent, 12); assert.equal(quota.windows[0].resetsAt, 2345);
  assert.deepEqual(requested[0], ['codex', ['app-server']]);
  assert.equal((await readQuota('claude')).windows.length, 0);
  console.log('Passed topic generation/change, manual-title protection, stale results, opt-out, reported token totals, missing metrics, quota formats and mocked read-only quota protocol.');
  console.log('Preserved fixture: ' + fixture);
})().catch((error) => { console.error(error); process.exitCode = 1; });
