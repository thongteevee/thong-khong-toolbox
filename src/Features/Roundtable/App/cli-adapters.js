// Unified registry & stream/auth helpers for additional AI CLIs in Roundtable.
// Supports Grok, GitHub Copilot, Cursor Agent, Ollama (free local), OpenCode (free/Zen), Qwen Code, and Kiro CLI.
const fs = require('fs');
const os = require('os');
const path = require('path');

const opt = (flag, v) => (v && v !== 'default' ? [flag, v] : []);

function parseStreamEvent(o, fallbackError = 'CLI error') {
  if (!o || typeof o !== 'object') return;
  if (o.is_error || o.type === 'error' || o.error) {
    const raw = o.error?.data?.message || o.error?.message || o.data?.message || (typeof o.error === 'string' ? o.error : '') || o.message || o.result || '';
    const err = String(raw).trim() || fallbackError;
    return { error: err };
  }
  if (o.type === 'assistant.message_delta') {
    const chunk = o.data?.deltaContent ?? o.data?.content ?? o.delta;
    if (typeof chunk === 'string' && chunk) return { delta: chunk };
  }
  if (o.type === 'assistant.message') {
    const content = o.data?.content ?? o.content;
    if (typeof content === 'string' && content.trim()) return { final: content };
  }
  if (o.type === 'content' && typeof o.chunk === 'string') return { delta: o.chunk };
  if (o.type === 'text' && typeof o.data === 'string') return { delta: o.data }; // Grok streaming-json
  if (o.type === 'text' && typeof o.part?.text === 'string') return { delta: o.part.text };
  if (o.type === 'text' && typeof o.text === 'string' && o.stopReason === undefined && o.sessionId === undefined) return { delta: o.text };
  if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
    const hasTool = o.message.content.some((c) => c?.type === 'tool_use');
    const thinking = o.message.content.map((c) => (c?.type === 'thinking' && typeof c?.thinking === 'string' ? c.thinking : '')).join('');
    // Skip pre-tool commentary in assistant messages with tool_use so review/reply text starts cleanly at the final answer.
    const text = hasTool ? '' : o.message.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('');
    if (text || thinking) {
      return {
        ...(text ? { delta: text } : {}),
        ...(thinking ? { thinking: thinking + '\n\n' } : {}),
      };
    }
  }
  if (typeof o.delta === 'string') return { delta: o.delta };
  const nestedDelta = o.event?.delta || o.delta;
  if (nestedDelta?.type === 'text_delta' && typeof nestedDelta.text === 'string') return { delta: nestedDelta.text };
  if (typeof o.text_delta === 'string') return { delta: o.text_delta };
  if (o.type === 'result' && typeof o.result === 'string') return { final: o.result };
  if (typeof o.text === 'string' && !o.delta && (o.stopReason !== undefined || o.sessionId !== undefined || o.type === 'result')) {
    return { final: o.text };
  }
}

function readJsonObject(file) {
  // Optimization: skip redundant fs.existsSync(file) before fs.readFileSync (saves 1 filesystem stat syscall per check).
  // Old: if (!fs.existsSync(file)) return null; const raw = fs.readFileSync(file, 'utf8').trim();
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function readGrokAuthFile(homeDir = os.homedir()) {
  return readJsonObject(path.join(homeDir, '.grok', 'auth.json'));
}

function parseGrokAbout(stdout) {
  try {
    const info = JSON.parse(String(stdout || '').trim());
    if (!info || typeof info !== 'object') return null;
    if (info.authenticated === false || info.loggedIn === false) return false;
    if (info.authenticated === true || info.loggedIn === true || info.account || info.email || info.user) return true;
  } catch {}
  return null;
}

async function checkGrokAuth({ runExec, env = process.env, homeDir = os.homedir() } = {}) {
  if (env.XAI_API_KEY || env.GROK_CODE_XAI_API_KEY) return true;
  if (readGrokAuthFile(homeDir)) return true;
  if (typeof runExec !== 'function') return null;
  const output = await runExec('grok', ['about', '--json']);
  return parseGrokAbout(output);
}

function readCopilotConfig(homeDir = os.homedir()) {
  for (const name of ['config.json', 'hosts.json', 'apps.json']) {
    const parsed = readJsonObject(path.join(homeDir, '.copilot', name));
    if (parsed) return parsed;
  }
  return null;
}

async function checkCopilotAuth({ runExec, env = process.env, homeDir = os.homedir() } = {}) {
  if (env.COPILOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN) return true;
  const config = readCopilotConfig(homeDir);
  if (config && (config.logged_in_users?.length || config.last_logged_in_user || config.oauth_token || Object.keys(config).some((k) => k.includes('github.com')))) {
    return true;
  }
  if (typeof runExec === 'function') {
    try {
      const status = await runExec('gh', ['auth', 'status']);
      if (/Logged in to github\.com/i.test(String(status || ''))) return true;
    } catch {}
  }
  return null;
}

const EXTRA_SIGNIN_HINTS = {
  grok: 'grok',
  copilot: 'copilot (then /login)',
  cursor: 'cursor-agent login',
  ollama: 'ollama pull llama3.2 (local, no sign-in needed)',
  opencode: 'opencode auth login (or pick a free/local model)',
  qwen: 'qwen (configure account or local provider in ~/.qwen/settings.json)',
  kiro: 'kiro-cli login',
  kilo: 'kilo (then /connect)',
};

async function checkExtraSignIn(id, { runExec, env = process.env, homeDir = os.homedir() } = {}) {
  if (id === 'grok') return checkGrokAuth({ runExec, env, homeDir });
  if (id === 'copilot') return checkCopilotAuth({ runExec, env, homeDir });
  if (id === 'ollama') {
    if (typeof runExec !== 'function') return true;
    try {
      const list = await runExec('ollama', ['list']);
      return String(list || '').trim().split('\n').length > 1;
    } catch {
      return null;
    }
  }
  if (id === 'cursor') {
    if (env.CURSOR_API_KEY) return true;
    return readJsonObject(path.join(homeDir, '.cursor', 'cli-config.json')) ? true : null;
  }
  if (id === 'opencode') return true; // supports free OpenCode Zen & local Ollama out of the box
  if (id === 'qwen') return readJsonObject(path.join(homeDir, '.qwen', 'settings.json')) ? true : null;
  if (id === 'kiro') return env.KIRO_API_KEY ? true : null;
  if (id === 'kilo') return true; // supports free Kilo Gateway models (`kilo/kilo-auto/free`) out of the box
  return null;
}

// Path-scoped allow rules for Grok write mode: restricts Edit/Write to `dir` (no bare Edit/Write, no Bash/shell).
function grokWriteRules(dir) {
  const cleanDir = String(dir || '').replace(/[\\/]+$/, '');
  return [`Edit(${cleanDir}\\**)`, `Write(${cleanDir}\\**)`, 'Read'];
}

const EXTRA_ADAPTERS = {
  // Security: Grok supports `devTeam: true` only because write mode restricts edits via path-scoped `--allow` rules
  // to the worktree or linked folder with no shell; bare `Edit`/`Write` rules are forbidden because they let Grok
  // write outside the folder. Copilot supports `devTeam: true` because its default path check limits writes to the
  // `-C` folder with `--no-ask-user` (no allow-all flags, no shell rules). Other extra CLIs below lack a
  // workspace-only write sandbox (`devTeam: false`).
  grok: {
    name: 'Grok',
    short: 'Gr',
    color: '#6366f1',
    devTeam: true,
    canReadFolder: true,
    strengths: 'fast synthesis, real-time web and X context, direct pragmatic coding and debugging',
    cmd: 'grok',
    // Verified locally against Grok Build 1.0.100 (`grok-4.7` active); additional slugs come from `grok models`.
    models: ['default', 'grok-4.7'],
    listModels: ['models'],
    efforts: ['default', 'low', 'medium', 'high'],
    supportsSystem: false,
    // Grok's -p takes the prompt as an argument, so the prompt goes in a file instead.
    // Its --sandbox is not enforced on Windows and --permission-mode acceptEdits is ignored headless.
    // Read-only mode uses streaming-messages-json and plan/read tools; write mode uses stream-json + path-scoped rules.
    promptFile: true,
    args: ({ model, folder, workdir, promptFile, write }) => {
      const rawDir = workdir || folder;
      const targetDir = rawDir ? String(rawDir).replace(/[\\/]+$/, '') : '';
      if (write && targetDir) {
        // Security: in write mode, writes are limited by path-scoped allow rules to the worktree or linked folder;
        // there is no shell; and bare Edit/Write rules are forbidden because they let Grok write outside the folder.
        return [
          '--no-auto-update',
          ...(promptFile ? ['--prompt-file', promptFile] : ['-p']),
          '--output-format', 'stream-json',
          ...grokWriteRules(targetDir).flatMap((rule) => ['--allow', rule]),
          '--no-subagents', '--no-memory', '--disable-web-search',
          '--cwd', targetDir,
          ...opt('-m', model),
        ];
      }
      return [
        '--no-auto-update',
        ...(promptFile ? ['--prompt-file', promptFile] : ['-p']),
        '--output-format', 'streaming-messages-json',
        '--permission-mode', 'plan',
        '--tools', 'read_file,list_dir,grep',
        '--disallowed-tools', 'use_tool,search_tool',
        '--no-subagents', '--no-memory', '--disable-web-search',
        ...(rawDir ? ['--cwd', rawDir] : []),
        ...opt('-m', model),
      ];
    },
    parseLine: (o) => parseStreamEvent(o, 'Grok error'),
  },

  copilot: {
    name: 'Copilot',
    short: 'Co',
    color: '#8b5cf6',
    devTeam: true,
    canReadFolder: true,
    strengths: 'GitHub context, fast code edits, multi-model routing, practical debugging',
    cmd: 'copilot',
    models: ['default'],
    efforts: ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
    supportsSystem: false,
    // Copilot needs -p <text>; a long prompt would not fit on a command line, so it reads prompt.md instead.
    // Read-only mode: no shell, no file writes, no built-in MCP servers.
    // Write mode: `-C <targetDir> --allow-tool write --no-ask-user` restricts writes to targetDir only.
    promptFile: true,
    args: ({ model, effort, folder, workdir, promptFile, usageFile, write }) => {
      const targetDir = workdir || folder;
      const promptInstruction = promptFile && targetDir && path.isAbsolute(promptFile)
        ? `Read the file ${promptFile} and follow it. Reply with your answer only.`
        : 'Read the file prompt.md in the current folder and follow it. Reply with your answer only.';
      if (write && targetDir) {
        return [
          '-C', targetDir,
          '-p', promptInstruction,
          '--allow-tool', 'write',
          '--no-ask-user',
          '--output-format', 'json',
          ...(usageFile ? ['--usage-output-file', usageFile] : []),
          ...opt('--model', model),
          ...opt('--reasoning-effort', effort),
        ];
      }
      return [
        ...(usageFile ? ['--usage-output-file', usageFile] : []),
        ...(promptFile ? ['-p', promptInstruction] : []),
        '--output-format', 'json',
        '-s',
        '--no-ask-user',
        ...(targetDir ? ['--allow-tool', 'read', '--trust-folder'] : []),
        '--deny-tool', 'shell', '--deny-tool', 'write', '--disable-builtin-mcps', '--no-auto-update',
        ...(targetDir ? ['--add-dir', targetDir] : []),
        ...opt('--model', model),
        ...opt('--reasoning-effort', effort),
      ];
    },
    parseLine: (o) => parseStreamEvent(o, 'Copilot error'),
  },

  cursor: {
    name: 'Cursor',
    short: 'Cu',
    color: '#0ea5e9',
    devTeam: false,
    strengths: 'codebase editing, multi-file diffs, quick bug triage, pragmatic reviews',
    cmd: 'cursor-agent', // `cursor` on PATH is usually the editor, which has no agent mode
    models: ['default'],
    efforts: ['default'],
    supportsSystem: false,
    args: ({ model }) => [
      '-p',
      '--output-format', 'stream-json',
      '--stream-partial-output',
      ...opt('--model', model),
    ],
    parseLine: (o) => parseStreamEvent(o, 'Cursor error'),
  },

  ollama: {
    name: 'Ollama',
    short: 'Ol',
    color: '#14b8a6',
    devTeam: false,
    strengths: '100% free local open-weight models, private offline drafting, zero rate limits',
    cmd: 'ollama',
    models: ['default'],
    listModels: ['list'],
    efforts: ['default'],
    supportsSystem: false,
    // `ollama run <model>` reads the prompt directly from stdin and prints plain text.
    args: ({ model }) => ['run', model && model !== 'default' ? model : 'llama3.2'],
  },

  opencode: {
    name: 'OpenCode',
    short: 'OC',
    color: '#f59e0b',
    devTeam: false,
    canReadFolder: true,
    strengths: 'open-source multi-provider routing, free Zen models, local Ollama integration',
    cmd: 'opencode',
    models: ['default'],
    efforts: ['default'],
    supportsSystem: false,
    args: ({ model, folder, workdir }) => [
      'run',
      '--format', 'json',
      ...(workdir || folder ? ['--dir', workdir || folder] : []),
      ...opt('-m', model),
    ],
    parseLine: (o) => parseStreamEvent(o, 'OpenCode error'),
  },

  qwen: {
    name: 'Qwen',
    short: 'Qw',
    color: '#ec4899',
    devTeam: false,
    strengths: 'code generation, algorithm reasoning, multilingual synthesis, local Qwen3/Coder setups',
    cmd: 'qwen',
    models: ['default'],
    efforts: ['default'],
    supportsSystem: false,
    args: ({ model }) => [
      '-p',
      '--output-format', 'stream-json',
      ...opt('-m', model),
    ],
    parseLine: (o) => parseStreamEvent(o, 'Qwen error'),
  },

  kiro: {
    name: 'Kiro',
    short: 'Ki',
    color: '#22c55e',
    devTeam: false,
    strengths: 'spec-driven engineering, AWS workflows, structured implementation checklists',
    cmd: 'kiro-cli',
    models: ['default'],
    efforts: ['default'],
    supportsSystem: false,
    args: ({ model }) => [
      'chat',
      '--no-interactive',
      ...opt('--model', model),
    ],
  },

  kilo: {
    name: 'Kilo',
    short: 'Kl',
    color: '#a3e635',
    devTeam: false,
    canReadFolder: true,
    strengths: 'open-source multi-model routing, free Kilo Gateway models, codebase Q&A and reviews',
    cmd: 'kilo',
    models: ['default', 'kilo/kilo-auto/free'],
    listModels: ['models'],
    efforts: ['default', 'minimal', 'low', 'medium', 'high', 'max'],
    supportsSystem: false,
    // Verified live against Kilo CLI 7.8.40: `--agent ask` denies write/edit and restricts shell;
    // `--format json` emits `{"type":"text","part":{"text":...}}`; free tier uses `kilo/kilo-auto/free` by default.
    args: ({ model, effort, folder, workdir }) => [
      'run',
      '--format', 'json',
      '--agent', 'ask',
      ...(workdir || folder ? ['--dir', workdir || folder] : []),
      '-m', model && model !== 'default' ? model : 'kilo/kilo-auto/free',
      ...opt('--variant', effort),
    ],
    parseLine: (o) => parseStreamEvent(o, 'Kilo error'),
  },
};

module.exports = {
  EXTRA_ADAPTERS,
  EXTRA_SIGNIN_HINTS,
  parseStreamEvent,
  grokWriteRules,
  readGrokAuthFile,
  parseGrokAbout,
  checkGrokAuth,
  readCopilotConfig,
  checkCopilotAuth,
  checkExtraSignIn,
};
