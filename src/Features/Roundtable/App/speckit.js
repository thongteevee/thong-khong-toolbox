// GitHub Spec Kit support for dev mode. A repo with .specify/ gets a feature folder (specs/NNN-name) made by Spec Kit's own
// create-new-feature.ps1, and the team works from its spec.md, plan.md and tasks.md. Nothing in .specify/ is ever written.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const SCRIPT = ['.specify', 'scripts', 'powershell', 'create-new-feature.ps1'];
const COMMON_SCRIPT = ['.specify', 'scripts', 'powershell', 'common.ps1'];

function gitCheck(cwd, args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, windowsHide: true, timeout: 15000 }, (error, stdout, stderr) =>
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: String(stdout || ''), err: String(stderr || error?.message || '') }));
  });
}

// Only run create-new-feature.ps1 when it (and common.ps1 it sources) existed in `base` and is unchanged in the worktree.
async function verifyScript(worktree, base) {
  if (!worktree || !base) return { ok: false, reason: 'missing base commit to verify .specify/scripts/powershell/create-new-feature.ps1' };
  const scriptRel = SCRIPT.join('/'), commonRel = COMMON_SCRIPT.join('/');
  const inBase = await gitCheck(worktree, ['cat-file', '-e', `${base}:${scriptRel}`]);
  if (inBase.code !== 0) return { ok: false, reason: `${scriptRel} was not in base commit ${String(base).slice(0, 8)}` };
  const diff = await gitCheck(worktree, ['diff', '--quiet', base, '--', scriptRel, commonRel]);
  if (diff.code !== 0) return { ok: false, reason: `${scriptRel} or ${commonRel} was modified since base commit ${String(base).slice(0, 8)}` };
  const status = await gitCheck(worktree, ['status', '--porcelain', '-uall', '--', scriptRel, commonRel]);
  if (status.code !== 0 || status.out.trim()) return { ok: false, reason: `${scriptRel} or ${commonRel} has uncommitted changes` };
  return { ok: true };
}

function hasSpecKit(worktree) {
  if (!worktree) return false;
  try {
    return fs.statSync(path.join(worktree, ...SCRIPT)).isFile() && fs.statSync(path.join(worktree, '.specify', 'templates')).isDirectory();
  } catch { return false; }
}

// The goal as a one-line feature description for the script: first 200 chars, newlines collapsed, no leading '-'
// (so it can't be read as a parameter name).
function featureDescription(goal) {
  return String(goal || '').replace(/\s*[\r\n]+\s*/g, ' ').slice(0, 200).replace(/^[\s-]+/, '').trim();
}

// The last balanced {...} in the text, or null.
function lastObject(text) {
  text = String(text || '');
  let found = null;
  for (let at = text.indexOf('{'); at >= 0; ) {
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = at; i < text.length; i++) {
      const c = text[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; }
      else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) { end = i; break; }
    }
    if (end < 0) break;
    try { const v = JSON.parse(text.slice(at, end + 1)); if (v && typeof v === 'object' && !Array.isArray(v)) { found = v; at = text.indexOf('{', end + 1); continue; } } catch { }
    at = text.indexOf('{', at + 1);
  }
  return found;
}

function killTree(child) {
  try {
    if (IS_WIN && child?.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }).on('error', () => {});
    else child?.kill('SIGKILL');
  } catch { }
}

function runScript(exe, worktree, desc, timeoutMs) {
  return new Promise((resolve, reject) => {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(worktree, ...SCRIPT), '-Json', desc];
    let child;
    try { child = spawn(exe, args, { cwd: worktree, windowsHide: true, shell: false, env: { ...process.env, SPECIFY_FEATURE_NO_PERSIST: '1' } }); }
    catch (e) { return reject(e); }
    let out = '', err = '', settled = false, timedOut = false;
    const finish = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { timedOut = true; killTree(child); finish(reject, new Error(`create-new-feature.ps1 ran longer than ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; if (out.length > 200000) out = out.slice(-100000); });
    child.stderr.on('data', (d) => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    child.on('error', (e) => finish(reject, e));
    child.on('close', (code) => {
      if (timedOut) return;
      if (code !== 0) return finish(reject, new Error((err.trim() || out.trim() || `create-new-feature.ps1 exited with ${code}`).slice(-600)));
      finish(resolve, { out, err });
    });
  });
}

const inside = (root, p) => {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};
const toRel = (root, p) => path.relative(path.resolve(root), path.resolve(p)).split(path.sep).join('/');

// -> { name, dir, spec, plan, tasks } as worktree-relative forward-slash paths.
async function createFeature(worktree, goal, { timeoutMs = 60000, base } = {}) {
  if (base !== undefined) {
    const guard = await verifyScript(worktree, base);
    if (!guard.ok) throw new Error(guard.reason);
  }
  const desc = featureDescription(goal) || 'Dev mode feature';
  let res;
  try { res = await runScript('pwsh', worktree, desc, timeoutMs); }
  catch (e) {
    if (e && e.code === 'ENOENT') res = await runScript('powershell.exe', worktree, desc, timeoutMs);
    else throw e;
  }
  const json = lastObject(res.out);
  const name = json && typeof json.BRANCH_NAME === 'string' ? json.BRANCH_NAME.trim() : '';
  const specFile = json && typeof json.SPEC_FILE === 'string' ? json.SPEC_FILE.trim() : '';
  if (!name || !specFile) throw new Error('create-new-feature.ps1 gave no SPEC_FILE' + (res.err.trim() ? ': ' + res.err.trim().slice(-400) : ''));
  const absSpec = path.isAbsolute(specFile) ? specFile : path.join(worktree, specFile);
  if (!inside(worktree, absSpec)) throw new Error('create-new-feature.ps1 put the spec outside the worktree: ' + specFile);
  const dir = toRel(worktree, path.dirname(absSpec));
  return { name, dir, spec: dir + '/spec.md', plan: dir + '/plan.md', tasks: dir + '/tasks.md' };
}

const TASK_LINE = /^\s*- \[( |x|X)\]\s+(T\d{3,})\b(.*)$/;
function parseTasksMd(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = TASK_LINE.exec(line);
    if (!m) continue;
    const rest = m[3];
    const story = (/\[(US\d+)\]/i.exec(rest) || [])[1] || '';
    out.push({ id: m[2], done: m[1] !== ' ', parallel: rest.includes('[P]'), story: story.toUpperCase(), text: rest.trim() });
  }
  return out;
}

// Ticks '- [ ] <id>' lines for those ids; keeps line endings; writes only when something changed. -> ids ticked.
function tickTasks(absFile, ids) {
  const want = new Set((ids || []).map(String));
  if (!want.size) return [];
  let text;
  try { text = fs.readFileSync(absFile, 'utf8'); } catch { return []; }
  const ticked = [];
  const next = text.replace(/^(\s*- )\[ \](\s+)(T\d{3,})\b/gm, (all, lead, gap, id) => {
    if (!want.has(id)) return all;
    ticked.push(id);
    return `${lead}[x]${gap}${id}`;
  });
  if (ticked.length && next !== text) fs.writeFileSync(absFile, next);
  return [...new Set(ticked)];
}

module.exports = { hasSpecKit, verifyScript, createFeature, parseTasksMd, tickTasks, featureDescription };
