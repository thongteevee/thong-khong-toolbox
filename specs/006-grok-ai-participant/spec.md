# Spec 006: Add Grok AI Participant to AI Roundtable

## Goal
Add **Grok** (`id: 'grok'`) as a first-class Roundtable participant alongside Claude, GPT, and Gemini without requiring any paid API key.

## Account & Authentication Model (Free Student Option)
- **Do NOT require a paid xAI Developer Console API key (`api.x.ai`)**: `api.x.ai` is pay-as-you-go billed per token (with only temporary promotional trial credits on new accounts).
- **Use the official xAI Grok CLI (`grok`, Grok Build)**:
  - Install (Windows PowerShell): `irm https://x.ai/cli/install.ps1 | iex`
  - Sign in (free xAI / Grok account browser login): run `grok` in a terminal (opens `grok.com` browser sign-in and caches credentials in `~/.grok/auth.json`), or `grok login --device-auth`. Free promotional usage windows are subject to usage caps viewable via `/usage` inside `grok`.
  - Also automatically works if a user sets `XAI_API_KEY` or `GROK_CODE_XAI_API_KEY` in the environment.

## Headless CLI Contract (`grok-adapter.js`)
- Command: `grok`
- Catalog lookup: `listModels: ['models']`
- Non-interactive prompt execution (`server.js` `runCLI` pipes prompt on `stdin`):
  - Flags: `--no-auto-update`, `-p` (bare `-p` reads prompt from `stdin`, avoiding Windows `cmd.exe` argument length limits), `--output-format`, `streaming-json`
  - Model override: `-m <model>` (omitted when `'default'`)
  - Worktree / dev-mode isolation: `--cwd <workdir>` when `workdir` is supplied; `--always-approve` only when `write: true` in an isolated dev-mode worktree (never auto-approved in normal read-only chat turns).
- Stream / NDJSON parser (`parseGrokLine`):
  - Text deltas: `o.delta` string, `o.delta?.text` / `o.event?.delta?.text` (`text_delta`), or `o.text_delta`
  - Final message: `o.type === 'result' && typeof o.result === 'string'`, or JSON result `{ text, sessionId, stopReason }`
  - Errors: `o.error`, `o.type === 'error'`, or `o.is_error`

## Architecture Split (Respecting Claude's Active File Claims)
- **Unclaimed files staged immediately:**
  - `src/Features/Roundtable/App/grok-adapter.js` (self-contained adapter + sign-in helper + parsers)
  - `src/Features/Roundtable/App/quota-reader.js` (explicit `grok` branch so `/api/usage` doesn't fall through to `agy`)
  - `src/Features/Roundtable/App/usage-metrics.js` (`usageFromEvent` support for `grok` token counters)
  - `src/Features/Roundtable/RoundtableLauncher.cs` & `src/Features/Roundtable/Views/RoundtableView.cs` (`Grok (Grok CLI)` requirement row with Windows install command)
  - `tests/Roundtable/GrokChecks.js` (unit verification)
- **Claimed files handed off via `COORDINATION.md` (not touched directly while Claude works):**
  - `src/Features/Roundtable/App/adapters.js`: wire `grok: require('./grok-adapter').grokAdapter`
  - `src/Features/Roundtable/App/server.js`: wire `checkSignIn('grok')` using `checkGrokAuth` + `'grok'` login hint (`'grok'`) and optionally include `'grok'` in `live-call` guests
  - `src/Features/Roundtable/App/public/index.html`: update mentions/tools copy at lines `556` and `1369`
