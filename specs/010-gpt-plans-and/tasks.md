# Tasks for first-run AI setup and the Spec Kit script guard

**Input** [Feature specification](spec.md) and [implementation plan](plan.md).

## Phase 1 — Independent implementation and fixture tests

- [x] T001 [P] [US1] GPT (ui) — Build the read-only five-CLI guide and fresh status route in `src/Features/Roundtable/App/cli-setup.js`, `src/Features/Roundtable/App/server.js` and `src/Features/Roundtable/App/public/index.html`. Verify discovery, manual-only steps and each single-provider chat in `tests/Roundtable/FirstRunSetupChecks.js`, cover first open, refresh and Settings in `tests/Roundtable/BrowserChecks.js`, and seed the returning profile in `tests/Roundtable/PodcastChecks.js`.
- [x] T002 [P] [US2] Gemini (bugfix) — Verify the entire scripts subtree against the recorded base before launch in `src/Features/Roundtable/App/speckit.js`. Extend `tests/Roundtable/SpecKitGuardChecks.js` with isolated Git fixtures for helper-only changes, nested additions, tracked changes, clean controls, failed verification and dev-mode fallback.

## Phase 2 — Review

After both owners finish their fixture checks, Claude briefly reviews both changes. The build tasks have disjoint files and no dependency on one another.
