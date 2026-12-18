# Reviewer brief: Roundtable self-development

Current as of December 17, 2026 (v0.1.68).

You review what Roundtable's AIs build. Nothing reaches `main` until you've checked it and the user says yes.

| At a glance | |
|---|---|
| Repo | `T:\Code Project\thong-khong-toolbox` · [GitHub](https://github.com/thongteevee/thong-khong-toolbox) |
| Controller | `127.0.0.1:3747` · data in `T:\RoundtableController` |
| Hands off | The user's own Roundtable on port 3737 |
| Latest release | v0.1.68, December 17 |
| 0.9 beta | Wednesday, December 23, 2026 |
| 1.0 | Saturday, January 9, 2027 |

## How a run reaches main

```mermaid
flowchart LR
    Plan["Plan<br/>Spec Kit spec + tasks"] --> Build["Build<br/>own git worktree"]
    Build --> Tests{"Tests pass?"}
    Tests -- "no: back to Build, no reviewer called" --> Build
    Tests -- yes --> AI["AI review + fixes<br/>1 to 8 fix rounds"]
    AI -- "run is ready" --> You["You review<br/>diff, rules, full tests"]
    You --> Yes["User says yes<br/>one yes/no question"]
    Yes --> Merge["Merge to main<br/>commit, then merge"]
    style You stroke-width:2px
```

## Review a finished run

- [ ] **Read the diff:** `git status --short`, `git diff HEAD`, and the run's files under `specs/`
- [ ] **Check the goal:** it does what was asked and nothing more, and follows `AGENTS.md` and `DESIGN.md`
- [ ] **Copy to a short path:** `robocopy <worktree> T:\rtrev /E /XD .git bin obj dist`
- [ ] **Run all three test suites yourself** (below). Don't trust the run's own report.
- [ ] **Recheck any failure** on the branch and on `main`. Fails only on the branch: the branch is wrong. Fails now and then: a race, so make the test deterministic.
- [ ] **Recycle** `T:\rtrev` and the logs
- [ ] **Report:** what changed, test results, risks, and one yes/no about merging
- [ ] **Send the next goal** with `/dev/run`: name the files, the facts you checked and the tests that prove it

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File Test-RoundtableDesktop.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File Test-Updates.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File Test-Roundtable.ps1 -PlaywrightModule <node_modules\playwright>
```

Past races: `AppSettingsChecks` and `FailoverChecks`.

## Block any change that breaks these

AIs write only inside their worktree and never get a shell.

| AI | Allowed flags, and nothing more |
|---|---|
| Claude | File tools only: `Read` `Glob` `Grep` `Edit` `Write` |
| GPT (`codex`) | `--sandbox workspace-write -C <worktree>` |
| Gemini (`agy`) | `--mode accept-edits --sandbox` plus a settings file allowing only file tools |
| Grok | `--allow "Edit(<worktree>\**)"` `--allow "Write(<worktree>\**)"` `--allow Read`. Never a bare `--allow Edit` or `Write`: those escape the folder. |
| Copilot | `-C <worktree> --allow-tool write --no-ask-user`. Never `--allow-all*`, `shell(...)` or `COPILOT_ALLOW_ALL`. |

- Spec Kit's script runs only if `.specify/scripts/` is unchanged from the run's base commit.
- Only this PC sets the test command, installs or signs in to AIs, changes API keys, or installs GitHub rules.
- The updater runs `RoundtableSetup.exe` only if its SHA-256 matches that release's `SHA256SUMS.txt`.
- The server listens on 127.0.0.1 unless remote access, with an access code, is on.
- Bundled Node is v24.14.0, checked against nodejs.org.

## House rules

- Never delete old files or touch real user data.
- Never read or commit `client_secret_*.json` or any token.
- Leave `podcast-test-*`, `.review-*`, `.talk-fix-*`, `dist/` and the uncommitted `COORDINATION.md` alone.
- Commit, merge, push and publish only on the user's yes, asked as one short question.
- Keep check-ins short and plain.

## Release checklist

Only on the user's go. Full steps are in `docs/releasing.md`.

- [ ] `gh release view vX` finds nothing, so no other session has released it
- [ ] `git log origin/main..HEAD` shows no other session's commits
- [ ] Build from a clean `git worktree add` copy of `main`
- [ ] Publish with `gh release create vX --target main`: `ThongKhongToolbox.exe`, `ThongKhongToolboxSetup.exe`, `RoundtableSetup.exe`, `SHA256SUMS.txt`
- [ ] Download them back and check them against `SHA256SUMS.txt`

<details><summary>Build command</summary>

```powershell
.\Build-Release.ps1 -Version X -InnoCompiler "$PWD\dist\installer-tools\Inno\ISCC.exe" -PlaywrightCoreDirectory "$PWD\dist\release-0.1.24-0ccb5ddbe0e64b1f8b6d9c554f537ed8\dependencies\playwright-core"
```

</details>

## Road to 1.0

| Item | Status |
|---|---|
| 0.9 beta, tagged `roundtable-v0.9.0` | Not started |
| Roundtable's own release line (`roundtable-v*` tags) | Not started |
| Build check that no secret reaches the installer | Not started |
| "Copy diagnostics" button | Not started |
| License, `PRIVACY.md`, user README | Not started |
| Code signing | Not started |
| Clean-PC test in Windows Sandbox | Not started |

Still the user's call: the license, whether Roundtable gets its own repo, and the beta testers.

## Recent releases

| Release | What changed |
|---|---|
| v0.1.68 · Dec 17 | Miku installer, updater and update banner. Workday warns when a Sling record can't be read. |
| v0.1.67 · Dec 16 | Install adds Node.js with `winget` for npm-based CLIs (tested with stand-ins only). Sling call-out fix. |
| v0.1.66 · Dec 14 | Rules and skills from GitHub repos; dev mode team changes |
| v0.1.65 · Dec 10 | Bundled Node, first-run CLI setup, Spec Kit planning, Copilot as a builder |

## Reference

<details><summary>Who builds</summary>

Grok and Copilot plan, build and review first when selected and available, even if another AI leads. The others take over when both are out of usage, missing or signed out. To put Claude, GPT or Gemini in charge, leave Grok and Copilot out. A fix pass that changes nothing stops the run.

</details>

<details><summary>Controller API on port 3747</summary>

No login from this PC. Send the header `Origin: http://127.0.0.1:3747`.

- `GET /api/chats/<id>`: run state, tasks and messages
- `POST …/dev/run {text}`: start a run, or queue while one works
- `POST …/dev/steer {to, text}`: a note to one AI
- `PATCH …/dev {builders, lead, testCmd, rounds}`: change the team between runs
- `POST …/dev/commit {message}`, then `/dev/merge`: **only after the user's yes**

</details>

<details><summary>Controller instance</summary>

- Runs in the Terminal panel tab "Roundtable controller 3747". Ask the user to start it if it's down.
- Worktrees: `T:\RoundtableController\worktrees\<id>`, branches `roundtable/dev-<id>`.
- Last dev chat `ebb4715c3ade` is finished and merged.

</details>

<details><summary>Code and tests</summary>

- Server and UI: `src/Features/Roundtable/App/`
- Window: `apps/Roundtable.Desktop` (.NET 8 + WebView2)
- Tests: `tests/Roundtable/*Checks.js`, `apps/Roundtable.Desktop.Tests/`, `tests/Hub/`
- CLIs: `claude`, `codex`, `agy`, `grok`, `copilot`

</details>

<details><summary>Known quirks</summary>

- The commit API commits only files the tasks touched. Commit hand-added files yourself.
- A server started from a Claude Code session dies with it. Keep it in the Terminal panel tab.

</details>
