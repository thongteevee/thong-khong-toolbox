# Feature specification for first-run AI setup and the Spec Kit script guard

**Feature branch** `roundtable/dev-a120f9ee8380`  
**Created** 2026-12-07  
**Status** Draft for implementation  
**Input** Roundtable release plan, Week 1 item 2, plus the dev-mode guard for the full Spec Kit scripts folder.

## User scenarios and testing

### US1 — Set up one AI and start chatting (P1)

A new user opens Roundtable, picks an AI, follows its instructions in their own terminal, and checks whether they can start chatting. A returning user can use the same guide from Settings after installing another AI or changing accounts.

**Independent test.** Open a fresh fixture profile with five missing tools. Make one fixture CLI available and signed in, refresh, then use that AI alone in a fixture chat.

1. Given a fresh profile, when Roundtable first opens, the guide appears automatically with five rows for `claude`, `codex`, `agy`, `grok` and `copilot`, including missing tools. Each row names the command, reports installation and sign-in separately, and shows one manual install command and one manual sign-in step.
2. Given a missing CLI, its row says “Not installed” and explains that sign-in was not checked. For an installed CLI the row shows “Signed in”, “Signed out” or “Sign-in unconfirmed” according to the available evidence. An API key saved for use through Roundtable's API mode is insufficient evidence of CLI sign-in.
3. Given an external installation or sign-in, when the user chooses **Check again**, the guide refreshes both statuses without a restart. A failed check for one tool leaves the other results usable. A failed request offers a retry.
4. Given any one of the five is installed and signed in, the guide reports that the user can continue. They can reach ordinary chat and use that AI alone, including an optional AI selected in the existing seat controls. With zero ready, the guide explains that one is enough and can still be dismissed.
5. Given the guide has been shown, when the same profile opens Roundtable again it goes to its ordinary view. Opening **Settings → AI setup** returns to the same guide with fresh results. Opening, closing and refreshing the guide only display instructions or check status.

### US2 — Run Spec Kit with scripts matching the run's base (P1)

A developer starts a build expecting the planning scripts and their helpers to match the revision from which the build started. A mismatch should explain why Spec Kit planning was skipped while the ordinary planning path remains available.

**Independent test.** In a new fixture Git repository, compare a clean scripts tree and a tree with only the Markdown helper changed against the same recorded base. Only the clean tree authorizes the feature script.

1. Given an unchanged scripts tree containing the entry script in the base, verification passes. Changes solely outside the scripts subtree do not affect that result.
2. Given a file anywhere under `.specify/scripts/` differs from the base, including `powershell/markdown_sections.py`, verification rejects it. This covers edits, additions, deletions, renames and extra untracked files, including ignored files, regardless of nesting or extension. Staging a change or committing it after the recorded base does not authorize it.
3. Given an unavailable base, missing base entry script or failed comparison, verification fails closed. On a guarded dev run with a mismatch, no feature script starts, no feature folder is created, and dev chat explains why it used ordinary planning.

## Requirements

- **FR-001** Show the same five-provider guide on first open and on demand from app Settings.
- **FR-002** Display each provider's install command and sign-in step as text. Only the user runs them. Setup must never start installation, updates, login windows or interactive authentication.
- **FR-003** Use existing discovery, provider instructions and noninteractive sign-in checks. Distinguish missing tools, confirmed results and inconclusive probes. Refresh on demand.
- **FR-004** Treat one ready provider as sufficient. Setup must preserve the user's provider selections.
- **FR-005** Verify the entire scripts subtree against the run's recorded base before executing the Spec Kit entry script. Keep the existing skip-and-explain behavior on rejection.
- **FR-006** Test both stories using isolated fixtures. All mutable repos, worktrees, profiles, credentials, logs and outputs must belong to that test run.

### Key entities and edge cases

A setup row describes one CLI and its current check result. The first-open marker belongs to the browser or WebView profile for this Roundtable origin. A guard decision belongs to one worktree and one recorded base commit. An unavailable CLI check can be retried independently of the profile marker. A clean working tree at a newer commit can still differ from the recorded base.

## Success criteria

- **SC-001** All five rows show both statuses and exactly two manual instructions on first open and from Settings.
- **SC-002** Each of the five single-provider fixture configurations yields a ready guide and permits ordinary chat with that one AI. Opening or rechecking setup causes zero install, update or login actions.
- **SC-003** One refresh reflects a fixture status change. A second open of the same profile skips the automatic guide, and Settings still opens it.
- **SC-004** The guard accepts the clean and unrelated-change fixtures. It rejects every in-scope mismatch fixture before execution, and the dev-mode fixture observes the explanation and fallback.

## Assumptions

First open means the first visit to this version of setup in a profile. An existing profile without the marker also sees it once. Users can dismiss setup before any AI is ready.
