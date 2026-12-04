# Spec 008: Full CLI Roster for AI Roundtable

## Goal
Support every major free/account-based/local AI CLI in Roundtable via a single unified registry (`src/Features/Roundtable/App/cli-adapters.js`) without requiring paid API keys:

| ID | Display | Command | Auth / Cost Model | Install (Windows) |
|---|---|---|---|---|
| `grok` | Grok (`Gr`) | `grok` | Free xAI browser login (promotional limits) | `irm https://x.ai/cli/install.ps1 \| iex` |
| `copilot` | Copilot (`Co`) | `copilot` | GitHub Free / Education / Pro (`/login`) | `winget install GitHub.Copilot` |
| `cursor` | Cursor (`Cu`) | `cursor agent` | Cursor account (`cursor.cmd` installed locally) | Installed with Cursor / `irm 'https://cursor.com/install?win32=true' \| iex` |
| `ollama` | Ollama (`Ol`) | `ollama` | 100% free offline local open-weight models | `winget install Ollama.Ollama` |
| `opencode` | OpenCode (`OC`) | `opencode` | Open-source CLI; free Zen & local Ollama models | `npm i -g opencode-ai` |
| `qwen` | Qwen (`Qw`) | `qwen` | Alibaba Qwen Code CLI / local & OpenAI-compatible providers | `npm i -g @qwen-code/qwen-code` |
| `kiro` | Kiro (`Ki`) | `kiro-cli` | Kiro / AWS Builder ID account | `irm "https://cli.kiro.dev/install.ps1" \| iex` |
| `kilo` | Kilo (`Kl`) | `kilo` | Open-source Kilo Code CLI (`/connect`, BYOK/free providers) | `npm i -g @kilocode/cli` |

## Wiring Summary (`adapters.js` + `server.js`)
- `adapters.js`: spread `...require('./cli-adapters').EXTRA_ADAPTERS` into `module.exports`.
- `server.js`: delegate unknown `id` in `checkSignIn(id)` to `checkExtraSignIn(id, { runExec })` and use `EXTRA_SIGNIN_HINTS` for terminal login hints.
