// Context compaction checks with fake extract functions. No AI, no files: the chat lives in memory.
const assert = require('node:assert/strict');
const path = require('node:path');
const app = path.resolve(__dirname, '../../src/Features/Roundtable/App');
const { compactChat, compactPlan, buildTranscript, batchesOf, SUMMARY_HEADING, TRIMMED } = require(path.join(app, 'context-compact'));
const clone = (value) => JSON.parse(JSON.stringify(value));

const BUDGET = 2000;
const line = (m) => `[${m.who}]: ${m.text}`;
const msg = (i) => ({ id: 'm' + i, who: i % 2 ? 'claude' : 'user', text: `Message ${i} ` + 'x'.repeat(90) });

(async () => {
  // Short chat: plain transcript, no trimming, no AI call.
  let chat = { id: 'fixture', settings: {}, messages: [msg(0), msg(1)] };
  assert(!buildTranscript(chat.messages, { budget: BUDGET, line }).includes(TRIMMED));
  assert.equal(compactPlan(chat, { budget: BUDGET, line }), null);

  let calls = 0, lastPrompt = '';
  const run = (extract, extra = {}) => compactChat({ chatId: chat.id, budget: BUDGET, line, load: () => clone(chat),
    save: (next) => { chat = clone(next); }, extract: async (prompt) => { calls++; lastPrompt = prompt; return extract(prompt); }, ...extra });
  assert.equal(await run(() => { throw Error('Short chat triggered a model call'); }), null);
  assert.equal(calls, 0);

  // Longer than the budget without a summary: trimmed as before.
  for (let i = 2; i < 30; i++) chat.messages.push(msg(i));
  chat.messages.splice(5, 0, { id: 'sys', who: 'system', text: 'system note' }, { id: 'err', who: 'gpt', text: 'boom', error: true });
  const before = clone(chat.messages);
  const trimmed = buildTranscript(chat.messages, { budget: BUDGET, line });
  assert(trimmed.startsWith(TRIMMED));
  assert(trimmed.length <= BUDGET + 200);
  assert(!trimmed.includes(SUMMARY_HEADING));

  // First compaction summarizes the older messages and keeps the newest half of the budget verbatim.
  const first = await run(() => 'User and Claude discussed a long plan.');
  assert(first && first.count > 0);
  assert.equal(calls, 1);
  assert(lastPrompt.includes('Message 0') && !lastPrompt.includes('Old summary'));
  assert(!lastPrompt.includes('system note') && !lastPrompt.includes('boom'));
  assert(!lastPrompt.includes('Message 29'));
  assert.deepEqual(chat.summary, { text: 'User and Claude discussed a long plan.', upTo: first.upTo });
  assert.equal(chat.summaryVersion, 1);
  assert.deepEqual(chat.messages, before, 'messages must never change');

  // Transcript: summary first, then every message after it, no trimming marker.
  const t = buildTranscript(chat.messages, { summary: chat.summary, budget: BUDGET, line });
  assert(t.startsWith(SUMMARY_HEADING + '\nUser and Claude discussed a long plan.'));
  assert(!t.includes(TRIMMED) && t.includes('Message 29') && !t.includes('Message 0 '));
  assert(t.length <= BUDGET);

  // Headroom: one more message does not compact again.
  chat.messages.push(msg(30));
  assert.equal(await run(() => { throw Error('Compacted again right away'); }), null);
  assert.equal(calls, 1);

  // Much later: update the old summary with only the newer messages.
  for (let i = 31; i < 60; i++) chat.messages.push(msg(i));
  const second = await run(() => '```\nUpdated summary of the whole plan.\n```');
  assert(second && second.upTo !== first.upTo);
  assert(lastPrompt.includes('Old summary:\nUser and Claude discussed a long plan.'));
  const oldIndex = chat.messages.findIndex((m) => m.id === first.upTo);
  assert(!lastPrompt.includes(`Message ${oldIndex - 2} `), 'already summarized messages are not resent');
  assert.equal(chat.summary.text, 'Updated summary of the whole plan.');
  assert.equal(chat.summaryVersion, 2);

  // A summary whose message is not in this list (for example a branch) is ignored; trimming is used instead.
  assert(buildTranscript(chat.messages.slice(0, 3).concat(chat.messages.slice(-40)), { summary: { text: 'x', upTo: 'missing' }, budget: BUDGET, line }).startsWith(TRIMMED));

  // Bad or empty output, a stop, or a compaction that raced with another keeps the saved summary.
  const kept = clone(chat.summary);
  for (let i = 60; i < 90; i++) chat.messages.push(msg(i));
  assert.equal(await run(() => '   '), null);
  assert.deepEqual(chat.summary, kept);
  const controller = new AbortController();
  assert.equal(await run(() => { controller.abort(); return 'Too late summary text.'; }, { signal: controller.signal }), null);
  assert.deepEqual(chat.summary, kept);
  assert.equal(await run(() => { chat.summary = { text: 'Someone else compacted.', upTo: 'm70' }; chat.summaryVersion = 9; return 'Stale summary text.'; }), null);
  assert.equal(chat.summary.text, 'Someone else compacted.');
  await assert.rejects(run(() => { throw Error('AI unavailable'); }));
  assert.equal(chat.summary.text, 'Someone else compacted.');

  // Very long output is capped.
  chat = { id: 'fixture', settings: {}, messages: Array.from({ length: 40 }, (_, i) => msg(i)) };
  const long = await run(() => 'word '.repeat(5000));
  assert(long && chat.summary.text.length <= 802); // at least 800 characters are allowed, even for small budgets

  // /compact (force) works on a short chat and folds at least one message in; never the newest.
  chat = { id: 'fixture', settings: {}, messages: [msg(0), msg(1), msg(2)] };
  const forced = await run(() => 'Forced summary of the start.', { force: true });
  assert(forced && forced.count >= 1 && forced.upTo !== 'm2');
  assert(buildTranscript(chat.messages, { summary: chat.summary, budget: BUDGET, line }).includes('Message 2'));
  chat = { id: 'fixture', settings: {}, messages: [] };
  assert.equal(await run(() => 'Nothing here.', { force: true }), null);

  // A final reply longer than half the budget is still kept verbatim; only older messages are folded in.
  const finalReply = { id: 'final', who: 'gpt', text: 'Final reply ' + 'z'.repeat(BUDGET) + ' FINAL-TAIL' };
  for (const force of [false, true]) {
    chat = { id: 'fixture', settings: {}, messages: [...Array.from({ length: 20 }, (_, i) => msg(i)), finalReply] };
    const done = await run(() => 'Summary before the long final reply.', { force });
    assert(done && done.upTo === 'm19', 'the newest message is never folded in');
    assert(!lastPrompt.includes('FINAL-TAIL'));
    assert(buildTranscript(chat.messages, { summary: chat.summary, budget: BUDGET, line }).includes('FINAL-TAIL'));
  }

  // /compact with only one message after the summary has nothing to fold.
  chat = { id: 'fixture', settings: {}, messages: [msg(0), msg(1)], summary: { text: 'Summary up to the first message.', upTo: 'm0' } };
  assert.equal(compactPlan(chat, { budget: BUDGET, line, force: true }), null);
  assert.equal(await run(() => { throw Error('Folded the only recent message'); }, { force: true }), null);
  chat = { id: 'fixture', settings: {}, messages: [msg(0)] };
  assert.equal(compactPlan(chat, { budget: BUDGET, line, force: true }), null);

  // A message longer than 4,000 characters is sent in full (in pieces, over several calls) before upTo passes it.
  const longText = Array.from({ length: 200 }, (_, k) => `chunk${k} ` + 'y'.repeat(90)).join(' ') + ' DECISION-TAIL';
  const longChat = () => ({ id: 'fixture', settings: {}, messages: [{ id: 'long', who: 'user', text: longText },
    ...Array.from({ length: 15 }, (_, i) => msg(i + 1))] });
  chat = longChat();
  const prompts = [];
  const covered = await run((prompt) => { prompts.push(prompt); return `Summary after call ${prompts.length}.`; });
  assert(covered && prompts.length > 1, 'a long message is summarized over several calls');
  const sent = prompts.flatMap((p) => JSON.parse(p.slice(p.indexOf('[{"who"')))).filter((piece) => piece.part).map((piece) => piece.text).join('');
  assert.equal(sent, longText, 'every character of the long message reached the moderator');
  assert(prompts[1].includes('Old summary:\nSummary after call 1.'), 'later calls update the summary from earlier calls');
  assert.equal(chat.summary.text, `Summary after call ${prompts.length}.`);
  const longAt = chat.messages.findIndex((m) => m.id === 'long');
  assert(chat.messages.findIndex((m) => m.id === covered.upTo) >= longAt);
  // Stopped between pieces: the first batch holds only pieces of the long message (no message fully sent yet),
  // so even with a save after every batch nothing is saved and upTo does not pass the unseen rest.
  chat = longChat();
  const firstLongBatch = batchesOf(compactPlan(chat, { budget: BUDGET, line }).fold)[0];
  assert(firstLongBatch.every((piece) => piece.part && piece.part.split(' of ')[0] !== piece.part.split(' of ')[1]),
    'precondition: the first batch finishes no message');
  const stop = new AbortController();
  let pieceCalls = 0;
  assert.equal(await run(() => { if (++pieceCalls === 1) stop.abort(); return 'Partial summary text.'; }, { signal: stop.signal }), null);
  assert.equal(pieceCalls, 1);
  assert.equal(chat.summary, undefined);
  // An empty reply to a later piece also saves nothing.
  pieceCalls = 0;
  assert.equal(await run(() => (++pieceCalls === 1 ? 'First piece summary.' : '')), null);
  assert.equal(chat.summary, undefined);

  // Strict transcript budget: long summary is cut with ' …', oversized newest message is tail-kept with '…', and strict:false preserves old behavior.
  {
    const strictBudget = 3000;
    const longSummary = { text: 'summary '.repeat(625).trim() + 'x', upTo: 's0' };
    const msgsWithSummary = [
      { id: 's0', who: 'user', text: 'Earlier message 0' },
      { id: 's1', who: 'claude', text: 'Earlier message 1 ' + 'a'.repeat(400) },
      { id: 's2', who: 'user', text: 'Earlier message 2 ' + 'b'.repeat(400) },
      { id: 's3', who: 'gpt', text: 'Newest message in strict summary test.' },
    ];
    const strictA = buildTranscript(msgsWithSummary, { summary: longSummary, budget: strictBudget, line, strict: true });
    assert(strictA.length <= strictBudget);
    assert(strictA.startsWith(SUMMARY_HEADING));
    assert(strictA.includes('Newest message in strict summary test.'));
    const summaryPart = strictA.split('\n\n')[0];
    assert(summaryPart.startsWith(SUMMARY_HEADING) && summaryPart.endsWith(' …'));

    const hugeNewest = { id: 'huge', who: 'user', text: 'z'.repeat(9982) + 'HUGE-MSG-TAIL-9999' };
    const msgsHuge = [hugeNewest];
    const strictB = buildTranscript(msgsHuge, { budget: strictBudget, line, strict: true });
    assert(strictB.length <= strictBudget);
    assert(strictB.startsWith('…'));
    assert(strictB.endsWith('HUGE-MSG-TAIL-9999'));

    assert.equal(
      buildTranscript(msgsWithSummary, { summary: longSummary, budget: strictBudget, line, strict: false }),
      buildTranscript(msgsWithSummary, { summary: longSummary, budget: strictBudget, line })
    );
    const nonStrictB = buildTranscript(msgsHuge, { budget: strictBudget, line, strict: false });
    assert.equal(nonStrictB, buildTranscript(msgsHuge, { budget: strictBudget, line }));
    assert.equal(nonStrictB, line(hugeNewest));
  }

  // batchesOf: batch sizing counts serialized piece size (including long who and attachments), and splits 9000-char messages into 3 parts.
  {
    const longWho = 'agent-' + 'w'.repeat(400);
    const manyAttachments = Array.from({ length: 10 }, (_, j) => ({ name: `file-${j}-` + 'a'.repeat(100) + '.txt' }));
    const heavyMsgs = Array.from({ length: 6 }, (_, i) => ({
      id: 'heavy' + i,
      who: longWho,
      text: `msg${i} ` + 'x'.repeat(3500),
      attachments: manyAttachments,
    }));
    const heavyBatches = batchesOf(heavyMsgs);
    assert(heavyBatches.length > 1);
    for (const batch of heavyBatches) {
      // The prompt contains JSON.stringify(batch), brackets and commas included; that is what must fit.
      const batchChars = JSON.stringify(batch).length;
      assert(batch.length === 1 || batchChars <= 12000, `batch size ${batchChars} exceeded 12000`);
    }
    assert.deepEqual(heavyBatches.flat().map((p) => p.who), heavyMsgs.map((m) => m.who), 'every heavy message is sent');

    const hugePieceBatch = batchesOf([{ id: 'oneHuge', who: 'w'.repeat(13000), text: 'single huge who' }]);
    assert.equal(hugePieceBatch.length, 1);
    assert.equal(hugePieceBatch[0].length, 1);

    const msg9k = { id: 'm9k', who: 'user', text: 'q'.repeat(9000) };
    const pieces9k = batchesOf([msg9k]).flat();
    assert.equal(pieces9k.length, 3);
    assert.deepEqual(pieces9k.map((p) => p.part), ['1 of 3', '2 of 3', '3 of 3']);
    assert.equal(pieces9k.map((p) => p.text).join(''), msg9k.text);
  }

  // Incremental compaction: saves progress between batches, resumes from saved summary after abort, and never changes messages.
  {
    const incBudget = 20000;
    let incChat = {
      id: 'inc-fixture',
      settings: {},
      messages: Array.from({ length: 40 }, (_, i) => ({
        id: 'inc' + i,
        who: i % 2 ? 'claude' : 'user',
        text: `Inc#${i}:` + 'm'.repeat(1490),
      })),
    };
    const incBefore = clone(incChat.messages);
    let incSaves = 0;
    const incVersions = [];
    const incSave = (next) => {
      incSaves++;
      incVersions.push(next.summaryVersion);
      incChat = clone(next);
    };

    const completedPrompts = [];
    const incController = new AbortController();
    let incCalls = 0;
    const abortedRes = await compactChat({
      chatId: incChat.id,
      budget: incBudget,
      line,
      signal: incController.signal,
      load: () => clone(incChat),
      save: incSave,
      extract: async (prompt) => {
        incCalls++;
        if (incCalls === 3) {
          incController.abort();
          return `summary ${incCalls} aborted`;
        }
        completedPrompts.push(prompt);
        return `summary ${incCalls} progress`;
      },
    });
    assert.equal(abortedRes, null);
    assert.equal(incCalls, 3);
    assert(incSaves >= 1, 'save must be called at least once before abort');
    assert.deepEqual(incVersions, Array.from({ length: incSaves }, (_, i) => i + 1));
    assert.deepEqual(incChat.messages, incBefore, 'chat.messages must remain unchanged');
    assert(incChat.summary && incChat.summary.upTo);

    const coveredTexts = new Set();
    let pendingParts = [];
    for (const p of completedPrompts) {
      const batch = JSON.parse(p.slice(p.lastIndexOf('\n') + 1));
      for (const piece of batch) {
        if (!piece.part) {
          coveredTexts.add(piece.text);
        } else {
          pendingParts.push(piece.text);
          const [partIdx, partTotal] = piece.part.split(' of ').map(Number);
          if (partIdx === partTotal) {
            coveredTexts.add(pendingParts.join(''));
            pendingParts = [];
          }
        }
      }
    }
    const savedUpToMsg = incChat.messages.find((m) => m.id === incChat.summary.upTo);
    assert(savedUpToMsg && coveredTexts.has(savedUpToMsg.text), 'saved upTo must be a message fully covered by completed prompts');

    const savedSummaryBeforeResume = incChat.summary.text;
    const resumePrompts = [];
    const resumedRes = await compactChat({
      chatId: incChat.id,
      budget: incBudget,
      line,
      load: () => clone(incChat),
      save: incSave,
      extract: async (prompt) => {
        resumePrompts.push(prompt);
        return `summary resumed ${resumePrompts.length}`;
      },
    });
    assert(resumedRes && resumedRes.upTo);
    assert(resumePrompts.length >= 1);
    assert(resumePrompts[0].includes('Old summary:\n' + savedSummaryBeforeResume));
    // Messages the saved summary already covers are not sent again; the resume starts right after upTo.
    const savedAt = incChat.messages.findIndex((m) => m.id === savedUpToMsg.id);
    for (let i = 0; i <= savedAt; i++) {
      assert(!resumePrompts.some((p) => p.includes(`Inc#${i}:`)), `already summarized Inc#${i} was resent`);
    }
    assert(resumePrompts[0].includes(`Inc#${savedAt + 1}:`), 'resume starts with the first message after upTo');
    assert.equal(incChat.summary.upTo, resumedRes.upTo);
    assert.deepEqual(incVersions, Array.from({ length: incSaves }, (_, i) => i + 1));
    assert.deepEqual(incChat.messages, incBefore, 'chat.messages must remain unchanged after resume');
  }

  // Race between batches: if load returns a summary.upTo changed by another caller between batches, compactChat stops without overwriting it.
  {
    let raceChat = {
      id: 'race-fixture',
      settings: {},
      messages: Array.from({ length: 35 }, (_, i) => ({
        id: 'r' + i,
        who: i % 2 ? 'claude' : 'user',
        text: `Race#${i}:` + 'r'.repeat(1490),
      })),
    };
    let raceSaves = 0;
    let raceCalls = 0;
    const raceResult = await compactChat({
      chatId: raceChat.id,
      budget: 10000,
      line,
      load: () => clone(raceChat),
      save: (next) => {
        raceSaves++;
        raceChat = clone(next);
        if (raceSaves === 1) {
          raceChat.summary = { text: 'Other writer summary.', upTo: 'r25' };
          raceChat.summaryVersion = 99;
        }
      },
      extract: async () => {
        raceCalls++;
        return `race batch ${raceCalls} summary`;
      },
    });
    assert.equal(raceResult, null);
    assert.equal(raceSaves, 1);
    assert.deepEqual(raceChat.summary, { text: 'Other writer summary.', upTo: 'r25' });
    assert.equal(raceChat.summaryVersion, 99);
  }

  // A message whose pieces span two batches is never used as upTo after only the first batch.
  {
    const splitText = 'S'.repeat(15000);
    let splitChat = {
      id: 'split-fixture',
      settings: {},
      messages: [
        { id: 's0', who: 'user', text: 'Short message 0 ' + 'a'.repeat(100) },
        { id: 's1', who: 'claude', text: 'Short message 1 ' + 'b'.repeat(100) },
        { id: 'split', who: 'user', text: splitText },
        ...Array.from({ length: 6 }, (_, i) => ({ id: 'tail' + i, who: 'user', text: `Tail ${i} ` + 't'.repeat(900) })),
      ],
    };
    const splitStop = new AbortController();
    const splitPrompts = [];
    let splitSaves = 0;
    const splitRes = await compactChat({
      chatId: splitChat.id,
      budget: 8000,
      line,
      signal: splitStop.signal,
      load: () => clone(splitChat),
      save: (next) => { splitSaves++; splitChat = clone(next); },
      extract: async (prompt) => {
        splitPrompts.push(prompt);
        if (splitPrompts.length === 2) {
          splitStop.abort();
          return 'Second batch aborted.';
        }
        return 'First batch summary.';
      },
    });
    assert.equal(splitRes, null);
    assert.equal(splitPrompts.length, 2);
    const batch1Pieces = JSON.parse(splitPrompts[0].slice(splitPrompts[0].lastIndexOf('\n') + 1));
    assert(batch1Pieces.some((p) => p.part === '1 of 4'));
    assert(!batch1Pieces.some((p) => p.part === '4 of 4'));
    assert.equal(splitSaves, 1);
    assert.equal(splitChat.summary.upTo, 's1');
  }

  console.log('Compact checks passed.');
})().catch((error) => { console.error(error); process.exit(1); });
