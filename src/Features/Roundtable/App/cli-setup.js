// In-webapp AI CLI discovery, one-click Windows/POSIX installation, and one-click login launcher.
// Keeps the Toolbox C# launcher focused strictly on Node/process lifecycle while the webapp owns all AI UX.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { EXTRA_SIGNIN_HINTS } = require('./cli-adapters');

const SETUP_IDS = ['claude', 'gpt', 'gemini', 'grok', 'copilot'];

// Installers split into 'package' (npm / winget, safe unattended install) vs 'script'
// (vendor `irm | iex` scripts, which require explicit user confirmation and never run silently).
const CLI_TOOLS = {
  claude: {
    name: 'Claude (Claude Code)',
    command: 'claude',
    installKind: 'package',
    installCommand: 'npm install -g @anthropic-ai/claude-code',
    updateCommand: 'npm install -g @anthropic-ai/claude-code@latest',
    loginCommand: 'claude',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/setup',
    freeNote: 'Claude Pro/Max account login or Anthropic API key.',
  },
  gpt: {
    name: 'GPT (Codex CLI)',
    command: 'codex',
    installKind: 'package',
    installCommand: 'npm install -g @openai/codex',
    updateCommand: 'npm install -g @openai/codex@latest',
    loginCommand: 'codex login',
    docsUrl: 'https://developers.openai.com/codex/cli',
    freeNote: 'ChatGPT Plus/Pro login or OpenAI API key.',
  },
  gemini: {
    name: 'Gemini (Antigravity CLI)',
    command: 'agy',
    installKind: 'script',
    installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex',
    updateCommand: 'agy update',
    loginCommand: 'agy',
    docsUrl: 'https://antigravity.google/docs/cli/install',
    freeNote: 'Google AI Pro/Ultra login or Gemini API key.',
  },
  grok: {
    name: 'Grok (Grok CLI)',
    command: 'grok',
    installKind: 'script',
    installCommand: 'irm https://x.ai/cli/install.ps1 | iex', // Verified: x.ai CLI docs (`https://x.ai/cli`), installed locally at ~/.grok/bin/grok.exe
    updateCommand: 'grok update',
    loginCommand: 'grok',
    docsUrl: 'https://x.ai/cli',
    freeNote: 'Free xAI promotional account browser login or xAI API key.',
  },
  copilot: {
    name: 'GitHub Copilot (Copilot CLI)',
    command: 'copilot',
    installKind: 'package',
    installCommand: 'npm install -g @github/copilot', // Verified: https://docs.github.com/en/copilot/get-started/cli-quickstart#installation (or `winget install GitHub.Copilot`)
    updateCommand: 'npm install -g @github/copilot@latest',
    loginCommand: 'copilot',
    docsUrl: 'https://docs.github.com/en/copilot/get-started/cli-quickstart#installation',
    freeNote: 'GitHub Free / Student / Pro (/login) or GitHub token.',
  },
  cursor: {
    name: 'Cursor (Cursor Agent CLI)',
    command: 'cursor-agent',
    installKind: 'script',
    installCommand: "irm 'https://cursor.com/install?win32=true' | iex", // Verified: https://cursor.com/docs/cli/overview (or Cursor Editor bundle `cursor.cmd`)
    loginCommand: 'cursor-agent login',
    docsUrl: 'https://cursor.com/docs/cli/overview',
    freeNote: 'Cursor account (`cursor-agent`) or Cursor API key.',
  },
  ollama: {
    name: 'Ollama (Free Local Models)',
    command: 'ollama',
    installKind: 'package',
    installCommand: 'winget install Ollama.Ollama --accept-package-agreements --accept-source-agreements',
    updateCommand: 'winget upgrade Ollama.Ollama --accept-package-agreements --accept-source-agreements',
    loginCommand: 'ollama pull llama3.2',
    docsUrl: 'https://ollama.com/download/windows',
    freeNote: '100% free local open models; no API key required.',
  },
  opencode: {
    name: 'OpenCode (Free Zen / Local)',
    command: 'opencode',
    installKind: 'package',
    installCommand: 'npm install -g opencode-ai',
    updateCommand: 'npm install -g opencode-ai@latest',
    loginCommand: 'opencode auth login',
    docsUrl: 'https://opencode.ai/docs',
    freeNote: 'Free OpenCode Zen models or local Ollama.',
  },
  qwen: {
    name: 'Qwen (Qwen Code CLI)',
    command: 'qwen',
    installKind: 'package',
    installCommand: 'npm install -g @qwen-code/qwen-code@latest',
    updateCommand: 'npm install -g @qwen-code/qwen-code@latest',
    loginCommand: 'qwen',
    docsUrl: 'https://github.com/QwenLM/qwen-code',
    freeNote: 'Qwen account or local/OpenAI-compatible endpoint.',
  },
  kiro: {
    name: 'Kiro (AWS Kiro CLI)',
    command: 'kiro-cli',
    installKind: 'script',
    installCommand: "irm 'https://cli.kiro.dev/install.ps1' | iex", // Verified: https://kiro.dev/docs/cli/
    loginCommand: 'kiro-cli login',
    docsUrl: 'https://kiro.dev/docs/cli/',
    freeNote: 'AWS Builder ID / Kiro free tier or Kiro API key.',
  },
  kilo: {
    name: 'Kilo (Kilo Code CLI)',
    command: 'kilo',
    installKind: 'package',
    installCommand: 'npm install -g @kilocode/cli', // Verified: https://kilo.ai/docs/code-with-ai/platforms/cli
    updateCommand: 'npm install -g @kilocode/cli@latest',
    loginCommand: 'kilo',
    docsUrl: 'https://kilo.ai/docs/code-with-ai/platforms/cli',
    freeNote: 'Open-source CLI; /connect or OpenRouter/BYOK.',
  },
};

function signInStep(id) {
  return id === 'claude' ? 'claude auth login' : EXTRA_SIGNIN_HINTS[id] || CLI_TOOLS[id].loginCommand;
}

function extraSearchDirs({ env = process.env, homeDir = os.homedir(), platform = process.platform } = {}) {
  if (platform !== 'win32') return [path.join(homeDir, '.local', 'bin')];
  const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
  const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
  return [
    path.join(homeDir, '.grok', 'bin'),
    path.join(homeDir, '.local', 'bin'),
    path.join(appData, 'npm'),
    path.join(localAppData, 'agy', 'bin'),
    path.join(localAppData, 'Programs', 'Ollama'),
    path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
  ];
}

function uniqueDirs({ env = process.env, homeDir = os.homedir(), platform = process.platform } = {}) {
  const pathRaw = env.PATH || env.Path || '';
  const seen = new Set();
  const dirs = [];
  for (const raw of [...pathRaw.split(path.delimiter), ...extraSearchDirs({ env, homeDir, platform })]) {
    const dir = raw.trim().replace(/^"|"$/g, '');
    if (!dir || !path.isAbsolute(dir)) continue;
    const key = platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(dir);
  }
  return dirs;
}

function isCliFile(candidate, platform) {
  try {
    if (!fs.statSync(candidate, { throwIfNoEntry: false })?.isFile()) return false;
    if (platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

// Optimization: batch-scan all requested CLI commands in a single deduplicated pass over PATH directories
// (~20 readdirSync calls instead of N_tools * N_dirs * 4 = ~1,100 sequential existsSync syscalls).
// Falls back to targeted existsSync probes only when a caller injects a mock existsSync function.
function findClisOnPath(commands, { env = process.env, homeDir = os.homedir(), platform = process.platform, existsSync } = {}) {
  const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const dirs = uniqueDirs({ env, homeDir, platform });
  const resolved = Object.fromEntries(commands.map((cmd) => [cmd, null]));
  let remaining = commands.length;

  if (typeof existsSync === 'function') {
    for (const dir of dirs) {
      for (const cmd of commands) {
        if (resolved[cmd]) continue;
        for (const ext of extensions) {
          const candidate = path.join(dir, cmd + ext);
          try { if (existsSync(candidate)) { resolved[cmd] = candidate; remaining -= 1; break; } } catch {}
        }
      }
      if (remaining === 0) break;
    }
    return resolved;
  }

  for (const dir of dirs) {
    let entries;
    try { entries = fs.readdirSync(dir); } catch { continue; }
    const lowerMap = platform === 'win32' ? new Map(entries.map((name) => [name.toLowerCase(), name])) : null;
    const entrySet = platform === 'win32' ? null : new Set(entries);
    for (const cmd of commands) {
      if (resolved[cmd]) continue;
      for (const ext of extensions) {
        const target = cmd + ext;
        const actual = platform === 'win32' ? lowerMap.get(target.toLowerCase()) : (entrySet.has(target) ? target : null);
        if (actual && isCliFile(path.join(dir, actual), platform)) {
          resolved[cmd] = path.join(dir, actual);
          remaining -= 1;
          break;
        }
      }
    }
    if (remaining === 0) break;
  }
  return resolved;
}

function findCliOnPath(command, options = {}) {
  return findClisOnPath([command], options)[command];
}

function encodePowerShell(script) {
  return Buffer.from(String(script || ''), 'utf16le').toString('base64');
}

function buildPathPrefix(extraDirs = []) {
  return extraDirs.length ? `$env:PATH = '${extraDirs.map((d) => d.replace(/'/g, "''")).join(path.delimiter)}' + [IO.Path]::PathSeparator + $env:PATH\n` : '';
}

// Roundtable bundles node.exe but not npm. npm-based installs first add Node.js with winget when npm is missing.
// RoundtableLauncher.cs has the same script for installs that go through Toolbox.
const NO_NODE_EXIT = 86;
const NO_NODE_HELP = 'Node.js is needed first and could not be installed. Get it from https://nodejs.org/, then try again.';
const usesNpm = (cmd) => /^npm /.test(cmd || '');
const ENSURE_NPM = `if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Output 'Installing Node.js first. Windows may ask for permission.'
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity
  }
  $env:PATH = (@([Environment]::GetEnvironmentVariable('Path','Machine'), [Environment]::GetEnvironmentVariable('Path','User'), $env:PATH) | Where-Object { $_ }) -join ';'
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { exit ${NO_NODE_EXIT} }
}
`;

function buildInstallScript(id, extraDirs = [], action = 'install') {
  const tool = CLI_TOOLS[id];
  if (!tool) throw new Error(`Unknown CLI tool "${id}"`);
  const cmd = action === 'update' ? (tool.updateCommand || tool.installCommand) : tool.installCommand;
  return `${buildPathPrefix(extraDirs)}$ErrorActionPreference = 'Stop'\n${usesNpm(cmd) ? ENSURE_NPM : ''}${cmd}\nif ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n`;
}

function buildLoginScript(id, extraDirs = []) {
  const tool = CLI_TOOLS[id];
  if (!tool) throw new Error(`Unknown CLI tool "${id}"`);
  return `${buildPathPrefix(extraDirs)}Write-Host 'Roundtable sign-in for ${tool.name.replace(/'/g, "''")}' -ForegroundColor Cyan\n${tool.loginCommand}\n`;
}

function getToolsStatus(keyStore, options = {}) {
  const keyStatus = keyStore ? keyStore.status() : {};
  const connectionMode = keyStore ? keyStore.connectionMode() : 'cli';
  // Optimization: resolve all 11 CLI binaries in one batch PATH pass instead of invoking findCliOnPath per tool.
  // Old: resolvedPath = findCliOnPath(meta.command, options) inside map(...)
  const entries = Object.entries(CLI_TOOLS);
  const pathsByCmd = findClisOnPath(entries.map(([, meta]) => meta.command), options);
  return {
    connectionMode,
    tools: entries.map(([id, meta]) => {
      const resolvedPath = pathsByCmd[meta.command] || null;
      const ks = keyStatus[id] || {};
      return {
        id,
        name: meta.name,
        command: meta.command,
        installed: Boolean(resolvedPath),
        path: resolvedPath,
        docsUrl: meta.docsUrl,
        freeNote: meta.freeNote,
        installKind: meta.installKind || 'package',
        installCommand: meta.installCommand,
        updateCommand: meta.updateCommand || meta.installCommand,
        canAutoInstall: Boolean(meta.installCommand),
        canUpdate: Boolean(meta.updateCommand || meta.installCommand),
        canLogin: Boolean(meta.loginCommand),
        mode: ks.mode || connectionMode,
        explicitMode: ks.explicitMode || null,
        keyConfigured: Boolean(ks.configured),
        keyHint: ks.hint || '',
        baseUrl: ks.baseUrl || '',
        placeholder: ks.placeholder || '',
      };
    }),
  };
}

function refreshWindowsPathSync({ env = process.env, platform = process.platform, execSyncFn = execFileSync } = {}) {
  if (platform !== 'win32') return env.PATH || '';
  try {
    const out = execSyncFn('powershell.exe', [
      '-NoProfile', '-Command',
      "[Environment]::GetEnvironmentVariable('Path','Machine') + [IO.Path]::PathSeparator + [Environment]::GetEnvironmentVariable('Path','User')",
    ], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const merged = [];
    for (const raw of `${out || ''}${path.delimiter}${env.PATH || env.Path || ''}`.split(path.delimiter)) {
      const cleaned = raw.trim().replace(/^"|"$/g, '');
      if (cleaned && path.isAbsolute(cleaned) && !merged.some((x) => x.toLowerCase() === cleaned.toLowerCase())) merged.push(cleaned);
    }
    if (merged.length) env.PATH = merged.join(path.delimiter);
  } catch {}
  return env.PATH || '';
}

async function callHostBridge(route, payload, { env = process.env, fetchImpl = fetch, signal } = {}) {
  const url = env.ROUNDTABLE_HOST_URL;
  const token = env.ROUNDTABLE_HOST_TOKEN;
  if (!url || !token) return null;
  let res;
  try {
    res = await fetchImpl(`${url.replace(/\/+$/, '')}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return null; // Host bridge unreachable (e.g. Toolbox restarted); fall back cleanly to local Node execution.
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `Toolbox host bridge failed (${res.status})`);
  return data;
}

async function installTool(id, { action = 'install', onLog, onProgress, signal, spawnFn = spawn, platform = process.platform, env = process.env, fetchImpl = fetch, confirmScript = false } = {}) {
  const tool = CLI_TOOLS[id];
  if (!tool) throw new Error(`Unknown CLI tool "${id}"`);
  const isUpdate = action === 'update';
  const cmd = isUpdate ? (tool.updateCommand || tool.installCommand) : tool.installCommand;
  const usesScript = tool.installKind === 'script' && (!isUpdate || !tool.updateCommand);

  // Security: remote script installers (`irm | iex`) must never run unattended unless explicitly confirmed.
  if (usesScript && !confirmScript) {
    throw new Error(`${tool.name} uses a vendor PowerShell installer script (${tool.docsUrl}). Confirm script installation before running.`);
  }

  const needsNode = platform === 'win32' && usesNpm(cmd) && !findCliOnPath('npm', { env, platform });
  onProgress?.({ stage: 'starting', percent: 10, message: needsNode ? `Installing Node.js, then ${tool.name}. Windows may ask for permission…` : `${isUpdate ? 'Updating' : 'Installing'} ${tool.name}…` });

  // When launched from the C# Windows Toolbox app, delegate install to Toolbox's native Win32 process bridge.
  if (!isUpdate) {
    const bridged = await callHostBridge('/install', { id, confirmScript: Boolean(confirmScript) }, { env, fetchImpl, signal });
    if (bridged) {
      if (Array.isArray(bridged.logs) && onLog) bridged.logs.forEach(onLog);
      onProgress?.({ stage: 'done', percent: 100, message: `${tool.name} installed ✓` });
      refreshWindowsPathSync({ env, platform });
      return { ok: true, via: 'toolbox-host', path: bridged.path || findCliOnPath(tool.command, { env, platform }), logs: (bridged.logs || []).join('\n') };
    }
  }

  return new Promise((resolve, reject) => {
    const dirs = extraSearchDirs({ env, platform });
    const child = platform === 'win32'
      ? spawnFn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(buildInstallScript(id, dirs, action))], { windowsHide: true })
      : spawnFn('sh', ['-lc', cmd]);
    let logs = '';
    let pct = 20;
    onProgress?.({ stage: 'running', percent: pct, message: `Running: ${cmd}` });
    const emit = (chunk) => {
      const text = String(chunk || '');
      logs += text;
      const lines = text.split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        onLog?.(line);
        pct = /added|installed|updated|successfully/i.test(line) ? Math.max(pct, 85) : Math.min(82, pct + 4);
        onProgress?.({ stage: 'running', percent: pct, message: line.slice(0, 120) });
      }
    };
    const abort = () => { try { child.kill(); } catch {} reject(new Error(isUpdate ? 'Update cancelled' : 'Install cancelled')); };
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout?.on('data', emit);
    child.stderr?.on('data', emit);
    child.on('error', reject);
    child.on('close', (code) => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) return;
      if (code === 0) {
        onProgress?.({ stage: 'verifying', percent: 94, message: 'Refreshing PATH & checking binary…' });
        refreshWindowsPathSync({ env, platform });
        onProgress?.({ stage: 'done', percent: 100, message: `${tool.name} ${isUpdate ? 'updated' : 'installed'} ✓` });
        resolve({ ok: true, via: 'node', path: findCliOnPath(tool.command, { env, platform }), logs });
      } else if (code === NO_NODE_EXIT) reject(new Error(NO_NODE_HELP));
      else reject(new Error(`${tool.name} ${isUpdate ? 'update' : 'install'} exited with code ${code}`));
    });
  });
}

async function launchToolLogin(id, { spawnFn = spawn, platform = process.platform, env = process.env, fetchImpl = fetch } = {}) {
  const tool = CLI_TOOLS[id];
  if (!tool) throw new Error(`Unknown CLI tool "${id}"`);

  const bridged = await callHostBridge('/login', { id }, { env, fetchImpl });
  if (bridged) return { launched: true, via: 'toolbox-host', command: tool.loginCommand };

  if (platform === 'win32') {
    const encoded = encodePowerShell(buildLoginScript(id, extraSearchDirs({ env, platform })));
    const child = spawnFn('cmd.exe', ['/c', 'start', '', 'powershell.exe', '-NoProfile', '-NoExit', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { detached: true, windowsHide: false, stdio: 'ignore' });
    child.unref?.();
    return { launched: true, via: 'node', command: tool.loginCommand };
  }
  const child = spawnFn('sh', ['-lc', tool.loginCommand], { detached: true, stdio: 'ignore' });
  child.unref?.();
  return { launched: true, via: 'node', command: tool.loginCommand };
}

module.exports = {
  CLI_TOOLS,
  SETUP_IDS,
  signInStep,
  extraSearchDirs,
  refreshWindowsPathSync,
  findCliOnPath,
  encodePowerShell,
  buildInstallScript,
  buildLoginScript,
  getToolsStatus,
  installTool,
  launchToolLogin,
};
