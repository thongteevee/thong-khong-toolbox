// OS/CPU-style process table and priority scheduler for AI Roundtable.
// Models turns, debates, voice calls, side chats, CLI workers, and background helpers
// with explicit PCBs, priority queues, parent-child signal cascades, and event-driven IPC wakeup.

const PRIORITY = {
  REALTIME: 0,    // live WebRTC voice call
  FOREGROUND: 1,  // interactive user turn or timed debate/work session
  SIDE: 2,        // background side-chat sub-agent
  BACKGROUND: 3,  // automatic memory, topic naming, quota refresh
};

const STATE = {
  READY: 'READY',
  RUNNING: 'RUNNING',
  BLOCKED: 'BLOCKED',
  ZOMBIE: 'ZOMBIE',
  TERMINATED: 'TERMINATED',
};

function createScheduler({ maxSide = 2, maxBackground = 1, historyLimit = 40 } = {}) {
  let nextPid = 1;
  const table = new Map();       // pid -> pcb
  const readyQueue = [];         // pids waiting for a CPU/concurrency slot
  const blockedIpc = new Map();  // pid -> { parentChatId, deliver, resolve, reject }
  const history = [];            // recent terminated PCBs

  const isForegroundBusy = (chatId) => {
    if (!chatId) return false;
    for (const pcb of table.values()) {
      if (pcb.state === STATE.RUNNING && pcb.priority === PRIORITY.FOREGROUND && pcb.resource.chatId === chatId) return true;
    }
    return false;
  };

  const countRunning = (predicate) => {
    let n = 0;
    for (const pcb of table.values()) if (pcb.state === STATE.RUNNING && predicate(pcb)) n++;
    return n;
  };

  const foregroundActive = () => countRunning((p) => p.priority <= PRIORITY.FOREGROUND) > 0;

  function canRun(pcb) {
    if (pcb.signal.aborted) return false;
    if (pcb.priority === PRIORITY.FOREGROUND && pcb.resource.chatId && isForegroundBusy(pcb.resource.chatId)) return false;
    if (pcb.kind === 'side' && countRunning((p) => p.kind === 'side') >= maxSide) return false;
    if (pcb.priority === PRIORITY.BACKGROUND) {
      if (foregroundActive()) return false;
      if (countRunning((p) => p.priority === PRIORITY.BACKGROUND) >= maxBackground) return false;
    }
    return true;
  }

  function recordExit(pcb, code, reason) {
    pcb.state = STATE.TERMINATED;
    pcb.waitReason = null;
    pcb.metrics.endedAt = Date.now();
    pcb.metrics.cpuMs = pcb.metrics.startedAt ? pcb.metrics.endedAt - pcb.metrics.startedAt : 0;
    pcb.exit = { code, reason };
    table.delete(pcb.pid);
    history.push(snapshot(pcb));
    if (history.length > historyLimit) history.shift();
  }

  function snapshot(pcb) {
    const now = Date.now();
    return {
      pid: pcb.pid,
      ppid: pcb.ppid,
      kind: pcb.kind,
      priority: pcb.priority,
      state: pcb.state,
      waitReason: pcb.waitReason || null,
      chatId: pcb.resource.chatId || null,
      parentChatId: pcb.resource.parentChatId || null,
      provider: pcb.resource.provider || null,
      model: pcb.resource.model || null,
      purpose: pcb.resource.purpose || null,
      createdAt: pcb.metrics.createdAt,
      startedAt: pcb.metrics.startedAt,
      endedAt: pcb.metrics.endedAt,
      elapsedMs: pcb.metrics.startedAt ? (pcb.metrics.endedAt || now) - pcb.metrics.startedAt : 0,
      waitMs: pcb.metrics.startedAt ? pcb.metrics.startedAt - pcb.metrics.createdAt : now - pcb.metrics.createdAt,
      exit: pcb.exit,
    };
  }

  function drainBlockedIpc() {
    for (const [pid, pending] of [...blockedIpc.entries()]) {
      const pcb = table.get(pid);
      if (!pcb || pcb.signal.aborted) {
        blockedIpc.delete(pid);
        pending.reject(new Error(pcb?.exit?.reason || 'aborted'));
        continue;
      }
      if (!isForegroundBusy(pending.parentChatId)) {
        blockedIpc.delete(pid);
        pcb.waitReason = null;
        Promise.resolve().then(() => pending.deliver()).then(pending.resolve, pending.reject);
      }
    }
  }

  function dispatch() {
    // Pick highest-priority READY processes first (FIFO within same priority).
    readyQueue.sort((a, b) => {
      const pa = table.get(a), pb = table.get(b);
      return (pa?.priority ?? 99) - (pb?.priority ?? 99);
    });
    for (let i = 0; i < readyQueue.length; i++) {
      const pid = readyQueue[i];
      const pcb = table.get(pid);
      if (!pcb || pcb.state !== STATE.READY) { readyQueue.splice(i--, 1); continue; }
      if (!canRun(pcb)) continue;
      readyQueue.splice(i--, 1);
      startPcb(pcb);
    }
    drainBlockedIpc();
  }

  function startPcb(pcb) {
    if (pcb.signal.aborted) {
      recordExit(pcb, 130, pcb.abortReason || 'aborted');
      pcb.reject(new Error(pcb.abortReason || 'aborted'));
      return;
    }
    pcb.state = STATE.RUNNING;
    pcb.waitReason = null;
    pcb.metrics.startedAt = Date.now();
    let run;
    try {
      run = Promise.resolve(pcb.task({ pid: pcb.pid, signal: pcb.signal, deliverIpc: (parentChatId, fn) => deliverIpc(pcb.pid, parentChatId, fn) }));
    } catch (error) {
      run = Promise.reject(error);
    }
    run.then(
      (result) => {
        if (table.has(pcb.pid)) recordExit(pcb, pcb.signal.aborted ? 130 : 0, pcb.signal.aborted ? 'aborted' : 'completed');
        pcb.resolve(result);
      },
      (error) => {
        const aborted = pcb.signal.aborted;
        if (table.has(pcb.pid)) recordExit(pcb, aborted ? 130 : 1, aborted ? (pcb.abortReason || 'aborted') : (error?.message || 'error'));
        pcb.reject(error);
      }
    ).finally(() => {
      dispatch();
    });
  }

  // Delivers a child's report back to its parent chat once the parent has no active FOREGROUND turn.
  function deliverIpc(pid, parentChatId, deliver) {
    const pcb = table.get(pid);
    if (!pcb || pcb.signal.aborted) return Promise.reject(new Error('aborted'));
    if (!isForegroundBusy(parentChatId)) return Promise.resolve().then(deliver);
    pcb.state = STATE.BLOCKED;
    pcb.waitReason = 'parent_busy';
    return new Promise((resolve, reject) => {
      blockedIpc.set(pid, { parentChatId, deliver, resolve, reject });
    });
  }

  function spawn({ kind, priority, ppid = null, chatId = null, parentChatId = null, provider = null, model = null, purpose = null, detached = false, task }) {
    if (typeof task !== 'function') throw new TypeError('task function is required');
    const prio = priority ?? (kind === 'voice' ? PRIORITY.REALTIME
      : kind === 'side' ? PRIORITY.SIDE
      : ['memory', 'topic', 'quota'].includes(kind) ? PRIORITY.BACKGROUND
      : PRIORITY.FOREGROUND);

    if (prio === PRIORITY.FOREGROUND && chatId && isForegroundBusy(chatId)) {
      const err = new Error('This chat is already running');
      err.status = 409;
      throw err;
    }

    const pid = `p${nextPid++}`;
    const ac = new AbortController();
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    const pcb = {
      pid, ppid, kind, priority: prio, detached,
      state: STATE.READY, waitReason: null,
      resource: { chatId, parentChatId, provider, model, purpose },
      metrics: { createdAt: Date.now(), startedAt: null, endedAt: null, cpuMs: 0 },
      controller: ac, signal: ac.signal, abortReason: null,
      exit: null, task, resolve, reject,
    };
    table.set(pid, pcb);
    readyQueue.push(pid);
    // Defer dispatch to microtask if queued at lower priority so caller gets { pid, promise } immediately.
    if (canRun(pcb)) {
      readyQueue.pop();
      startPcb(pcb);
    } else if (prio === PRIORITY.BACKGROUND && foregroundActive()) {
      pcb.waitReason = 'foreground_busy';
    } else if (kind === 'side') {
      pcb.waitReason = 'side_limit';
    }
    return { pid, signal: ac.signal, promise };
  }

  function kill(pid, reason = 'SIGTERM') {
    const pcb = table.get(pid);
    if (!pcb) return false;
    pcb.abortReason = reason;
    pcb.controller.abort();
    // Wake/reject any blocked IPC wait immediately so aborted side chats never report back.
    const blocked = blockedIpc.get(pid);
    if (blocked) {
      blockedIpc.delete(pid);
      blocked.reject(new Error(reason));
    }
    if (pcb.state === STATE.READY) {
      const idx = readyQueue.indexOf(pid);
      if (idx >= 0) readyQueue.splice(idx, 1);
      recordExit(pcb, 130, reason);
      pcb.reject(new Error(reason));
    }
    // Cascade signal to attached child processes.
    for (const child of [...table.values()]) {
      if (child.ppid === pid && !child.detached) kill(child.pid, reason);
    }
    dispatch();
    return true;
  }

  function killChat(chatId, reason = 'stopped') {
    let count = 0;
    for (const pcb of [...table.values()]) {
      if (pcb.resource.chatId === chatId && pcb.state !== STATE.TERMINATED) {
        if (kill(pcb.pid, reason)) count++;
      }
    }
    return count;
  }

  function shutdown() {
    for (const pid of [...table.keys()]) kill(pid, 'shutdown');
  }

  function ps() {
    return {
      active: [...table.values()].map(snapshot),
      recent: history.slice(),
      counts: {
        ready: [...table.values()].filter((p) => p.state === STATE.READY).length,
        running: [...table.values()].filter((p) => p.state === STATE.RUNNING).length,
        blocked: [...table.values()].filter((p) => p.state === STATE.BLOCKED).length,
      },
    };
  }

  return { spawn, kill, killChat, shutdown, ps, isForegroundBusy, PRIORITY, STATE };
}

module.exports = { createScheduler, PRIORITY, STATE };
