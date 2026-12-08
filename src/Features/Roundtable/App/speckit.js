// GitHub Spec Kit support for dev mode. A repo with .specify/ gets a feature folder (specs/NNN-name) made by Spec Kit's own
// create-new-feature.ps1, and the team works from its spec.md, plan.md and tasks.md. Nothing in .specify/ is ever written.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const SCRIPT_DIR = ['.specify', 'scripts'];
const SCRIPT = ['.specify', 'scripts', 'powershell', 'create-new-feature.ps1'];
const REGULAR_FILE_MODES = new Set(['100644', '100755']);

function gitCheck(cwd, args) {
  return new Promise((resolve) => {
    try {
      execFile('git', ['--no-replace-objects', ...args], { cwd, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        const exitCode = error ? (typeof error.code === 'number' && error.code !== 0 ? error.code : null) : 0;
        resolve({
          code: exitCode === null ? 1 : exitCode,
          exitCode,
          out: String(stdout || ''),
          stderr: String(stderr || ''),
          err: String(stderr || error?.message || ''),
          spawnError: Boolean(error && exitCode === null),
        });
      });
    } catch (error) {
      resolve({ code: 1, exitCode: null, out: '', stderr: '', err: String(error?.message || ''), spawnError: true });
    }
  });
}

function gitCatBlob(cwd, oid) {
  return new Promise((resolve, reject) => {
    try {
      execFile('git', ['--no-replace-objects', 'cat-file', 'blob', oid], { cwd, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' }, (error, stdout, stderr) => {
        if (error) return reject(new Error(String(stderr || error.message || `could not read blob ${oid}`)));
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || ''));
      });
    } catch (error) {
      reject(error);
    }
  });
}

function parseGitBool(val) {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'true' || s === 'yes' || s === 'on' || s === '1') return true;
  if (s === 'false' || s === 'no' || s === 'off' || s === '0') return false;
  return null;
}

async function getGitConfigValue(cwd, key) {
  const res = await gitCheck(cwd, ['config', '--get', key]);
  if (!res.spawnError && res.exitCode === 1 && !res.out.trim() && !res.stderr.trim()) return { ok: true, value: '' };
  if (res.spawnError || res.exitCode !== 0) return { ok: false, value: '' };
  return { ok: true, value: res.out.trim().toLowerCase() };
}

function parseAutocrlf(val) {
  if (!val) return 'false';
  if (val === 'input') return 'input';
  const boolVal = parseGitBool(val);
  return boolVal === null ? null : (boolVal ? 'true' : 'false');
}

function parseCoreEol(val) {
  if (!val || val === 'native') return 'native';
  if (val === 'lf' || val === 'crlf') return val;
  return null;
}

function parseFileMode(val) {
  if (!val) return true;
  return parseGitBool(val);
}

async function getEolAttrs(cwd, relPaths, scriptsRel) {
  const byPath = new Map();
  for (let i = 0; i < relPaths.length; i += 100) {
    const chunk = relPaths.slice(i, i + 100);
    const res = await gitCheck(cwd, ['check-attr', '-z', 'text', 'eol', '--', ...chunk]);
    if (res.code !== 0) {
      return { ok: false, reason: `could not inspect Git attributes in ${scriptsRel}/` };
    }
    const parts = String(res.out || '').split('\0');
    if (parts.length && parts[parts.length - 1] === '') parts.pop();
    if (parts.length !== chunk.length * 6) {
      return { ok: false, reason: `could not inspect Git attributes in ${scriptsRel}/` };
    }
    for (let j = 0; j < parts.length; j += 3) {
      const p = parts[j];
      const attr = parts[j + 1];
      const val = parts[j + 2];
      if (!byPath.has(p)) byPath.set(p, {});
      byPath.get(p)[attr] = val;
    }
  }
  return { ok: true, byPath };
}

function resolveCrlfMode(attrText, attrEol, coreAutocrlf, coreEol) {
  if (attrText === 'unset' || attrEol === 'lf') return 'none';
  if (attrEol === 'crlf') {
    if (attrText !== 'set' && attrText !== 'auto' && attrText !== 'unspecified') return 'none';
    return attrText === 'auto' ? 'auto' : 'text';
  }
  if (attrEol !== 'unspecified') return 'none';
  if (attrText === 'set' || attrText === 'auto') {
    const targetEol = coreAutocrlf === 'true'
      ? 'crlf'
      : (coreAutocrlf === 'input'
        ? 'lf'
        : (coreEol === 'crlf' || coreEol === 'lf' ? coreEol : (IS_WIN ? 'crlf' : 'lf')));
    if (targetEol !== 'crlf') return 'none';
    return attrText === 'set' ? 'text' : 'auto';
  }
  if (attrText === 'unspecified') {
    return coreAutocrlf === 'true' ? 'auto' : 'none';
  }
  return 'none';
}

const GIT_PRINTABLE_CONTROLS = new Set([0x08, 0x09, 0x0c, 0x1b]); // BS, HT, FF, ESC

// Match Git convert.c gather_stats() + convert_is_binary() + CR check for auto CRLF conversion.
function isGitBinaryAuto(buf) {
  let nul = 0;
  let lonecr = 0;
  let crlf = 0;
  let printable = 0;
  let nonprintable = 0;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c === 0x0d) {
      if (i + 1 < buf.length && buf[i + 1] === 0x0a) {
        crlf++;
        i++;
      } else {
        lonecr++;
      }
      continue;
    }
    if (c === 0x0a) continue;
    if (c === 0x7f) {
      nonprintable++;
    } else if (c < 0x20) {
      if (GIT_PRINTABLE_CONTROLS.has(c)) {
        printable++;
      } else {
        if (c === 0) nul++;
        nonprintable++;
      }
    } else {
      printable++;
    }
  }
  if (buf.length >= 1 && buf[buf.length - 1] === 0x1a) nonprintable--;
  return nul > 0 || lonecr > 0 || crlf > 0 || Math.floor(printable / 128) < nonprintable;
}

function matchesSupportedCrlf(baseBuf, diskBuf, crlfMode) {
  if (crlfMode !== 'auto' && crlfMode !== 'text') return false;
  if (baseBuf.includes(0) || diskBuf.includes(0)) return false;
  if (crlfMode === 'auto' && isGitBinaryAuto(baseBuf)) return false;
  let bareLfCount = 0;
  for (let i = 0; i < baseBuf.length; i++) {
    const b = baseBuf[i];
    if (b === 0x0a && (i === 0 || baseBuf[i - 1] !== 0x0d)) bareLfCount++;
  }
  if (bareLfCount === 0 || diskBuf.length !== baseBuf.length + bareLfCount) return false;
  let di = 0;
  for (let i = 0; i < baseBuf.length; i++) {
    const b = baseBuf[i];
    if (b === 0x0a && (i === 0 || baseBuf[i - 1] !== 0x0d)) {
      if (diskBuf[di++] !== 0x0d || diskBuf[di++] !== 0x0a) return false;
    } else if (diskBuf[di++] !== b) {
      return false;
    }
  }
  return di === diskBuf.length;
}

function gitBlobHash(buf, oidLength = 40) {
  const algo = oidLength === 64 ? 'sha256' : 'sha1';
  const header = Buffer.from(`blob ${buf.length}\0`, 'utf8');
  return crypto.createHash(algo).update(header).update(buf).digest('hex');
}

function isSafeSubtreePath(relPath, prefix) {
  if (!relPath || typeof relPath !== 'string' || relPath.includes('\0') || relPath.includes('\\') || relPath.includes(':')) return false;
  if (!relPath.startsWith(`${prefix}/`)) return false;
  return relPath.split('/').every((part) => part && part !== '.' && part !== '..');
}

function summarizePaths(paths) {
  const unique = [...new Set(paths)];
  if (!unique.length) return `${SCRIPT_DIR.join('/')}/`;
  if (unique.length <= 2) return unique.join(', ');
  return `${unique.slice(0, 2).join(', ')} (+${unique.length - 2} more)`;
}

function parseLsTreeEntries(out, scriptsRel, shortBase) {
  const entries = [];
  for (const rec of String(out || '').split('\0')) {
    if (!rec) continue;
    const m = /^([0-9]+)\s+(blob|tree|commit)\s+([0-9a-f]{40}|[0-9a-f]{64})\t([\s\S]+)$/.exec(rec);
    if (!m) return { ok: false, reason: `could not parse base tree under ${scriptsRel}/` };
    const [, mode, type, oid, relPath] = m;
    if (type !== 'blob' || !REGULAR_FILE_MODES.has(mode)) {
      return { ok: false, reason: `${relPath} in base commit ${shortBase} is not a regular file` };
    }
    if (!isSafeSubtreePath(relPath, scriptsRel)) {
      return { ok: false, reason: `${relPath} in base commit ${shortBase} has an invalid path` };
    }
    entries.push({ mode, type, oid: oid.toLowerCase(), path: relPath });
  }
  return { ok: true, entries };
}

function parseIndexEntries(out, scriptsRel) {
  const entries = new Map();
  for (const rec of String(out || '').split('\0')) {
    if (!rec) continue;
    const m = /^([0-9]+)\s+([0-9a-f]{40}|[0-9a-f]{64})\s+([0-3])\t([\s\S]+)$/.exec(rec);
    if (!m) return { ok: false, reason: `could not inspect staged entries in ${scriptsRel}/` };
    const [, mode, oid, stage, relPath] = m;
    if (stage !== '0') return { ok: false, reason: `${relPath} has unmerged staged changes` };
    if (entries.has(relPath)) return { ok: false, reason: `${relPath} has duplicate staged entries` };
    entries.set(relPath, { mode, oid: oid.toLowerCase(), path: relPath });
  }
  return { ok: true, entries };
}

function walkScriptsTree(worktree, scriptsRel, allowedDirs) {
  let curAbs = worktree;
  let curRel = '';
  for (const seg of SCRIPT_DIR) {
    curAbs = path.join(curAbs, seg);
    curRel = curRel ? `${curRel}/${seg}` : seg;
    let st;
    try { st = fs.lstatSync(curAbs); }
    catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true, files: new Map(), extraEmptyDirs: [] };
      return { ok: false, reason: `could not inspect ${curRel} in worktree` };
    }
    if (st.isSymbolicLink()) return { ok: false, reason: `${curRel} is a symbolic link` };
    if (!st.isDirectory()) return { ok: false, reason: `${curRel} is not a directory` };
  }

  const files = new Map();
  const extraEmptyDirs = [];
  const visit = (dirAbs, dirRel) => {
    let names;
    try { names = fs.readdirSync(dirAbs); }
    catch { return { ok: false, reason: `could not inspect ${dirRel}/ in worktree` }; }
    if (dirRel !== scriptsRel && !allowedDirs.has(dirRel) && names.length === 0) {
      extraEmptyDirs.push(dirRel);
      return { ok: true };
    }
    for (const name of names) {
      const childAbs = path.join(dirAbs, name);
      const childRel = `${dirRel}/${name}`;
      let st;
      try { st = fs.lstatSync(childAbs); }
      catch { return { ok: false, reason: `could not inspect ${childRel} in worktree` }; }
      if (st.isSymbolicLink()) return { ok: false, reason: `${childRel} is a symbolic link` };
      if (st.isDirectory()) {
        const sub = visit(childAbs, childRel);
        if (!sub.ok) return sub;
      } else if (st.isFile()) {
        files.set(childRel, childAbs);
      } else {
        return { ok: false, reason: `${childRel} is not a regular file` };
      }
    }
    return { ok: true };
  };

  const walked = visit(curAbs, scriptsRel);
  if (!walked.ok) return walked;
  return { ok: true, files, extraEmptyDirs };
}

// Only run create-new-feature.ps1 when it existed in `base` and the entire .specify/scripts/ subtree
// on disk and in the index matches `base` with no staged, unstaged, untracked, ignored, or symlink differences.
async function verifyScriptTree(worktree, base) {
  const scriptsRel = SCRIPT_DIR.join('/');
  const scriptRel = SCRIPT.join('/');
  if (!worktree || typeof worktree !== 'string' || !worktree.trim() || worktree.includes('\0')) {
    return { ok: false, reason: `could not verify ${scriptsRel}/ in worktree` };
  }
  try {
    const wtStat = fs.statSync(worktree);
    if (!wtStat.isDirectory()) return { ok: false, reason: `could not verify ${scriptsRel}/ in worktree` };
  } catch {
    return { ok: false, reason: `could not verify ${scriptsRel}/ in worktree` };
  }
  const baseRef = typeof base === 'string' ? base.trim() : '';
  if (!baseRef || baseRef.startsWith('-') || baseRef.includes('\0')) {
    return { ok: false, reason: `missing base commit to verify ${scriptsRel}/` };
  }
  const shortBase = baseRef.slice(0, 8);
  const prefix = await gitCheck(worktree, ['rev-parse', '--show-prefix']);
  if (prefix.code !== 0 || prefix.out.trim() !== '') {
    return { ok: false, reason: `could not verify ${scriptsRel}/ in worktree` };
  }
  const baseCommit = await gitCheck(worktree, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
  const baseSha = baseCommit.out.trim();
  if (baseCommit.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(baseSha)) {
    return { ok: false, reason: `could not verify ${scriptsRel}/ against base commit ${shortBase}` };
  }
  const inBase = await gitCheck(worktree, ['cat-file', '-t', `${baseSha}:${scriptRel}`]);
  if (inBase.code !== 0 || inBase.out.trim() !== 'blob') {
    return { ok: false, reason: `${scriptRel} was not in base commit ${shortBase}` };
  }
  const treeRes = await gitCheck(worktree, ['ls-tree', '-r', '-z', baseSha, '--', scriptsRel]);
  if (treeRes.code !== 0) {
    return { ok: false, reason: `could not compare ${scriptsRel}/ against base commit ${shortBase}` };
  }
  const parsedTree = parseLsTreeEntries(treeRes.out, scriptsRel, shortBase);
  if (!parsedTree.ok) return parsedTree;
  const baseEntries = parsedTree.entries;
  const baseByPath = new Map(baseEntries.map((e) => [e.path, e]));
  if (!baseByPath.has(scriptRel)) {
    return { ok: false, reason: `${scriptRel} was not in base commit ${shortBase}` };
  }

  const indexRes = await gitCheck(worktree, ['ls-files', '--stage', '-z', '--', scriptsRel]);
  if (indexRes.code !== 0) {
    return { ok: false, reason: `could not inspect staged entries in ${scriptsRel}/` };
  }
  const parsedIndex = parseIndexEntries(indexRes.out, scriptsRel);
  if (!parsedIndex.ok) return parsedIndex;
  const indexByPath = parsedIndex.entries;
  const stagedChanged = [];
  for (const [p, entry] of baseByPath) {
    const idx = indexByPath.get(p);
    if (!idx || idx.mode !== entry.mode || idx.oid !== entry.oid) stagedChanged.push(p);
  }
  for (const p of indexByPath.keys()) {
    if (!baseByPath.has(p)) stagedChanged.push(p);
  }
  if (stagedChanged.length) {
    return { ok: false, reason: `${summarizePaths(stagedChanged)} has staged changes differing from base commit ${shortBase}` };
  }

  const allowedDirs = new Set();
  for (const entry of baseEntries) {
    const parts = entry.path.split('/');
    for (let i = SCRIPT_DIR.length; i < parts.length; i++) allowedDirs.add(parts.slice(0, i).join('/'));
  }
  const disk = walkScriptsTree(worktree, scriptsRel, allowedDirs);
  if (!disk.ok) return disk;

  const missing = baseEntries.filter((e) => !disk.files.has(e.path)).map((e) => e.path);
  const extra = [...disk.files.keys()].filter((p) => !baseByPath.has(p)).concat(disk.extraEmptyDirs);
  if (missing.length || extra.length) {
    return { ok: false, reason: `${summarizePaths([...missing, ...extra])} differs from base commit ${shortBase}` };
  }

  let trackExecBit = false;
  if (!IS_WIN) {
    const fileModeCfg = await getGitConfigValue(worktree, 'core.fileMode');
    const parsedFileMode = fileModeCfg.ok ? parseFileMode(fileModeCfg.value) : null;
    if (parsedFileMode === null) {
      return { ok: false, reason: `could not inspect Git configuration in worktree` };
    }
    trackExecBit = parsedFileMode;
  }

  const modified = [];
  const rawMismatch = [];
  for (const entry of baseEntries) {
    const absFile = disk.files.get(entry.path);
    let st, buf;
    try {
      st = fs.lstatSync(absFile);
      if (st.isSymbolicLink() || !st.isFile()) {
        return { ok: false, reason: `${entry.path} is not a regular file` };
      }
      buf = fs.readFileSync(absFile);
    } catch {
      return { ok: false, reason: `could not read ${entry.path} in worktree` };
    }
    if (trackExecBit && ((st.mode & 0o100) !== 0) !== (entry.mode === '100755')) {
      modified.push(entry.path);
      continue;
    }
    if (gitBlobHash(buf, entry.oid.length) !== entry.oid) {
      rawMismatch.push({ entry, buf });
    }
  }
  if (rawMismatch.length) {
    const [autocrlfCfg, eolCfg] = await Promise.all([
      getGitConfigValue(worktree, 'core.autocrlf'),
      getGitConfigValue(worktree, 'core.eol'),
    ]);
    const autocrlf = autocrlfCfg.ok ? parseAutocrlf(autocrlfCfg.value) : null;
    const coreEol = eolCfg.ok ? parseCoreEol(eolCfg.value) : null;
    if (!autocrlf || !coreEol) {
      return { ok: false, reason: `could not verify ${scriptsRel}/ against base commit ${shortBase}` };
    }
    const attrsRes = await getEolAttrs(worktree, rawMismatch.map((m) => m.entry.path), scriptsRel);
    if (!attrsRes.ok) return attrsRes;
    for (const { entry, buf } of rawMismatch) {
      const attrs = attrsRes.byPath.get(entry.path) || {};
      const crlfMode = resolveCrlfMode(attrs.text || 'unspecified', attrs.eol || 'unspecified', autocrlf, coreEol);
      if (crlfMode === 'none') {
        modified.push(entry.path);
        continue;
      }
      let baseBuf;
      try {
        baseBuf = await gitCatBlob(worktree, entry.oid);
      } catch {
        return { ok: false, reason: `could not verify ${entry.path} against base commit ${shortBase}` };
      }
      if (gitBlobHash(baseBuf, entry.oid.length) !== entry.oid) {
        return { ok: false, reason: `could not verify ${entry.path} against base commit ${shortBase}` };
      }
      if (!matchesSupportedCrlf(baseBuf, buf, crlfMode)) {
        modified.push(entry.path);
      }
    }
  }
  if (modified.length) {
    return { ok: false, reason: `${summarizePaths(modified)} was modified since base commit ${shortBase}` };
  }
  return { ok: true, baseSha, entries: baseEntries };
}

async function verifyScript(worktree, base) {
  const res = await verifyScriptTree(worktree, base);
  return res.ok ? { ok: true } : { ok: false, reason: res.reason };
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

function runScript(exe, worktree, desc, timeoutMs, scriptFile = path.join(worktree, ...SCRIPT)) {
  return new Promise((resolve, reject) => {
    const targetWorktree = path.resolve(worktree);
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, '-Json', desc];
    let child;
    try {
      child = spawn(exe, args, {
        cwd: targetWorktree,
        windowsHide: true,
        shell: false,
        env: { ...process.env, SPECIFY_FEATURE_NO_PERSIST: '1', SPECIFY_INIT_DIR: targetWorktree },
      });
    } catch (e) { return reject(e); }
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

async function materializeScripts(worktree, stageRoot, baseSha, entries) {
  const scriptsRel = SCRIPT_DIR.join('/');
  for (const entry of entries) {
    if (entry.type !== 'blob' || !REGULAR_FILE_MODES.has(entry.mode) || !isSafeSubtreePath(entry.path, scriptsRel)) {
      throw new Error(`Refusing to stage invalid Spec Kit entry ${entry.path}`);
    }
    const buf = await gitCatBlob(worktree, entry.oid);
    if (gitBlobHash(buf, entry.oid.length) !== entry.oid) {
      throw new Error(`Blob hash mismatch while staging ${entry.path} from ${baseSha.slice(0, 8)}`);
    }
    const dest = path.join(stageRoot, ...entry.path.split('/'));
    if (!inside(stageRoot, dest)) {
      throw new Error(`Staged path escapes staging directory: ${entry.path}`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf, { mode: entry.mode === '100755' ? 0o755 : 0o644 });
  }
  return path.join(stageRoot, ...SCRIPT);
}

// -> { name, dir, spec, plan, tasks } as worktree-relative forward-slash paths.
async function createFeature(worktree, goal, { timeoutMs = 60000, base } = {}) {
  let stageRoot = null;
  try {
    let scriptFile = path.join(worktree, ...SCRIPT);
    if (base !== undefined) {
      const guard = await verifyScriptTree(worktree, base);
      if (!guard.ok) throw new Error(guard.reason);
      stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-speckit-'));
      scriptFile = await materializeScripts(worktree, stageRoot, guard.baseSha, guard.entries);
    }
    const desc = featureDescription(goal) || 'Dev mode feature';
    let res;
    try { res = await runScript('pwsh', worktree, desc, timeoutMs, scriptFile); }
    catch (e) {
      if (e && e.code === 'ENOENT') res = await runScript('powershell.exe', worktree, desc, timeoutMs, scriptFile);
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
  } finally {
    if (stageRoot) {
      try { fs.rmSync(stageRoot, { recursive: true, force: true }); } catch { }
    }
  }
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
