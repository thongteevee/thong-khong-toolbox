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
assert.ok(content('hello').endsWith('\n\nhello'), 'the prompt is sent whole');
assert.match(content('hello'), /^You have no terminal here/, 'Gemini is told up front it cannot run commands');
// A reply that is empty because a tool was blocked reports which one, so the server can ask again.
const result = (r) => gemini.parseLine({ event: 'result', result: r });
assert.deepEqual(result({ status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] }), { final: '', denied: ['Bash'] });
assert.deepEqual(result({ status: 'SUCCESS', response: 'Yes.' }), { final: 'Yes.' });
assert.ok(!content('/skill run').trimStart().startsWith('/'), 'a prompt must not start with a slash command');
assert.ok(!content('  /x').trimStart().startsWith('/'));
assert.ok(content('/skill run').endsWith('/skill run'));

console.log('Passed Gemini (agy) adapter checks: plan mode kept, no slash-command flag, slash prompts guarded.');
