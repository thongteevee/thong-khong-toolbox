// Local API key store for optional BYOK provider keys (<DATA_DIR>/api-keys.json).
// Never exposes raw keys to UI endpoints (returns masked hints only) and never discards unreadable JSON files.
// On Windows each saved key is encrypted with DPAPI for the current Windows user ("keyProtected": "dpapi:v1:<base64>"),
// so the file is useless to another account or PC. A file that still has plaintext "key" fields is moved over to the
// encrypted form the first time it is read. Zero dependencies: DPAPI is reached through the built-in Windows PowerShell.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DPAPI_PREFIX = 'dpapi:v1:';
// Values travel over stdin as JSON (never on the command line); the script itself holds no secrets.
const DPAPI_SCRIPT = [
  "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'",
  '[Console]::InputEncoding = [Text.Encoding]::UTF8',
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Security',
  '$req = [Console]::In.ReadToEnd() | ConvertFrom-Json',
  "$extra = [Text.Encoding]::UTF8.GetBytes('ThongKhongToolbox.Roundtable.ApiKeys')",
  "$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser",
  '$out = New-Object System.Collections.Generic.List[string]',
  'foreach ($v in @($req.items)) {',
  "  if ($req.op -eq 'protect') { $out.Add([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes([string]$v), $extra, $scope))) }",
  '  else { $out.Add([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String([string]$v), $extra, $scope))) }',
  '}',
  'ConvertTo-Json -InputObject @($out.ToArray()) -Compress',
].join('\n');

// Windows DPAPI for the current user, in one PowerShell call per batch. Returns null off Windows.
function windowsDpapi() {
  if (process.platform !== 'win32') return null;
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(DPAPI_SCRIPT, 'utf16le').toString('base64');
  const run = (op, items) => {
    if (!items.length) return [];
    const out = execFileSync(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      input: JSON.stringify({ op, items }), encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 30000, maxBuffer: 4 * 1024 * 1024,
    });
    const parsed = JSON.parse(out.trim().replace(/^\uFEFF/, ''));
    const list = Array.isArray(parsed) ? parsed : [parsed];
    if (list.length !== items.length) throw new Error('DPAPI returned the wrong number of values.');
    return list.map(String);
  };
  return { protect: (items) => run('protect', items), unprotect: (items) => run('unprotect', items) };
}

const API_KEY_PROVIDERS = {
  claude: { label: 'Anthropic (Claude)', env: ['ANTHROPIC_API_KEY'], placeholder: 'sk-ant-...' },
  gpt: { label: 'OpenAI (GPT)', env: ['OPENAI_API_KEY'], placeholder: 'sk-...' },
  gemini: { label: 'Google Gemini', env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], placeholder: 'AIza...' },
  grok: { label: 'xAI (Grok)', env: ['XAI_API_KEY', 'GROK_CODE_XAI_API_KEY'], placeholder: 'xai-...' },
  copilot: { label: 'GitHub Token (Copilot)', env: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN'], placeholder: 'github_pat_...' },
  cursor: { label: 'Cursor API Key', env: ['CURSOR_API_KEY'], placeholder: 'key_...' },
  qwen: { label: 'Qwen / DashScope', env: ['DASHSCOPE_API_KEY', 'OPENAI_API_KEY'], placeholder: 'sk-...' },
  kiro: { label: 'AWS Kiro API Key', env: ['KIRO_API_KEY'], placeholder: 'kiro-...' },
  kilo: { label: 'Kilo Code / OpenRouter', env: ['KILO_API_KEY', 'OPENROUTER_API_KEY'], placeholder: 'sk-or-...' },
  opencode: { label: 'OpenCode / OpenRouter', env: ['OPENROUTER_API_KEY'], placeholder: 'sk-or-...' },
  ollama: { label: 'Ollama (local, key optional)', env: ['OLLAMA_API_KEY'], placeholder: 'Optional for a local server' },
};

const normalizeMode = (value) => (value === 'api' ? 'api' : 'cli');

function maskSecret(secret) {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '*'.repeat(s.length);
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

// protector: { protect(strings) -> strings, unprotect(strings) -> strings }; defaults to Windows DPAPI, or none elsewhere.
function createApiKeyStore(file, { protector = windowsDpapi() } = {}) {
  let cached = null;
  const entries = (map) => Object.entries(map).filter(([id, e]) => !id.startsWith('_') && e && typeof e === 'object');

  function load() {
    if (cached) return cached;
    let parsed;
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      parsed = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('API key store must be a JSON object.');
      }
    } catch (error) {
      if (error.code === 'ENOENT') {
        cached = {};
        return cached;
      }
      throw new Error('Saved API keys file is unreadable; original file preserved.');
    }
    const plaintextOnDisk = entries(parsed).some(([, e]) => typeof e.key === 'string' && e.key);
    // Decrypt into memory only. A key that can't be decrypted (another Windows user or PC) stops here; the file is kept.
    const locked = entries(parsed).filter(([, e]) => typeof e.keyProtected === 'string');
    if (locked.length) {
      if (!protector) throw new Error('Saved API keys are encrypted for Windows; original file preserved.');
      let plain;
      try { plain = protector.unprotect(locked.map(([, e]) => e.keyProtected.replace(DPAPI_PREFIX, ''))); }
      catch { throw new Error('Saved API keys could not be decrypted for this Windows user; original file preserved.'); }
      locked.forEach(([id, e], i) => { const { keyProtected, ...rest } = e; parsed[id] = { ...rest, key: plain[i] }; });
    }
    cached = parsed;
    // Move plaintext keys over to the encrypted form. If that fails, keep working from memory and try again on the next save.
    if (protector && plaintextOnDisk) {
      try { save(parsed); } catch { }
    }
    return cached;
  }

  function save(map) {
    const disk = JSON.parse(JSON.stringify(map));
    if (protector) {
      const withKeys = entries(disk).filter(([, e]) => typeof e.key === 'string' && e.key);
      const sealed = protector.protect(withKeys.map(([, e]) => e.key));
      withKeys.forEach(([id, e], i) => { const { key, ...rest } = e; disk[id] = { ...rest, keyProtected: DPAPI_PREFIX + sealed[i] }; });
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(disk, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    cached = map;
  }

  function connectionMode() {
    const stored = load()._connectionMode;
    if (stored === 'api' || stored === 'cli') return stored;
    return process.env.ROUNDTABLE_CONNECTION_MODE === 'api' ? 'api' : 'cli';
  }

  function setConnectionMode(mode) {
    const next = { ...load(), _connectionMode: normalizeMode(mode) };
    save(next);
    return next._connectionMode;
  }

  function effectiveMode(id) {
    const entry = load()[id];
    if (entry?.mode === 'api' || entry?.mode === 'cli') return entry.mode;
    return connectionMode();
  }

  function status() {
    const data = load();
    const globalMode = connectionMode();
    return Object.fromEntries(
      Object.entries(API_KEY_PROVIDERS).map(([id, meta]) => {
        const entry = data[id];
        const value = typeof entry?.key === 'string' ? entry.key : '';
        const mode = entry?.mode === 'api' || entry?.mode === 'cli' ? entry.mode : globalMode;
        return [id, {
          label: meta.label,
          placeholder: meta.placeholder,
          envNames: meta.env,
          mode,
          explicitMode: entry?.mode || null,
          configured: Boolean(value) || meta.env.some((name) => Boolean(process.env[name])),
          storedLocally: Boolean(value),
          hint: value ? maskSecret(value) : '',
          baseUrl: typeof entry?.baseUrl === 'string' ? entry.baseUrl : '',
          updatedAt: entry?.updatedAt || null,
        }];
      }),
    );
  }

  function set(id, { key, baseUrl, mode } = {}) {
    if (!API_KEY_PROVIDERS[id]) throw new Error(`Unknown API key provider "${id}"`);
    const next = { ...load() };
    const existing = next[id] || {};
    const cleanedKey = typeof key === 'string' ? key.trim() : existing.key || '';
    const cleanedUrl = typeof baseUrl === 'string' ? baseUrl.trim() : existing.baseUrl || '';
    const nextMode = mode === 'api' || mode === 'cli' ? mode : mode === null ? null : (existing.mode || null);
    if (!cleanedKey && !cleanedUrl && !nextMode) {
      delete next[id];
    } else {
      next[id] = {
        key: cleanedKey,
        baseUrl: cleanedUrl,
        ...(nextMode ? { mode: nextMode } : {}),
        updatedAt: Date.now(),
      };
    }
    save(next);
    return status()[id];
  }

  function remove(id) {
    const next = { ...load() };
    if (!(id in next)) return false;
    delete next[id];
    save(next);
    return true;
  }

  function rawConfig(id) {
    const meta = API_KEY_PROVIDERS[id];
    if (!meta) return { key: '', baseUrl: '', mode: connectionMode() };
    const entry = load()[id];
    const envKey = meta.env.map((name) => process.env[name]).find(Boolean) || '';
    return {
      key: (typeof entry?.key === 'string' && entry.key) || envKey,
      baseUrl: typeof entry?.baseUrl === 'string' ? entry.baseUrl : '',
      mode: effectiveMode(id),
    };
  }

  function envFor(id) {
    const meta = API_KEY_PROVIDERS[id];
    if (!meta) return {};
    const entry = load()[id];
    if (!entry?.key) return {};
    const out = {};
    for (const name of meta.env) out[name] = entry.key;
    if (entry.baseUrl) out.OPENAI_BASE_URL = entry.baseUrl;
    return out;
  }

  return { connectionMode, setConnectionMode, effectiveMode, rawConfig, status, set, remove, envFor };
}

module.exports = { API_KEY_PROVIDERS, createApiKeyStore, maskSecret, normalizeMode, windowsDpapi, DPAPI_PREFIX };
