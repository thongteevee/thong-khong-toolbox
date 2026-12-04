# Handoff: next chat works on the Toolbox as a whole (not AI Roundtable)

Written 2026-12-04 by Claude at the end of the Roundtable chat. The next chat focuses on the Toolbox app in general: the hub, Sling, WinOpt, Workday, updates, installer and theme. Roundtable is done for now. Leave it alone unless a Toolbox change breaks it.

## Repo and state

- Repo: `T:\Code Project\thong-khong-toolbox`, branch `main`, last commit `1de6a7f`, which is pushed to `github.com/thongteevee/thong-khong-toolbox`.
- A Windows desktop hub in C# and WPF on .NET Framework 4.8. Roundtable is a Node web app the hub launches.
- **Uncommitted Roundtable work from the last chat is in the working tree. Ask the user before committing it.**
  - Wiring for the extra AIs:
    - Grok, Copilot and Ollama in chats;
    - Settings → AI tools tab with one-click install, sign-in and API keys;
    - `/api/tools` and `/api/keys` routes, allowed from this PC only;
    - API-key mode;
    - `prompt.md` support for CLIs that take the prompt from a file.
  - A Claude usage check: one tiny Haiku call when there is no reading or the last one is over 30 minutes old.
  - A gear icon with the label "Settings", and a Host dropdown without the square box.
  - Updated Grok, Copilot and ExtraAdapters tests, plus a new `tests/Roundtable/ExtraAIsServerChecks.js`.
  - A note in `COORDINATION.md`.
  - `BrowserChecks.js` now expects one usage row per AI the server shows, instead of a fixed 3.
  - The full `Test-Roundtable.ps1` passes with this work: the C# checks and all 23 JS suites, including the browser ones.
- The installed app (`%LOCALAPPDATA%\ThongKhongToolbox\Roundtable\app-896f…`) is an **older build**. The user only sees source changes after a new build or release. That is why they still saw "Settings · instructions & memory".

## Rules that always apply

- `AGENTS.md`: **NEVER DELETE OLD FILES. NEVER TOUCH REAL USER DATA.**
  - Destructive tests run only on fixtures the same test created, in new unique folders.
  - Never run WinOpt cleanup or any cleaner against real locations.
- Never read, embed or commit the `client_secret_*.json` in the repo root, or any OAuth secrets or tokens. It is untracked; keep it that way.
- Commit or push only when the user asks. Branch first if the work is large.
- Coordinate with Gemini (and Codex) through `COORDINATION.md`. Check it before editing shared files. Gemini last worked on the CLI setup and host bridge (`RoundtableHostBridge.cs`); Codex last worked on Sling week shortcuts.
- The many untracked `podcast-test-*`, `.review-*` and `.talk-fix-*` folders and everything in `dist/` are test output. **Do not delete them.** Ask the user if they want them cleaned up or ignored.
- The user writes short, casual messages and likes rounder UI and fewer words on screen.

## Map of the Toolbox

- `src/Hub/`: the main window (`Toolbox.xaml`, `ToolboxWindow*.cs`, `Program.cs`) and its pieces:
  - navigation;
  - settings;
  - the Miku teal and pink theme (`ToolboxWindow.Theme.cs`; art credits in `docs/artist-permissions.md`);
  - the updater (`ToolboxUpdater.cs`, `ToolboxReleases.cs`, `UpdaterWindow.cs`);
  - hub accounts.
- `src/Features/Sling/`: Sling Shift Auto Apply.
  - Compares open shifts with Google Calendar and applies.
  - Has Timesheets (read-only) and Workday entry (`WorkdayEntry.cs`, `workday-entry.cjs`).
  - Docs: `docs/sling-chat-handoff.md`, `docs/sling-review-feedback.md`.
- `src/Features/WinOpt/`: read-only duplicate finder and storage info.
  - Cleanup is disabled on purpose; see the README and `docs/duplicate-discovery.md`.
  - `CleanupService.cs` and `NativeFiles.cs` write paths must stay disabled.
- `src/Integrations/GoogleCalendar/` and `src/Common/` (`Api.cs`, `LocalData.cs`).
- `installer/`: setup, User Agreement and Privacy Policy. `Build-Release.ps1` makes the installer and the portable EXE.
- Website docs live in the other repo (`T:\Code Project\thongkhong.me`): Toolbox page, privacy policy and terms. `docs/website-handoff.md` explains it.
- Plans:
  - `docs/roadmap.md`: Workday timesheets. Start read-only and only add submission after confirming the real flow.
  - `docs/winopt-research.md`, `docs/winopt-ui.md`.
  - `specs/`.

## Build and test

```powershell
.\Build.ps1
```
```powershell
.\Test-Sling.ps1
```
```powershell
.\Test-WinOpt.ps1
```
```powershell
.\Test-Updates.ps1
```
```powershell
.\Test-Roundtable.ps1 -PlaywrightModule "C:\Users\thong\hms-website-automation\node_modules\playwright"
```

All five passed at commit `1de6a7f`. Run the ones that cover what you change, and `Build.ps1` before saying something is done.

## Good first steps

1. Read `COORDINATION.md` and `git status`. Settle the uncommitted Roundtable work with the user: commit it or keep it.
2. Ask the user what Toolbox area they want first. Likely candidates:
   - getting a new build or release out so the installed app picks up recent changes;
   - Sling and Workday;
   - WinOpt UI;
   - hub polish and theme.
3. For UI changes, run the app and take a screenshot as proof. Don't ask the user to check.
