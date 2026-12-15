# Roundtable 1.0: public release plan (target: December 20, 2026)

Roundtable builds the work in dev mode. Claude Code plans, reviews each branch, runs the full tests and asks before merge, push or release.

## Where it stands (December 14, v0.1.66)

**Done:**
- Standalone `Roundtable.exe` and `RoundtableSetup.exe`, its own installer look, a daily update check and a verified updater (SHA256SUMS).
- Bundled Node.js and first-run setup for the AI CLIs.
- Dev mode with per-AI sub-chats, a message queue, Spec Kit planning, and Grok and Copilot as builders.
- Context compaction, API keys encrypted with DPAPI, and rules and skills from GitHub repos.

**Still missing for a stranger:**

| Gap | Why it matters |
|---|---|
| Shares the Toolbox's releases and version numbers | The updater reads Toolbox releases. The desktop app's version is the Toolbox's version. A public app needs its own versions and release notes. |
| Unsigned exe | Windows SmartScreen shows "Windows protected your PC". Many testers will stop there. |
| No license | The repo is public, but with no license nobody may legally reuse it. |
| No Roundtable privacy note or README for users | People need to know what leaves their PC: only what their own AI CLIs send. |
| No easy way to report a problem | Testers need a one-click way to copy their logs. |
| Never tested on a clean PC | Every test so far ran on the developer's PC, with everything already installed. |

**The December 20 date is at risk.** The 0.9 beta is due December 14 and isn't released yet. Items 4, 6 and 8 to 11 haven't been started, and nothing in the build signs the exe yet. The user decides whether to keep the date, cut scope or move it.

**Suggested order for what's left:** the license decision and the signing identity check first, because both wait on the user. Then 4 (release line), 5 (secret check), 6 (diagnostics), 8 (privacy note and README), 9 (clean-PC test), 11 (uninstall), and last 10 (beta).

## Week 1: independent and safe (December 7 to 12)

Each item is one Roundtable dev run, then a review and a merge.

1. **Bundle Node.js. (Done, v0.1.65.)** Ship a pinned portable `node.exe` in the installer and run the server with it. A Node already on the PC is ignored. Only `node.exe` is bundled, not `npm`, so installing Claude, GPT or Copilot needs Node.js on the PC. After v0.1.66, the Install button adds it with `winget` when it is missing. Still to check on a clean PC (item 9).
2. **First-run setup. (Done, v0.1.65.)** On first open, find each AI CLI. Show installed or not installed, and signed in or not. Give one install command and one sign-in step per CLI. Roundtable works with any one AI.
3. **Grok as a dev builder. (Done.)** It uses only folder-scoped `--allow Edit(<worktree>\**)` / `Write(...)` rules, with tests. Since v0.1.66, Grok and Copilot build first when they're selected.
4. **Its own release line. (Not started.)** Tags `roundtable-v1.0.0` and up. `Build-Release.ps1 -Product Roundtable`. The updater only reads `roundtable-v*` releases. The Toolbox keeps bundling Roundtable as it does now.
5. **Security pass. (One check left.)** In place: the first four below. Still to do: the secret check in the build.
   - the server listens on 127.0.0.1 unless the user turns on remote access;
   - remote access needs the access code;
   - each CLI's write scope stays inside the worktree;
   - the test command can only be set from this PC;
   - the installer never packs a secret (`client_secret_*`, tokens). Add a build check for this.
6. **Diagnostics. (Not started.)** A "Copy diagnostics" button that copies the version, which CLIs it found and the last log lines, with keys and paths masked. Logs rotate at a size cap.

## Week 2: polished and tested (December 13 to 17)

7. **Code signing. (Waiting on the user.)** Azure Trusted Signing (about $10 a month) or an OV certificate. The user chose to sign. It needs identity checks that take days, and the build has no signing step yet. Without it, the README shows how to get past SmartScreen.
8. **License, privacy note and README. (Not started.)** Write a user-facing README with screenshots, a short GIF, system requirements and FAQ. Add `PRIVACY.md`: chats stay on the PC, and prompts go only to the AI services the user signs in to. Each user uses their own AI accounts under those providers' terms.
9. **Clean-PC test. (Not started.)** Install in Windows Sandbox, with no Node and no CLIs: first-run setup, one AI, a chat, then an update from the previous build. Add this as a repeatable script.
10. **Beta. (Due December 14, not released yet.)** Release `roundtable-v0.9.0` to 3 to 5 testers. Use an issue template for bug reports that asks for the diagnostics text. Fix what they hit.
11. **Uninstall. (Not started.)** Ask whether to keep chats, with keep as the default. Never delete user data silently.

## Release (December 18 to 20, if the date holds)

- **December 18:** feature freeze. Only bug fixes after this.
- **December 19:** run every test suite, repeat the clean-PC test, check the release download against SHA256SUMS, and update from 0.9 to 1.0.
- **December 20:** publish `roundtable-v1.0.0`.

## Decisions only the user can make

- **Date:** keep December 20, cut scope, or move it.
- **License:** MIT (anyone can use it), source-available, or all rights reserved.
- **Code signing:** the user chose to sign. Open: which service, and starting the identity check.
- **Repo:** keep Roundtable in `thong-khong-toolbox`, or move it to its own public repo. Its own repo is cleaner for strangers, and the history must be checked for secrets first.
- **Testers:** who the 3 to 5 beta testers are.
