const assert = require('node:assert/strict');

const adapters = require('../../src/Features/Roundtable/App/adapters');

const gemini = adapters.gemini;
assert.ok(gemini, 'Gemini adapter is missing');

for (const write of [false, true]) {
  const args = gemini.args({ model: 'default', effort: 'default', write });
  // --disable-slash-commands makes agy ignore --mode, so chat replies could make edits.
  assert.ok(!args.includes('--disable-slash-commands'), 'agy must not get --disable-slash-commands');
  assert.ok(args.includes('--sandbox'));
  assert.equal(args[args.indexOf('--mode') + 1], write ? 'accept-edits' : 'plan');
}

const folderArgs = gemini.args({ model: 'default', effort: 'default', folder: 'C:\\proj', settingsFile: 'C:\\tmp\\s.json', write: false });
assert.equal(folderArgs[folderArgs.indexOf('--add-dir') + 1], 'C:\\proj');
assert.equal(folderArgs[folderArgs.indexOf('--settings') + 1], 'C:\\tmp\\s.json');
assert.equal(gemini.canReadFolder, true);

const content = (prompt) => JSON.parse(gemini.formatInput(prompt)).message.content;
assert.equal(content('hello'), 'hello');
assert.ok(!content('/skill run').trimStart().startsWith('/'), 'a prompt must not start with a slash command');
assert.ok(!content('  /x').trimStart().startsWith('/'));
assert.ok(content('/skill run').endsWith('/skill run'));

console.log('Passed Gemini (agy) adapter checks: plan mode kept, no slash-command flag, slash prompts guarded.');
