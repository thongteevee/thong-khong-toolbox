# AI Roundtable

A local group chat where **you, Claude, GPT and Gemini** talk together. A moderator AI picks who speaks next, and each AI sees and responds to the others.

It's free to run: it uses your existing **Claude Pro, ChatGPT Plus and Google AI Pro** plans through their official CLIs. No API keys, no npm dependencies.

## Setup (one time)
1. Install [Node.js 18+](https://nodejs.org).
2. Install the three CLIs:
   ```
   npm i -g @anthropic-ai/claude-code @openai/codex
   irm https://antigravity.google/cli/install.ps1 | iex   # Gemini (Antigravity CLI, agy)
   ```
   Note: Gemini CLI stopped accepting Google AI Pro logins in June 2026. Antigravity CLI replaces it.
3. Log in to each once with your subscription:
   - `claude` → `/login` → Claude account (Pro)
   - `codex login` → Sign in with ChatGPT (Plus)
   - `agy` → Google OAuth (your student AI Pro account)
   - Check `echo $env:ANTHROPIC_API_KEY` is empty, or Claude bills your API account instead of Pro
4. Start it:
   ```
   node server.js
   ```
   Open http://localhost:3737 and choose **Chat settings → Tools → Check sign-ins**. Repeat sign-in on each computer. To verify that a model can answer, mention its provider in a new chat.

## Features
- **Live podcast**. Choose a host beside **Talk**. You can host, invite a speaker, or interrupt an AI host. The call uses your device microphone over WebRTC with GPT. Claude and Gemini contribute via their signed-in CLIs and distinct playback voices. GPT live audio requires Codex with realtime WebRTC support and a ChatGPT sign-in. Use localhost or an authenticated HTTPS address and grant microphone permission.
- **Many chats** in a sidebar, saved in `data/` (ignored by git).
- **Auto** asks the moderator to select models and effort for each task. It can request a second provider to check research and homework, or parallel answers for independent perspectives. Manual modes include Best AI, Panel, Everyone and Parallel. Type `@Claude`, `@GPT` or `@Gemini` to pick who answers.
- **Pick the moderator** and every AI's **model** and **effort**, or turn an AI off.
- **Attach** images and files (📎, paste, drag and drop). **Voice**: 🎤 to talk (or Win+H), 🔊 to listen.
- **Live timed debates**: "start a 20 minute debate about X". The AIs keep going until the timer ends; type anytime to jump in (they answer you next), "wrap up" to finish early, +5 min to extend.
- **Shared memory** every AI reads: edit it in Settings, type `/remember …`, or click ★ on a reply.

## Use it on your phone
The PC does the work; the phone just opens the page. The PC must stay on with the server running.

**From anywhere (recommended): Tailscale**, free private network between your devices, with HTTPS (needed for the 🎤 mic on phones).
1. Install Tailscale on the PC and the phone, sign in to the same account on both.
2. On the PC: `tailscale serve --bg 3737`. It prints an `https://<pc-name>.<tailnet>.ts.net` link.
3. Set `$env:ROUNDTABLE_PUBLIC_ORIGIN` to the exact HTTPS origin printed above, set `$env:ACCESS_CODE` to a private code of at least six characters, then run `node server.js` in that PowerShell window.
4. Open the link on your phone, enter the code. In the browser menu choose **Add to Home Screen** for an app icon.

**Same Wi-Fi only (quick):**
```powershell
$env:ACCESS_CODE="pick-a-code"; $env:HOST="0.0.0.0"; node server.js
```
It prints `http://192.168.x.x:3737`; open that on the phone. Allow Node in the Windows Firewall prompt (Private networks only). The mic button needs HTTPS, so use your keyboard's mic here.

Direct loopback access from Toolbox works without a login. Phone and reverse proxy connections require an access code.

## Options (environment variables)
| Var | Default | Meaning |
|---|---|---|
| `USER_NAME` | `You` | Your name in the chat |
| `PORT` | `3737` | Port |
| `HOST` | `127.0.0.1` | `0.0.0.0` to allow other devices on your Wi-Fi |
| `ROUNDTABLE_PUBLIC_ORIGIN` | none | Exact public HTTPS origin for a reverse proxy such as Tailscale Serve. Requires an access code. |
| `ACCESS_CODE` | none | Password for other devices (required when `HOST` is not local) |
| `TIMEOUT_MS` | `180000` | Kill a CLI call after this long |
| `CHAR_BUDGET` | `24000` | How much chat history each AI gets |
| `DATA_DIR` | `./data` | Where chats, uploads and memory are stored |

Windows PowerShell example: `$env:USER_NAME="Thong"; node server.js`

## How it works
1. The browser posts your message to `POST /api/chats/:id/send`.
2. Depending on the mode, a **moderator** AI returns a plan like `{"plan": ["gpt"]}`.
3. Each planned AI's CLI runs headless in an empty temp folder (attachments copied in), with the chat history and shared memory on stdin.
4. Output is parsed line by line (JSON events) and streamed to the browser as it arrives.

## Files
- `adapters.js`: one entry per AI (flags, models, output parser). Edit here if a CLI changes.
- `server.js`: orchestrator, storage and HTTP API.
- `public/index.html`: the chat app.
- `specs/`: Spec Kit specs (001 first version, 002 chat app).
- `test/`: end-to-end test with mock CLIs (`npm test`, macOS/Linux).
