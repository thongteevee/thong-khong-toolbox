// Automations kernel: scheduled jobs run like processes on a CPU.
// - Timer interrupts: each job has a schedule; a one-minute tick wakes jobs whose time has come.
// - Missed runs (the PC or Roundtable was off) run once at the next start and are marked late, like anacron.
// - Scheduler: one background job at a time, and only when canRun() says the "cores" are free
//   (you are not waiting on a chat, and the AI providers are not near their limits). Otherwise it waits.
// - Time slice and budget: each run is stopped after maxMinutes; each job has a monthly run cap.
// - Every run is appended to a log. Deleting a job keeps its chat and its log entries.
const fs = require('fs');
const crypto = require('crypto');

const KINDS = ['daily', 'weekdays', 'weekly', 'hourly'];
const DEFAULT_BUDGET = { maxMinutes: 10, monthlyRuns: 62 };
const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function cleanSchedule(input = {}) {
  const kind = KINDS.includes(input.kind) ? input.kind : 'daily';
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(input.time || '08:00'));
  const hour = match ? clampInt(match[1], 0, 23, 8) : 8, minute = match ? clampInt(match[2], 0, 59, 0) : 0;
  const schedule = { kind, time: String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') };
  if (kind === 'weekly') schedule.day = clampInt(input.day, 0, 6, 1);
  if (kind === 'hourly') schedule.every = clampInt(input.every, 1, 24, 6);
  return schedule;
}

// The next run strictly after `after` (ms), in local time.
function nextRunAt(schedule, after) {
  const s = cleanSchedule(schedule);
  const [hour, minute] = s.time.split(':').map(Number);
  const start = new Date(after);
  if (s.kind === 'hourly') {
    // Anchored at the schedule's time each day: 08:00 every 6 hours -> 02:00, 08:00, 14:00, 20:00.
    const anchor = new Date(start); anchor.setHours(hour, minute, 0, 0);
    const step = s.every * 3600000;
    let t = anchor.getTime() - Math.ceil((anchor.getTime() - after) / step) * step;
    while (t <= after) t += step;
    return t;
  }
  for (let add = 0; add <= 8; add++) {
    const day = new Date(start); day.setDate(start.getDate() + add); day.setHours(hour, minute, 0, 0);
    if (day.getTime() <= after) continue;
    const weekday = day.getDay();
    if (s.kind === 'weekdays' && (weekday === 0 || weekday === 6)) continue;
    if (s.kind === 'weekly' && weekday !== s.day) continue;
    return day.getTime();
  }
  return after + 86400000;
}

function describeSchedule(schedule) {
  const s = cleanSchedule(schedule);
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  if (s.kind === 'weekdays') return 'Weekdays at ' + s.time;
  if (s.kind === 'weekly') return 'Every ' + days[s.day] + ' at ' + s.time;
  if (s.kind === 'hourly') return 'Every ' + s.every + ' hour' + (s.every === 1 ? '' : 's') + ' from ' + s.time;
  return 'Every day at ' + s.time;
}

function createAutomations({ file, runsFile, runJob, canRun = () => ({ ok: true }), now = () => Date.now(), retryMs = 60000 }) {
  let state = { paused: false, jobs: [] };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && Array.isArray(saved.jobs)) state = { paused: !!saved.paused, jobs: saved.jobs };
  } catch (error) {
    if (error.code !== 'ENOENT') {
      // Never overwrite a damaged job list: keep a copy before we save anything new.
      try { fs.copyFileSync(file, file.replace(/\.json$/, '') + '.damaged-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex') + '.json', fs.constants.COPYFILE_EXCL); } catch { }
    }
  }
  const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 1));
  const queue = [];           // job ids waiting for the CPU, in order
  let current = null;         // { jobId, controller, started }
  let timer = null, waitTimer = null, stopped = false;

  const runs = () => {
    try { return fs.readFileSync(runsFile, 'utf8').split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean); }
    catch { return []; }
  };
  const record = (entry) => fs.appendFileSync(runsFile, JSON.stringify(entry) + '\n');
  const find = (id) => state.jobs.find((job) => job.id === id);
  const view = (job) => ({ ...job, scheduleText: describeSchedule(job.schedule),
    running: current?.jobId === job.id, queued: queue.includes(job.id) });

  function clean(input, base = {}) {
    const job = { ...base };
    if (input.name !== undefined) job.name = String(input.name || '').trim().slice(0, 80) || 'Untitled job';
    if (input.prompt !== undefined) job.prompt = String(input.prompt || '').trim().slice(0, 8000);
    if (input.schedule !== undefined) job.schedule = cleanSchedule(input.schedule);
    if (input.mode !== undefined) job.mode = ['auto', 'best', 'panel', 'everyone', 'parallel'].includes(input.mode) ? input.mode : 'auto';
    if (input.enabled !== undefined) job.enabled = input.enabled !== false;
    if (input.budget !== undefined) job.budget = {
      maxMinutes: clampInt(input.budget?.maxMinutes, 1, 60, DEFAULT_BUDGET.maxMinutes),
      monthlyRuns: clampInt(input.budget?.monthlyRuns, 1, 1000, DEFAULT_BUDGET.monthlyRuns) };
    return job;
  }

  function create(input) {
    const job = clean({ name: 'Untitled job', prompt: '', schedule: {}, mode: 'auto', enabled: true, budget: {}, ...input },
      { id: crypto.randomBytes(6).toString('hex'), created: now() });
    if (!job.prompt) throw Object.assign(new Error('Write what the job should do.'), { status: 400 });
    job.nextRun = nextRunAt(job.schedule, now());
    state.jobs.push(job); save();
    return view(job);
  }
  function update(id, patch) {
    const job = find(id); if (!job) return null;
    const next = clean(patch, job);
    if (patch.prompt !== undefined && !next.prompt) throw Object.assign(new Error('Write what the job should do.'), { status: 400 });
    Object.assign(job, next);
    if (patch.schedule !== undefined || (patch.enabled === true)) job.nextRun = nextRunAt(job.schedule, now());
    save(); return view(job);
  }
  function remove(id) {
    const index = state.jobs.findIndex((job) => job.id === id); if (index < 0) return false;
    if (current?.jobId === id) current.controller.abort();
    const at = queue.indexOf(id); if (at >= 0) queue.splice(at, 1);
    state.jobs.splice(index, 1); save(); // its chat and its run log stay
    return true;
  }
  function setPaused(paused) { state.paused = !!paused; save(); if (state.paused) clearTimeout(waitTimer); else pump(); return state.paused; }
  function list() {
    const all = runs();
    return { paused: state.paused, jobs: state.jobs.map(view), runs: all.slice(-60).reverse(),
      current: current ? { jobId: current.jobId, started: current.started } : null };
  }

  function enqueue(id, reason) {
    const job = find(id); if (!job) return false;
    if (current?.jobId === id || queue.includes(id)) return false;
    job.pendingReason = reason; queue.push(id); pump();
    return true;
  }
  function runNow(id) { return enqueue(id, 'manual'); }

  function tick() {
    if (state.paused || stopped) return;
    const t = now();
    let changed = false;
    for (const job of state.jobs) {
      if (!job.enabled) continue;
      if (!job.nextRun) { job.nextRun = nextRunAt(job.schedule, t); changed = true; continue; }
      if (job.nextRun > t) continue;
      const late = t - job.nextRun > 5 * 60000;   // missed while off: run once, marked late
      job.nextRun = nextRunAt(job.schedule, t); changed = true;
      enqueue(job.id, late ? 'late' : 'schedule');
    }
    if (changed) save();
  }

  function monthRuns(jobId) {
    const start = new Date(now()); start.setDate(1); start.setHours(0, 0, 0, 0);
    return runs().filter((run) => run.jobId === jobId && run.started >= start.getTime() && run.status !== 'skipped').length;
  }

  async function pump() {
    if (stopped || current || !queue.length || state.paused) return;
    const gate = canRun();
    if (!gate.ok) { // a higher-priority process holds the CPU, or the cores are throttled
      clearTimeout(waitTimer); waitTimer = setTimeout(pump, gate.retryMs || retryMs); if (waitTimer.unref) waitTimer.unref();
      return;
    }
    const id = queue.shift(); const job = find(id);
    if (!job) return pump();
    const reason = job.pendingReason || 'schedule'; delete job.pendingReason;
    const started = now();
    if (monthRuns(id) >= (job.budget?.monthlyRuns || DEFAULT_BUDGET.monthlyRuns)) {
      record({ jobId: id, name: job.name, started, ended: started, status: 'skipped', reason, note: 'Monthly run limit reached' });
      return pump();
    }
    const controller = new AbortController();
    current = { jobId: id, controller, started };
    const limit = (job.budget?.maxMinutes || DEFAULT_BUDGET.maxMinutes) * 60000;
    let timedOut = false;
    const slice = setTimeout(() => { timedOut = true; controller.abort(); }, limit);
    let entry;
    try {
      const result = await runJob({ ...job }, { signal: controller.signal, late: reason === 'late', reason });
      entry = { status: timedOut ? 'stopped' : controller.signal.aborted ? 'cancelled' : 'done', chatId: result?.chatId, note: timedOut ? `Stopped after ${limit / 60000} min` : result?.note };
      if (result?.chatId && job.chatId !== result.chatId) job.chatId = result.chatId;
    } catch (error) {
      entry = { status: timedOut ? 'stopped' : controller.signal.aborted ? 'cancelled' : 'failed',
        note: timedOut ? `Stopped after ${limit / 60000} min` : String(error?.message || error).slice(0, 300), chatId: job.chatId };
    } finally { clearTimeout(slice); }
    job.lastRun = { at: started, status: entry.status };
    if (find(id)) save();
    record({ jobId: id, name: job.name, started, ended: now(), reason, ...entry });
    current = null;
    pump();
  }

  function start(intervalMs = 30000) { stopped = false; tick(); timer = setInterval(tick, intervalMs); if (timer.unref) timer.unref(); }
  function stop() { stopped = true; queue.length = 0; clearInterval(timer); clearTimeout(waitTimer); if (current) current.controller.abort(); }

  return { list, create, update, remove, runNow, setPaused, tick, start, stop, pump };
}

module.exports = { createAutomations, nextRunAt, cleanSchedule, describeSchedule };
