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
const speckit = require('./speckit');

const IS_WIN = process.platform === 'win32';
const STAGE_TIMEOUT_MS = Number(process.env.ROUNDTABLE_DEV_TIMEOUT_MS) || 20 * 60000;
const TEST_TIMEOUT_MS = Number(process.env.ROUNDTABLE_DEV_TEST_TIMEOUT_MS) || 10 * 60000;
const MAX_DIFF = 60000;
const MAX_ROUNDS = 8; // most fix rounds per run: the lead keeps nudging until done or this many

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
// AIs whose write mode is limited to the worktree or linked folder (checked by hand: Claude file tools, Codex
// workspace-write, Gemini accept-edits + sandbox, Grok path-scoped Edit/Write rules, Copilot -C default path check). Other CLIs can't join a dev team yet.
const DEV_BUILDERS = ['claude', 'gpt', 'gemini', 'grok', 'copilot'];

// Fenced code blocks, Markdown style: a fence is a line that starts (after at most 3 spaces) with ``` or ~~~,
// and the block ends at a later line holding only a fence of the same kind and at least the same length, or at the
// end of the text. Backticks inside a sentence ("wrap it in ```json") are not fences, so they can't pair up with a
// real block and swallow or leave behind half of the reply. -> [{ start, end, body }] as offsets into text.
function fencedBlocks(text) {
  const out = []; let open = null, offset = 0;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!open) {
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) open = { fence: m[1], start: offset, lines: [] };
    } else if (m && m[1][0] === open.fence[0] && m[1].length >= open.fence.length && !m[2].trim()) {
      out.push({ start: open.start, end: Math.min(offset + raw.length + 1, text.length), body: open.lines.join('\n') });
      open = null;
    } else open.lines.push(line);
    offset += raw.length + 1;
  }
  if (open) out.push({ start: open.start, end: text.length, body: open.lines.join('\n') });
  return out;
}
// The text with every fenced block taken out.
function withoutFences(text) {
  let out = '', from = 0;
  for (const b of fencedBlocks(text)) { out += text.slice(from, b.start); from = b.end; }
  return out + text.slice(from);
}
// The balanced {...} that starts at `at` (strings and escapes respected), or '' when it never closes.
function objectAt(text, at) {
  let depth = 0, inStr = false, esc = false;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; }
    else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(at, i + 1);
  }
  return '';
}
// The last JSON object in a reply that has `key` as an array (fenced blocks first, then a bare {"key"...}).
function lastJson(text, key) {
  text = String(text || '');
  const blocks = fencedBlocks(text).map((b) => b.body);
  const bare = [...text.matchAll(new RegExp('\\{\\s*"' + key + '"\\s*:', 'g'))].map((m) => objectAt(text, m.index));
  for (const candidate of [...blocks.reverse(), ...bare.reverse()]) {
    try { const parsed = JSON.parse(candidate.trim()); if (parsed && Array.isArray(parsed[key])) return parsed; } catch { }
  }
  return null;
}

// One process per AI: merge a second task for the same owner into its first.
// Spec Kit: specTasks (tasks.md IDs) are concatenated; origins (1-based numbers in the plan's list) and afterRaw (the plan's
// "after" numbers) too, so resolveAfter can turn them into merged-task indices.
function mergeByOwner(tasks) {
  const byOwner = new Map();
  for (const t of tasks) {
    const existing = byOwner.get(t.owner);
    if (existing) {
      existing.title += ' + ' + t.title; existing.details += '\n\n' + t.details; existing.files.push(...t.files);
      if (t.claim) existing.claim = (existing.claim ? existing.claim + '; ' : '') + t.claim;
      if (t.specTasks?.length) existing.specTasks = [...new Set([...(existing.specTasks || []), ...t.specTasks])];
      if (t.origins?.length) existing.origins = [...(existing.origins || []), ...t.origins];
      if (t.afterRaw?.length) existing.afterRaw = [...new Set([...(existing.afterRaw || []), ...t.afterRaw])];
    }
    else byOwner.set(t.owner, { ...t, files: [...t.files], ...(t.specTasks ? { specTasks: [...t.specTasks] } : {}), ...(t.origins ? { origins: [...t.origins] } : {}), ...(t.afterRaw ? { afterRaw: [...t.afterRaw] } : {}) });
  }
  return resolveAfter([...byOwner.values()]);
}
// after: 0-based indices of earlier tasks in this list that must be built first. Self-references and anything not
// earlier in the list are dropped, so there are no cycles.
function resolveAfter(tasks) {
  const where = new Map();
  tasks.forEach((t, i) => (t.origins || []).forEach((o) => { if (!where.has(o)) where.set(o, i); }));
  return tasks.map((t, i) => {
    if (!t.afterRaw && !t.after) return t;
    const after = [...new Set((t.afterRaw || []).map((n) => where.get(n)).filter((j) => j !== undefined && j < i))];
    return { ...t, after };
  });
}

// The plan is JSON in a ```json block (or the last {...} in the reply).
// Lead mode: each task has an owner from the team. Claim mode: owners are ignored; the team claims tasks next.
// What the user reads first: a few plain sentences. An AI that writes more is cut at a sentence end.
const PLAN_NOTE_MAX = 500;
function shortNote(text, max = PLAN_NOTE_MAX) {
  const t = String(text || '').replace(/\n{3,}/g, '\n\n').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1); // +1 so a sentence ending exactly at the limit is still seen
  const end = Math.max(...['. ', '.\n', '? ', '?\n', '! ', '!\n'].map((s) => cut.lastIndexOf(s)));
  if (end > max / 3) return cut.slice(0, end + 1).trim();
  // No sentence end: stop at the end of a whole line rather than halfway through one (a list item, say).
  const nl = cut.lastIndexOf('\n');
  if (nl > max / 3) return cut.slice(0, nl).trim();
  return (t.slice(0, max).replace(/\s+\S*$/, '') + '…').trim();
}
function parsePlan(raw, team, lead, { claim = false } = {}) {
  const text = String(raw || '');
  const plan = lastJson(text, 'tasks');
  // The note is the reply with its fenced blocks taken out (properly paired, see fencedBlocks), minus a bare
  // {"tasks":...} the AI wrote without a fence.
  let note = withoutFences(text);
  const bareAt = note.search(/\{\s*"tasks"\s*:/);
  if (bareAt >= 0) { const obj = objectAt(note, bareAt); if (obj) note = note.slice(0, bareAt) + note.slice(bareAt + obj.length); }
  const explanation = shortNote(note.trim()) || 'Plan ready.';
  const claimed = new Set(); const list = [];
  (plan?.tasks || []).forEach((t, n) => {
    if (!t || typeof t !== 'object') return;
    const owner = claim ? null : team.includes(t.owner) ? t.owner : undefined;
    if (owner === undefined) return;
    const files = [...new Set((Array.isArray(t.files) ? t.files : []).map(cleanPath).filter(Boolean))].filter((f) => !claimed.has(f));
    files.forEach((f) => claimed.add(f));
    const task = { owner, title: String(t.title || 'Task').slice(0, 120), details: String(t.details || '').slice(0, 4000), files, kind: cleanKind(t.kind) };
    // Spec Kit: the tasks.md IDs this task covers, and the (1-based) earlier tasks it waits for.
    if (Array.isArray(t.specTasks)) task.specTasks = [...new Set(t.specTasks.map((x) => String(x || '').trim().toUpperCase()).filter((x) => /^T\d{3,}$/.test(x)))];
    if (Array.isArray(t.after)) task.afterRaw = [...new Set(t.after.map((x) => Math.round(Number(x))).filter((x) => Number.isFinite(x) && x >= 1))];
    task.origins = [n + 1];
    list.push(task);
  });
  let tasks = claim ? resolveAfter(list.slice(0, 8)) : mergeByOwner(list);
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

// ---------- sub-chats: each AI's own thread on a dev run ----------
// Everything about one AI's work: what it posted (plan, build, fix, reviews it gave, check), the reviews of its work,
// hand-overs that involve it, and what the user wrote to it. Thinking progress is shown live but kept out of memory.
function subChatFor(messages, id) {
  return (messages || []).filter((m) => m && m.dev && (
    (m.dev === 'steer' ? m.to === id : m.dev === 'queued' ? (m.takenBy || []).includes(id) : m.who === id) ||
    (m.dev === 'review' && m.owner === id && m.who !== id) ||
    ((m.dev === 'handover' || m.dev === 'failover') && (m.from === id || m.to === id))));
}

// Keep the newest entries that fit in budget characters, oldest first. An entry that only partly fits is cut from its start.
const SUB_CHAT_BUDGET = 6000;
function trimHistory(entries, budget = SUB_CHAT_BUDGET) {
  const out = [];
  let used = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = String(entries[i] ?? '');
    if (used + e.length + 1 <= budget) { out.push(e); used += e.length + 1; continue; }
    const room = budget - used - 2;
    if (room >= 200) out.push('…' + e.slice(-room));
    break;
  }
  return out.reverse();
}

// The AI's sub-chat as short lines for its own prompts. skip: message ids already given another way (pending user notes).
function subChatMemory(messages, id, names, { budget = SUB_CHAT_BUDGET, skip = [] } = {}) {
  const name = (x) => names[x] || x;
  const lines = subChatFor(messages, id).filter((m) => m.dev !== 'thinking' && !skip.includes(m.id)).map((m) => {
    const text = String(m.text || '').replace(/\s+\n/g, '\n').trim().slice(0, 1500);
    const task = m.task ? ` "${m.task}"` : '';
    if (m.dev === 'steer') return `The user to you: ${text}`;
    if (m.dev === 'queued') return `The user to the team: ${text}`;
    if (m.dev === 'review' && m.who !== id) return `${name(m.who)} reviewed your work${task}: ${text}`;
    if (m.dev === 'review') return `You reviewed ${name(m.owner)}'s work${task}: ${text}`;
    if (m.dev === 'handover' || m.dev === 'failover') return `Note: ${text}`;
    return `You (${m.dev}${task}): ${text}`;
  });
  return trimHistory(lines, budget);
}

// attachmentPath(chatId, file) -> where an uploaded attachment is saved (the chat's uploads folder), or null.
function createDevMode({ dataRoot, availableCLI = () => true, runCLI, kernel, PRIORITY, saveChat, newId, nameOf, adapters, outText = () => '', attachmentPath = () => null }) {
  const worktreeRoot = path.join(dataRoot, 'worktrees');
  // Failover: outText(id) is non-empty while that AI is out of its usage limit.
  const isOut = (id) => !!outText(id);
  // Why nobody on the team can work: who is out and until when, or whose CLI is missing or signed out.
  const nobodyText = (dev) => 'No builder can work right now. ' + dev.builders.map((id) => (outText(id) || `${nameOf(id)}'s CLI is not installed or signed in`) + '.').join(' ');
  const allowanceProviders = ['grok', 'copilot'];
  const liveTeam = dev => {
    const eligible = dev.builders.filter(id => !isOut(id) && availableCLI(id));
    const preferred = allowanceProviders.filter(id => eligible.includes(id));
    return preferred.length ? preferred : eligible;
  };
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

  const reviewTeam = ids => ['grok', 'copilot'].filter(id => adapters[id] && Array.isArray(ids) && ids.includes(id));
  async function start({ reviewers, repo, testCmd = '', builders = [], lead = '', rounds = 1, pick = 'lead', speckit: useSpecKit }) {
    const folder = String(repo || '').trim().replace(/^"|"$/g, '');
    if (!folder || !path.isAbsolute(folder) || !fs.existsSync(folder)) throw Object.assign(new Error('Choose a folder that exists on this PC.'), { status: 400 });
    const top = await git(folder, ['rev-parse', '--show-toplevel']);
    if (top.code) throw Object.assign(new Error('That folder is not in a git repository. Dev mode needs git so every change can be reviewed and undone.'), { status: 400 });
    const root = path.resolve(top.out.trim());
    const head = await git(root, ['rev-parse', 'HEAD']);
    if (head.code) throw Object.assign(new Error('The repository has no commits yet. Make one commit first.'), { status: 400 });
    const team = [...new Set((builders.length ? builders : DEV_BUILDERS.filter(availableCLI)).filter(canBuild))];
    if (!team.length) throw Object.assign(new Error('Choose at least one AI: ' + DEV_BUILDERS.filter(canBuild).map((id) => names[id]).join(', ') + '.'), { status: 400 });
    const id = newId();
    const branch = 'roundtable/dev-' + id;
    const worktree = path.join(worktreeRoot, id);
    fs.mkdirSync(worktreeRoot, { recursive: true });
    const add = await git(root, ['worktree', 'add', '-b', branch, worktree, 'HEAD']);
    if (add.code) throw Object.assign(new Error('Could not create a worktree: ' + add.err.trim().slice(0, 300)), { status: 500 });
    return {
      repo: root, worktree, branch, base: head.out.trim(), testCmd: String(testCmd || '').trim().slice(0, 500),
      builders: team, reviewers: reviewTeam(reviewers), lead: team.includes(lead) ? lead : team[0], rounds: Math.max(0, Math.min(MAX_ROUNDS, Math.round(Number(rounds) || 0))),
      pick: pick === 'claim' ? 'claim' : 'lead', status: 'idle', tasks: [], notes: [], commits: [], created: Date.now(), record: recordFor(team),
      speckit: useSpecKit !== false, spec: null,
    };
  }

  function update(dev, patch = {}) {
    if (typeof patch.testCmd === 'string') dev.testCmd = patch.testCmd.trim().slice(0, 500);
    if (Array.isArray(patch.reviewers)) dev.reviewers = reviewTeam(patch.reviewers);
    if (Array.isArray(patch.builders)) { const team = patch.builders.filter(canBuild); if (team.length) dev.builders = [...new Set(team)]; }
    if (typeof patch.lead === 'string' && dev.builders.includes(patch.lead)) dev.lead = patch.lead;
    if (!dev.builders.includes(dev.lead)) dev.lead = dev.builders[0];
    if (patch.pick === 'claim' || patch.pick === 'lead') dev.pick = patch.pick;
    if (patch.rounds !== undefined) dev.rounds = Math.max(0, Math.min(MAX_ROUNDS, Math.round(Number(patch.rounds) || 0)));
    if (typeof patch.speckit === 'boolean') dev.speckit = patch.speckit;
    dev.record = recordFor(dev.builders);
    return dev;
  }
  // Spec Kit is used for a run when the session has it on and the repo has .specify/.
  const specKitActive = (dev) => dev.speckit !== false && speckit.hasSpecKit(dev.worktree);
  const fileUrl = (chat, rel) => `/api/chats/${chat.id}/dev/file?path=${encodeURIComponent(rel)}`;
  const insideSpec = (dev, f) => !!dev.spec && (f === dev.spec.dir || f.startsWith(dev.spec.dir + '/'));
  const nonEmpty = (dev, rel) => { try { return fs.readFileSync(path.join(dev.worktree, rel), 'utf8').trim().length > 0; } catch { return false; } };
  // A text file from the session's worktree, for the Spec Kit links. Only .md files inside the worktree.
  function readFile(dev, rel) {
    const clean = cleanPath(rel);
    if (!clean || !/\.md$/i.test(clean)) return { error: 'Only Markdown files in the worktree can be opened.', status: 400 };
    try {
      const root = fs.realpathSync(dev.worktree), abs = fs.realpathSync(path.join(dev.worktree, clean));
      const relReal = path.relative(root, abs);
      if (!relReal || relReal.startsWith('..') || path.isAbsolute(relReal)) return { error: 'That file is outside the worktree.', status: 400 };
      const st = fs.statSync(abs);
      if (!st.isFile()) return { error: 'not found', status: 404 };
      if (st.size > 2 * 1024 * 1024) return { error: 'That file is too large to show.', status: 413 };
      return { text: fs.readFileSync(abs, 'utf8') };
    } catch { return { error: 'not found', status: 404 }; }
  }
  // Ticks a task's tasks.md IDs once its build or fix is done.
  function tickSpec(chat, task) {
    const dev = chat.dev;
    if (!dev.spec || !task.specTasks?.length) return;
    try {
      const ticked = speckit.tickTasks(path.join(dev.worktree, dev.spec.tasks), task.specTasks);
      if (ticked.length) setTask(chat, task, { ticked: [...new Set([...(task.ticked || []), ...ticked])] });
    } catch { }
  }

  // ---------- one AI call, as a kernel process with access to the worktree ----------
  function call(chat, id, basePrompt, { write, purpose, signal }) {
    if (signal?.aborted) return Promise.reject(new Error('stopped'));
    const settings = chat.settings?.participants?.[id] || {};
    // The AI's sub-chat goes with every prompt: its own history (trimmed), and what the user wrote to it since its last step.
    const taken = purpose === 'claim' ? [] : takeSteer(chat, id);
    const prompt = withSubChat(chat, id, basePrompt, taken, purpose);
    // The goal's attachments go with every step; a queued message's go with the step that reads it.
    const files = attachedFiles(chat, [...(chat.dev.goalFiles || []), ...taken.flatMap((m) => m.attachments || [])]);
    let progress, lastSaved = 0;
    const onThinking = ({ text, tokens }) => {
      if (!text && !tokens) return;
      if (!progress) progress = post(chat, id, purpose, { dev: 'thinking', thinking: '', thinkingTokens: 0 });
      if (text) progress.thinking = (progress.thinking + text).slice(-12000);
      progress.thinkingTokens = Math.max(progress.thinkingTokens, tokens || 0);
      if (Date.now() - lastSaved >= 1000) { saveChat(chat, false); lastSaved = Date.now(); }
    };
    const proc = kernel.spawn({ kind: 'dev', priority: PRIORITY.FOREGROUND, chatId: `${chat.id}:${purpose}:${id}:${newId()}`, parentChatId: chat.id, purpose: `${purpose} (${names[id]})`,
      task: ({ signal: own }) => runCLI(id, prompt, { model: settings.model, effort: settings.effort, signal: own, workdir: chat.dev.worktree, write, onThinking, timeoutMs: STAGE_TIMEOUT_MS, purpose: 'dev', ...(files.length ? { files } : {}),
        onModelFallback: (model, reason) => { // said once per AI and model in this dev session; the step goes on with the default model
          const key = `${chat.id}:${id}:${model}`;
          if (modelNoted.has(key)) return;
          modelNoted.add(key);
          post(chat, 'dev', `${names[id]} can't use ${model} (${reason}). It works with its default model instead. Pick another model in Setup.`, { dev: 'note', error: true });
        } }) });
    if (!procs.has(chat.id)) procs.set(chat.id, new Set());
    procs.get(chat.id).add(proc.pid);
    const onAbort = () => kernel.kill(proc.pid, 'stopped');
    signal?.addEventListener('abort', onAbort, { once: true });
    return proc.promise.then((reply) => {
      if (taken.length) chat.dev.answering = { ...(chat.dev.answering || {}), [id]: taken.map((m) => m.id) };
      return reply;
    }, (e) => {
      giveBack(chat, id, taken); // not seen after all: it goes with the next step
      throw e;
    }).finally(() => {
      if (progress) saveChat(chat, false);
      procs.get(chat.id)?.delete(proc.pid); signal?.removeEventListener('abort', onAbort); });
  }

  // Like call(), but an AI that is (or runs) out of its limit hands the work to another builder.
  // makePrompt(id) builds the prompt for whoever does the work; onSwap(id) records the new owner.
  async function callSwap(chat, id, makePrompt, { what, busy = [], onSwap, ...opts }) {
    let who = id, lastErr = '';
    for (let tries = 0; ; tries++) {
      const pool = liveTeam(chat.dev);
      if (!pool.length) throw new Error(nobodyText(chat.dev));
      if (!pool.includes(who)) {
        const sub = pool.find((x) => !busy.includes(x)) || pool[0];
        if (sub) {
          post(chat, 'dev', `${outText(who) || 'Builder priority'}. ${names[sub]} takes over ${what}.${lastErr ? '\n\n' + lastErr.slice(0, 400) : ''}`, { dev: 'failover', from: who, to: sub });
          who = sub; lastErr = ''; onSwap?.(sub);
        }
      }
      try { return await call(chat, who, makePrompt(who), opts); }
      catch (e) {
        lastErr = String(e?.message || '');
        if (opts.signal?.aborted || !isOut(who) || !liveTeam(chat.dev).some((x) => x !== who) || tries >= chat.dev.builders.length) throw e;
      }
    }
  }

  // Steering: the user writes to one AI. The note waits in its sub-chat and goes into that AI's next prompt.
  const ANSWER_KINDS = ['plan', 'build', 'fix', 'review', 'check'];
  const pendingSteer = (chat, id) => chat.messages.filter((m) => m.dev === 'steer' && m.to === id && !m.delivered);
  // Queue: what the user sends to the whole team while a run works. Each AI reads it at its own next step.
  const waitingQueued = (chat) => chat.messages.filter((m) => m.dev === 'queued' && !m.cancelled && !m.started);
  function takeSteer(chat, id) {
    const list = pendingSteer(chat, id);
    for (const m of list) m.delivered = Date.now();
    const team = waitingQueued(chat).filter((m) => !(m.takenBy || []).includes(id));
    for (const m of team) m.takenBy = [...(m.takenBy || []), id];
    if (list.length || team.length) saveChat(chat, false);
    return [...list, ...team];
  }
  function giveBack(chat, id, taken) { // the step failed: the AI never saw these notes, so they go with its next step
    for (const m of taken) {
      if (m.dev === 'steer') m.delivered = 0;
      else m.takenBy = (m.takenBy || []).filter((x) => x !== id);
    }
    if (taken.length) saveChat(chat, false);
  }
  // The AI's thread goes first, as context (it may quote earlier steps); the current step and its reply format come after
  // it, and the user's new notes last, so the step's own instructions stay the ones to follow.
  const THREAD_END = '(End of your thread. Your current step follows.)';
  function withSubChat(chat, id, basePrompt, taken, purpose) {
    const memory = subChatMemory(chat.messages, id, names, { skip: taken.map((m) => m.id) });
    const verdictFirst = purpose === 'review' || purpose === 'check';
    const direct = taken.filter((m) => m.dev === 'steer'), team = taken.filter((m) => m.dev === 'queued');
    const goalFiles = attachedFiles(chat, chat.dev.goalFiles || []);
    return (memory.length ? `Your own thread on this dev session so far (oldest first, trimmed):\n${memory.join('\n')}\n${THREAD_END}\n\n` : '') + basePrompt +
      (goalFiles.length ? `\n\nThe user attached files to the goal: ${attachedNames(goalFiles)}. Open them (where they are is listed at the end) and use them.\n` : '') +
      (direct.length ? `\n\nThe user wrote to you directly:\n${direct.map((m) => '- ' + m.text).join('\n')}\n` : '') +
      (team.length ? `\n\nThe user wrote to the whole team while you were working:\n${team.map((m) => '- ' + m.text + (m.attachments?.length ? ` (attached: ${attachedNames(m.attachments)})` : '')).join('\n')}\n` : '') +
      (taken.length ? `Take this into account in this step, and answer it in your reply${verdictFirst ? ' after the VERDICT line' : ', first'}.` : '');
  }
  const modelNoted = new Set(); // "chat:ai:model" already told: that AI's model was refused
  const live = new Map(); // chatId -> the chat object a run is working on, so steering reaches it
  function steer(chat, to, text) {
    const target = live.get(chat.id) || chat, dev = target.dev;
    const team = [...new Set([...(dev.builders || []), ...(dev.reviewers || [])])];
    const body = String(text || '').trim().slice(0, 4000);
    if (!team.includes(to)) throw Object.assign(new Error('That AI is not on this dev team.'), { status: 400 });
    if (!body) throw Object.assign(new Error('Write a message first.'), { status: 400 });
    const msg = post(target, 'user', body, { dev: 'steer', to, delivered: 0 });
    return { message: msg, running: live.has(chat.id) };
  }
  const isRunning = (chatId) => live.has(chatId);
  // attachments: already checked uploads of this chat ({ name, file, type, size, url }), shown with the message.
  function queue(chat, text, attachments = []) {
    const target = live.get(chat.id) || chat;
    const body = String(text || '').trim().slice(0, 8000);
    const atts = Array.isArray(attachments) ? attachments : [];
    if (!body && !atts.length) throw Object.assign(new Error('Write what the team should do.'), { status: 400 });
    return { message: post(target, 'user', body || 'See the attached files.', { dev: 'queued', takenBy: [], ...(atts.length ? { attachments: atts } : {}) }), running: live.has(chat.id) };
  }
  // Take a queued message back, only while no AI has read it.
  function unqueue(chat, id) {
    const target = live.get(chat.id) || chat;
    const m = target.messages.find((x) => x.id === id && x.dev === 'queued');
    if (!m) throw Object.assign(new Error('That message is not in the queue.'), { status: 404 });
    if (m.cancelled) return { message: m };
    if (m.started || (m.takenBy || []).length) throw Object.assign(new Error('An AI already read it.'), { status: 409 });
    m.cancelled = Date.now(); saveChat(target, false);
    return { message: m };
  }
  // Queued messages the run did not do: they become the goal of the next run, attachments included. Reading one is not
  // doing it ("next run, after this" is read and deferred): only the lead's check marks a message done (m.done).
  // -> [{ text, attachments }]
  function takeLeftover(chat) {
    const left = waitingQueued(chat).filter((m) => !m.done);
    for (const m of left) m.started = Date.now();
    if (left.length) saveChat(chat, false);
    return left.map((m) => ({ text: m.text, attachments: m.attachments || [] }));
  }
  // Attachments that are still saved, with the path runCLI copies them from.
  function attachedFiles(chat, list) {
    const seen = new Set(), out = [];
    for (const f of list || []) {
      if (!f || typeof f.file !== 'string' || seen.has(f.file)) continue;
      const p = attachmentPath(chat.id, f.file);
      if (!p || !fs.existsSync(p)) continue;
      seen.add(f.file); out.push({ ...f, path: p });
    }
    return out;
  }
  const attachedNames = (list) => list.map((f) => f.name || f.file).join(', ');

  function post(chat, who, text, extra = {}) {
    const msg = { id: newId(), who, text: String(text || '').trim() || '(no reply)', t: Date.now(), ...extra };
    const answering = chat.dev?.answering?.[who];
    if (answering && ANSWER_KINDS.includes(extra.dev)) { msg.answers = answering; delete chat.dev.answering[who]; }
    chat.messages.push(msg); saveChat(chat);
    return msg;
  }
  const STAGES = ['planning', 'claiming', 'building', 'testing', 'reviewing', 'checking', 'fixing'];
  const set = (chat, patch) => { // lastStage lets the board show where a stopped or failed run ended
    Object.assign(chat.dev, patch, STAGES.includes(patch.status) ? { lastStage: patch.status } : {});
    saveChat(chat, false);
  };
  const setTask = (chat, task, patch) => { Object.assign(task, patch); saveChat(chat, false); };

  async function changedFiles(dev) {
    const s = await git(dev.worktree, ['status', '--porcelain', '-uall']);
    return s.out.split(/\r?\n/).filter(Boolean).map((line) => line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop().replace(/\\/g, '/'));
  }
  async function diffOf(dev, files, base = dev.base) { // reads what stage() staged
    const args = ['diff', '--cached', '--no-color', base, ...(files?.length ? ['--', ...files] : [])];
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
    'Do not run git commands, commit, push, install packages, or touch anything outside your current folder. ' +
    'Do not run tests, builds or scripts (the server runs the test command) and do not create files outside the ones you own: logs, notes and scratch files there are left out.';
  const history = (chat) => chat.messages.filter((m) => (m.who === 'user' && !m.dev) || m.dev === 'summary').slice(-6, -1)
    .map((m) => `${m.who === 'user' ? 'Earlier goal' : 'Result'}: ${String(m.text).slice(0, 800)}`).join('\n');

  function planPrompt(chat, user, builders) {
    const dev = chat.dev, earlier = history(chat), claim = dev.pick === 'claim', spec = !!dev.spec;
    const record = recordText(recordRows(), builders);
    return `You lead a small team of AIs working on the code in your current folder: a git worktree of ${dev.repo} on branch ${dev.branch}.
Team: ${teamLine({ builders })}.
${record && !claim ? `Track record from earlier dev runs (use it to give each kind of work to the AI that does it best):\n${record}\n` : ''}
${earlier ? `Earlier in this session:\n${earlier}\n` : ''}
${user}'s goal: ${chat.dev.goal}

Read the code you need (${spec ? 'edit only the Spec Kit files named below' : 'do not edit anything'} in this step), then plan the work so the team can build it in parallel:
- At most ${builders.length} task(s)${claim ? '' : ', at most one per AI'}. One task is fine for a small goal.${claim ? '' : ' Give each AI work that suits it.'}
- List the exact files each task may edit (relative paths, new files allowed). A file may appear in only one task, so no two AIs edit the same file.
- Make each task's details precise enough that its owner can do it without asking: what to change, names, behavior, and how it connects to the other tasks.
- Tag each task with one kind: ${KINDS.join(', ')}.
${claim ? '- Leave "owner" out: the AIs will claim the tasks they do best.\n' : ''}${spec ? specSection(dev) : ''}
Then write to ${user} the way a teammate would talk: plain words, at most 3 short sentences. If the goal asks ${user} a question, answer it
first, in one sentence. Then say what the team will do. No file paths, function names or code details (they go in the tasks), and no
remarks about the tools, the session or which AI is available. After that, this JSON in a \`\`\`json block:
{"tasks":[{${claim ? '' : `"owner":"${dev.builders[0]}",`}"kind":"server","title":"short title","files":["path/one.js"],"details":"what to do"${spec ? ',"specTasks":["T001"],"after":[1]' : ''}}],"commitMessage":"one line describing the change"}${spec ? `
"specTasks": the tasks.md IDs this task covers (every ID in tasks.md belongs to one task). "after": 1-based numbers of earlier tasks in this
list that must be built first (leave it out or [] when the task can start right away).` : ''}`;
  }
  function specSection(dev) {
    const d = dev.spec.dir;
    return `
This repository uses GitHub Spec Kit.
SPECKIT FEATURE FOLDER: ${d}
In this step you write the Spec Kit files with your file tools (the code itself is built in the next step, by the team):
- Read .specify/memory/constitution.md and follow it. Do not edit it or anything else in .specify/.
- Fill ${d}/spec.md (already created from .specify/templates/spec-template.md) with the user stories and testable acceptance criteria for the goal.
- Write ${d}/plan.md from .specify/templates/plan-template.md.
- Write ${d}/tasks.md from .specify/templates/tasks-template.md, one line per task: "- [ ] T001 [P] [US1] description with file path".
  Group tasks in phases so dependencies are clear, and mark [P] only on tasks that can run in parallel with the others in their phase.
- Edit no other file in this step.
- Every task in the JSON below lists the tasks.md IDs it covers, and its "files" never include anything inside ${d}/.
`;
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
${dev.spec ? specBuildLines(dev, task) : ''}
${task.files.length ? `You own these files: ${task.files.join(', ')}. Edit only these. Other AIs are editing other files right now.` : 'No files were assigned: edit only what the task needs.'}
If a file you don't own must change, don't edit it: write "NEED: path - why" in your reply.
${rules}
${notes ? `\nMessages for you from the team:\n${notes}\n` : ''}${extra ? `\n${extra}\n` : ''}
Make the changes now with your file tools. Then reply briefly: what you changed, what is unfinished, and notes for the others
(a line starting with "@Name:" goes to that AI).`;
  }

  // Spec Kit: the builder works from its tasks.md lines; the server ticks them when its step is done.
  function specBuildLines(dev, task) {
    let rows = [];
    try { rows = speckit.parseTasksMd(fs.readFileSync(path.join(dev.worktree, dev.spec.tasks), 'utf8')); } catch { }
    const mine = rows.filter((r) => (task.specTasks || []).includes(r.id));
    const wait = (task.after || []).map((i) => dev.tasks[i]).filter(Boolean).map((t) => `"${t.title}" (${names[t.owner]})`);
    return `\nThis repo uses GitHub Spec Kit. The feature is in ${dev.spec.dir}: read ${dev.spec.spec} (user stories, acceptance criteria) and ${dev.spec.plan}.
Your tasks from ${dev.spec.tasks}:
${mine.length ? mine.map((r) => `- ${r.done ? '[x]' : '[ ]'} ${r.id} ${r.text}`).join('\n') : (task.specTasks || []).join(', ') || '(none listed)'}
Do them in order; tasks marked [P] are independent. ${wait.length ? `Built before yours: ${wait.join(', ')}. ` : ''}Do not edit ${dev.spec.dir}/ or .specify/: the server ticks your tasks in tasks.md when you are done.
`;
  }

  function reviewPrompt(chat, task, diff, test, again = '') {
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
First line: "VERDICT: APPROVE" or "VERDICT: CHANGES". Then up to 6 numbered points: file, what's wrong, the fix. Approve if only small style points remain.${again ? '\n' + again : ''}`;
  }

  function checkPrompt(chat, user, diff, test, queued = []) {
    const dev = chat.dev;
    const specPart = dev.spec ? `\nThis run follows GitHub Spec Kit. Open ${dev.spec.spec} and check every acceptance criterion against the code and the diff;
the goal is done only when all of them are met. For NUDGE, name the unmet criteria in the instructions. (${dev.spec.tasks} lists the tasks.)\n` : '';
    const queuedPart = queued.length ? `\nThe user queued these messages while the team worked:\n${queued.map((m, i) => `Q${i + 1}. ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 600)}`).join('\n')}
After the VERDICT line, add one line "QUEUED DONE: Q1, Q2" naming the messages this run's work actually did, or "QUEUED DONE: none".
A message that asks for later work ("next run", "after this") or that no task acted on is not done: it starts the next run.\n` : '';
    return checkPromptBase(chat, user, diff, test) + specPart + queuedPart;
  }
  function checkPromptBase(chat, user, diff, test) {
    const dev = chat.dev;
    const list = dev.tasks.map((t, i) => `${i + 1}. [${names[t.owner]}] ${t.title} - files: ${t.files.join(', ') || '(any)'} - ${t.status}\n` +
      `   Reviews: ${(t.reviews || []).map((r) => `${names[r.by]} ${r.verdict}`).join(', ') || 'none'}\n` +
      `   ${names[t.owner]} said: ${String(t.summary || '').replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
    return `You lead this team of AIs. The round is finished; check it against ${user}'s goal before anything is handed back. Do not edit anything; you may open files in your current folder.
Goal: ${dev.goal}

Tasks:
${list}

${test ? `Tests (${dev.testCmd}): ${test.ok ? 'passed' : 'FAILED, exit ' + test.code + '\n' + test.tail.slice(-1500)}` : 'No test command is set, so nothing was run.'}
${dev.leftOut?.length ? `Files changed outside every task (left out, never committed): ${dev.leftOut.slice(0, 20).join(', ')}\n` : ''}
Diff of the tasks' files:
\`\`\`diff
${diff || '(no changes)'}
\`\`\`

Is the goal really done? A reply that says "done" with no matching change in the diff is not done. Passing tests are not proof either: check each task did what it says, the parts fit together, and nothing is missing.
First line: "VERDICT: DONE" or "VERDICT: NUDGE". For NUDGE, add a \`\`\`json block naming what is still wrong (task numbers from the list above):
{"nudges":[{"task":1,"instructions":"exactly what is wrong and what to do","to":"","files":[]}]}
"to" is optional: an AI id (${dev.builders.join(', ')}) to hand the task to instead of its owner. "files" is optional: extra files the task may edit.`;
  }

  // ---------- staging: only the files the tasks own ----------
  // Files the tasks own, or null when a task has no file list (then every change counts). A path ending in "/" owns a folder.
  // With Spec Kit, the feature folder (spec.md, plan.md, tasks.md) is owned too.
  const ownedFiles = (dev) => (dev.tasks.length && dev.tasks.every((t) => t.files.length)
    ? [...new Set([...dev.tasks.flatMap((t) => t.files), ...(dev.spec?.dir ? [dev.spec.dir + '/'] : [])])] : null);
  const ownedBy = (owned, f) => owned.some((o) => f === o || (o.endsWith('/') && f.startsWith(o)));
  // Stage the owned changes and nothing else. Junk (logs, test output, files no task owns) stays untracked in the copy.
  async function stage(dev) {
    await git(dev.worktree, ['reset', '-q']);
    const all = await changedFiles(dev);
    const owned = ownedFiles(dev);
    const files = owned ? all.filter((f) => ownedBy(owned, f)) : all;
    const left = owned ? all.filter((f) => !ownedBy(owned, f)) : [];
    for (let i = 0; i < files.length; i += 100) await git(dev.worktree, ['add', '-A', '--', ...files.slice(i, i + 100)]);
    return { files, left };
  }
  // Same tree hash = no progress.
  async function fingerprint(dev) { await stage(dev); return (await git(dev.worktree, ['write-tree'])).out.trim(); }

  // ---------- review, check, fix ----------
  // Every other live AI reviews the task (the owner itself on a one-AI team). A reply without a VERDICT line is asked
  // once more; still none, and that reviewer abstains. Approved = at least one valid APPROVE and no CHANGES.
  async function reviewTask(chat, task, test, signal, cache, tree) {
    const dev = chat.dev;
    if (task.status === 'failed' || task.status === 'no changes') return;
    const pool = liveTeam(dev);
    const peers = pool.filter(id => id !== task.owner);
    const others = dev.builders.some(id => allowanceProviders.includes(id)) ? peers.slice(0, 1) : peers;
    const by = [...new Set([...others, ...reviewTeam(dev.reviewers).filter((id) => !isOut(id) && availableCLI(id) && id !== task.owner)])];
    if (!by.length && pool.includes(task.owner)) by.push(task.owner);
    const previous = cache.get(task.id);
    const context = JSON.stringify([dev.goal, task.title, task.details, task.files, task.owner, by, dev.testCmd, test?.ok, task.nudge, task.idle || 0, chat.messages.filter(m => m.dev === 'steer' || m.dev === 'queued').map(m => m.id)]);
    let baseline = dev.base;
    if (tree && previous?.context === context) {
      const delta = await git(dev.worktree, ['diff', '--quiet', previous.tree, tree, '--', ...task.files]);
      if (delta.code === 0) { setTask(chat, task, previous.result); return; }
      if (delta.code === 1) baseline = previous.tree;
    }
    setTask(chat, task, { reviewer: by[0], reviews: [], status: 'in review' });
    set(chat, { waiting: [...new Set([...dev.waiting, ...by])] });
    let diff = await diffOf(dev, task.files, baseline);
    if (baseline !== dev.base) diff = "Changes since your previous review. Previous findings: " + (previous.result.review || "none") + "\n" + diff;
    const reviews = await Promise.all(by.map(async (id) => {
      let text = '', verdict = 'invalid', failed = false;
      for (let attempt = 0; attempt < 2 && verdict === 'invalid'; attempt++) {
        const again = (task.idle ? `${names[task.owner]} changed none of these files. Approve only if what the task asks is already true in the code; otherwise ask for changes.\n` : '') +
          (attempt ? 'Your last reply did not start with a "VERDICT: APPROVE" or "VERDICT: CHANGES" line, so it was not counted. Reply again, starting with that line.' : '');
        try { text = String(await call(chat, id, reviewPrompt(chat, task, diff, test, again), { write: false, purpose: 'review', signal }) || ''); failed = false; }
        catch (e) { if (signal.aborted) return null; text = e.message; failed = true; }
        verdict = failed ? 'invalid' : parseVerdict(text);
        if (failed) break;
      }
      if (verdict === 'invalid') post(chat, id, (failed ? 'Review failed: ' : 'Review had no valid VERDICT line on its first line, so it does not count as approval.\n\n') + (text.trim() || '(empty reply)'),
        { dev: 'review', task: task.title, owner: task.owner, error: true });
      else post(chat, id, text, { dev: 'review', task: task.title, owner: task.owner, verdict });
      set(chat, { waiting: dev.waiting.filter((w) => w !== id) });
      return { by: id, verdict, text: text.slice(0, 6000) };
    }));
    if (signal.aborted || reviews.includes(null)) return;
    const valid = reviews.filter((r) => r.verdict !== 'invalid');
    const verdict = !valid.length ? 'invalid' : valid.some((r) => r.verdict === 'changes') ? 'changes' : 'approve';
    setTask(chat, task, { reviews, verdict, firstVerdict: task.firstVerdict || verdict,
      review: reviews.filter((r) => r.verdict === 'changes').map((r) => `${names[r.by]}: ${r.text}`).join('\n\n').slice(0, 8000),
      status: verdict === 'approve' ? 'approved' : verdict === 'changes' ? 'changes asked' : 'review invalid' });
    if (tree && valid.length === reviews.length) cache.set(task.id, { tree, context, result: { reviewer: task.reviewer, reviews, verdict, review: task.review, status: task.status } });
  }

  // The first line must be "VERDICT: DONE" or "VERDICT: NUDGE"; NUDGE may add {"nudges":[{task (1-based), to, files, instructions}]}.
  const CHECK_LINE = /^[\s>#*_`]*VERDICT\s*:\s*[*_`]*\s*(DONE|NUDGE)\b[*_`.!\s]*$/i;
  function parseCheck(raw, count, team) {
    const text = String(raw ?? '');
    const first = text.replace(/^\uFEFF/, '').split(/\r?\n/).find((line) => line.trim());
    const m = first && first.match(CHECK_LINE);
    if (!m) return { verdict: 'invalid', nudges: [], text };
    if (m[1].toUpperCase() === 'DONE') return { verdict: 'done', nudges: [], text };
    const nudges = [], seen = new Set();
    for (const n of lastJson(text, 'nudges')?.nudges || []) {
      const task = Math.round(Number(n.task)) - 1;
      if (!(task >= 0 && task < count) || seen.has(task)) continue;
      seen.add(task);
      nudges.push({ task, to: team.includes(n.to) ? n.to : '', files: [...new Set((Array.isArray(n.files) ? n.files : []).map(cleanPath).filter(Boolean))].slice(0, 20),
        instructions: String(n.instructions || '').trim().slice(0, 4000) });
    }
    return { verdict: 'nudge', nudges, text };
  }

  // "QUEUED DONE: Q1, Q3" -> [1, 3]; "none", a missing line or junk -> [].
  function queuedDone(raw) {
    const m = /^[\s>*_`-]*QUEUED\s+DONE\s*[*_`]*\s*:\s*(.*)$/im.exec(withoutFences(String(raw || '')));
    if (!m) return [];
    return [...new Set([...m[1].matchAll(/\bQ\s*(\d+)\b/gi)].map((x) => Number(x[1])).filter((n) => n >= 1))];
  }

  // The lead checks the round against the goal, like a reviewer for the whole run. An unreadable check falls back to the reviews.
  async function checkWork(chat, user, test, signal) {
    const dev = chat.dev;
    let who = dev.lead, raw = '';
    set(chat, { status: 'checking', waiting: [who] });
    const diff = await diffOf(dev, ownedFiles(dev) || []);
    const queued = waitingQueued(chat).filter((m) => !m.done);
    try {
      raw = String(await callSwap(chat, dev.lead, () => checkPrompt(chat, user, diff, test, queued), { write: false, purpose: 'check', signal, what: 'the check',
        onSwap: (sub) => { who = sub; set(chat, { waiting: [sub] }); } }) || '');
    } catch (e) { if (signal.aborted) return { verdict: 'invalid', nudges: [], text: '' }; raw = ''; }
    const check = parseCheck(raw, dev.tasks.length, dev.builders);
    // Queued messages the lead says this run did are done; the rest start the next run (see takeLeftover).
    const doneNums = queuedDone(raw);
    const now = Date.now();
    queued.forEach((m, i) => { if (doneNums.includes(i + 1) && !m.done) m.done = now; });
    post(chat, who, check.verdict === 'invalid' ? 'The check had no "VERDICT: DONE" or "VERDICT: NUDGE" first line, so the reviews decide.\n\n' + (raw.trim() || '(empty reply)') : raw,
      { dev: 'check', verdict: check.verdict, error: check.verdict === 'invalid' });
    set(chat, { waiting: [] });
    return check;
  }

  function handOver(chat, task, to, text) {
    const from = task.owner;
    setTask(chat, task, { owner: to, tried: [...new Set([...(task.tried || [from]), to])] });
    post(chat, 'dev', text, { dev: 'handover', from, to });
  }

  async function fixTask(chat, tasks, test, signal) {
    const task = tasks.length === 1 ? tasks[0] : {
      ...tasks[0],
      title: tasks.map(t => t.title).join('; '),
      details: tasks.map(t => t.title + ': ' + t.details).join('\n'),
      files: [...new Set(tasks.flatMap(t => t.files))],
      specTasks: tasks.flatMap(t => t.specTasks || []),
      idle: tasks.some(t => t.idle),
      nudge: tasks.map(t => t.nudge).filter(Boolean).join('\n'),
      reviews: tasks.flatMap(t => t.reviews || []),
    };
    const dev = chat.dev, testsFailed = test && !test.ok, idle = !!task.idle; // the run marked it fixing already
    const asks = (task.reviews || []).filter((r) => r.verdict === 'changes');
    const extra = [
      task.nudge ? `${names[dev.lead]}, the lead, checked the work and says:\n${task.nudge}` : '',
      idle ? 'Nothing in the files of this task has changed yet. Make the edits with your file tools this time; describing them is not enough.' : '',
      ...asks.map((r) => `Review notes from ${names[r.by]}:\n${r.text.slice(0, 3000)}`),
      testsFailed ? `The tests failed (${dev.testCmd}). Output:\n${test.tail.slice(-2500)}\nFix the failures caused by your files; if a failure is in another AI's file, say so with "@Name:".` : '',
      'This is a fix pass: fix what is asked, keep the rest of your work.',
    ].filter(Boolean).join('\n\n');
    try {
      const reply = await callSwap(chat, task.owner, () => buildPrompt(chat, task, extra), { write: true, purpose: 'fix', signal, what: `the fixes for "${task.title}"`,
        busy: dev.tasks.map(t => t.owner), onSwap: sub => {
          task.owner = sub;
          for (const item of tasks) setTask(chat, item, { owner: sub, tried: [...new Set([...(item.tried || []), sub])] });
          set(chat, { waiting: fixingWaiting(dev) });
        } });
      if (signal.aborted) return;
      dev.notes.push(...notesFrom(task.owner, reply, names));
      for (const item of tasks) setTask(chat, item, { status: 'built', summary: reply, verdict: null, nudge: '' });
      for (const item of tasks) tickSpec(chat, item);
      post(chat, task.owner, reply, { dev: 'fix', task: task.title });
    } catch (e) {
      if (signal.aborted) return;
      for (const item of tasks) setTask(chat, item, { status: 'failed', summary: e.message });
      post(chat, task.owner, e.message, { dev: 'fix', task: task.title, error: true });
    }
    if (!signal.aborted) set(chat, { waiting: fixingWaiting(dev) }); // an AI with another task still fixing stays
  }
  // Who is fixing right now, each AI once.
  const fixingWaiting = (dev) => [...new Set(dev.tasks.filter((t) => t.status === 'fixing').map((t) => t.owner))];
  // Every task is marked fixing before any call starts, so a quick swap can't drop another owner from waiting.
  function markFixing(chat, tasks) {
    for (const task of tasks) Object.assign(task, { status: 'fixing', fixRounds: (task.fixRounds || 0) + 1, tried: [...new Set([...(task.tried || []), task.owner])] });
    set(chat, { status: 'fixing', waiting: fixingWaiting(chat.dev) }); // one save: the stage and who works on it
  }

  // ---------- one run: plan, build, test, review, check, fix ----------
  // resume: the run was cut off (Roundtable closed, the PC shut down or crashed). With a plan already made it skips
  // planning, builds only the tasks not built yet and goes on from the round it was in; otherwise it starts over.
  // attachments: files the user sent with the goal; every AI step gets them. A resumed run keeps the ones it had.
  async function run(chat, goal, user, signal, { resume = false, attachments = [] } = {}) {
    const dev = chat.dev;
    live.set(chat.id, chat);
    dev.answering = {};
    const before = await git(dev.repo, ['status', '--porcelain']);
    const resuming = resume && dev.tasks?.length > 0 && !['planning', 'claiming'].includes(dev.status);
    dev.resumes = resume ? (dev.resumes || 0) + 1 : 0;
    if (resuming) {
      for (const t of dev.tasks) if (t.status === 'working') t.status = 'waiting';
      set(chat, { status: 'building', waiting: [], error: null });
      post(chat, 'dev', 'Picking up where the run stopped.', { dev: 'note' });
    } else {
      if (resume) post(chat, 'dev', 'Starting the run again: it stopped before the plan was ready.', { dev: 'note' });
      set(chat, { goal, goalFiles: resume ? (dev.goalFiles || []) : (Array.isArray(attachments) ? attachments : []),
        status: 'planning', round: 0, tasks: [], waiting: [dev.lead], lastTest: null, started: Date.now(), error: null });
    }
    const stopped = () => signal.aborted;
    try {
     if (!resuming) {
      // 0. Spec Kit: the feature folder, made by Spec Kit's own script (sequential numbering)
      set(chat, { spec: null });
      if (specKitActive(dev)) {
        const guard = await speckit.verifyScript(dev.worktree, dev.base);
        if (stopped()) return;
        if (!guard.ok) {
          post(chat, 'dev', `Skipped Spec Kit planning: ${guard.reason}. The team plans the usual way for this run.`, { dev: 'note', error: true });
        } else {
          post(chat, 'dev', 'Setting up the Spec Kit feature folder.', { dev: 'note' });
          try {
            const f = await speckit.createFeature(dev.worktree, goal, { base: dev.base });
            if (stopped()) return;
            set(chat, { spec: { dir: f.dir, spec: f.spec, plan: f.plan, tasks: f.tasks } });
          } catch (e) {
            if (stopped()) return;
            const reason = String(e?.message || e || 'unknown error').replace(/\s+/g, ' ').trim().slice(0, 300);
            post(chat, 'dev', `Spec Kit setup failed (${reason}), so the team plans the usual way.`, { dev: 'note', error: true });
          }
        }
      }
      // 1. plan (with Spec Kit, the lead also writes spec.md, plan.md and tasks.md in this step)
      let planner = dev.lead;
      const planBefore = dev.spec ? new Set(await changedFiles(dev)) : null;
      const planRaw = await callSwap(chat, dev.lead, () => planPrompt(chat, user, liveTeam(dev)), { write: !!dev.spec, purpose: 'plan', signal, what: 'planning',
        onSwap: (sub) => { planner = sub; set(chat, { waiting: [sub] }); } });
      if (stopped()) return;
      const team = liveTeam(dev);
      if (!team.length) throw new Error(nobodyText(dev));
      const claimMode = dev.pick === 'claim' && team.length > 1;
      // Read against the whole team: a task planned for an AI that is out is handed over when it is built, not dropped.
      const plan = parsePlan(planRaw, dev.builders, planner, { claim: claimMode });
      if (dev.spec) {
        const missing = [dev.spec.spec, dev.spec.plan, dev.spec.tasks].filter((f) => !nonEmpty(dev, f));
        // Files the plan step changed outside the feature folder: left out, as usual.
        const strays = (await changedFiles(dev)).filter((f) => !planBefore.has(f) && !insideSpec(dev, f));
        if (strays.length) post(chat, 'dev', `The plan step changed ${strays.length} file${strays.length > 1 ? 's' : ''} outside the Spec Kit folder. ${strays.length > 1 ? 'They are' : 'It is'} left out unless a task owns ${strays.length > 1 ? 'them' : 'it'}.`,
          { dev: 'note' });
        if (missing.length) {
          post(chat, 'dev', `Spec Kit: ${missing.map((f) => path.posix.basename(f)).join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing or empty, so this run goes on without Spec Kit.`, { dev: 'note', error: true });
          set(chat, { spec: null });
          for (const t of plan.tasks) { delete t.specTasks; delete t.after; }
        } else {
          // Task files may not claim paths inside the feature folder; every tasks.md ID belongs to some task.
          for (const t of plan.tasks) t.files = t.files.filter((f) => !insideSpec(dev, f));
          let ids = [];
          try { ids = speckit.parseTasksMd(fs.readFileSync(path.join(dev.worktree, dev.spec.tasks), 'utf8')).map((r) => r.id); } catch { }
          const covered = new Set(plan.tasks.flatMap((t) => t.specTasks || []));
          const orphan = [...new Set(ids.filter((x) => !covered.has(x)))];
          if (orphan.length) {
            const home = plan.tasks.find((t) => t.owner === planner) || plan.tasks.find((t) => t.owner === dev.lead) || plan.tasks[0];
            home.specTasks = [...(home.specTasks || []), ...orphan];
          }
        }
      }
      const fresh = (t) => ({ id: newId(), ...t, status: 'waiting', summary: '', verdict: null, firstVerdict: null, reviewer: null, reviews: [], nudge: '', tried: [], fixRounds: 0 });
      dev.tasks = plan.tasks.map(fresh);
      dev.commitMessage = plan.commitMessage || goal.slice(0, 72);
      const fileList = (t) => (t.files.length ? ' (`' + t.files.join('`, `') + '`)' : '');
      const ids = (t) => (dev.spec && t.specTasks?.length ? ` · ${t.specTasks.join(', ')}` : '');
      const specLinks = dev.spec ? `\n\nSpec Kit: [spec.md](${fileUrl(chat, dev.spec.spec)}) · [plan.md](${fileUrl(chat, dev.spec.plan)}) · [tasks.md](${fileUrl(chat, dev.spec.tasks)})` : '';
      post(chat, planner, plan.explanation + '\n\n' + dev.tasks.map((t) => `- ${claimMode ? '' : `**${names[t.owner]}**: `}${t.title} · ${t.kind}${ids(t)}${fileList(t)}`).join('\n') + specLinks,
        { dev: 'plan', ...(dev.spec ? { spec: { ...dev.spec } } : {}) });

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
     }

      // 2. build, every owner at once (on a resume, only the tasks not built yet)
      const waitingFor = (list, status, key = 'owner') => [...new Set(list.filter((t) => t.status === status).map((t) => t[key]))];
      // Spec Kit: a task with "after" waits until those earlier tasks are built (after only points to earlier tasks, so no cycles).
      const toBuild = dev.tasks.filter((t) => !resuming || t.status === 'waiting');
      const deps = (task) => (task.after || []).map((i) => dev.tasks[i]).filter((t) => t && t !== task && toBuild.includes(t));
      for (const task of toBuild) { if (!deps(task).length) task.status = 'working'; task.tried = [task.owner]; }
      const workingWaiting = () => waitingFor(dev.tasks, 'working');
      set(chat, { status: 'building', waiting: workingWaiting() });
      const builds = new Map();
      for (const task of toBuild) builds.set(task, (async () => {
        const before = deps(task);
        if (before.length) {
          await Promise.all(before.map((t) => builds.get(t)));
          if (stopped()) return;
          setTask(chat, task, { status: 'working' });
          set(chat, { waiting: workingWaiting() });
        }
        try {
          const reply = await callSwap(chat, task.owner, () => buildPrompt(chat, task), { write: true, purpose: 'build', signal, what: `"${task.title}"`,
            busy: dev.tasks.map((t) => t.owner), onSwap: (sub) => { setTask(chat, task, { owner: sub, tried: [...new Set([...(task.tried || []), sub])] }); set(chat, { waiting: workingWaiting() }); } });
          if (stopped()) return;
          dev.notes.push(...notesFrom(task.owner, reply, names));
          setTask(chat, task, { status: 'built', summary: reply });
          tickSpec(chat, task);
          post(chat, task.owner, reply, { dev: 'build', task: task.title });
        } catch (e) {
          if (stopped()) return;
          setTask(chat, task, { status: 'failed', summary: e.message });
          post(chat, task.owner, e.message, { dev: 'build', task: task.title, error: true });
        }
        if (!stopped()) set(chat, { waiting: workingWaiting() });
      })());
      await Promise.all(builds.values());
      if (stopped()) return;

      // Rounds: stage only the tasks' files -> test -> every other AI reviews every task -> the lead checks the result
      // -> owners (or the AI the lead picks) fix -> again, until the lead says DONE, every review approves and tests pass.
      // Brakes: dev.rounds is the most fix passes; a pass that changes nothing ends the run (after handing idle tasks on once).
      let anyChange = false, check = null, lastRound = 0;
      const leftSeen = new Set();
      const reviewCache = new Map();
      const testsFail = (t) => !!(t && !t.ok);
      for (let round = resuming ? (dev.round || 0) : 0; ; round++) {
        set(chat, { round }); lastRound = round;
        const { files: changed, left } = await stage(dev);
        if (stopped()) return;
        const blocked = dev.tasks.find(t => t.status === 'failed' ||
          /(?:failed to write|cannot write|could not write|unable to write|worktree shell failed to start)/i.test(t.summary || '') &&
          !changed.some(f => ownedBy(t.files, f)));
        if (blocked) {
          anyChange ||= changed.length > 0;
          setTask(chat, blocked, { status: 'failed', verdict: null });
          post(chat, 'dev', 'Build stopped: ' + blocked.title + ' — ' + String(blocked.summary || '').slice(0, 500), { dev: 'note' });
          break;
        }
        const newLeft = left.filter((f) => !leftSeen.has(f));
        newLeft.forEach((f) => leftSeen.add(f));
        dev.leftOut = left;
        // Short: the count and what it means. The file list sits behind "Show files" in the chat.
        if (newLeft.length) post(chat, 'dev', `${newLeft.length} changed file${newLeft.length > 1 ? 's' : ''} no task owns. Not reviewed or committed.`,
          { dev: 'left', files: newLeft.slice(0, 500) });
        // A task whose files are still the same as the start did nothing, whatever its reply says. The first time it goes
        // straight back to its owner, unreviewed. After that the reviewers judge it (its files may already be right).
        for (const t of dev.tasks) {
          if (!t.files.length || t.status === 'failed') continue;
          if (t.files.some((f) => changed.some((c) => ownedBy([f], c)))) { if (t.idle) setTask(chat, t, { idle: 0 }); continue; }
          const idle = (t.idle || 0) + 1;
          if (idle >= 2 && changed.length) { setTask(chat, t, { idle }); continue; }
          setTask(chat, t, { idle, status: 'no changes', verdict: 'changes', review: '', reviews: [], firstVerdict: t.firstVerdict || 'changes' });
          if (changed.length) post(chat, 'dev', `${names[t.owner]} changed none of its files for "${t.title}", so it was not reviewed and goes back for another try.`, { dev: 'note', task: t.title });
        }

        let test = null, fixSet = [];
        if (!changed.length) {
          post(chat, 'dev', round ? 'Still no files changed.' : 'No files changed.', { dev: 'note' });
          fixSet = dev.tasks.slice();
        } else {
          anyChange = true;
          // 3. test
          if (dev.testCmd) {
            set(chat, { status: 'testing', waiting: [] });
            test = await runTests(dev, signal);
            if (stopped()) return;
            set(chat, { lastTest: test });
            post(chat, 'dev', `Tests ${test.ok ? 'passed' : 'failed (exit ' + test.code + ')'}: \`${dev.testCmd}\`\n\n\`\`\`\n${test.tail.slice(-1800)}\n\`\`\``, { dev: 'test', ok: test.ok });
          }
          await stage(dev); // the test command may have written files; only owned ones are staged
          check = null;
          if (testsFail(test)) {
            fixSet = dev.tasks.slice();
            for (const task of fixSet) setTask(chat, task, { verdict: null, reviews: [], review: '', nudge: '' });
          } else {
            const tree = (await git(dev.worktree, ['write-tree'])).out.trim();
            // 4. cross-review: every other AI reviews every task, all at once
            set(chat, { status: 'reviewing', waiting: [] });
            await Promise.all(dev.tasks.map((task) => reviewTask(chat, task, test, signal, reviewCache, tree)));
            if (stopped()) return;
            // 5. the lead checks the whole result against the goal
            if (dev.tasks.every(t => t.verdict === "approve")) check = await checkWork(chat, user, test, signal);
            if (stopped()) return;
            const approved = dev.tasks.length > 0 && dev.tasks.every((t) => t.verdict === 'approve' && t.status !== 'failed');
            if (approved && !testsFail(test) && check?.verdict !== 'nudge') break; // done (an unreadable check never blocks approved, passing work)
            const nudged = new Map(check?.verdict === 'nudge' ? check.nudges.map((n) => [n.task, n]) : []);
            const nudgeAll = check?.verdict === 'nudge' && !check.nudges.length;
            fixSet = dev.tasks.filter((t, i) => nudgeAll || nudged.has(i) || t.verdict === 'changes' || t.status === 'failed' || testsFail(test));
            dev.tasks.forEach((t, i) => {
              const n = nudged.get(i);
              const note = n ? n.instructions || check.text : nudgeAll ? check.text : '';
              setTask(chat, t, { nudge: note ? note.slice(0, 4000) : '' });
              if (note) reviewCache.delete(t.id);
              if (n?.files.length) {
                const taken = new Set(dev.tasks.filter((o) => o !== t).flatMap((o) => o.files));
                const extra = n.files.filter((f) => !taken.has(f) && !t.files.includes(f));
                if (extra.length) setTask(chat, t, { files: [...t.files, ...extra] });
              }
              if (n?.to && n.to !== t.owner && liveTeam(dev).includes(n.to)) handOver(chat, t, n.to, `${names[dev.lead]} handed "${t.title}" from ${names[t.owner]} to ${names[n.to]}.`);
            });
          }
        }
        if (!fixSet.length) break;
        if (round >= dev.rounds) {
          post(chat, 'dev', dev.rounds ? `Stopped after ${dev.rounds} fix round${dev.rounds > 1 ? 's' : ''}, the most this session allows (Setup → Max rounds).` : 'Fix rounds are off for this session (Setup → Max rounds).', { dev: 'note' });
          break;
        }
        // 6. fix: everyone with something to do, at once
        const before = await fingerprint(dev);
        markFixing(chat, fixSet);
        const groups = new Map();
        for (const task of fixSet) {
          if (!groups.has(task.owner)) groups.set(task.owner, []);
          groups.get(task.owner).push(task);
        }
        await Promise.all([...groups.values()].map(tasks => fixTask(chat, tasks, test, signal)));
        if (stopped()) return;
        const after = await fingerprint(dev);
        if (after === before) {
          post(chat, 'dev', 'Stopped: the fix pass changed no staged files. Check the blocker before retrying.', { dev: 'note' });
          break;
        }
      }

      // 7. hand over to you
      const { left: leftOut } = await stage(dev);
      dev.leftOut = leftOut;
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
        check?.verdict === 'done' ? `${names[dev.lead]} checked the result against the goal: done.` : check?.verdict === 'nudge' ? `${names[dev.lead]}'s last check still asked for changes.` : '',
      ].filter(Boolean);
      const test = dev.lastTest;
      post(chat, 'dev', [
        headline.join('\n'),
        test ? (test.ok ? 'Tests pass.' : 'Tests still fail.') : '',
        stat ? '```\n' + stat.slice(-2500) + '\n```' : '',
        leftOut.length ? `${leftOut.length} other changed file${leftOut.length > 1 ? 's are' : ' is'} left out (not part of any task, never committed).` : '',
        'Look at the changes, then **Commit to branch** or **Discard**. Nothing is merged into your checkout.',
      ].filter(Boolean).join('\n\n'), { dev: 'summary', rounds: lastRound });
      saveRecord(dev);
      dev.resumes = 0;
      set(chat, { status: 'ready', waiting: [], record: recordFor(dev.builders) });
    } catch (e) {
      if (!stopped()) { post(chat, 'dev', 'Dev run failed: ' + e.message, { dev: 'note', error: true }); set(chat, { status: 'failed', error: e.message, waiting: [] }); }
    } finally {
      if (stopped() && pausing.has(chat.id)) { // Roundtable is closing: not your stop, so it picks up when Roundtable opens again
        set(chat, { status: 'paused', waiting: [] });
        post(chat, 'dev', 'Paused while Roundtable is closed. It picks up from here when Roundtable opens again.', { dev: 'note' });
      } else if (stopped()) {
        dev.resumes = 0;
        for (const t of dev.tasks) if (['working', 'in review', 'fixing'].includes(t.status)) t.status = 'stopped';
        set(chat, { status: 'stopped', waiting: [] });
        post(chat, 'dev', 'Stopped. Changes so far stay in the worktree.', { dev: 'note' });
      }
      pausing.delete(chat.id);
      // Canary: the AIs work in the worktree only. If your checkout changed during the run, say so.
      try {
        const after = await git(dev.repo, ['status', '--porcelain']);
        if (!before.code && !after.code && before.out !== after.out) {
          const was = new Set(before.out.split(/\r?\n/)), now = after.out.split(/\r?\n/).filter((l) => l && !was.has(l));
          if (now.length) post(chat, 'dev', `Heads up: files in your own checkout (${dev.repo}) changed during this run. If you didn't change them, check them:\n\`\`\`\n${now.slice(0, 20).join('\n')}\n\`\`\``, { dev: 'note', error: true });
        }
      } finally {
        live.delete(chat.id); // last: until here, queued messages land in this chat object and are saved with it
      }
    }
  }

  function stop(chatId) { for (const pid of procs.get(chatId) || []) kernel.kill(pid, 'stopped'); }
  // Roundtable is closing: the runs it stops now are paused, not stopped, and resume next time.
  const pausing = new Set();
  function pauseAll() { for (const id of live.keys()) pausing.add(id); }
  // A run that was cut off: paused on close, or still in a working stage because the PC shut down or Roundtable crashed.
  const RESUME_LIMIT = 3;
  const interrupted = (dev) => !!dev && (dev.status === 'paused' || STAGES.includes(dev.status));

  async function diff(dev) {
    const { left } = await stage(dev);
    const stat = (await git(dev.worktree, ['diff', '--cached', '--stat', dev.base])).out;
    return { stat, diff: await diffOf(dev), branch: dev.branch, worktree: dev.worktree, leftOut: left };
  }

  async function commit(dev, message) {
    await stage(dev); // only the tasks' files; left-out files are never committed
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
    const { files: uncommitted } = await stage(dev); // left-out files never block a merge: they are not part of it
    if (uncommitted.length) throw Object.assign(new Error('Commit the uncommitted changes on ' + dev.branch + ' first, then merge.'), { status: 409 });
    if (!dev.commits?.length) throw Object.assign(new Error('No committed AI changes on ' + dev.branch + ' to merge yet.'), { status: 409 });
    const targetBranch = (await git(dev.repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim() || 'HEAD';
    const list = (files) => files.slice(0, 5).join(', ') + (files.length > 5 ? ` and ${files.length - 5} more` : '');
    // First, without touching your checkout: would the two sides clash? (git merge-tree, Git 2.38+; older Git skips this.)
    // Its output: the tree id, the clashing files, a blank line, then messages.
    const dry = await git(dev.repo, ['merge-tree', '--write-tree', '--name-only', 'HEAD', dev.branch]);
    if (dry.code === 1) {
      const lines = dry.out.split(/\r?\n/).slice(1);
      const files = lines.slice(0, lines.findIndex((l) => !l.trim()) < 0 ? lines.length : lines.findIndex((l) => !l.trim())).map((l) => l.trim());
      throw Object.assign(new Error(`${dev.branch} and ${targetBranch} both changed ${files.length ? list(files) : 'the same lines'}, so it can't merge on its own. ` +
        `Merge it by hand, or start a new dev session from today's ${targetBranch}. Nothing was changed.`), { status: 409 });
    }
    const res = await git(dev.repo, ['merge', '--no-edit', dev.branch]);
    if (res.code) {
      const merging = await git(dev.repo, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
      if (merging.code === 0) await git(dev.repo, ['merge', '--abort']);
      const raw = (res.err || res.out).replace(/^warning:.*$/gim, '').trim();
      const local = raw.match(/(?:local changes to the following files|untracked working tree files) would be (?:overwritten|removed)[^\n]*\n((?:[ \t]+\S.*(?:\n|$))+)/i);
      if (local) {
        const files = local[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        throw Object.assign(new Error(`Your checkout has unsaved changes in ${list(files)}, and this merge changes ${files.length > 1 ? 'them' : 'it'} too. Commit or set them aside, then merge. Nothing was changed.`), { status: 409 });
      }
      throw Object.assign(new Error(`Could not merge ${dev.branch} into ${targetBranch}. Nothing was changed. Git said: ${raw.split('\n')[0].slice(0, 200)}`), { status: 409 });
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

  return { start, update, run, stop, pauseAll, interrupted, RESUME_LIMIT, steer, queue, unqueue, takeLeftover, isRunning, diff, commit, merge, test, discard, readFile };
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

module.exports = { createDevMode, shortNote, subChatFor, trimHistory, subChatMemory, SUB_CHAT_BUDGET, MAX_ROUNDS, suggestTestCmd, parsePlan, mergeByOwner, parseVerdict, parseClaims, assignClaims, summarizeRecord, scoreFrom, notesFrom, cleanPath, KINDS, DEV_BUILDERS };
