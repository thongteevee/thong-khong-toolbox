# Plan 009: One-Click CLI Setup & Optional In-App API Keys (BYOK)

## Goal
Give zero-budget CLI users a **one-click Install & Sign-in** button inside Toolbox, while adding an optional **API Keys (BYOK)** architecture so users who later acquire provider API keys (Anthropic, OpenAI, Gemini, xAI/Grok, GitHub Copilot, Cursor, Qwen, Kiro, Kilo, OpenRouter) can enter them directly in Roundtable settings.

## Principle: Browser-First Architecture
Keep **only** what cannot run in a browser inside the C# Toolbox launcher (`RoundtableLauncher.cs` / `RoundtableView.cs`):
- Checking/installing **Node.js**, extracting/updating the bundled app, starting/stopping `node server.js`, opening the Edge app window + unblocking loopback mic permissions, and opening the chats data folder.

Everything related to Roundtable AIs lives inside **`src/Features/Roundtable/App/`**:

## Part 1 — In-Webapp One-Click CLI Discovery, Install & Sign-in (`cli-setup.js` + `RoundtableHostBridge.cs` + `public/tools-panel.js`)
1. **`src/Features/Roundtable/RoundtableHostBridge.cs` (implemented):**
   - Lightweight loopback HTTP bridge owned by the C# Windows Toolbox process (`ROUNDTABLE_HOST_URL`, Bearer `ROUNDTABLE_HOST_TOKEN`, strict per-ID CLI whitelist — never arbitrary commands).
   - Executes Windows installs cleanly (`POST /install`), opens visible Windows terminal/browser OAuth login (`POST /login` via `UseShellExecute = true`), refreshes User/Machine Windows `PATH`, and streams logs to Toolbox.
2. **`src/Features/Roundtable/App/cli-setup.js` (implemented):**
   - `CLI_TOOLS`: install commands, login commands, and docs URLs for all 11 AI CLIs (`claude`, `gpt`, `gemini`, `grok`, `copilot`, `cursor`, `ollama`, `opencode`, `qwen`, `kiro`, `kilo`).
   - `findCliOnPath`, `getToolsStatus(keyStore)`, `refreshWindowsPathSync`: inspects enriched `PATH` (`npm`, `.grok\bin`, `agy\bin`, `Ollama`, `WinGet\Links`, `.local\bin`) and refreshes Registry `PATH` immediately after installs.
   - `installTool(id)` & `launchToolLogin(id)`: automatically delegates to `RoundtableHostBridge` when launched from Toolbox, or runs directly via local Node when running `server.js` standalone.
2. **`src/Features/Roundtable/App/public/tools-panel.js` (implemented):**
   - Browser ES module rendering:
     - Global **CLI (Free accounts) ↔ API (BYOK keys)** toggle (`PUT /api/keys/mode`).
     - Per-AI cards with **Install & Sign in** / **Sign in**, per-AI **CLI ↔ API** switch, **Docs**, and **API Key + Base URL** inputs (`PUT/DELETE /api/keys/:id`).

## Part 2 — Local API Key Store & Streaming Runner (`api-keys-store.js` + `api-runner.js`)
2. **Local Secret & Mode Storage (`src/Features/Roundtable/App/api-keys-store.js` — implemented):**
   - Stores optional keys, `baseUrl`, global `_connectionMode`, and per-provider `mode` (`cli` | `api`) at `<DATA_DIR>/api-keys.json` (excluded from chat JSON and browser downloads; file mode `0o600` on POSIX, atomic write, preserves damaged files).
   - Never sends raw secrets back over HTTP: `status()` returns only `{ configured, storedLocally, mode, explicitMode, hint: "xai-…7f2a", label, envNames, baseUrl }`.
   - Direct HTTP/HTTPS streaming fallback module **`src/Features/Roundtable/App/api-runner.js`** supports Anthropic Messages, Google Gemini SSE, and OpenAI-compatible Chat Completions (including local Ollama with no API key required).
3. **Server Wiring (`src/Features/Roundtable/App/server.js` — handoff in `COORDINATION.md`):**
   - Initialize `const keyStore = createApiKeyStore(path.join(DATA_DIR, 'api-keys.json'));`.
   - Add loopback-authenticated routes:
     - `GET /api/keys` -> returns `{ connectionMode: keyStore.connectionMode(), providers: keyStore.status() }` (masked only)
     - `PUT /api/keys/mode` -> calls `keyStore.setConnectionMode(body.mode)`
     - `PUT /api/keys/:id` -> calls `keyStore.set(id, body)` (saves key/baseUrl/per-provider `mode`) and updates `/api/health`
     - `DELETE /api/keys/:id` -> calls `keyStore.remove(id)`
   - Inside `runCLI(id, ...)`: if `keyStore.effectiveMode(id) === 'api'`, dispatch via `runApiPrompt(id, prompt, { ...keyStore.rawConfig(id), model, system, signal, onDelta })` and record returned token `usage` in `usageLedger`; otherwise run CLI mode with `...keyStore.envFor(id)` merged into `spawn` env.
4. **Settings UI (`src/Features/Roundtable/App/public/index.html` — handoff in `COORDINATION.md`):**
   - Under Chat Settings -> **Tools & API Keys**, add a global **Connection mode (`CLI` ↔ `API`)** segmented toggle AND per-provider `CLI / API` switch + key/baseUrl inputs calling `/api/keys`:
     - Shows each provider's badge (`Signed in via CLI` / `API Key saved` / `Using env var`), masked hint, password input (`autocomplete="off"`), optional custom base URL (`Ollama / OpenRouter / compatible`), **Save**, and **Clear** buttons.
     - Clearly reassures users: *"CLIs work free without API keys; keys here are stored only on this PC and never written into chats."*
