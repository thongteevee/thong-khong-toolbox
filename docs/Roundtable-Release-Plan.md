# Roundtable 1.0: public release plan (target: Saturday, December 20, 2026)

Roundtable builds the work in dev mode. Claude Code plans, reviews each branch, runs the full tests and asks before merge, push or release.

## Where it stands (December 6)

Done: standalone `Roundtable.exe` and `RoundtableSetup.exe`, its own installer look, a daily update check, a verified updater (SHA256SUMS), context compaction, dev mode with per-AI sub-chats and a message queue, and API keys encrypted with DPAPI.

What a stranger can't do yet:

| Gap | Why it matters |
|---|---|
| Node.js must be installed first | Setup only warns. Most people stop there. |
| No first-run setup for the AI CLIs | Roundtable needs at least one of `claude`, `codex`, `agy` or `grok`, installed and signed in. Nothing walks a new user through it. |
| Shares the Toolbox's releases and version numbers | The updater reads Toolbox releases. The desktop app's version is the Toolbox's version. A public app needs its own versions and release notes. |
| Unsigned exe | Windows SmartScreen shows "Windows protected your PC". Many testers will stop there. |
| No license | The repo is public, but with no license nobody may legally reuse it. |
| No Roundtable privacy note or README for users | People need to know what leaves their PC: only what their own AI CLIs send. |
| No easy way to report a problem | Testers need a one-click way to copy their logs. |
| Never tested on a clean PC | Every test so far ran on the developer's PC, with everything already installed. |

## Week 1: independent and safe (December 7 to 12)

Each item is one Roundtable dev run, then a review and a merge.

1. **Bundle Node.js.** Ship a pinned portable `node.exe` in the installer and run the server with it. A Node already on the PC is ignored.
2. **First-run setup.** On first open, find each AI CLI. Show installed or not installed, and signed in or not. Give one install command and one sign-in step per CLI. Roundtable works with any one AI.
3. **Grok as a dev builder.** Use only folder-scoped `--allow Edit(<worktree>\**)` / `Write(...)` rules, and add tests. Already specified in the dev chat queue.
4. **Its own release line.** Tags `roundtable-v1.0.0` and up. `Build-Release.ps1 -Product Roundtable`. The updater only reads `roundtable-v*` releases. The Toolbox keeps bundling Roundtable as it does now.
5. **Security pass.** Check that:
   - the server listens on 127.0.0.1 unless the user turns on remote access;
   - remote access needs the access code;
   - each CLI's write scope stays inside the worktree;
   - the test command can only be set from this PC;
   - the installer never packs a secret (`client_secret_*`, tokens). Add a build check for this.
6. **Diagnostics.** A "Copy diagnostics" button that copies the version, which CLIs it found and the last log lines, with keys and paths masked. Logs rotate at a size cap.

## Week 2: polished and tested (December 13 to 17)

7. **Code signing.** Azure Trusted Signing (about $10 a month) or an OV certificate. This is the user's decision, and it needs identity checks that take days, so start December 7. Without it, the README shows how to get past SmartScreen.
8. **License, privacy note and README.** Write a user-facing README with screenshots, a short GIF, system requirements and FAQ. Add `PRIVACY.md`: chats stay on the PC, and prompts go only to the AI services the user signs in to. Each user uses their own AI accounts under those providers' terms.
9. **Clean-PC test.** Install in Windows Sandbox, with no Node and no CLIs: first-run setup, one AI, a chat, then an update from the previous build. Add this as a repeatable script.
10. **Beta on Sunday, December 14.** Release `roundtable-v0.9.0` to 3 to 5 testers. Use an issue template for bug reports that asks for the diagnostics text. Fix what they hit.
11. **Uninstall.** Ask whether to keep chats, with keep as the default. Never delete user data silently.

## Release (December 18 to 20)

- **December 18:** feature freeze. Only bug fixes after this.
- **December 19:** run every test suite, repeat the clean-PC test, check the release download against SHA256SUMS, and update from 0.9 to 1.0.
- **December 20:** publish `roundtable-v1.0.0`.

## Decisions only the user can make

- **License:** MIT (anyone can use it), source-available, or all rights reserved.
- **Code signing:** pay for it, or ship unsigned with SmartScreen instructions.
- **Repo:** keep Roundtable in `thong-khong-toolbox`, or move it to its own public repo. Its own repo is cleaner for strangers, and the history must be checked for secrets first.
- **Testers:** who the 3 to 5 beta testers are.
