# Spec 007: Add GitHub Copilot CLI Participant to AI Roundtable

## Goal
Add **GitHub Copilot** (`id: 'copilot'`) as a Roundtable participant backed by the official GitHub Copilot CLI (`copilot`), supporting GitHub Free / Student / Pro accounts without an external paid API key.

## Installation & Authentication (`docs.github.com`)
- Reference: `https://docs.github.com/en/copilot/get-started/cli-quickstart#installation`
- Windows installation options:
  - `winget install GitHub.Copilot` (recommended on Windows)
  - OR `npm install -g @github/copilot` (requires Node.js 22+)
- Sign-in: run `copilot` and `/login` (or `copilot login` / `copilot login --device-code`), or set `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN`. Cached CLI config/auth lives under `~/.copilot`.

## Headless CLI Contract (`copilot-adapter.js`)
- Command: `copilot`
- Models: `['default', 'gpt-5', 'claude-sonnet-4.5', 'claude-haiku-4.5', 'gemini-2.5-pro']`
- Efforts: `['default', 'low', 'medium', 'high', 'xhigh', 'max']`
- Non-interactive flags (`server.js` `runCLI` sends prompt on `stdin`):
  - `--output-format`, `json`, `-s`, `--no-ask-user`
  - `--model <model>` when specified and not `'default'`
  - `--reasoning-effort <effort>` when specified and not `'default'`
  - `--add-dir <dir>` when `workdir` or `folder` is supplied
  - `--allow-all-tools` ONLY when `write: true` in an isolated dev-mode worktree
- JSONL event parser (`parseCopilotLine`):
  - `assistant.message_delta` -> `{ delta }` from `o.data?.deltaContent ?? o.data?.content ?? o.delta`
  - `assistant.message` -> `{ final }` from `o.data?.content ?? o.content`
  - `result` -> `{ final }` / `{ error }`
  - `error` / `o.error` -> `{ error }`

## Coordination Split (Respecting Claude's Active Claim List)
- **Unclaimed files implemented now:**
  - `src/Features/Roundtable/App/copilot-adapter.js`
  - `src/Features/Roundtable/App/quota-reader.js`
  - `src/Features/Roundtable/App/usage-metrics.js`
  - `src/Features/Roundtable/RoundtableLauncher.cs` & `src/Features/Roundtable/Views/RoundtableView.cs`
  - `tests/Roundtable/CopilotChecks.js`
- **Claimed files documented in `COORDINATION.md`:**
  - `src/Features/Roundtable/App/adapters.js`: `copilot: require('./copilot-adapter').copilotAdapter`
  - `src/Features/Roundtable/App/server.js`: `checkSignIn('copilot')` + `login.copilot = 'copilot'` (+ optional `live-call` guest eligibility)
  - `src/Features/Roundtable/App/public/index.html`: mention Copilot in tools note (`line 556`) and input placeholder (`line 1369`)
