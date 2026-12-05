# Roundtable: path to a native Windows app

Goal: move Roundtable, one safe step at a time, from "Node server + Edge window" to a native Windows app that feels like the Claude desktop app. Every step ships on its own, keeps chats and settings, and can be undone.

## Decisions (from the user, 2026-12-05)

- **Roundtable becomes its own app** with its own window and taskbar icon, like Claude desktop. The Toolbox installs, updates and launches it, the way Steam launches a game, but has little or no control over it once it's running. The Toolbox launcher page shrinks to Install / Update / Launch and a status line.
- **Two versions stay, like ChatGPT and Claude:**
  - The **desktop app** is Roundtable.exe.
  - The **browser version** is any browser on this PC or the phone, at the same address.
  - Both use the same server and the same chats, so a chat started in one shows up in the other.
  - The web UI stays the single UI. Desktop-only features (tray, close behavior, native dialogs) appear only when `window.chrome.webview` exists. Everything else works the same in both.
  - The Toolbox Launch button opens the desktop app, and "Open in browser" stays available.
  - Every backend move in Phase 3 keeps serving the browser version.
- **What closing the window does is a Roundtable setting:** hide to tray and keep running, or quit.
- **WebView2 is approved.** Use Microsoft's WebView2 package from nuget.org.
- **Plan on .NET 8.** The new Roundtable app is a new project, so it can start on .NET 8 right away without touching the Toolbox. The Toolbox moves to .NET 8 later, in its own release.

## Where it is today

- **Toolbox:** WPF on .NET Framework 4.8, compiled by `Build.ps1` with the csc.exe built into Windows. That compiler only knows C# 5. There's no .csproj and no NuGet.
- **Roundtable backend:** Node, about 4,300 lines across `server.js`, `dev-mode.js`, the adapters, the scheduler, etc. It has 39 HTTP routes, and replies stream as NDJSON. It runs the AI CLIs as child processes.
- **Roundtable UI:** HTML and JS in `public/`, about 3,400 lines. It needs Markdown, code blocks, math, charts and voice.
- **Window:** `RoundtableLauncher.OpenWindow` opens Edge in `--app` mode with its own profile.
- **Toolbox ↔ Roundtable:** `RoundtableHostBridge` is an authenticated loopback RPC. It handles CLI install and login, and the folder picker.
- **Phone access:** the HTTP server plus an access code. Whatever replaces the backend must still serve the phone.
- **Node stays on the PC regardless:** Claude Code, Codex, Copilot and Kilo are npm packages. Dropping Node from Roundtable makes it easier to maintain, but users don't install less.

## The model: Claude desktop

Claude desktop is a native shell around a web UI. Chat UIs (Markdown, code, math, charts, streaming) are far easier to build in HTML than in WPF. So the plan is:

1. **Native shell first.** This gives most of the "real app" feel for little work.
2. **Backend moves to C# a module at a time.** The old Node backend keeps answering every route that hasn't moved yet (strangler pattern).
3. **Native WPF screens only where they clearly beat HTML,** such as settings and the usage panel. Chat stays web, like Claude desktop.

## Phase 0: groundwork (no user-visible change)

- **Decide the C# toolchain.** Recommended: move the Toolbox to an SDK-style project on **.NET 8**, built with `dotnet publish`. That unlocks modern C#, NuGet (WebView2, System.Text.Json), and Kestrel, an HTTP server that can serve the phone without admin rights.
  - The other choice is to stay on .NET Framework 4.8 + C# 5. WebView2 still works there if its DLLs are vendored. But a C# backend would then need a hand-written TcpListener HTTP server, because `HttpListener` needs an admin `netsh urlacl` entry to listen beyond localhost.
  - The .NET 8 move touches the whole Toolbox (Sling, WinOpt, the updater). Do it as its own release, with all of `Test-*.ps1` passing.
- **Freeze the API contract.** Write `docs/roundtable-api.md`: every route, its request and response JSON, the stream event shapes, and which routes are only allowed from this PC.
- **Contract tests.** Make the server tests take a base URL, so the same tests run against the Node backend and the C# backend.
- **One data format.** Both backends read and write the same files under `%LOCALAPPDATA%\ThongKhongToolbox\Roundtable\data`. Add a lock file so two backends never run on the same data at once. Never delete or migrate user data in place.

## Phase 1: native window (biggest win, smallest risk)

- Create **Roundtable.exe**, a separate .NET 8 WPF app with a WebView2 window that loads the same local URL. It starts and stops its own Node server, which takes over from the Toolbox.
- The Toolbox ships Roundtable.exe in its bundle, installs it to `%LOCALAPPDATA%\ThongKhongToolbox\Roundtable\app-<version>` the same way as today, and launches it. Old app folders are kept, and the data folder is untouched.
- What this adds:
  - Its own taskbar icon and jump list.
  - A tray icon that keeps Roundtable running, with Windows notifications when an AI finishes or an automation runs.
  - A global hotkey to open it.
  - Real Windows dialogs for files and folders.
  - Microphone permission handled in code through `PermissionRequested`, so the `ClearMicrophoneBlock` workaround is no longer needed.
- A JS ↔ C# bridge through `WebView2.CoreWebView2.PostWebMessageAsJson` replaces the loopback host bridge for this PC. The phone keeps using HTTP.
- Fallback: if the WebView2 runtime is missing (rare on Windows 11), keep opening Edge or the default browser.
- Ship. Users see a proper app window, and nothing else changes.

## Phase 2: Toolbox owns the edges

- Starting, stopping and restarting the server, and showing its health in the tray.
- CLI install and login. Most of this is already in `RoundtableHostBridge`.
- **API keys stored with DPAPI**: the open item in the handoff, since keys are currently plaintext JSON.
- Settings for the update channel and the phone access code in a native settings screen.

## Phase 3: backend to C#, one module at a time

- A C# server takes the port. Routes it has ported it answers itself; everything else it forwards to Node on a private port. The UI and the phone see no difference.
- Move order, from most independent to most central. After each step, the contract tests pass against both backends, and it ships.
  1. Usage and quota readers (`quota-reader.js`, `usage-metrics.js`), and the model catalog.
  2. API keys and app settings.
  3. Automations scheduler.
  4. CLI adapters, `runCLI` and the process scheduler: the core. Port the adapter table as data, with the same flags and the same tests (`GeminiAdapterChecks`, etc.).
  5. Chats, projects, search, uploads.
  6. Automatic memory and topic naming.
  7. Build with AIs (`dev-mode.js`).
  8. Podcast and live call.
- Keep each module's safety rules exactly as they are, and port their tests with them:
  - Routes that only this PC may use stay that way.
  - The AIs still edit only inside the worktree.
  - Reviews still need an explicit approve verdict.
- When no routes are left to forward, Node is no longer started for Roundtable. Its source stays in the repo, because old files are never deleted.

## Phase 4 (optional): native screens

- Rebuild in WPF only the screens that gain from it: settings, AI tools, usage, automations.
- The chat view stays WebView2 HTML.
- Any screen can stay web forever. That's fine: it's how Claude desktop works.

## Rules for every step

- Each phase is its own release, through `docs/releasing.md`, with `Test-Roundtable.ps1` and `Build.ps1` passing and a screenshot of any UI change.
- Users' chats, memory and settings survive every update. Nothing in the data folder is deleted or rewritten into a new format without a backup copy.
- A step can be turned off: keep the old window and Node routes until the new path has shipped and held up.

## First move

A Phase 1 spike:
- `src/Roundtable.Desktop`: a .NET 8 WPF project for Roundtable.exe, with a WebView2 window, a tray icon and the close-behavior setting.
- It starts the bundled Node server and opens it.
- `Build.ps1` publishes it into the Roundtable bundle, and the Toolbox's Launch button runs it, falling back to the Edge window if it's missing.

This needs the .NET 8 SDK on the build PC (`winget install Microsoft.DotNet.SDK.8`) and the Microsoft.Web.WebView2 package.
