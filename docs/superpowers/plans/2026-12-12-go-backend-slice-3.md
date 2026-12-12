# Go backend slice 3: tabs survive a restart (#200) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kill the Go daemon and start it again. Every tab is still on the roster with its thread, and the next message resumes its conversation. A tab that hits a usage limit retries once on the next key Node lends.

**Architecture:** This adds a disk-backed tab index (`adapters/store`) behind a new `app.TabIndex` port. `Tabs` writes to it at the moments Node does (created, resumable, resume cleared) and rebuilds itself from it on boot (`Tabs.Restore`). Self-healing for three CLI failures moves into `Tabs`: usage limit → new key, session id collision, and a stale resume.

**Tech Stack:** Go 1.27, standard library. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-12-go-backend-design.md`. Builds on slices 1–2 under `backend/`.

## Global Constraints

- The index is `<BENCH_HOME>/sessions.json`, so `~/.bench-go/sessions.json` by default. Never write `~/.bench`.
- **Same format as Node's** (`src/daemon/store.ts`): a JSON array of records, written with 2-space indent and a trailing newline. Field names follow `SessionRecord` (`store.ts:24-118`). At cutover (slice 11) Go reads Node's file, so:
  - Fields Go doesn't model (`spend`, `nudged`, `context`, `answeredBy`, `runtimeSessionId`, `pendingDispatch`, `pendingImages`, `clearCount`, anything new) must survive a Go read–modify–write unchanged.
  - Records missing a required field (`id`, `label`, `project`, `worktree`, `reportsDir`, `model`) are kept in the file untouched, even though Go doesn't restore them. This intentionally differs from Node, which drops them on its next write.
- Writes are atomic (temp file `sessions.json.<pid>.<n>.tmp`, then rename) and serialised (one change at a time). An index that can't be parsed is a `CorruptIndex` error: every write refuses, and the daemon refuses to start, printing the path. Never overwrite what couldn't be read (`store.ts:140-155`, `index.ts:~163`).
- Don't touch `src/`. Don't run `pnpm install`. Commit, but don't push: the opener pushes.

## Review Focus

1. Two writes in quick succession (a tab created while another tab's turn ends) both land, with no lost update. Test it in Task 1 with 50 concurrent `MarkResumable`/`Put` calls.
2. A Node-written record with fields Go doesn't know round-trips through a Go write unchanged. Test it in Task 1.
3. A restored tab whose worktree was deleted shows `crashed` / `worktree is gone` and refuses messages. It doesn't spawn `claude` in a missing directory. Test it in Task 2.
4. A tab created but never prompted restores with `resumable` false, and its first message uses `--session-id`, not `--resume`. (`--resume` on a conversation that doesn't exist kills the CLI.) Test it in Task 2.
5. A self-heal retry (usage limit, collision, stale resume) happens at most once per message. A second identical failure ends `crashed` instead of looping. Test it in Task 3.

---

### Task 1: Tab index adapter

**Files:** Create `backend/internal/adapters/store/store.go`. Test: `store_test.go`.

**Interfaces (produces):**
- `domain.TabRecord{ ID, Label, Role, Project, Worktree, Branch, ReportsDir, Model, CreatedBy, ReasoningEffort string; Port int; CreatedAt time.Time; Resumable, Isolated, Broadcast bool }`
- `app.TabIndex interface{ All() ([]domain.TabRecord, error); Put(domain.TabRecord) error; MarkResumable(id string) error; ClearResume(id string) error; Remove(id string) error }`, declared in `app/ports.go`.
- `store.New(home string) *Store` and `store.CorruptIndex{ Path, Detail string }` (an error).
- JSON mapping, per `store.ts`:
  - `isolated` is written always. On read, absent means true.
  - `resumable` is written only when true.
  - `broadcast` is written only when true.
  - `createdBy` is null when empty.
  - `createdAt` is RFC3339 with ms, UTC.
  - `port` is 0.
  - `role` is omitted when empty.
- Preserving unknown data: hold each record as `map[string]json.RawMessage`. Known fields are decoded from it and encoded back into it, and everything else is left as it was. Records failing the required-field check stay in the array untouched, and `All()` skips them.

- [ ] Step 1: Tests:
  - A missing file gives `All()` an empty slice.
  - `Put` then `All` round-trips every field.
  - `Put` of an existing id replaces it in place, keeping the array order.
  - `MarkResumable` sets `"resumable": true`, and `ClearResume` removes the key.
  - `Remove` drops the record.
  - The written file is `json.MarshalIndent(..., "", "  ")` plus `"\n"`.
  - `TestNodeRecordRoundTrip`: a fixture record with `spend`, `nudged`, `runtimeSessionId`, `pendingDispatch` and an unknown `futureField`, plus one record missing `worktree`. After `MarkResumable` on the first, both records are still there and every unknown key is byte-equal after re-decoding.
  - A garbage file makes `All()` return `*CorruptIndex`, and `Put` returns it too without changing the file.
  - 50 goroutines doing `Put` with distinct ids end with 50 records (Review Focus 1).
  - No `*.tmp` files are left behind.
- [ ] Step 2: Implement, run `go test -race ./internal/adapters/store/`, expect PASS, and commit `feat(go): tab index on disk`.

### Task 2: Tabs write the index and restore from it

**Files:** Modify `backend/internal/app/tabs.go` and `app/ports.go`. Test: `app/tabs_restore_test.go`.

**Interfaces:**
- Consumes `app.TabIndex`.
- Adds to `TabsDeps`: `Index TabIndex`, `Exists func(path string) bool`, and `LatestTurn func(reportsDir string) int`. LatestTurn returns the highest all-digit subdirectory name under `reportsDir`, or 0. Match Node's `latestTurn`; find it with `grep -rn "function latestTurn" src/daemon`.
- Produces `(*Tabs) Restore() error`: returns the index's error unchanged (`CorruptIndex` included), and calls `Changed()` once at the end.

Behaviour:
- **Open:** once provisioning succeeds (worktree, bootstrap, reports dir), `Index.Put` the record before setting `awaiting_decision`/`ready`. A Put failure gives `provisioning_failed` / `"saving the tab: <err>"`. Node puts at the same point (`registry.ts:1679-1690`).
- **First turn end:** the first time `t.ended` flips to true (a turn ended, errored or not), call `Index.MarkResumable(id)`. A failure goes to `Warn` and doesn't change the status.
- **Restore,** for each record (`registry.ts:895-960`):
  - `turn = LatestTurn(reportsDir)`.
  - `ended = rec.Resumable || len(thread) > 0`.
  - `Status`/`Detail`:
    - worktree missing gives `crashed` / `worktree is gone`;
    - a non-Claude model (`!domain.IsClaudeModel`) gives `crashed` / `not in the Go daemon yet`;
    - otherwise `awaiting_decision` / `ready`.
  - `StartedAt=nil`, no process.
  - Restored tabs keep the index's order.
- **Send** refuses (`ErrNotRunning`) on a tab whose detail is `worktree is gone` or `not in the Go daemon yet`. Otherwise a restored tab revives exactly like a crashed one does today: a new process, with `Resume = t.ended`.

- [ ] Step 1: Tests (fake index, fake fs funcs):
  - Open success calls Put once, with branch, worktree and reportsDir filled in.
  - A Put error gives `provisioning_failed`.
  - The first `turn-end` calls MarkResumable once, and the second `turn-end` doesn't call it again.
  - Restore with three records (ready, worktree gone, `devin-x` model) gives those three statuses, and Changed is called once.
  - On a restored ready tab with `LatestTurn=4`, Send frames `Turn 5` and starts with `Resume=true` when the record was resumable.
  - A record with `Resumable=false` and an empty thread gives a first Send with `Resume=false` (Review Focus 4).
  - Send to a worktree-gone tab gives `ErrNotRunning`, and the runner is never started (Review Focus 3).
  - Restore that gets `CorruptIndex` returns it, with no tabs added.
- [ ] Step 2: Implement, run `go test -race ./internal/app/`, expect PASS, and commit `feat(go): tabs persist and restore`.

### Task 3: Self-healing — next key, id collision, stale resume

**Files:** Modify `backend/internal/app/tabs.go`. Test: `app/tabs_heal_test.go`.

**Interfaces:** no new ports. Track the last framed prompt per tab (`t.lastFramed string`) and `t.healed bool`. `healed` resets on each new `Send`.

Behaviour:
- **Usage limit** (an error `turn-end` where `IsUsageLimit(subtype+" "+text)`) on a tab whose credential ID is non-empty:
  1. `ReportExhausted(old.ID, text)`.
  2. `next := Creds.Borrow()`.
  3. If `!t.healed && next.ID != "" && next.ID != old.ID`: set healed, stop and detach the process, start a new one (`Resume=true`, because a turn ended), resend `t.lastFramed`, and set `working` / `retrying with another credential`.
  4. Otherwise `crashed` / `usage limit: …`, as today. This matches Node's rotate-and-retry (`registry.ts:1300-1340`), where Node is still the one rotating.
- **Session id collision:** an `exit` where `!spec.Resume` and stderr matches `(?i)already in use`. Mark `ended`, call `MarkResumable`, and if `!t.healed` and a turn is pending, set healed, restart with `Resume=true` and resend `t.lastFramed`, with `working` / `resuming after a session id collision`. With nothing pending, it's `awaiting_decision` / `resumed after a session id collision` (`registry.ts:1242-1266`).
- **Stale resume:** an `exit` where `spec.Resume` and stderr matches `(?i)no conversation found with session id`. Set `ended=false` and call `Index.ClearResume`. If `!t.healed` and a turn is pending, set healed, restart with `Resume=false` and resend, with `working` / `starting a new conversation` (`registry.ts:1268-1280`).
- Anything else, or a second failure after healing, gives `crashed` as today (Review Focus 5).

- [ ] Step 1: Tests (fake runner records each spec's `Resume` and the env credential; a fake creds lends `k1`, then `k2`):
  - Usage limit on `k1` gives `ReportExhausted("k1",…)`, a second process with `k2` env and `Resume=true`, the same framed text resent, and the status `working`. Then a normal turn-end gives `awaiting_decision`.
  - Usage limit when Borrow returns `k1` again gives `crashed`, with no restart.
  - Two usage limits in a row in one message give exactly one retry, then `crashed`.
  - `exit` with stderr `Session ID … is already in use` on a non-resume spec gives a restart with `Resume=true`, MarkResumable called, and the text resent.
  - `exit` with `No conversation found with session ID x` on a resume spec gives `ClearResume` called and a restart with `Resume=false`.
- [ ] Step 2: Implement, run `go test -race ./...`, expect PASS, and commit `feat(go): heal usage limits, id collisions and stale resumes`.

### Task 4: Wiring and the real restart check

**Files:** Modify `backend/cmd/bench-go/main.go` (and its test, if any).

- `main` builds `store.New(cfg.Home)`, wires `Index`, `Exists` (`os.Stat` succeeds) and `LatestTurn` (a small fs helper in the `store` package, or in an `adapters/fsx` package if it fits better). It calls `tabs.Restore()` **before** listening. On `CorruptIndex` it exits 1 with `bench-go: the tab index at <path> could not be read: <detail>. Not starting, so nothing overwrites it.`

- [ ] Step 1: Run `go vet ./... && go test -race ./...` and expect PASS.
- [ ] Step 2: Real check, on a temp `BENCH_HOME` and a throwaway repo, as in slice 2's check (`BENCH_PROJECTS_ROOT=/tmp/…`, `model:"haiku"`):
  1. Open a tab and send `Remember the word kiwi. Reply with exactly: pong`. Wait for `pong`.
  2. `kill -TERM` the daemon. Check that no `claude` is left for that tab id.
  3. Start the daemon again on the same home. `/events` (or `/api/roster`) shows the tab `awaiting_decision` / `ready`, and `/thread` still has both entries.
  4. Send `What word did I ask you to remember? Reply with just the word.` The reply is `kiwi`, and `ps` shows `--resume <id>`.
  5. Write garbage to `sessions.json` and start the daemon: it exits 1 with the message above, and the file is unchanged.
  6. Clean up the worktree and the temp dirs. Node on 7420 should still answer.
- [ ] Step 3: Commit `feat(go): restore tabs on boot`, and report. Don't push: the opener pushes and opens the PR into `go` (`Closes #200`).
