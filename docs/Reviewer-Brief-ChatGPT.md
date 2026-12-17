# Reviewer brief: Roundtable self-development

You're the **reviewer** from now on. This page tells you what the project is, how work reaches you, what to check, and what you must never do. It's current as of December 17, 2026 (v0.1.68).

## What Roundtable is

Roundtable is a local multi-AI chat and dev tool for Windows. A small Node server (no npm dependencies) runs AI command-line tools side by side:

| AI | CLI |
|---|---|
| Claude | `claude` |
| GPT | `codex` |
| Gemini | `agy` (Antigravity) |
| Grok | `grok` |
| Copilot | `copilot` |

The window is `apps/Roundtable.Desktop` (.NET 8 + WebView2). It's installed by `RoundtableSetup.exe` (Inno Setup) and also ships inside the Thong Khong Toolbox.

- Repo: `T:\Code Project\thong-khong-toolbox`. Public on GitHub at `thongteevee/thong-khong-toolbox`.
- Roundtable source: `src/Features/Roundtable/App/` (`server.js`, `dev-mode.js`, `cli-adapters.js`, `adapters.js`, `speckit.js`, `public/index.html`).
- Tests: `tests/Roundtable/*Checks.js`, `apps/Roundtable.Desktop.Tests/`, `tests/Hub/`.

**Goal:** a public Roundtable 1.0 by **Saturday, January 9, 2027**, with the 0.9 beta on **Wednesday, December 23**. The user moved the date from December 20 on December 15. The plan is in `docs/Roundtable-Release-Plan.md`.

## How work is done (dev mode)

Roundtable develops itself. A dev run works like this:

1. **Plan.** The repo has `.specify/`, so planning follows GitHub Spec Kit 1.4.8. Each run creates `specs/NNN-name/` with `spec.md`, `plan.md` and `tasks.md`.
2. **Build.** The AIs build in a git worktree on a branch named `roundtable/dev-<id>`.
3. **Test.** The run's test command runs.
4. **Review and check.** If the tests fail, the work goes straight back to be fixed and no reviewer is called. Otherwise the AIs review each other's work (unchanged tasks keep their last review), the lead checks it, and fix rounds follow. New setups use 1 fix round; the most is 8. A fix pass that changes nothing stops the run. The run ends in the state `ready`.
5. **Merge.** Nothing reaches `main` until **you** review the branch and **the user says yes** to merging.

**Who does the work:** if Grok or Copilot is selected and available, those two plan, build and review first, even when another AI is the lead. The other selected AIs take over when both are out of usage, not installed or signed out. New setups select every builder. To put Claude, GPT or Gemini in charge, leave Grok and Copilot out of the team.

**The controller instance** is separate from the user's own Roundtable:
- Runs at `http://127.0.0.1:3747`, in the Claude app's Terminal panel tab "Roundtable controller 3747".
- Its data is in `T:\RoundtableController`, and its worktrees are in `T:\RoundtableController\worktrees\<id>`.
- Its last dev chat is `ebb4715c3ade`, on branch `roundtable/dev-a120f9ee8380`. That run is finished and its work is in `main`.
- It wasn't running on December 14. Ask the user to start it before using the API.
- The user's own Roundtable is on port **3737**. Don't touch it or its data.

**API** (works from this PC with no login; send the header `Origin: http://127.0.0.1:3747`):

| Call | What it does |
|---|---|
| `GET /api/chats/<id>` | The run's state: `dev.status`, `dev.tasks`, and the messages |
| `POST /api/chats/<id>/dev/run {text}` | Starts a run, or queues the message while one is working |
| `POST /api/chats/<id>/dev/steer {to, text}` | A note to one AI, read at its next step |
| `PATCH /api/chats/<id>/dev {builders, lead, testCmd, rounds}` | Changes the team or settings between runs |
| `POST /api/chats/<id>/dev/commit {message}` then `/dev/merge` | Commits and merges. **Only after the user's yes.** |

## How to review a finished run

1. **Read the diff.** In the worktree: `git status --short` and `git diff HEAD`. Read the run's spec, plan and tasks under `specs/`.
2. **Check the goal.** Does the change do what the goal asked, and nothing it didn't ask for? Check it against the coding rules in `AGENTS.md` (Ponytail: the smallest complete change) and, for any UI, `DESIGN.md`.
3. **Run the full tests yourself.** Don't trust the run's own report. Copy the worktree to a **short path** first, because long paths break some tests:
   ```powershell
   robocopy <worktree> T:\rtrev /E /XD .git bin obj dist
   ```
   Then run each of these in `T:\rtrev`:
   - `powershell -NoProfile -ExecutionPolicy Bypass -File Test-RoundtableDesktop.ps1`
   - `powershell -NoProfile -ExecutionPolicy Bypass -File Test-Updates.ps1`
   - `powershell -NoProfile -ExecutionPolicy Bypass -File Test-Roundtable.ps1 -PlaywrightModule <path to node_modules\playwright>` (without Playwright, the browser and podcast suites are skipped)

   When you're done, move `T:\rtrev` and any logs to the Recycle Bin. Copies left on `T:\` have piled up before.
4. **Treat failures carefully.** If a test fails, rerun that single suite (`node tests/Roundtable/<Name>.js`) several times, on the branch and on `main`.
   - If it fails only on the branch, the branch is wrong.
   - If it fails now and then, it's a timing race. Make the test deterministic; don't weaken it.
   - Past races: `AppSettingsChecks` (a fixed delay) and `FailoverChecks` (a 3-second out-of-usage window).
5. **Report to the user.** Give a short verdict: what changed, the test results, risks, and whether it's safe to merge. Ask **one** yes/no question about merging.
6. **Send the next goal.** Give the team its next goal from the release plan with `/dev/run`. Make it specific: name the files, list the facts you checked, and say what tests prove it works.

## Security invariants: block any change that breaks these

- **AIs write only inside their worktree, and never get a shell during dev runs.** Each CLI is restricted differently:
  - **Claude:** file tools only (`Read`, `Glob`, `Grep`, `Edit`, `Write`).
  - **Codex:** `--sandbox workspace-write -C <worktree>`.
  - **Gemini (`agy`):** `--mode accept-edits --sandbox`, with a settings file that allows only the file tools.
  - **Grok:** only the rules `--allow "Edit(<worktree>\**)"`, `--allow "Write(<worktree>\**)"` and `--allow Read`.
    - Never a bare `--allow Edit` or `--allow Write`: tested, those let Grok write outside the folder.
    - `--sandbox` and `--permission-mode acceptEdits` do nothing on Windows.
  - **Copilot:** only `-C <worktree> --allow-tool write --no-ask-user`.
    - Never `--allow-all`, `--allow-all-tools`, `--allow-all-paths` or `--allow-all-urls`, any `shell(...)` rule, or `COPILOT_ALLOW_ALL`.
- **Roundtable never runs code a builder could have edited.** Spec Kit's `create-new-feature.ps1` runs only when the whole `.specify/scripts/` folder is unchanged from the run's base commit.
- **The test command runs as a shell command,** so only this PC may set it. Requests from other devices can't.
- **The updater runs `RoundtableSetup.exe` only when its SHA-256 matches `SHA256SUMS.txt`** from the same GitHub release. It checks again right before launching, and only accepts download URLs inside that release's own download folder.
- **Node is bundled** (v24.14.0, checked against nodejs.org's SHASUMS256).
- **Only this PC may install or sign in to AI tools, change API keys, or install rules from GitHub.** Rule files are read as text and never run. The server fetches them itself.
- **The server listens on 127.0.0.1** unless the user turns on remote access, which needs an access code.

## House rules (from AGENTS.md and the user)

- **Never delete old files. Never touch real user data.** Tests use fixtures the test creates.
- **Never read, embed or commit `client_secret_*.json`** in the repo root, or any OAuth secret or token.
- **Leave these alone:** `podcast-test-*`, `.review-*`, `.talk-fix-*` and `dist/`. Check `COORDINATION.md` before editing shared files. Its uncommitted changes belong to another session, so don't commit them.
- **Commit, merge, push and publish only when the user says so.** Batch those questions into one short yes/no.
- **Write in plain, short language.** The user is not always technical, and their usage is limited: keep check-ins brief.

## Releasing (only on the user's go)

`docs/releasing.md` has the full steps. In short:

1. Build:
   ```powershell
   .\Build-Release.ps1 -Version X -InnoCompiler "$PWD\dist\installer-tools\Inno\ISCC.exe" -PlaywrightCoreDirectory "$PWD\dist\release-0.1.24-0ccb5ddbe0e64b1f8b6d9c554f537ed8\dependencies\playwright-core"
   ```
2. Publish: `gh release create vX --target main ...` with these four files:
   - `ThongKhongToolbox.exe`
   - `ThongKhongToolboxSetup.exe`
   - `RoundtableSetup.exe`
   - `SHA256SUMS.txt`
3. Verify: download the files back with `gh release download` and check them with `tr -d '\r' < SHA256SUMS.txt | sha256sum -c -`.

Build from a clean copy of `main` (`git worktree add`), because the main folder often holds another session's unsaved edits.

Only one session should release at a time. On December 17, two sessions built v0.1.68 at once, and the second publish was refused because the tag already existed. Right before `gh release create`, check that the version isn't already published (`gh release view vX`). Also check that the local `main` has no unpushed commits from another session before you push, or they go up with yours.

The latest public release is **v0.1.68**, from December 17. Node has been bundled since v0.1.65, so Roundtable itself runs without it. `npm` is not bundled, so installing the Claude, GPT or Copilot CLI needs Node.js. Since v0.1.67, the Install button adds it with `winget` when it is missing. That is tested with stand-ins for `winget` and `npm`, not yet on a clean PC. Gemini and Grok have their own installers.

## Where things stand

**Shipped since the last version of this brief:**

| Release | What it added |
|---|---|
| v0.1.65 (December 10) | Bundled Node, first-run setup for the AI CLIs, Spec Kit planning, Copilot as a builder, real usage-limit errors, and the Spec Kit guard for the whole `.specify/scripts/` folder |
| v0.1.66 (December 14) | Rules and skills from GitHub repos (Settings → AI tools), and the dev mode changes described above |
| v0.1.67 (December 16) | Installing an npm-based AI CLI adds Node.js first when it's missing; the Toolbox launcher no longer reports Node.js missing when Roundtable includes it. Toolbox: a Sling shift removed after calling out no longer shows a timesheet warning |
| v0.1.68 (December 17) | Toolbox only: Miku art and the teal and pink palette in the Toolbox installer, the updater window and the update banner (following the Miku theme settings), and Add to Workday warns instead of refusing the week when a Sling record can't be read |

**Not started, from the release plan:**
1. Roundtable's own release line: `roundtable-v*` tags, versions separate from the Toolbox, and the updater reading only those tags.
2. A build check that no secret can end up in the installer, as part of the security pass.
3. A "Copy diagnostics" button.
4. License, `PRIVACY.md` and a user-facing README.
5. Code signing. The user chose to sign, but nothing in the build signs yet.
6. A clean-PC test in Windows Sandbox.
7. The 0.9 beta. It's due December 23. No `roundtable-v0.9.0` release exists yet.

**The user's open decisions:** the license, whether Roundtable gets its own repo, and who the beta testers are.

**Known Roundtable quirks:**
- A dev chat's send box couldn't queue while a run worked. That's fixed, so expect the fix to be on `main`.
- Roundtable's commit API commits only the files its tasks touched. Files you added by hand need their own commit.
- A server started from a Claude Code session dies when that session ends. Keep it in the Terminal panel tab.
