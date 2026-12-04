const assert = require('node:assert/strict');
const path = require('node:path');
const { createConversation } = require(path.resolve(process.argv[2] || path.join(__dirname, '../../src/Features/Roundtable/App/public/conversation.js')));
const wait = (ms = 420) => new Promise((resolve) => setTimeout(resolve, ms));
const recorders = [], spoken = [], sent = [], states = [];
class Recognition {
  constructor() { recorders.push(this); }
  start() { this.started = true; }
  abort() { this.aborted = true; this.onend?.(); }
}
class Utterance { constructor(text) { this.text = text; } }
const synthesis = { cancel() {}, speak(value) { spoken.push(value); } };
const options = { Recognition, synthesis, Utterance, canListen: () => true, language: () => 'en-US',
  voice: (who) => ({ name: who + ' voice' }), pitch: () => 1, name: (who) => who,
  onState: (text, active) => states.push({ text, active }), onTranscript: async (text) => sent.push(text) };

(async () => {
  const voice = createConversation(options);
  assert.equal(recorders.length, 0, 'Microphone started without user action');
  voice.start();
  assert(recorders[0]?.started, 'Start must request the mic during the initiating user action');
  recorders[0].onstart();
  assert(states.at(-1).text.includes('Listening'));
  assert.equal(recorders.length, 1);
  const mic = recorders[0];
  const final = [{ transcript: 'Hello everyone' }]; final.isFinal = true;
  mic.onresult({ results: [final] }); mic.onend();
  assert.deepEqual(sent, ['Hello everyone']);
  voice.pause();
  voice.speak('claude', 'First reply'); voice.speak('gpt', 'Second reply');
  await wait(5);
  assert.equal(spoken.length, 1, 'AI voices overlapped');
  voice.resume(); await wait();
  assert.equal(recorders.length, 1, 'Microphone listened to an AI reply');
  spoken[0].onend(); await wait(5);
  assert.equal(spoken.length, 2);
  assert.notEqual(spoken[0].voice.name, spoken[1].voice.name);
  spoken[1].onend(); await wait();
  assert.equal(recorders.length, 2, 'Listening did not resume');
  const activeMic = recorders[1];
  voice.speak('gemini', 'Third reply'); await wait(5);
  assert(activeMic.aborted, 'Microphone stayed on during playback');
  voice.stop(); spoken[2].onend(); await wait();
  assert.equal(voice.active, false);
  assert.equal(recorders.length, 2, 'Stopped mode resumed microphone');
  voice.start(); await wait();
  recorders.at(-1).onerror({ error: 'not-allowed' }); await wait();
  assert.equal(voice.active, false, 'Denied microphone permission retried');
  assert(states.at(-1).text.includes('Microphone unavailable'));
  const unsupported = createConversation({ ...options, Recognition: null });
  assert.equal(unsupported.start(), false);
  assert.equal(unsupported.active, false);
  console.log('Passed explicit mic start, spoken reply submission, per-AI voices, sequential playback, echo prevention, resume, stop, permission denial and unsupported-browser handling.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
