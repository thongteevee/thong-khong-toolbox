// CPU-process scheduler invariants: priority preemption, per-chat lock, side-chat concurrency,
// event-driven parent-busy IPC wakeup, and cascading signal abort without zombie report-back.
// Run: node tests/Roundtable/ProcessSchedulerChecks.js
const assert = require('node:assert/strict');
const path = require('node:path');
const { createScheduler, PRIORITY, STATE } = require(path.resolve(__dirname, '../../src/Features/Roundtable/App/process-scheduler'));

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

let finished = false;
process.on('exit', (code) => {
  if (code === 0 && !finished) { console.error('ProcessSchedulerChecks exited before completing assertions!'); process.exitCode = 1; }
});

(async () => {
  const sched = createScheduler({ maxSide: 2, maxBackground: 1 });

  // 1. Per-chat foreground lock rejects concurrent foreground turn on same chatId (409).
  const fgGate = deferred();
  const fg = sched.spawn({ kind: 'turn', chatId: 'c1', task: () => fgGate.promise });
  assert.equal(sched.isForegroundBusy('c1'), true);
  assert.throws(() => sched.spawn({ kind: 'turn', chatId: 'c1', task: async () => {} }), (e) => e.status === 409);

  // 2. Background helper yields in READY state while foreground is running, then runs when foreground finishes.
  let bgRan = false;
  const bg = sched.spawn({
    kind: 'memory', chatId: 'c1',
    task: async () => { bgRan = true; return 'mem-done'; },
  });
  await delay(20);
  assert.equal(bgRan, false, 'Background task must yield while foreground is RUNNING');
  assert.equal(sched.ps().active.find((p) => p.pid === bg.pid).state, STATE.READY);

  // 3. Side chat concurrency limit (maxSide = 2): 3rd side chat queues in READY until a slot frees.
  const s1Gate = deferred(), s2Gate = deferred();
  let s3Started = false;
  const s1 = sched.spawn({ kind: 'side', ppid: fg.pid, chatId: 'side1', parentChatId: 'c1', detached: true, task: () => s1Gate.promise });
  const s2 = sched.spawn({ kind: 'side', ppid: fg.pid, chatId: 'side2', parentChatId: 'c1', detached: true, task: () => s2Gate.promise });
  const s3 = sched.spawn({
    kind: 'side', ppid: fg.pid, chatId: 'side3', parentChatId: 'c1', detached: true,
    task: async () => { s3Started = true; return 's3-done'; },
  });
  await delay(20);
  assert.equal(s3Started, false, '3rd side chat must queue while 2 side slots are busy');

  // 4. Side chat IPC blocks while parent chat is RUNNING, then delivers immediately once parent exits.
  let delivered = false;
  const sideIpcGate = deferred();
  const s4ParentBusy = sched.spawn({
    kind: 'side', chatId: 'side-ipc', parentChatId: 'c1',
    task: async ({ deliverIpc }) => {
      await sideIpcGate.promise;
      await deliverIpc('c1', () => { delivered = true; });
    },
  });
  s1Gate.resolve('s1-done');
  s2Gate.resolve('s2-done');
  await Promise.all([s1.promise, s2.promise, s3.promise]);
  assert.equal(s3Started, true, 'Queued 3rd side chat should run after slots free');
  sideIpcGate.resolve();
  await delay(20);
  assert.equal(delivered, false, 'IPC delivery must block while parent chat foreground turn is RUNNING');
  assert.equal(sched.ps().active.find((p) => p.pid === s4ParentBusy.pid).state, STATE.BLOCKED);

  // Finish foreground -> blocked IPC delivers AND queued background task runs.
  fgGate.resolve('fg-done');
  await Promise.all([fg.promise, s4ParentBusy.promise, bg.promise]);
  assert.equal(delivered, true, 'Blocked IPC should deliver immediately once parent foreground exits');
  assert.equal(bgRan, true, 'Queued background task should run once foreground exits');

  // 5. Signal cascade + abort prevents zombie report-back.
  const parentGate = deferred();
  const p = sched.spawn({ kind: 'turn', chatId: 'c2', task: ({ signal }) => new Promise((res, rej) => {
    signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
    parentGate.promise.then(res, rej);
  }) });
  let childAborted = false, reportedAfterAbort = false;
  const child = sched.spawn({
    kind: 'side', ppid: p.pid, chatId: 'c2-child', parentChatId: 'c2',
    task: ({ signal, deliverIpc }) => new Promise((res, rej) => {
      signal.addEventListener('abort', () => { childAborted = true; rej(new Error('SIGTERM')); }, { once: true });
    }).then(() => deliverIpc('c2', () => { reportedAfterAbort = true; })),
  });
  assert.equal(sched.kill(p.pid, 'SIGTERM'), true);
  await Promise.allSettled([p.promise, child.promise]);
  assert.equal(childAborted, true, 'SIGTERM on parent must cascade to attached child');
  assert.equal(reportedAfterAbort, false, 'Aborted child must never deliver IPC report');

  // 6. Killing a side chat blocked on parent_busy wakes & aborts it cleanly without delivering report.
  const c3Gate = deferred();
  const c3 = sched.spawn({ kind: 'turn', chatId: 'c3', task: () => c3Gate.promise });
  let blockedReportRan = false;
  const c3Side = sched.spawn({
    kind: 'side', chatId: 'c3-side', parentChatId: 'c3',
    task: async ({ deliverIpc }) => { await deliverIpc('c3', () => { blockedReportRan = true; }); },
  });
  await delay(20);
  assert.equal(sched.ps().counts.blocked, 1);
  sched.killChat('c3-side', 'stopped');
  await Promise.allSettled([c3Side.promise]);
  c3Gate.resolve();
  await c3.promise;
  assert.equal(blockedReportRan, false, 'Killed blocked side chat must never report back');
  assert.equal(sched.ps().active.length, 0);
  assert.ok(sched.ps().recent.length >= 6);

  finished = true;
  console.log('Passed CPU-process scheduler: per-chat lock, priority yielding, side concurrency, IPC wakeup, and signal cascade.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
