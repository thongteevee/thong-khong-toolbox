// One entry per AI. Change cmd/args here if a CLI updates its flags.
// args({ model, effort, system, outFile, files }) -> CLI args. files = attachments copied into the CLI's working folder
// ({ name, abs, image }); text files are also pasted into the prompt, so every AI can read those.
// folder = a project's linked folder on this PC, which the AI may read but never change.
// parseLine(obj) -> { delta } | { final } | { error } | undefined   (for JSON-lines output)
// models: suggestions shown in the UI ('default' = whatever the CLI picks). You can also type any model name.
const opt = (flag, v) => (v && v !== 'default' ? [flag, v] : []);
// Optional AIs, verified to answer read-only in chat (no shell, no file writes). Off until installed and turned on.
// Cursor, OpenCode, Qwen and Kiro can be installed from Settings but are not in chats until they are verified.
const { EXTRA_ADAPTERS } = require('./cli-adapters');
const CHAT_EXTRAS = ['grok', 'copilot', 'ollama', 'kilo'];

module.exports = {
  claude: {
    name: 'Claude',
    short: 'Cl',
    color: '#d97757',
    canReadFolder: true,
    strengths: 'nuanced reasoning, writing and editing, careful analysis, explaining tradeoffs, code review',
    cmd: 'claude',
    models: ['default', 'haiku', 'sonnet', 'opus', 'fable'],
    efforts: ['default', 'low', 'medium', 'high'],
    supportsSystem: true, // replaces Claude Code's long coding prompt = faster, more chat-like
    args: ({ model, effort, system, files = [], folder, workdir, write, tempDir }) => [
      '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      // dev / write mode: file tools in the worktree or linked folder only, no shell; edits auto-approved inside it
      ...(write ? ['--tools', 'Read,Glob,Grep,Edit,Write', '--allowedTools', 'Read,Glob,Grep,Edit,Write', '--permission-mode', 'acceptEdits',
          ...(tempDir && (workdir || folder) && files.length ? ['--add-dir', tempDir] : [])]
        : (workdir || folder) ? ['--tools', 'Read,Glob,Grep', '--allowedTools', 'Read,Glob,Grep',
          ...(folder && !workdir ? ['--add-dir', folder] : []),
          ...(tempDir && files.length ? ['--add-dir', tempDir] : [])]
      // no tools, unless there are attachments: then only Read (images, PDFs), auto-approved
        : files.length ? ['--tools', 'Read', '--allowedTools', 'Read'] : ['--tools', '']),
      '--strict-mcp-config', '--no-session-persistence',
      ...opt('--system-prompt', system), ...opt('--model', model), ...opt('--effort', effort),
    ],
    parseLine: (o) => {
      if (o.type === 'stream_event' && o.event?.delta?.type === 'text_delta') return { delta: o.event.delta.text };
      if (o.type === 'result') return o.is_error ? { error: String(o.result || 'Claude error') } : { final: o.result };
    },
  },

  gpt: {
    name: 'GPT',
    short: 'GPT',
    color: '#10a37f',
    canReadFolder: true,
    strengths: 'coding, math, step-by-step problem solving, structured answers, brainstorming',
    cmd: 'codex',
    models: ['default'], // current account models are read from the CLI's model catalog cache
    efforts: ['default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    // read-only sandbox: can read the linked folder, cannot write. Dev mode build steps: workspace-write in the worktree only.
    args: ({ model, effort, outFile, files = [], folder, workdir, write, tempDir }) => [
      'exec', '--json', '--skip-git-repo-check', '--sandbox', write ? 'workspace-write' : 'read-only', '--ephemeral',
      ...(workdir || folder ? ['-C', workdir || folder, ...(tempDir && files.length ? ['--add-dir', tempDir] : [])] : []),
      ...opt('-m', model), ...(effort && effort !== 'default' ? ['-c', `model_reasoning_effort=${effort}`] : []),
      ...files.filter((f) => f.image).flatMap((f) => ['-i', f.abs]), // images attached natively
      '-o', outFile, '-',
    ],
    usesOutFile: true,
    parseLine: (o) => {
      if (typeof o.delta === 'string' && /delta/.test(o.type || '') && !/reasoning|thinking/i.test(o.type)) return { delta: o.delta };
      if (o.type === 'item.completed' && o.item?.type === 'agent_message') return { final: o.item.text };
      if (o.type === 'error' || o.type === 'turn.failed') return { error: o.message || o.error?.message || 'Codex error' };
    },
  },

  gemini: {
    // Gemini CLI no longer accepts Google AI Pro logins (June 2026); Antigravity CLI (agy) replaces it.
    // agy -p ignores stdin, so send the prompt as one stream-json line.
    name: 'Gemini',
    short: 'Ge',
    color: '#4285f4',
    canReadFolder: true,
    strengths: 'broad and recent knowledge, research, long documents, Google products, quick factual answers',
    cmd: 'agy',
    models: ['default'], // filled from `agy models` at runtime
    listModels: ['models'],
    efforts: ['default', 'low', 'medium', 'high'],
    args: ({ model, effort, files = [], folder, workdir, write, settingsFile, tempDir }) => [
      '--input-format', 'stream-json', '--output-format', 'stream-json',
      // agy has no read-only flag: plan mode makes no edits and the sandbox restricts its terminal.
      // Do not add --disable-slash-commands: agy then ignores --mode plan ("--mode plan has no effect
      // while slash command expansion is disabled"). formatInput keeps a prompt from starting with "/".
      // dev/write steps use accept-edits in the worktree/folder; session --settings grants only the safe file tools.
      '--mode', write ? 'accept-edits' : 'plan', '--sandbox',
      ...(workdir || folder ? ['--add-dir', workdir || folder] : []),
      ...(tempDir && (workdir || folder) && files.length ? ['--add-dir', tempDir] : []),
      ...(settingsFile ? ['--settings', settingsFile] : []),
      ...opt('--model', model), ...opt('--effort', effort),
    ],
    formatInput: (prompt) => JSON.stringify({ event: 'user', message: {
      content: (/^\s*\//.test(prompt) ? 'Chat text follows.\n' : '') + prompt } }) + '\n',
    parseLine: (o) => {
      const s = o.step_update;
      if (o.event === 'step_update' && s?.step_type === 'agent_response' && s.text_delta) return { delta: s.text_delta };
      if (o.event === 'result') {
        return o.result?.status && o.result.status !== 'SUCCESS'
          ? { error: `Gemini: ${o.result.status} ${o.result.error || ''}` }
          : { final: o.result?.response ?? '' };
      }
    },
  },
  ...Object.fromEntries(CHAT_EXTRAS.map((id) => [id, EXTRA_ADAPTERS[id]])),
};
