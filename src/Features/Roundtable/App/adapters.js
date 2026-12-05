// One entry per AI. Change cmd/args here if a CLI updates its flags.
// args({ model, effort, system, outFile, files }) -> CLI args. files = attachments copied into the CLI's working folder
// ({ name, abs, image }); text files are also pasted into the prompt, so every AI can read those.
// folder = a project's linked folder on this PC, which the AI may read but never change.
// parseLine(obj) -> { delta } | { thinking, thinkingTokens } | { final } | { error } | undefined   (for JSON-lines output)
// thinking = readable reasoning text the CLI shares; thinkingTokens = how much it thought, when it only shares a count.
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
      // Claude Code keeps thinking text private (signed, empty in the stream); it reports an estimated token count.
      if (o.type === 'stream_event' && o.event?.delta?.type === 'thinking_delta' && o.event.delta.thinking) return { thinking: o.event.delta.thinking };
      if (o.type === 'system' && o.subtype === 'thinking_tokens' && o.estimated_tokens) return { thinkingTokens: o.estimated_tokens };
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
      '-c', 'model_reasoning_summary=detailed', '-c', 'hide_agent_reasoning=false', // reasoning summaries for the Thinking section
      ...files.filter((f) => f.image).flatMap((f) => ['-i', f.abs]), // images attached natively
      '-o', outFile, '-',
    ],
    usesOutFile: true,
    parseLine: (o) => {
      if (typeof o.delta === 'string' && /delta/.test(o.type || '') && !/reasoning|thinking/i.test(o.type)) return { delta: o.delta };
      if (o.type === 'item.completed' && o.item?.type === 'reasoning' && o.item.text) return { thinking: o.item.text.trim() + '\n\n' };
      if (o.type === 'turn.completed' && o.usage?.reasoning_output_tokens) return { thinkingTokens: o.usage.reasoning_output_tokens };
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
    // Headless agy auto-denies terminal commands and then ends the turn with no answer, so say up front there is no
    // terminal. The note also keeps the content from starting with "/" (a slash command).
    formatInput: (prompt) => JSON.stringify({ event: 'user', message: {
      content: 'You have no terminal here: never run commands, scripts or code. Work things out yourself' +
        ' (file tools are fine if you have them) and always finish with a written answer.\n\n' + prompt } }) + '\n',
    parseLine: (o) => {
      const s = o.step_update;
      if (o.event === 'step_update' && s?.step_type === 'agent_response' && s.text_delta) return { delta: s.text_delta };
      if (o.event === 'step_update' && /thought|thinking|reasoning/i.test(s?.step_type || '') && s.text_delta) return { thinking: s.text_delta };
      if (o.event === 'step_update' && s?.usage?.thinking_tokens) return { thinkingTokens: s.usage.thinking_tokens };
      if (o.event === 'result') {
        if (o.result?.status && o.result.status !== 'SUCCESS') return { error: `Gemini: ${o.result.status} ${o.result.error || ''}` };
        const denied = (o.result?.denied_actions || []).map((d) => d.display_name || d.action).filter(Boolean);
        return { final: o.result?.response ?? '', ...(denied.length ? { denied } : {}) };
      }
    },
  },
  ...Object.fromEntries(CHAT_EXTRAS.map((id) => [id, EXTRA_ADAPTERS[id]])),
};
