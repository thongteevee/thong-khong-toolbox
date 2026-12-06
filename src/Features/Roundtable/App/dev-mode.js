// Dev mode: several AIs improve a git repo together, the way Claude and Gemini worked on Roundtable itself.
// Flow for one goal (a "run"):
//   1. Plan    - the lead AI reads the code and splits the goal into tasks, one per AI, each claiming its files.
//   2. Build   - every owner edits its own files at the same time (separate processes, same worktree).
//   3. Test    - the test command you set runs in the worktree.
//   4. Review  - each task is reviewed by a different AI (read-only). The first nonempty line must be an explicit
//                "VERDICT: APPROVE" or "VERDICT: CHANGES"; blank, malformed or failed reviews are never approval.
//   5. Fix     - owners with requested changes or failing tests fix them; then test and review again (bounded rounds).
//   6. You     - look at the diff, then commit it to the session's branch or discard it. Nothing is merged or pushed.
// Safety: AIs only ever work in a separate git worktree on a new branch under Roundtable's data folder, never in your
// checkout. They get file tools only (no shell for Claude; Codex's workspace-write sandbox; agy's sandbox). Git commands
// are run by this server, not by the AIs, and only commit when you click Commit.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const STAGE_TIMEOUT_MS = Number(process.env.ROUNDTABLE_DEV_TIMEOUT_MS) || 20 * 60000;
const TEST_TIMEOUT_MS = Number(process.env.ROUNDTABLE_DEV_TEST_TIMEOUT_MS) || 10 * 60000;
const MAX_DIFF = 60000;

function git(cwd, args, { timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: String(stdout || ''), err: String(stderr || error?.message || '') }));
  });
}

// Paths an AI may claim: relative, inside the repo, forward slashes. Any colon is rejected
// (no drive letters like C:/x, no Windows alternate data streams like a.txt:hidden).
function cleanPath(p) {
  const s = String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!s || s.includes('\0') || s.includes(':') || s.split('/').some((part) => part === '..')) return null;
  return s.slice(0, 300);
}

// Kinds of task, so the track record can say what each AI does best.
const KINDS = ['ui', 'server', 'tests', 'docs', 'refactor', 'bugfix', 'research', 'other'];
const cleanKind = (k) => { const s = String(k || '').toLowerCase().trim(); return KINDS.includes(s) ? s : 'other'; };
// AIs whose write mode is limited to the worktree (checked by hand). Other CLIs can't join a dev team yet.
const DEV_BUILDERS = ['claude', 'gpt', 'gemini'];

// The last JSON object in a reply that has `key` as an array (```json block first, then a bare {"key"...}).
function lastJson(text, key) {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]);
  const at = text.lastIndexOf('{"' + key + '"');
  for (const candidate of [...blocks.reverse(), at >= 0 ? text.slice(at) : '']) {
    try { const parsed = JSON.parse(candidate.trim()); if (parsed && Array.isArray(parsed[key])) return parsed; } catch { }
  }
  return null;
}

// One process per AI: merge a second task for the same owner into its first.
function mergeByOwner(tasks) {
  const byOwner = new Map();
  for (const t of tasks) {
    const existing = byOwner.get(t.owner);
    if (existing) { existing.title += ' + ' + t.title; existing.details += '\n\n' + t.details; existing.files.push(...t.files); if (t.claim) existing.claim = (existing.claim ? existing.claim + '; ' : '') + t.claim; }
    else byOwner.set(t.owner, { ...t, files: [...t.files] });
  }
  return [...byOwner.values()];
}

// The plan is JSON in a ```json block (or the last {...} in the reply).
// Lead mode: each task has an owner from the team. Claim mode: owners are ignored; the team claims tasks next.
function parsePlan(raw, team, lead, { claim = false } = {}) {
  const text = String(raw || '');
  const plan = lastJson(text, 'tasks');
  const explanation = text.replace(/```(?:json)?[\s\S]*?```/gi, '').trim() || 'Plan ready.';
  const claimed = new Set(); const list = [];
  for (const t of plan?.tasks || []) {
    const owner = claim ? null : team.includes(t.owner) ? t.owner : undefined;
    if (owner === undefined) continue;
    const files = [...new Set((Array.isArray(t.files) ? t.files : []).map(cleanPath).filter(Boolean))].filter((f) => !claimed.has(f));
    files.forEach((f) => claimed.add(f));
    list.push({ owner, title: String(t.title || 'Task').slice(0, 120), details: String(t.details || '').slice(0, 4000), files, kind: cleanKind(t.kind) });
  }
  let tasks = claim ? list.slice(0, 8) : mergeByOwner(list);
  if (!tasks.length) tasks = [{ owner: lead, title: 'Do the goal', details: 'The plan could not be read, so do the whole goal yourself.', files: [], kind: 'other' }];
  return { explanation: explanation.slice(0, 6000), tasks, commitMessage: String(plan?.commitMessage || '').slice(0, 200) };
}

// {"claims":[{"task":1,"confidence":0.8,"why":"..."}]} with 1-based task numbers -> [{task (0-based), confidence, why}]
function parseClaims(raw, count) {
  const parsed = lastJson(String(raw || ''), 'claims');
  const out = [], seen = new Set();
  for (const c of parsed?.claims || []) {
    const task = Math.round(Number(c.task)) - 1;
    if (!(task >= 0 && task < count) || seen.has(task)) continue;
    seen.add(task);
    const confidence = Math.max(0, Math.min(1, Number(c.confidence) || 0));
    out.push({ task, confidence, why: String(c.why || '').replace(/\s+/g, ' ').trim().slice(0, 160) });
  }
  return out;
}

// Track record: per AI and kind of task. score() is smoothed, so an AI with no history starts at 0.5.
function summarizeRecord(entries) {
  const rows = new Map();
  for (const e of entries) {
    const key = e.ai + '|' + e.kind;
    const r = rows.get(key) || { ai: e.ai, kind: e.kind, tasks: 0, firstPass: 0, testsOk: 0, testsTotal: 0, fixes: 0 };
    r.tasks++; if (e.firstPass) r.firstPass++; r.fixes += Number(e.fixRounds) || 0;
    if (e.testsOk === true || e.testsOk === false) { r.testsTotal++; if (e.testsOk) r.testsOk++; }
    rows.set(key, r);
  }
  return [...rows.values()].map(({ fixes, ...r }) => ({ ...r, avgFixes: Math.round((fixes / r.tasks) * 10) / 10 }))
    .sort((a, b) => a.ai.localeCompare(b.ai) || b.tasks - a.tasks);
}
function scoreFrom(rows, ai, kind) {
  const mine = rows.filter((r) => r.ai === ai);
  const pick = mine.filter((r) => r.kind === kind);
  const use = pick.length ? pick : mine; // no history for this kind: use the AI's overall record
  const tasks = use.reduce((n, r) => n + r.tasks, 0), good = use.reduce((n, r) => n + r.firstPass, 0);
  const tests = use.reduce((n, r) => n + r.testsTotal, 0), passed = use.reduce((n, r) => n + r.testsOk, 0);
  return (good + passed + 1) / (tasks + tests + 2);
}

// Claim mode: highest confidence wins; ties go to the better track record; at most one task per AI while some AI is free.
// Tasks nobody claimed go to a free AI with the best record for that kind, else to the best AI overall (merged later).
function assignClaims(tasks, bids, team, rows = []) {
  const cands = [];
  for (const ai of team) for (const b of bids[ai] || []) if (tasks[b.task]) cands.push({ ai, ...b, score: scoreFrom(rows, ai, tasks[b.task].kind) });
  cands.sort((a, b) => b.confidence - a.confidence || b.score - a.score || team.indexOf(a.ai) - team.indexOf(b.ai));
  const owner = tasks.map(() => null), why = tasks.map(() => ''), busy = new Set();
  for (const c of cands) {
    if (owner[c.task] || busy.has(c.ai)) continue;
    owner[c.task] = c.ai; busy.add(c.ai);
    why[c.task] = `claimed it, ${Math.round(c.confidence * 100)}% sure${c.why ? ': ' + c.why : ''}`;
  }
  tasks.forEach((t, i) => {
    if (owner[i]) return;
    const free = team.filter((ai) => !busy.has(ai));
    const pool = free.length ? free : team;
    const best = pool.reduce((a, b) => (scoreFrom(rows, b, t.kind) > scoreFrom(rows, a, t.kind) ? b : a));
    owner[i] = best; busy.add(best);
    why[i] = `nobody claimed it; best track record for ${t.kind} work${free.length ? '' : ' (added to its other task)'}`;
  });
  return tasks.map((t, i) => ({ ...t, owner: owner[i], claim: why[i] }));
}

// The first nonempty line must be exactly "VERDICT: APPROVE" or "VERDICT: CHANGES" (light markdown allowed).
// Anything else (blank, missing, malformed, or a verdict on a later line) is 'invalid' and never counts as approval.
const VERDICT_LINE = /^[\s>#*_`]*VERDICT\s*:\s*[*_`]*\s*(APPROVE|CHANGES)\b[*_`.!\s]*$/i;
function parseVerdict(raw) {
  if (raw === null || raw === undefined) return 'invalid';
  const first = String(raw).replace(/^﻿/, '').split(/\r?\n/).find((line) => line.trim());
  const m = first && first.match(VERDICT_LINE);
  return m ? m[1].toLowerCase() === 'approve' ? 'approve' : 'changes' : 'invalid';
}

// "@GPT: please export foo" lines become board notes the other AIs see on their next turn.
function notesFrom(who, text, names) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]?\s*@([A-Za-z]+)\s*:\s*(.+)$/);
    if (!m) continue;
    const to = Object.keys(names).find((id) => names[id].toLowerCase() === m[1].toLowerCase());
    if (to && to !== who) out.push({ from: who, to, text: m[2].trim().slice(0, 600), t: Date.now() });
  }
  return out;
}

function createDevMode({ dataRoot, runCLI, kernel, PRIORITY, saveChat, newId, nameOf, adapters, outText = () => '' }) {
  const worktreeRoot = path.join(dataRoot, 'worktrees');
  // Failover: outText(id) is non-empty while that AI is out of its usage limit.
  const isOut = (id) => !!outText(id);
  const liveTeam = (dev) => dev.builders.filter((id) => !isOut(id));
  const names = Object.fromEntries(Object.keys(adapters).map((id) => [id, adapters[id].name]));
  const procs = new Map(); // chatId -> Set(pid)
  const canBuild = (id) => DEV_BUILDERS.includes(id) && !!adapters[id];
  // Track record: one line per finished task, kept across sessions and repositories.
  const recordFile = path.join(dataRoot, 'dev-record.jsonl');
  const readRecord = () => {
    try { return fs.readFileSync(recordFile, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); }
    catch { return []; }
  };
  const recordRows = () => summarizeRecord(readRecord());
  const recordFor = (team) => recordRows().filter((r) => team.includes(r.ai));
  const recordText = (rows, team) => rows.filter((r) => team.includes(r.ai)).map((r) => `- ${names[r.ai]}, ${r.kind}: ${r.tasks} task(s), ` +
    `${r.firstPass} approved on the first review${r.testsTotal ? ', tests passed ' + r.testsOk + '/' + r.testsTotal : ''}, ${r.avgFixes} fix rounds on average`).join('\n');
  function saveRecord(dev) {
    const lines = dev.tasks.filter((t) => t.owner && t.status !== 'discarded').map((t) => JSON.stringify({
      t: Date.now(), ai: t.owner, kind: t.kind || 'other', firstPass: t.firstVerdict === 'approve', approved: t.verdict === 'approve',
      testsOk: dev.lastTest ? !!dev.lastTest.ok : null, fixRounds: t.fixRounds || 0, picked: dev.pick, repo: path.basename(dev.repo) }));
    if (lines.length) try { fs.appendFileSync(recordFile, lines.join('\n') + '\n'); } catch { }
  }

  async function start({ repo, testCmd = '', builders = [], lead = '', rounds = 1, pick = 'lead' }) {
    const folder = String(repo || '').trim().replace(/^"|"$/g, '');
    if (!folder || !path.isAbsolute(folder) || !fs.existsSync(folder)) throw Object.assign(new Error('Choose a folder that exists on this PC.'), { status: 400 });
    const top = await git(folder, ['rev-parse', '--show-toplevel']);
    if (top.code) throw Object.assign(new Error('That folder is not in a git repository. Dev mode needs git so every change can be reviewed and undone.'), { status: 400 });
    const root = path.resolve(top.out.trim());
    const head = await git(root, ['rev-parse', 'HEAD']);
    if (head.code) throw Object.assign(new Error('The repository has no commits yet. Make one commit first.'), { status: 400 });
    const team = [...new Set((builders.length ? builders : DEV_BUILDERS).filter(canBuild))];
    if (!team.length) throw Object.assign(new Error('Choose at least one AI: ' + DEV_BUILDERS.filter(canBuild).map((id) => names[id]).join(', ') + '.'), { status: 400 });
    const id = newId();
    const branch = 'roundtable/dev-' + id;
    const worktree = path.join(worktreeRoot, id);
    fs.mkdirSync(worktreeRoot, { recursive: true });
    const add = await git(root, ['worktree', 'add', '-b', branch, worktree, 'HEAD']);
    if (add.code) throw Object.assign(new Error('Could not create a worktree: ' + add.err.trim().slice(0, 300)), { status: 500 });
    return {
      repo: root, worktree, branch, base: head.out.trim(), testCmd: String(testCmd || '').trim().slice(0, 500),
      builders: team, lead: team.includes(lead) ? lead : team[0], rounds: Math.max(0, Math.min(3, Math.round(Number(rounds) || 0))),
      pick: pick === 'claim' ? 'claim' : 'lead', status: 'idle', tasks: [], notes: [], commits: [], created: Date.now(), record: recordFor(team),
    };
  }

  function update(dev, patch = {}) {
    if (typeof patch.testCmd === 'string') dev.testCmd = patch.testCmd.trim().slice(0, 500);
    if (Array.isArray(patch.builders)) { const team = patch.builders.filter(canBuild); if (team.length) dev.builders = [...new Set(team)]; }
    if (typeof patch.lead === 'string' && dev.builders.includes(patch.lead)) dev.lead = patch.lead;
    if (!dev.builders.includes(dev.lead)) dev.lead = dev.builders[0];
    if (patch.pick === 'claim' || patch.pick === 'lead') dev.pick = patch.pick;
    if (patch.rounds !== undefined) dev.rounds = Math.max(0, Math.min(3, Math.round(Number(patch.rounds) || 0)));
    dev.record = recordFor(dev.builders);
    return dev;
  }

  // ---------- one AI call, as a kernel process with access to the worktree ----------
  function call(chat, id, prompt, { write, purpose, signal }) {
    if (signal?.aborted) return Promise.reject(new Error('stopped'));
    const settings = chat.settings?.participants?.[id] || {};
    const proc = kernel.spawn({ kind: 'dev', priority: PRIORITY.FOREGROUND, chatId: `${chat.id}:${purpose}:${id}:${newId()}`, parentChatId: chat.id, purpose: `${purpose} (${names[id]})`,
      task: ({ signal: own }) => runCLI(id, prompt, { model: settings.model, effort: settings.effort, signal: own, workdir: chat.dev.worktree, write, timeoutMs: STAGE_TIMEOUT_MS, purpose: 'dev' }) });
    if (!procs.has(chat.id)) procs.set(chat.id, new Set());
    procs.get(chat.id).add(proc.pid);
    const onAbort = () => kernel.kill(proc.pid, 'stopped');
    signal?.addEventListener('abort', onAbort, { once: true });
    return proc.promise.finally(() => { procs.get(chat.id)?.delete(proc.pid); signal?.removeEventListener('abort', onAbort); });
  }

  // Like call(), but an AI that is (or runs) out of its limit hands the work to another builder.
  // makePrompt(id) builds the prompt for whoever does the work; onSwap(id) records the new owner.
  async function callSwap(chat, id, makePrompt, { what, busy = [], onSwap, ...opts }) {
    let who = id;
    for (let tries = 0; ; tries++) {
      if (isOut(who) && tries < 3) {
        const pool = liveTeam(chat.dev).filter((x) => x !== who);
        const sub = pool.find((x) => !busy.includes(x)) || pool[0];
        if (sub) {
          post(chat, 'dev', `${outText(who)}. ${names[sub]} takes over ${what}.`, { dev: 'failover', from: who, to: sub });
          who = sub; onSwap?.(sub);
        }
      }
      try { return await call(chat, who, makePrompt(who), opts); }
      catch (e) { if (opts.signal?.aborted || !isOut(who) || !liveTeam(chat.dev).some((x) => x !== who) || tries >= 2) throw e; }
    }
  }

  function post(chat, who, text, extra = {}) {
    const msg = { id: newId(), who, text: String(text || '').trim() || '(no reply)', t: Date.now(), ...extra };
    chat.messages.push(msg); saveChat(chat);
    return msg;
  }
  const STAGES = ['planning', 'claiming', 'building', 'testing', 'reviewing', 'fixing'];
  const set = (chat, patch) => { // lastStage lets the board show where a stopped or failed run ended
    Object.assign(chat.dev, patch, STAGES.includes(patch.status) ? { lastStage: patch.status } : {});
    saveChat(chat, false);
  };
  const setTask = (chat, task, patch) => { Object.assign(task, patch); saveChat(chat, false); };

  async function changedFiles(dev) {
    const s = await git(dev.worktree, ['status', '--porcelain', '-uall']);
    return s.out.split(/\r?\n/).filter(Boolean).map((line) => line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop().replace(/\\/g, '/'));
  }
  async function diffOf(dev, files, { stage = true } = {}) {
    if (stage) await git(dev.worktree, ['add', '-A']);
    const args = ['diff', '--cached', '--no-color', dev.base, ...(files?.length ? ['--', ...files] : [])];
    const d = await git(dev.worktree, args);
    return d.out.length > MAX_DIFF ? d.out.slice(0, MAX_DIFF) + '\n... (diff cut; open the files to see the rest)' : d.out;
  }

  function runTests(dev, signal) {
    if (!dev.testCmd) return Promise.resolve(null);
    if (signal?.aborted) return Promise.resolve({ code: 1, ok: false, tail: '', ms: 0, t: Date.now() });
    return new Promise((resolve) => {
      const started = Date.now();
      const child = spawn(dev.testCmd, { cwd: dev.worktree, shell: true, windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
      let out = '', settled = false;
      const keep = (d) => { out += d; if (out.length > 200000) out = out.slice(-100000); };
      child.stdout.on('data', keep); child.stderr.on('data', keep);
      const stop = () => {
        try {
          if (IS_WIN && child?.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).on('error', () => {});
          else child?.kill();
        } catch { }
      };
      const timer = setTimeout(() => { out += '\n(Stopped: tests ran longer than ' + TEST_TIMEOUT_MS / 60000 + ' minutes.)'; stop(); }, TEST_TIMEOUT_MS);
      signal?.addEventListener('abort', stop, { once: true });
      const done = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        resolve({ code, ok: code === 0, tail: out.slice(-3500).trim(), ms: Date.now() - started, t: Date.now() });
      };
      child.on('error', (e) => { out += e.message; done(1); });
      child.on('close', (code) => done(code ?? 1));
    });
  }

  // ---------- prompts ----------
  const teamLine = (dev) => dev.builders.map((id) => `${names[id]} (id "${id}": ${adapters[id].strengths})`).join('; ');
  const board = (dev) => dev.tasks.map((t) => `- [${names[t.owner]}] ${t.title} - files: ${t.files.length ? t.files.join(', ') : '(any, ask first)'} - ${t.status}`).join('\n');
  const notesFor = (dev, id) => dev.notes.filter((n) => n.to === id).slice(-8).map((n) => `- ${names[n.from]}: ${n.text}`).join('\n');
  const rules = 'Follow the repository\'s own rule files (AGENTS.md, CLAUDE.md, README) if present. Never delete files unless your task says so. ' +
    'Do not run git commands, commit, push, install packages, or touch anything outside your current folder.';
  const history = (chat) => chat.messages.filter((m) => m.who === 'user' || m.dev === 'summary').slice(-6, -1)
    .map((m) => `${m.who === 'user' ? 'Earlier goal' : 'Result'}: ${String(m.text).slice(0, 800)}`).join('\n');

  function planPrompt(chat, user) {
    const dev = chat.dev, earlier = history(chat), claim = dev.pick === 'claim';
    const record = recordText(recordRows(), dev.builders);
    return `You lead a small team of AIs working on the code in your current folder: a git worktree of ${dev.repo} on branch ${dev.branch}.
Team: ${teamLine(dev)}.
${record && !claim ? `Track record from earlier dev runs (use it to give each kind of work to the AI that does it best):\n${record}\n` : ''}
${earlier ? `Earlier in this session:\n${earlier}\n` : ''}
${user}'s goal: ${chat.dev.goal}

Read the code you need (do not edit anything in this step), then plan the work so the team can build it in parallel:
- At most ${dev.builders.length} task(s)${claim ? '' : ', at most one per AI'}. One task is fine for a small goal.${claim ? '' : ' Give each AI work that suits it.'}
- List the exact files each task may edit (relative paths, new files allowed). A file may appear in only one task, so no two AIs edit the same file.
- Make each task's details precise enough that its owner can do it without asking: what to change, names, behavior, and how it connects to the other tasks.
- Tag each task with one kind: ${KINDS.join(', ')}.
${claim ? '- Leave "owner" out: the AIs will claim the tasks they do best.\n' : ''}
Reply with a short explanation for ${user}, then this JSON in a \`\`\`json block:
{"tasks":[{${claim ? '' : `"owner":"${dev.builders[0]}",`}"kind":"server","title":"short title","files":["path/one.js"],"details":"what to do"}],"commitMessage":"one line describing the change"}`;
  }

  function claimPrompt(chat, id) {
    const dev = chat.dev, record = recordText(recordRows(), [id]);
    const list = dev.tasks.map((t, i) => `${i + 1}. [${t.kind}] ${t.title} - files: ${t.files.join(', ') || '(any)'}\n   ${t.details.replace(/\s+/g, ' ').slice(0, 600)}`).join('\n');
    return `You are ${names[id]}, on a team of AIs (${teamLine(dev)}) working on the code in your current folder.
Goal: ${dev.goal}

${names[dev.lead]} split the goal into these tasks:
${list}
${record ? `\nYour track record from earlier dev runs:\n${record}\n` : ''}
Each AI gets at most one task while others are free. Claim the tasks you would do best; skip tasks another AI would do better.
You may open files to judge (do not edit anything). Confidence = how sure you are your work passes review the first time.
Reply with one line on your choice, then a \`\`\`json block:
{"claims":[{"task":1,"confidence":0.8,"why":"short reason"}]}`;
  }

  function buildPrompt(chat, task, extra = '') {
    const dev = chat.dev, notes = notesFor(dev, task.owner);
    return `You are ${names[task.owner]}, one of ${dev.builders.length} AIs working at the same time on the code in your current folder (a git worktree of ${dev.repo}, branch ${dev.branch}).
Goal: ${dev.goal}

Team board:
${board(dev)}

Your task: ${task.title}
${task.details}

${task.files.length ? `You own these files: ${task.files.join(', ')}. Edit only these. Other AIs are editing other files right now.` : 'No files were assigned: edit only what the task needs.'}
If a file you don't own must change, don't edit it: write "NEED: path - why" in your reply.
${rules}
${notes ? `\nMessages for you from the team:\n${notes}\n` : ''}${extra ? `\n${extra}\n` : ''}
Make the changes now with your file tools. Then reply briefly: what you changed, what is unfinished, and notes for the others
(a line starting with "@Name:" goes to that AI).`;
  }

  function reviewPrompt(chat, task, diff, test) {
    const dev = chat.dev;
    return `You are reviewing ${names[task.owner]}'s work for the team. The code is in your current folder (a git worktree); you may open files for context but do not edit anything.
Goal: ${dev.goal}
${names[task.owner]}'s task: ${task.title}. Files it owns: ${task.files.join(', ') || '(any)'}.
${names[task.owner]} said: ${String(task.summary || '').slice(0, 1500)}
${test ? `Tests (${dev.testCmd}): ${test.ok ? 'passed' : 'FAILED, exit ' + test.code}\n${test.ok ? '' : test.tail.slice(-1500)}` : 'No test command is set.'}

Diff:
\`\`\`diff
${diff || '(no changes)'}
\`\`\`

Check for bugs, missing parts of the task, broken behavior, and edits to files it does not own.
First line: "VERDICT: APPROVE" or "VERDICT: CHANGES". Then up to 6 numbered points: file, what's wrong, the fix. Approve if only small style points remain.`;
  }

  // ---------- one run: plan, build, test, review, fix ----------
  async function run(chat, goal, user, signal) {
    const dev = chat.dev;
    const before = await git(dev.repo, ['status', '--porcelain']);
    set(chat, { goal, status: 'planning', round: 0, tasks: [], waiting: [dev.lead], lastTest: null, started: Date.now(), error: null });
    const stopped = () => signal.aborted;
    try {
      // 1. plan
      let planner = dev.lead;
      const planRaw = await callSwap(chat, dev.lead, () => planPrompt(chat, user), { write: false, purpose: 'plan', signal, what: 'planning',
        onSwap: (sub) => { planner = sub; set(chat, { waiting: [sub] }); } });
      if (stopped()) return;
      const team = liveTeam(dev).length ? liveTeam(dev) : dev.builders;
      const claimMode = dev.pick === 'claim' && team.length > 1;
      const plan = parsePlan(planRaw, dev.builders, planner, { claim: claimMode });
      const fresh = (t) => ({ id: newId(), ...t, status: 'waiting', summary: '', verdict: null, firstVerdict: null, reviewer: null, fixRounds: 0 });
      dev.tasks = plan.tasks.map(fresh);
      dev.commitMessage = plan.commitMessage || goal.slice(0, 72);
      const fileList = (t) => (t.files.length ? ' (`' + t.files.join('`, `') + '`)' : '');
      post(chat, planner, plan.explanation + '\n\n' + dev.tasks.map((t) => `- ${claimMode ? '' : `**${names[t.owner]}**: `}${t.title} · ${t.kind}${fileList(t)}`).join('\n'), { dev: 'plan' });

      // 1b. claim mode: every AI bids on the tasks at once (read-only), then the server assigns them
      if (claimMode) {
        set(chat, { status: 'claiming', waiting: [...team] });
        const bids = {};
        await Promise.all(team.map(async (id) => {
          if (stopped()) return;
          try { bids[id] = parseClaims(await call(chat, id, claimPrompt(chat, id), { write: false, purpose: 'claim', signal }), dev.tasks.length); }
          catch { bids[id] = []; }
          if (stopped()) return;
          set(chat, { waiting: dev.waiting.filter((w) => w !== id) });
        }));
        if (stopped()) return;
        const bidders = team.filter((id) => !isOut(id));
        const assigned = assignClaims(dev.tasks, bids, bidders.length ? bidders : team, recordRows());
        post(chat, 'dev', 'Tasks claimed:\n\n' + assigned.map((t) => `- **${names[t.owner]}**: ${t.title}${fileList(t)} - ${t.claim}`).join('\n'), { dev: 'claim' });
        dev.tasks = mergeByOwner(assigned).map((t) => ({ ...t, status: 'waiting' }));
        saveChat(chat, false);
      }

      // 2. build, every owner at once
      const waitingFor = (list, status, key = 'owner') => [...new Set(list.filter((t) => t.status === status).map((t) => t[key]))];
      for (const task of dev.tasks) task.status = 'working';
      const workingWaiting = () => waitingFor(dev.tasks, 'working');
      set(chat, { status: 'building', waiting: workingWaiting() });
      await Promise.all(dev.tasks.map(async (task) => {
        try {
          const reply = await callSwap(chat, task.owner, () => buildPrompt(chat, task), { write: true, purpose: 'build', signal, what: `"${task.title}"`,
            busy: dev.tasks.map((t) => t.owner), onSwap: (sub) => { setTask(chat, task, { owner: sub }); set(chat, { waiting: workingWaiting() }); } });
          if (stopped()) return;
          dev.notes.push(...notesFrom(task.owner, reply, names));
          setTask(chat, task, { status: 'built', summary: reply });
          post(chat, task.owner, reply, { dev: 'build', task: task.title });
        } catch (e) {
          if (stopped()) return;
          setTask(chat, task, { status: 'failed', summary: e.message });
          post(chat, task.owner, e.message, { dev: 'build', task: task.title, error: true });
        }
        if (!stopped()) set(chat, { waiting: workingWaiting() });
      }));
      if (stopped()) return;

      let anyChange = false;
      for (let round = 0; ; round++) {
        set(chat, { round });
        // claims: flag files nobody owns, so reviewers and you can see them
        const changed = await changedFiles(dev);
        if (stopped()) return;
        const owned = new Set(dev.tasks.flatMap((t) => t.files));
        const strays = dev.tasks.some((t) => !t.files.length) ? [] : changed.filter((f) => !owned.has(f));
        if (strays.length) post(chat, 'dev', `Changed files no task claimed: ${strays.map((f) => '`' + f + '`').join(', ')}. Reviewers will check them.`, { dev: 'claims' });
        if (!changed.length) { post(chat, 'dev', 'No files changed.', { dev: 'note' }); break; }
        anyChange = true;

        // 3. test
        let test = null;
        if (dev.testCmd) {
          set(chat, { status: 'testing', waiting: [] });
          test = await runTests(dev, signal);
          if (stopped()) return;
          set(chat, { lastTest: test });
          post(chat, 'dev', `Tests ${test.ok ? 'passed' : 'failed (exit ' + test.code + ')'}: \`${dev.testCmd}\`\n\n\`\`\`\n${test.tail.slice(-1800)}\n\`\`\``, { dev: 'test', ok: test.ok });
        }

        // 4. review: each task by a different AI, all at once
        const reviewable = dev.tasks.filter((t) => t.status !== 'failed' || t.files.length);
        const reviewPool = liveTeam(dev).length ? liveTeam(dev) : dev.builders;
        for (let i = 0; i < reviewable.length; i++) {
          const task = reviewable[i];
          const others = reviewPool.filter((id) => id !== task.owner);
          task.reviewer = others.length ? others[(Math.max(0, reviewPool.indexOf(task.owner)) + i) % others.length] : task.owner;
          task.status = 'in review';
        }
        const reviewWaiting = () => waitingFor(reviewable, 'in review', 'reviewer');
        set(chat, { status: 'reviewing', waiting: reviewWaiting() });
        if (reviewable.length) {
          await git(dev.worktree, ['add', '-A']);
          if (stopped()) return;
        }
        await Promise.all(reviewable.map(async (task) => {
          let reviewer = task.reviewer;
          const files = task.files.length ? [...task.files, ...strays] : [];
          const diff = await diffOf(dev, files, { stage: false });
          if (stopped()) return;
          try {
            const reply = await callSwap(chat, reviewer, () => reviewPrompt(chat, task, diff, test), { write: false, purpose: 'review', signal, what: `the review of "${task.title}"`,
              busy: [task.owner], onSwap: (sub) => { reviewer = sub; setTask(chat, task, { reviewer: sub }); set(chat, { waiting: reviewWaiting() }); } });
            if (stopped()) return;
            const verdict = parseVerdict(reply);
            if (verdict === 'invalid') {
              setTask(chat, task, { verdict: 'invalid', review: reply, status: 'review invalid', firstVerdict: task.firstVerdict || 'invalid' });
              post(chat, reviewer, 'Review had no valid VERDICT line on its first line, so it does not count as approval.\n\n' + (String(reply || '').trim() || '(empty reply)'),
                { dev: 'review', task: task.title, owner: task.owner, error: true });
            } else {
              setTask(chat, task, { verdict, review: reply, status: verdict === 'approve' ? 'approved' : 'changes asked', firstVerdict: task.firstVerdict || verdict });
              post(chat, reviewer, reply, { dev: 'review', task: task.title, owner: task.owner, verdict });
            }
          } catch (e) {
            if (stopped()) return;
            setTask(chat, task, { verdict: 'failed', review: '', status: 'review failed', firstVerdict: task.firstVerdict || 'failed' });
            post(chat, reviewer, 'Review failed: ' + e.message, { dev: 'review', task: task.title, error: true });
          }
          if (!stopped()) set(chat, { waiting: reviewWaiting() });
        }));
        if (stopped()) return;

        // 5. fix
        const testsFailed = test && !test.ok;
        const toFix = dev.tasks.filter((t) => t.verdict === 'changes' || t.status === 'failed' || testsFailed);
        if (!toFix.length || round >= dev.rounds) break;
        for (const task of toFix) {
          task.status = 'fixing';
          task.fixRounds = (task.fixRounds || 0) + 1;
        }
        const fixingWaiting = () => waitingFor(toFix, 'fixing');
        set(chat, { status: 'fixing', waiting: fixingWaiting() });
        await Promise.all(toFix.map(async (task) => {
          const extra = [
            task.verdict === 'changes' ? `Review notes from ${names[task.reviewer]}:\n${String(task.review).slice(0, 4000)}` : '',
            testsFailed ? `The tests failed (${dev.testCmd}). Output:\n${test.tail.slice(-2500)}\nFix the failures caused by your files; if a failure is in another AI's file, say so with "@Name:".` : '',
            'This is a fix pass: fix what is asked, keep the rest of your work.',
          ].filter(Boolean).join('\n\n');
          try {
            const reply = await callSwap(chat, task.owner, () => buildPrompt(chat, task, extra), { write: true, purpose: 'fix', signal, what: `the fixes for "${task.title}"`,
              busy: toFix.map((t) => t.owner), onSwap: (sub) => { setTask(chat, task, { owner: sub }); set(chat, { waiting: fixingWaiting() }); } });
            if (stopped()) return;
            dev.notes.push(...notesFrom(task.owner, reply, names));
            setTask(chat, task, { status: 'built', summary: reply, verdict: null });
            post(chat, task.owner, reply, { dev: 'fix', task: task.title });
          } catch (e) {
            if (stopped()) return;
            setTask(chat, task, { status: 'failed', summary: e.message });
            post(chat, task.owner, e.message, { dev: 'fix', task: task.title, error: true });
          }
          if (!stopped()) set(chat, { waiting: fixingWaiting() });
        }));
        if (stopped()) return;
      }

      // 6. hand over to you
      if (anyChange) {
        await git(dev.worktree, ['add', '-A']);
        if (stopped()) return;
      }
      const stat = (await git(dev.worktree, ['diff', '--cached', '--stat', dev.base])).out.trim();
      if (stopped()) return;
      const open = dev.tasks.filter((t) => t.verdict === 'changes' || t.status === 'failed');
      const unreviewed = dev.tasks.filter((t) => !open.includes(t) && t.verdict !== 'approve'); // invalid, failed or no review
      const allApproved = anyChange && dev.tasks.length > 0 && dev.tasks.every((t) => t.verdict === 'approve' && t.status !== 'failed');
      const titles = (list) => list.map((t) => t.title).join(', ');
      const headline = !anyChange ? ['Done. No files changed, so nothing was reviewed or approved.'] : [
        open.length ? `Done, with open review points on: ${titles(open)}.` : '',
        unreviewed.length ? `No valid approving review for: ${titles(unreviewed)}.` : '',
        allApproved ? 'Done. Every task was approved.' : '',
      ].filter(Boolean);
      const test = dev.lastTest;
      post(chat, 'dev', [
        headline.join('\n'),
        test ? (test.ok ? 'Tests pass.' : 'Tests still fail.') : '',
        stat ? '```\n' + stat.slice(-2500) + '\n```' : '',
        'Look at the changes, then **Commit to branch** or **Discard**. Nothing is merged into your checkout.',
      ].filter(Boolean).join('\n\n'), { dev: 'summary' });
      saveRecord(dev);
      set(chat, { status: 'ready', waiting: [], record: recordFor(dev.builders) });
    } catch (e) {
      if (!stopped()) { post(chat, 'dev', 'Dev run failed: ' + e.message, { dev: 'note', error: true }); set(chat, { status: 'failed', error: e.message, waiting: [] }); }
    } finally {
      if (stopped()) {
        for (const t of dev.tasks) if (['working', 'in review', 'fixing'].includes(t.status)) t.status = 'stopped';
        set(chat, { status: 'stopped', waiting: [] });
        post(chat, 'dev', 'Stopped. Changes so far stay in the worktree.', { dev: 'note' });
      }
      // Canary: the AIs work in the worktree only. If your checkout changed during the run, say so.
      const after = await git(dev.repo, ['status', '--porcelain']);
      if (!before.code && !after.code && before.out !== after.out) {
        const was = new Set(before.out.split(/\r?\n/)), now = after.out.split(/\r?\n/).filter((l) => l && !was.has(l));
        if (now.length) post(chat, 'dev', `Heads up: files in your own checkout (${dev.repo}) changed during this run. If you didn't change them, check them:\n\`\`\`\n${now.slice(0, 20).join('\n')}\n\`\`\``, { dev: 'note', error: true });
      }
    }
  }

  function stop(chatId) { for (const pid of procs.get(chatId) || []) kernel.kill(pid, 'stopped'); }

  async function diff(dev) {
    const stat = (await git(dev.worktree, ['add', '-A'])).code ? '' : (await git(dev.worktree, ['diff', '--cached', '--stat', dev.base])).out;
    return { stat, diff: await diffOf(dev), branch: dev.branch, worktree: dev.worktree };
  }

  async function commit(dev, message) {
    await git(dev.worktree, ['add', '-A']);
    const staged = await git(dev.worktree, ['diff', '--cached', '--quiet']);
    if (staged.code === 0) throw Object.assign(new Error('There is nothing new to commit.'), { status: 409 });
    const msg = String(message || dev.commitMessage || dev.goal || 'Roundtable dev mode change').trim().slice(0, 2000) +
      '\n\nMade in Roundtable dev mode by ' + dev.builders.map((id) => names[id]).join(', ') + '.';
    const c = await git(dev.worktree, ['commit', '-m', msg]);
    if (c.code) throw Object.assign(new Error('Commit failed: ' + (c.err || c.out).trim().slice(0, 400)), { status: 500 });
    const sha = (await git(dev.worktree, ['rev-parse', 'HEAD'])).out.trim();
    dev.commits.push({ sha, message: msg.split('\n')[0], t: Date.now() });
    dev.base = sha; dev.status = 'committed';
    return { sha, branch: dev.branch };
  }

  async function discard(dev) {
    // Only the session's own worktree: undo the AIs' uncommitted edits there.
    await git(dev.worktree, ['reset', '--hard', 'HEAD']);
    await git(dev.worktree, ['clean', '-fd']);
    dev.status = 'idle';
    for (const t of dev.tasks) t.status = 'discarded';
  }

  async function merge(dev) {
    const uncommitted = await changedFiles(dev);
    if (uncommitted.length) throw Object.assign(new Error('Commit the uncommitted changes on ' + dev.branch + ' first, then merge.'), { status: 409 });
    if (!dev.commits?.length) throw Object.assign(new Error('No committed AI changes on ' + dev.branch + ' to merge yet.'), { status: 409 });
    const targetBranch = (await git(dev.repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim() || 'HEAD';
    const res = await git(dev.repo, ['merge', '--no-edit', dev.branch]);
    if (res.code) {
      const merging = await git(dev.repo, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
      if (merging.code === 0) await git(dev.repo, ['merge', '--abort']);
      throw Object.assign(new Error('Could not merge ' + dev.branch + ' cleanly into ' + targetBranch + ': ' + (res.err || res.out).trim().slice(0, 400)), { status: 409 });
    }
    const sha = (await git(dev.repo, ['rev-parse', 'HEAD'])).out.trim();
    dev.mergedSha = sha; dev.mergedBranch = targetBranch; dev.mergedAt = Date.now(); dev.status = 'merged';
    return { sha, branch: dev.branch, targetBranch };
  }

  async function test(chat, signal) {
    const dev = chat.dev;
    if (!dev.testCmd) throw Object.assign(new Error('Set a test command in Setup first.'), { status: 400 });
    const prevStatus = dev.status && dev.status !== 'testing' ? dev.status : (dev.commits?.length ? 'committed' : 'ready');
    set(chat, { status: 'testing', waiting: [] });
    const result = await runTests(dev, signal);
    if (signal?.aborted) {
      post(chat, 'dev', 'Tests stopped.', { dev: 'note' });
      set(chat, { status: prevStatus, waiting: [] });
      return result;
    }
    dev.lastTest = result;
    post(chat, 'dev', (result.ok ? 'Tests passed' : `Tests failed (exit ${result.code})`) +
      (result.tail ? '\n```\n' + result.tail.slice(-2500) + '\n```' : ''), { dev: 'test', ok: result.ok });
    set(chat, { status: prevStatus, waiting: [] });
    return result;
  }

  return { start, update, run, stop, diff, commit, merge, test, discard };
}

function suggestTestCmd(folder) {
  try {
    if (!folder || !fs.existsSync(folder)) return '';
    if (fs.existsSync(path.join(folder, 'Test-RoundtableBuild.ps1'))) return 'powershell -NoProfile -ExecutionPolicy Bypass -File .\\Test-RoundtableBuild.ps1';
    if (fs.existsSync(path.join(folder, 'Test-Roundtable.ps1'))) return 'powershell -NoProfile -ExecutionPolicy Bypass -File .\\Test-Roundtable.ps1';
    if (fs.existsSync(path.join(folder, 'package.json'))) {
      const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
      const testScript = pkg?.scripts?.test;
      if (testScript && !/no test specified/i.test(testScript)) return 'npm test';
    }
    if (fs.existsSync(path.join(folder, 'pytest.ini')) || fs.existsSync(path.join(folder, 'pyproject.toml'))) return 'pytest';
  } catch { }
  return '';
}

module.exports = { createDevMode, suggestTestCmd, parsePlan, parseVerdict, parseClaims, assignClaims, summarizeRecord, scoreFrom, notesFrom, cleanPath, KINDS, DEV_BUILDERS };
