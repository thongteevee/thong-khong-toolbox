# AI Roundtable launcher

Requested 2026-12-03. Toolbox becomes the launcher for AI Roundtable (repo `Multi-AI-Ochestra`), the way Steam launches a game: Toolbox ships the app, installs and updates it, and starts it in its own window.

## User journey

Open **Roundtable** (Home tile, sidebar, Ctrl+4). See whether it is ready, which requirements are met, and press **Launch**. First launch installs it, starts the local server and opens the Roundtable window. Later launches start it (or just open the window if it is already running). **Stop** shuts it down.

## Required behavior

- The app ships inside `ThongKhongToolbox.exe` as the `Roundtable.App.zip` resource, so the installer and the portable EXE both carry it without installer changes.
- Install extracts into a new versioned folder `Roundtable\app-<sha256 prefix>` through a staging folder, then records it in `current.txt`. It never overwrites or deletes existing folders, and rejects zip entries that escape the target.
- User data (`Roundtable\data`: chats, uploads, projects, memory) is passed to the server as `DATA_DIR` and is never touched by install, update or repair.
- The server binds to `127.0.0.1` only. Toolbox detects an already-running server instead of starting a second one.
- Requirements check finds Node.js and the `claude`, `codex`, `agy` commands (PATH, npm shims, `%USERPROFILE%\.local\bin`) and links install help for missing ones.
- The Roundtable window opens with Edge in app mode with its own profile; without Edge, the default browser.
- Stop calls the server's local-only `/api/shutdown` (which aborts running AI processes), then ends the server process tree if Toolbox started it.
- Closing Toolbox leaves Roundtable running (launcher model) unless the user opts in to stop it.

## Verification

- `RoundtableLauncher` compiled with C# 5 and exercised end to end (install, reinstall to same folder, requirements, start, already-running detection, stop) against the real Roundtable server.
- `RoundtableView` compile-checked in C# 5. Navigation checks updated for the third Home app and Ctrl+4.
- Still to verify on Windows: full `Build.ps1` build, `Test-Updates.ps1` navigation checks, visual pass of the page in both themes.
