# Feature Specification: CPU-Process Architecture for AI Roundtable

**Feature Branch**: `005-cpu-process-architecture`
**Created**: 2026-12-04
**Status**: Core kernel implemented (`process-scheduler.js`); ready for `server.js` integration after active side-chat work lands.

## Concept Mapping (OS Process Model → AI Roundtable)

| OS / CPU Concept | Roundtable Equivalent | Details |
|---|---|---|
| **Process Control Block (PCB)** | `scheduler.spawn(...)` entry | Tracks `pid`, `ppid`, `kind`, `priority`, `state`, `resource` (`chatId`, `provider`, `model`), `metrics` (`cpuMs`, `waitMs`, tokens), `signal` (`AbortController`), and `exit` (`code`, `reason`). |
| **Priority Rings** | `PRIORITY` (`REALTIME=0`, `FOREGROUND=1`, `SIDE=2`, `BACKGROUND=3`) | Live WebRTC calls (`voice`) and interactive turns (`turn`/`debate`) preempt background housekeeping (`memory`, `topic`, `quota`). |
| **Process States** | `READY` → `RUNNING` → `BLOCKED` → `ZOMBIE` → `TERMINATED` | Queued side chats wait in `READY`; side chats waiting for a busy main chat wait in `BLOCKED` (`waitReason: 'parent_busy'`); finished processes keep bounded exit history for `ps()`. |
| **Per-Chat Lock (Critical Section)** | Single `FOREGROUND` process per `chatId` | Attempting a second foreground `turn`/`debate` on the same `chatId` is rejected (`409`), while `SIDE` children run concurrently up to `maxSide`. |
| **`fork()` + Sandboxed `exec()`** | Side chat branch + `runCLI` temp-dir spawn | Each `side` process inherits settings/context snapshot (`splitAt`) and spawns `cli` child processes in an isolated temp folder with `ppid` linkage. |
| **IPC Pipe (`waitpid` / wakeup)** | `deliverIpc(pid, fn)` | Instead of blind polling timers, a finished `side` process blocks only if its parent chat has an active `FOREGROUND` process and delivers its report immediately when the parent transitions out of `RUNNING`. |
| **Signals (`SIGTERM` / `SIGINT`)** | `scheduler.kill(pid, reason)` / `shutdown()` | Aborting a process cancels its `AbortController`, cascades to attached children (`ppid === pid`), and moves aborted side processes directly to `TERMINATED` so they never deliver stale reports. |
| **Process Table (`ps` / `htop`)** | `scheduler.ps()` (`GET /api/processes`) | Exposes live + recent process state, hierarchy, wait reasons, and timing to the UI/diagnostics without exposing prompt contents. |

## Integration Plan (`server.js`, once free)
1. Replace separate `running`, `sessions`, `calls`, `autoSide`, `pendingSide`, `memoryJobs`, and `backgroundQueue` coordination with one `createScheduler()` instance.
2. Wrap `runTurn`, `runSession`, `openLiveCall`, `runSideChat`, `runCLI`, `rememberAutomatically`, `refreshTopic`, and `refreshQuotas` as scheduled tasks.
3. Expose `GET /api/processes` returning `scheduler.ps()` so the UI can show active turns, queued/blocked side chats, and background housekeeping.
