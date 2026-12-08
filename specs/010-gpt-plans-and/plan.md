# Implementation plan for first-run AI setup and the Spec Kit script guard

**Branch** `roundtable/dev-a120f9ee8380` · **Date** 2026-12-07 · **Specification** [spec.md](spec.md)

## Summary

Implement two independent changes. GPT owns the first-run guide, status service and setup tests. Gemini owns the guard and its regression suite. Each change can be built and verified on its own. Claude's brief review follows the builds.

## Technical context

Roundtable serves its browser and desktop WebView2 UI from the same Node.js 18+ application. The UI already has an app Settings drawer, a local storage wrapper and a separate AI tools management panel. The server already discovers CLI binaries and checks sign-in. Dev mode uses Git and invokes the Spec Kit PowerShell entry script after verification. Both changes use existing dependencies.

## Constitution check

The design passes the pre-design and post-design checks. Setup presents manual commands and uses bounded, noninteractive status checks at normal privilege. The guard reads the base and worktree before authorizing execution. Neither feature performs cleanup, drive optimization or elevation. Discovery, presentation and guard policy stay independently testable. Fixture runs record and preserve a new unique directory with synthetic data and repositories.

## Project structure and ownership

| Owner | Production files relative to repository root | Test files relative to repository root |
| --- | --- | --- |
| GPT | `src/Features/Roundtable/App/server.js`, `src/Features/Roundtable/App/cli-setup.js`, `src/Features/Roundtable/App/public/index.html` | `tests/Roundtable/FirstRunSetupChecks.js` (new), `tests/Roundtable/BrowserChecks.js`, `tests/Roundtable/PodcastChecks.js` |
| Gemini | `src/Features/Roundtable/App/speckit.js` | `tests/Roundtable/SpecKitGuardChecks.js` |

Feature documents are [spec.md](spec.md), [plan.md](plan.md) and [tasks.md](tasks.md) under `specs/010-gpt-plans-and/`.

## Design and verification

### US1 — First-run setup

1. Add read-only `GET /api/setup` returning `{tools, ready}`. Each row contains `id`, `name`, `command`, `installed`, `signIn`, `installCommand` and `signInStep`. Use the fixed IDs `claude, gpt, gemini, grok, copilot` in that order. Take discovery and instructions from `getToolsStatus` and the CLI catalogue. Use the existing sign-in hints where launching a CLI needs an additional prompt, including Copilot's `/login`.
2. Extract the existing CLI probe from `checkSignIn` so setup can call it independently of the API-mode shortcut and the filtered participant list. Preserve the existing health response and chat behavior. Map true, false and inconclusive outcomes to `signed-in`, `signed-out` and `unconfirmed`. Use `not-checked` for missing binaries. Use the discovered executable location consistently for probes and chat availability, including tools discovered outside the server's inherited PATH. Return only the listed public fields. Probe installed tools concurrently with existing timeouts. Compute readiness with any installed, confirmed row.
3. Add an **AI setup** pane separate from the existing one-click management controls. Open it after normal startup when the existing store lacks `rt.cliSetupSeen.v1`. Set the marker when the pane is shown. Opening that pane from either entry point or clicking **Check again** requests fresh status. Give a loading state, prevent overlapping refreshes, and permit retry after failure. Refresh participant metadata after discovery so newly installed optional tools can be selected. Preserve the user's existing choices. Use the drawer's existing close and keyboard behavior.
4. In the new Node fixture suite, exercise the status contract and ordinary single-provider chat path with fake executables or injected checks for each sole provider. Cover zero ready, saved API configuration, signed-out and inconclusive results, a manual fixture state change, and command instructions. Assert that setup only performs discovery/status operations. In BrowserChecks exercise the first open, refresh, close, reload and Settings paths with deterministic responses. Seed the seen marker in the unrelated PodcastChecks browser fixture before navigation so its controls remain accessible.

### US2 — Spec Kit script integrity

1. Keep `verifyScript(worktree, base)` and its `{ok, reason}` contract. Retain the base-entry existence check. Replace both hard-coded file pathspecs with a recursive check rooted at `.specify/scripts/`. Compare tracked contents against the supplied base, inspect staged and unstaged changes, and include untracked and ignored additions. Use argument-array Git calls. Treat missing evidence or command errors as rejection. Supply a concise reason identifying the changed path or the subtree that could not be verified.
2. Preserve the existing guarded `createFeature` path and the dev-mode skip message. Update existing assertions for the new reasons. Extend the isolated suite with an unchanged tree, a changed Python helper, nested and ignored additions, a staged change, deletion, rename, a later committed change, a missing base entry, a failed base lookup and an unrelated edit. Check the normal dev-run fallback for a helper-only change using an inert fixture and an execution counter or output-folder assertion.

### Fixture boundaries and delivery

Write the fixture checks first and run them against their intended entry points. Allocate a unique test root exclusively, record it, and preserve it. Point child data, home, app-data, Git configuration, browser profile and temp paths there. Use a controlled executable search path, synthetic credentials and fake provider commands. The guard tests create their own Git history and worktrees. Use local fixture services only. Read production source solely to load or copy the code under test. Keep the implementation phase focused on the two suites and affected browser checks.

No shared implementation prerequisite or schema migration is required. Both owners can start together and finish with their respective fixture checks. Review the guide's manual-only behavior and the guard's base comparison before integration.
