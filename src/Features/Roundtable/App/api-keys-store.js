// Local API key store for optional BYOK provider keys (<DATA_DIR>/api-keys.json).
// Never exposes raw keys to UI endpoints (returns masked hints only) and never discards unreadable JSON files.
const fs = require('fs');
const path = require('path');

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

function createApiKeyStore(file) {
  let cached = null;

  function load() {
    if (cached) return cached;
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      const parsed = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('API key store must be a JSON object.');
      }
      cached = parsed;
      return cached;
    } catch (error) {
      if (error.code === 'ENOENT') {
        cached = {};
        return cached;
      }
      throw new Error('Saved API keys file is unreadable; original file preserved.');
    }
  }

  function save(map) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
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

module.exports = { API_KEY_PROVIDERS, createApiKeyStore, maskSecret, normalizeMode };
