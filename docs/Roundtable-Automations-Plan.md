# Roundtable as a CPU: architecture and automations plan

Status: proposal, 2026-12-04. Nothing here is built yet except where marked **(exists)**.

## 1. The model: Roundtable runs work the way a CPU runs processes

| CPU / OS idea | Roundtable equivalent |
|---|---|
| **Cores** | The AI providers: Claude, GPT (Codex), Gemini (Antigravity). Each runs one call at a time per request. |
| **Thermal throttling** | Rate limits. The 5-hour and weekly windows **(exists, usage bars)** tell the scheduler when a core is hot: a provider above ~90% gets only urgent work. |
| **Process** | One *run*: a chat turn, a debate, or an automation job. It has a state: ready, running, waiting (for a provider or a timer), blocked (needs your approval), done, failed. |
| **Process control block** | The chat file **(exists)** plus a small run record: job id, priority, budget used, next step. |
| **Program counter** | Which speaker is next and which step of the job is next (the moderator's plan **(exists)**). |
| **Threads / fork–join** | Side chats. Fork = split off or an AI opening one **(exists)**; join = Report back **(exists)**. |
| **Scheduler and run queue** | One queue in the server. Priority order: 1) you are typing or waiting, 2) the chat on screen, 3) side chats, 4) scheduled jobs. Lower priorities never take a core that a higher one is waiting for. |
| **Time slice** | A per-run budget: max calls, max minutes, max tokens. When it runs out the run stops and reports what it has. |
| **Preemption / interrupt** | Your new message pauses background work on the same core and goes first. Debates already accept interrupts **(exists)**. |
| **Timer interrupt** | Schedules ("every weekday at 8:00"). A missed run (PC off) runs once at the next start, like anacron, and says it was late. |
| **I/O interrupt** | An event that wakes a job: a new email matching a rule, a price crossing a threshold. |
| **System calls** | Tools a run may use: web search and fetch, read email, read a linked folder **(exists, read-only)**. Each job lists the syscalls it may make; everything is read-only unless you approve a write. |
| **Privilege levels** | Ring 0 (needs your click): sending, buying, deleting, trading. Ring 3 (allowed in background): reading and summarizing. Automations run in ring 3 only. |
| **Memory hierarchy** | Registers = the prompt being sent; cache = recent transcript (already trimmed to a budget **(exists)**); RAM = shared memory facts **(exists)**; disk = projects and knowledge files **(exists)**. Swap = summarizing old turns when a long job's context overflows. |
| **IPC** | Report messages between chats **(exists)**, and job outputs that feed another job (for example, an email digest feeding a "what should I do today" job). |
| **Kernel / watchdog** | The Roundtable server: owns the queue, kills runs that exceed their budget or hang, writes the usage ledger **(exists)** and a run log. |

Why this shape: it keeps three AIs busy without tripping their limits, keeps your live chat responsive while background jobs run, and makes every automated step visible, limited, and stoppable.

## 2. Automations

### What a job is
- **Name, schedule, and quiet hours.** Daily at a time, weekdays, every N hours, or "when an event happens".
- **Prompt template.** It can include `{today}`, `{last_result}` and the job's data.
- **Mode.** One answer, panel (several AIs, then a synthesis), or debate with a verdict.
- **AIs and models.** Which providers may take the job.
- **Syscalls.** Which tools it may use, for example web search plus read-only Gmail.
- **Budget.** Calls, minutes and tokens per run, and a monthly cap.
- **Output.** A chat thread under an "Automations" project, an optional Windows notification, and an optional "only notify if something changed or crossed a threshold" rule.
- **History.** Every run is kept, so a job can compare today with yesterday.

### Example jobs
1. **Morning email digest.** At 7:30 on weekdays, read new mail since the last run (read-only), group it into needs-reply, deadlines and FYI, and draft replies as text. It never sends.
2. **Flight watch.** Twice a day, check prices for a route and dates you set, keep the history, and notify you only when a price drops below your target or hits a new low. It never books.
3. **Stock desk.** Every trading day after the close:
   - **Inputs:** each AI gets the same facts for each ticker you list: price, news, and earnings dates.
   - **Debate:** a timed debate: Claude argues the bull case, GPT the bear case, Gemini moderates.
   - **Verdict:** a structured result for each ticker: Buy / Hold / Sell, confidence, key reasons, and the strongest dissent.
   - **Journal:** each verdict goes into a paper journal. A weekly job scores past verdicts against what happened, so you can see which AI is actually right.
   - **Limits:** analysis only. No brokerage connection and no orders. Every result is labeled as AI opinion, not financial advice.

### Data sources (syscalls)
- **Web search and fetch.** Claude Code and Codex have their own web tools, which Roundtable switches off today. Automations would turn them on only for jobs that list them. This is the simplest way to get flight and market data without new accounts.
- **Gmail (read-only).** Toolbox already signs in to Google for Calendar. Adding `gmail.readonly` to your own OAuth client works for personal use while the app is in testing mode. Publishing it to other people would need Google's review for a restricted scope. The token stays encrypted with DPAPI, like Calendar.
- **Market and flight APIs.** Optional later, with an API key you supply in Settings, for more reliable numbers than web pages.

### Keeping it running
- Roundtable must be running for timers to fire. Two options:
  - **(a) Tray mode:** Toolbox starts Roundtable at sign-in and keeps it in the tray.
  - **(b) Windows Task Scheduler:** a task that starts Toolbox headless, as `--run-job <id>`, at the scheduled time.
- Start with (a). Add (b) for jobs that must run while Toolbox is closed.
- **Missed runs** catch up once at the next start.

### Safety rules (built into the kernel, not left to prompts)
- Background runs are read-only. Sending email, booking, buying, trading and deleting are never automated. At most, a job prepares a draft you approve.
- Budgets are enforced by the server. A job that hits its cap stops and reports.
- A global **Pause all automations** switch, and a per-job pause.
- Every run is logged: what it read, which AIs it used, the cost, and the result.
- Secrets never go into prompts or chat files.

## 3. Build phases
1. **Kernel and scheduler.**
   - **Kernel:** a run queue with priorities, per-run budgets, throttling from the usage bars, and a run log.
   - **Scheduler:** `data/jobs.json`, a one-minute tick, and missed-run catch-up.
   - **Page:** an Automations page with the job list, next run, Run now, Pause, and history.
   - **Templates:** one job type, "scheduled prompt" (no syscalls).
2. **Syscalls: web search and fetch** for jobs that opt in, with a domain allowlist. Templates: flight watch and the stock desk (debate, structured verdict, journal and weekly scoring).
3. **Notifications:** Windows toast from Toolbox, notify-on-change rules, and tray mode with start at sign-in.
4. **Gmail read-only:** connector and the morning digest template.
5. **Events as interrupts:** jobs triggered by new mail or by thresholds, not only by the clock.

Each phase ships with fake-AI tests, like the current suites.

## 4. Decisions needed from you
- **Start mode:** tray mode first, or Task Scheduler first?
- **Gmail:** read-only Gmail through your own Google OAuth client. OK?
- **Stock desk:** which tickers, and is the debate after market close the right time?
- **Spend limit:** a default monthly limit per job, for example 60 AI calls.

## 5. Dev mode: Roundtable builds Roundtable (priority 1, IN PROGRESS 2026-12-04)
The flow Claude and Gemini use on this repo, inside the app: parallel AIs, file claims, waiting on turns, cross-review.

**Built (uncommitted):**
- `App/dev-mode.js` + routes in `server.js`: `POST /api/dev` creates a git worktree on branch `roundtable/dev-<id>` under
  `data/worktrees/`; `POST /api/chats/:id/dev/run|stop|commit|discard`, `GET .../dev/diff`, `PATCH .../dev`.
- Run = plan (lead, read-only, JSON tasks with owner + files, no file in two tasks) → build (all owners at once, write access
  to the worktree only) → test (your command) → review (a different AI, VERDICT APPROVE/CHANGES) → fix rounds → summary.
  "@Name:" lines become notes passed to that AI. Unclaimed changed files are flagged. A canary warns if your own checkout
  changed during a run. Commit goes to the session branch only; nothing is merged or pushed.
- `adapters.js`: `write`/`workdir` → Claude Edit/Write tools + acceptEdits (no shell), Codex `workspace-write -C`,
  agy `--mode accept-edits --sandbox`. `runCLI` takes `workdir`, `write`, `timeoutMs`.
- `tests/Roundtable/DevModeChecks.js`: passes (plan, parallel build, test, review, fix, commit, stop, discard).
- UI in `public/index.html` (patched, syntax OK, NOT yet browser-checked): sidebar "Build with AIs · dev mode", setup modal,
  sticky task board (status, waiting-for, tasks, last test, merge hint), diff viewer, commit/discard, `who:'dev'` notes.

**Done (2026-12-04, later):**
- Task kinds + track record: the planner tags each task with a kind (ui, server, tests, docs, refactor, bugfix, research,
  other). After a run reaches the summary, one line per task goes to `data/dev-record.jsonl`
  {ai, kind, firstPass, approved, testsOk, fixRounds, picked, repo}; `dev.record` holds the per AI + kind summary.
  The lead's plan prompt (lead mode) and every bid (claim mode) include the record.
- Claim mode (`pick: 'claim'`): lead writes tasks without owners; every AI bids read-only and in parallel
  ({"claims":[{task, confidence, why}]}); the server assigns: highest confidence, ties to the better record, one task per
  AI while one is free; unclaimed tasks go to the free AI with the best record for that kind. Posts a `dev:'claim'` note.
- Only Claude, GPT and Gemini can be on a dev team (`DEV_BUILDERS`): their write modes are limited to the worktree.
- UI redesign (one design system, line icons, stage track on the dev board, track record table with bars).
- DevModeChecks covers claim mode, the record file and assignment tie-breaks. All Roundtable suites pass.

**Done (2026-12-04, evening):**
- AI failover (section 6), in chats, live sessions and dev mode. `FailoverChecks.js` covers it.
- Automations page (`public/automations.js`): job list, editor (schedule, mode, time limit, monthly cap), Run now,
  on/off, delete (keeps chat and log), Pause all, recent runs with links to results. Sidebar: "Automations".
- Gemini note 3: no empty group headers in the history list; side chats of side chats show, indented per level.
- `Test-Roundtable.ps1` runs every JS suite after the C# checks. BrowserChecks and PodcastChecks need
  `-PlaywrightModule <node_modules\playwright>` (or `ROUNDTABLE_PLAYWRIGHT`); without it they are skipped. `-SkipJs` skips all.
- Rounder corners: radius tokens 16/10px, pills fully round.

**Next (in order):**
1. Wire Gemini's staged handoffs (Grok, Copilot, 6 more CLIs, API keys, tools panel). Before that: verify each CLI's real
   flags, and keep them off dev teams until their write mode is proven to stay inside the worktree.
2. Automations phase 2: web search and fetch syscalls with a domain allowlist; flight watch and stock desk templates.

## 6. AI failover in long sessions (priority 2, BUILT 2026-12-04, uncommitted)
When an AI hits its limit (5-hour/week window, or a rate-limit error) mid-session, the others take over its seat and the
moderator role, with the full chat as context, and the role chart is redrawn.

**How it works (`App/failover.js`):**
- **Out:** a call fails with a limit error ("usage limit", "rate limit", 429, RESOURCE_EXHAUSTED, ...), or a quota window is at
  100% and not reset. The reset time comes from the error ("try again in 2 hours", "resets 3pm", a Unix time); otherwise one hour.
  A successful call clears the mark.
- **Chats:** an out AI has no seat. If it fails mid-turn, the next free AI at the table takes its seat ("Gemini takes Claude's
  seat"); an @mention of an out AI goes to another. Notes: "Claude is out of its usage limit until 3:10 PM; GPT takes over as
  moderator", and "Claude is back from its usage limit." If every AI is out, the turn says so and calls nothing.
- **Live sessions:** each loop checks the table. When someone leaves or comes back, the moderator redraws the roles for who is
  there (`redrawRoles`, fallback: keep roles, hand the empty role over), and the UI appends a "Roles redrawn" chart. A debate
  that drops to one AI ends early with a wrap-up.
- **Dev mode:** `callSwap` hands planning, a task, a review or a fix to another builder, with a `dev:'failover'` note. The task
  owner (and the track record) is whoever did the work.
- **Automations** wait when every AI is hot or out.
- **UI:** `/api/usage` returns `out`; the seat gets a dashed border and "out · 3:10 PM", the usage row says "out until 3:10 PM",
  a failed limit reply offers "Ask GPT instead".

Original plan:
- Detect: error text/quota windows ≥100% → mark the AI "out until <reset>" in `quotaState`.
- Seats: skip it in speaker selection; if it was the moderator (`moderator.id`), promote the next available AI.
- Roles: ask the new moderator to reassign roles for the remaining AIs; post a note "Claude is out until 3:10 PM; GPT
  takes over as moderator". Bring it back automatically after reset.
- Context already lives in the chat file, so the replacement reads the same transcript and attachments.
