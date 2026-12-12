# Go backend slice 2: a Claude tab, one turn (#199) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the cockpit on `:7421`, the developer opens a Claude tab, sends it a message, and sees the reply appear in the thread.

**Architecture:** This adds tabs to the existing slice 1 skeleton. `domain` gains the tab lifecycle and the rules (label, slug, Claude-only model, roles). `app` gains `Tabs`, a service with the OpenTab / Send / Thread use cases behind new ports: `Worktrees`, `Runner`, `ThreadLog`, `Credentials`, `Projects`. The adapters implement those ports: `git`, `claude`, `threadlog`, `nodekeys` and `projects`. `httpapi` adds three routes. Tabs are held in memory only. Persisting them is slice 3.

**Tech Stack:** Go 1.27 (`~/.local/go/bin`), standard library, `coder/websocket` (already a dependency), and `golang.org/x/text` (new, for slugs only).

**Spec:** `docs/superpowers/specs/2026-12-12-go-backend-design.md` (on `go`)

## Global Constraints

- Every Node behaviour copied here is cited by file. Match its wire shapes and on-disk formats exactly. The cockpit and the Node `bench` CLI must not tell the difference.
- Never write `~/.bench`. The only thing Go reads there is `~/.bench/token`, read-only, for borrowing a key.
- Branch prefix `bench-go/`. Worktree path `<project>/.claude/worktrees/<slug>-<id8>`, the same scheme as Node (`src/daemon/worktree.ts:35-37`). Ids are UUIDs, so paths never collide with Node's.
- Reports and threads live with the project, as in Node: `<project>/.bench/reports/<id>/`, thread file `thread.jsonl` inside it.
- Don't touch `src/`. Don't run `pnpm install`.
- Out of scope (later slices): persisting tabs or restarting (3), stop/close/clear (4), reports and decisions (5), retrying on a new key after a usage limit (3), images and attachments, `review`, `dispatch`, held prompts, spend, activity lines, OpenRouter.

## Review Focus

1. If worktree creation fails (for example, the branch already exists, or the project isn't a git repo), the tab ends `provisioning_failed` with the git error in `detail`. It doesn't hang in `provisioning`. Test it in Task 3.
2. If the `claude` process exits mid-turn, the tab goes `crashed` with the last stderr line as `detail`, and the reply is never written as a success. Test it in Task 4.
3. If Node isn't running, or `~/.bench/token` is missing, the tab spawns with the inherited env untouched (the machine's own login). It isn't an error. Test it in Task 5.
4. A message sent while a turn is running is queued and sent after the turn ends, not interleaved. (Node queues on the CLI's stdin. Go writes to stdin in order and the CLI runs the turns in sequence.) Test it in Task 4 with the fake binary.
5. A label of 81 characters, or only whitespace, gets 400 `that label is empty or too long to name anything`, and nothing is created on disk. Test it in Task 6.

---

### Task 1: Domain — tab lifecycle and rules

**Files:**
- Modify: `backend/internal/domain/roster.go`, then split into `tab.go`, `rules.go` and `roles.go`
- Test: `backend/internal/domain/rules_test.go`, `roles_test.go`

**Interfaces (produces):**
- Extend `domain.Tab`: `Detail string`, `StartedAt *time.Time`, `CreatedBy string`, `Broadcast bool`, `ReasoningEffort string`. Add the statuses `StatusProvisioningFailed="provisioning_failed"`, `StatusAwaitingDecision="awaiting_decision"`, `StatusAwaitingDispatch="awaiting_dispatch"`.
- `domain.LabelUsable(label string) bool`: trimmed length is 1..80 (`src/shared/slug.ts:13-18`).
- `domain.Slug(label string) string`: NFKD fold (`golang.org/x/text/unicode/norm`, then drop `unicode.Mn`), then `[^a-z0-9]+`→`-`, trim the dashes, cap at 48, trim the dashes again. Empty becomes `"specialist"` (`slug.ts:28-43`). `golang.org/x/text` is the one new dependency this slice allows. It's the Go team's own module, and the standard library has no normalisation. Ids come from `crypto/rand` formatted as a v4 UUID, with no UUID package.
- `domain.Role` (string) with the six roles. `domain.AsRole(string) Role` returns specialist for anything unknown.
- `domain.RoleBrief(Role) string` and `domain.CostAwarenessBrief`, copied verbatim from `src/shared/roles.ts` (`ROLE_BRIEF`, `COST_AWARENESS_BRIEF`).
- `domain.ModelFor(role Role, asked string) string`: if `asked` is a direct Claude model, return it. Otherwise return the role's `direct` model (`src/shared/role-models.ts:33-58`: specialist/planner/assessor→`opus`, implementer→`sonnet`, reviewer/researcher→`haiku`). Empty `asked` gives the role's `direct`.
- `domain.IsClaudeModel(m string) bool`: true for `opus`, `sonnet`, `haiku` and `fable`, and for anything with the prefix `claude-`. False for anything containing `/`, and for anything else.
- `domain.IsUsageLimit(text string) bool`: the regex from `src/daemon/anthropic-key.ts:72`, verbatim, case-insensitive.

- [ ] Step 1: Tests:
  - `Slug("Cash pickup (v2)")=="cash-pickup-v2"`, `Slug("Café")=="cafe"`, `Slug("!!!")=="specialist"`, and a 100-char label gives ≤48 chars with no trailing `-`.
  - `LabelUsable("  ")==false`, `LabelUsable(strings.Repeat("a",81))==false`, `LabelUsable("go")==true`.
  - `ModelFor("reviewer","google/gemini-2.5-flash")=="haiku"`, `ModelFor("implementer","")=="sonnet"`, `ModelFor("specialist","claude-opus-5-5")=="claude-opus-5-5"`, `ModelFor("specialist","devin-x")=="opus"`.
  - `IsUsageLimit("You've hit your session limit")` is true, and `IsUsageLimit("ok")` is false.
  - `TestRoleBriefsMatchNode` reads `../../../src/shared/roles.ts` and asserts that each Go brief string appears in it verbatim. Skip the test if the file is absent.
- [ ] Step 2: Implement, run `go test ./internal/domain/`, expect PASS, and commit `feat(go): tab domain rules and roles`.

### Task 2: Thread log adapter

**Files:** Create `backend/internal/adapters/threadlog/threadlog.go`. Test: `threadlog_test.go`.

**Interfaces:**
- `app.ThreadLog interface{ Append(path string, e domain.Entry) error; Read(path string) ([]domain.Entry, error) }`, declared in `app/ports.go`.
- `domain.Entry{ Seq int; At time.Time; Kind string; Body string; From *domain.Sender }` and `domain.Sender{ Kind, ID, Label string }`.
- Wire: `wire.ThreadEntry` matches `src/shared/types.ts` `ThreadEntry`, including `from: {kind:"developer"}`. Omit empty optional fields.

- [ ] Step 1: Tests:
  - Append writes one JSON object per line: `{"at":<RFC3339 with ms, UTC "Z">,"kind":...,"body":...}`, and creates parent dirs.
  - Read assigns `seq` from line order starting at 1.
  - A corrupt middle line is skipped, and later entries renumber (`src/daemon/thread.ts:20-40`).
  - A missing file returns an empty, non-nil slice.
  - A file written by Node's format (`{"at":"2026-12-12T10:00:00.000Z","kind":"user","body":"hi","from":{"kind":"developer"}}`) round-trips.
- [ ] Step 2: Implement, run the tests, expect PASS, and commit `feat(go): thread log`.

### Task 3: Worktrees and projects adapters

**Files:** Create `backend/internal/adapters/git/worktrees.go` and `backend/internal/adapters/projects/projects.go`. Tests: `worktrees_test.go` (real `git` in temp repos) and `projects_test.go`.

**Interfaces:**
- `app.Worktrees interface{ Create(project, label, id string) (worktree, branch string, err error); Bootstrap(project, worktree string) error }`
  - `Create`: run `git worktree add -b bench-go/<slug>-<id8> <project>/.claude/worktrees/<slug>-<id8>` (cwd project), after adding `.bench/` to `.git/info/exclude` if it's missing. Match Node's `excludeBenchDir`; find it with `grep -rn excludeBenchDir src/daemon`.
  - `Bootstrap`: symlink `node_modules` and each of `.env`, `.env.local`, `.env.production` from project to worktree when the source exists and the target doesn't (`src/daemon/bootstrap.ts:27,68-90`).
- `app.Projects interface{ List() ([]domain.Project, error) }` with `domain.Project{Name, Path string}`: dirs under root that don't start with `.` and that contain `.git`, sorted by name. A missing root returns an empty list (`src/daemon/projects.ts:14-39`).

- [ ] Step 1: Tests:
  - Create in a fresh repo with one commit gives the branch `bench-go/my-tab-12345678` and the worktree dir exists.
  - Create twice with the same id gives an error containing git's message.
  - Create in a non-repo gives an error.
  - `.git/info/exclude` gets `.bench/` once, not twice.
  - Bootstrap links `node_modules` and `.env` when present, and does nothing when absent.
  - Projects lists only git dirs, sorted, and skips dot-dirs.
- [ ] Step 2: Implement, run, expect PASS, and commit `feat(go): worktrees and projects`.

### Task 4: Claude runner adapter

**Files:** Create `backend/internal/adapters/claude/{runner.go,codec.go,settings.go}`. Test: `runner_test.go` plus `testdata/fake-claude.sh` and `testdata/turn.jsonl` (a recorded stream).

**Interfaces:**
- `app.Runner interface{ Start(spec domain.RunSpec, events chan<- domain.RunEvent) (app.Process, error) }` and `app.Process interface{ Send(text string) error; Stop() error }`.
- `domain.RunSpec{ ID, Label, Model, Worktree, ReportsDir, PluginDir, HookCommand string; Role Role; Env map[string]string; ClearEnv []string }`.
- `domain.RunEvent{ Kind string /* "reply" | "turn-end" | "exit" */; Text string; IsError bool; Subtype string; ExitCode int; Stderr string }`.
- Args, exactly as `src/daemon/claude-session.ts:331-361`, minus resume:
  - `-p --verbose --input-format stream-json --output-format stream-json`
  - `--session-id <id> --name <label> --model <model> --permission-mode acceptEdits`
  - `--append-system-prompt "<RoleBrief(role)>\n\n<CostAwarenessBrief>"`
  - `--add-dir <reportsDir> --settings <json> --plugin-dir <pluginDir>`
- Settings JSON: `src/daemon/gates/settings.ts:32-53`, verbatim. Copy `FULL_SHELL` from that file, and use `HookCommand` = `node <repo>/dist/daemon/hooks/bench-hook.js` (Node's `config.ts` `hookCommand`).
- The binary comes from `BENCH_CLAUDE_BIN`, default `claude`. Env is `os.Environ()`, minus `ClearEnv`, plus `Env`.
- Codec: read stdout line by line, `json.Unmarshal` into a minimal struct (`type`, `subtype`, `is_error`, `result`). On `type=="result"`: emit `reply` with trimmed `result` when non-empty (`stream-codec.ts:534-538`), then `turn-end`. On exit: emit `exit` with the code and the last 4 KB of stderr.
- `Send` writes `{"type":"user","message":{"role":"user","content":<text>}}\n` (`stream-codec.ts:360-371`, text-only form), serialised by a mutex.

- [ ] Step 1: Tests with `BENCH_CLAUDE_BIN=testdata/fake-claude.sh`. The fake echoes its argv and env to a file, and for each stdin line prints `turn.jsonl` with `result` set to `echo: <text>`.
  - Args equal the list above, in order.
  - Env contains the spec's `Env` and lacks every `ClearEnv` key.
  - One `Send("hi")` gives `reply "echo: hi"`, then `turn-end`.
  - Two quick Sends give two replies in order (Review Focus 4).
  - A fake that writes `boom` to stderr and exits 3 gives `exit{ExitCode:3, Stderr:"boom"}` (Review Focus 2).
- [ ] Step 2: Implement, run, expect PASS, and commit `feat(go): claude runner and codec`.

### Task 5: Credentials borrowed from Node

**Files:** Create `backend/internal/adapters/nodekeys/nodekeys.go`. Test: `nodekeys_test.go` (httptest as a fake Node).

**Interfaces:**
- `app.Credentials interface{ Borrow() domain.Credential; ReportExhausted(id, said string) }`
- `domain.Credential{ ID string; Env map[string]string }`. A zero `ID` means "use the machine's login".
- `nodekeys.New(nodeURL, tokenPath string) *Client`. `cmd` passes `http://127.0.0.1:7420` (overridable with `BENCH_NODE_URL`) and `<userHome>/.bench/token`.
- `Borrow`:
  - `GET /api/anthropic-keys/active` with `x-bench-token` and a 3 s timeout. Response: `{id,label,env}` or all nulls (`src/daemon/server.ts:616-619`, `anthropic-key.ts` `LentKey`).
  - Any failure (no token file, connection refused, non-200, null id) gives a zero Credential.
- The runner turns a Credential into env:
  - A non-zero credential sets `ClearEnv=[ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN]` and `Env` = the lent env (`claude-session.ts:395`).
  - A zero credential clears nothing.
- `ReportExhausted`: `POST /api/anthropic-keys/exhausted` with `{"id":..., "said":...}`, best effort.

- [ ] Step 1: Tests:
  - A fake Node lending `{"id":"k1","label":"a","env":{"CLAUDE_CODE_OAUTH_TOKEN":"t"}}` gives a Credential with ID `k1` and that env.
  - A null lend, a 403, a closed port or a missing token file each give a zero Credential with no error (Review Focus 3).
  - ReportExhausted posts the exact body.
- [ ] Step 2: Implement, run, expect PASS, and commit `feat(go): borrow credentials from node`.

### Task 6: App — Tabs service

**Files:** Create `backend/internal/app/tabs.go`. Modify `app/ports.go` and `app/roster.go` (Roster reads from Tabs). Test: `tabs_test.go` (all fakes, no disk).

**Interfaces:**
- `app.NewTabs(deps TabsDeps) *Tabs`, with `TabsDeps{ Worktrees; Runner; Threads ThreadLog; Creds Credentials; Projects; IDs func() string; Now func() time.Time; Changed func(); RunSpecBase domain.RunSpec /* PluginDir, HookCommand, base Env */ }`.
- `(*Tabs) List() []domain.Tab`, which implements `TabStore`.
- `(*Tabs) Open(in OpenInput) (id, model string, err error)`, with `OpenInput{ Project, Label, Model, Role, CreatedBy string; Isolated bool }`. Steps:
  1. Validate the label (`ErrBadLabel`).
  2. `model = domain.ModelFor(role, in.Model)`.
  3. Insert the tab as `provisioning` / `"creating worktree"`, `StartedAt=now`, then `Changed()`.
  4. Asynchronously: Create → `Bootstrap` → mkdir the reports dir → `awaiting_decision` / `"ready"`, then `Changed()`. Any error gives `provisioning_failed` / `"<step>: <err, first 200 chars>"`.
  5. `isolated=false` is refused with `ErrNotYet` (slice 4 owns working in the checkout).
- `(*Tabs) Send(id, text string, from *domain.Sender) error`:
  - Unknown id gives `ErrNoTab`. Empty text gives `ErrEmpty`. A tab not in `awaiting_decision`/`working`/`done` gives `ErrNotRunning`.
  - Append a `user` entry to the thread (from = developer when nil, `from` otherwise).
  - If there's no process, `Creds.Borrow()`, build the spec and `Runner.Start`.
  - Frame the text exactly as `claude-session.ts:556-565`, with no rules, nudge or images. The turn number counts from 1 per tab. The artifact dir is `<reportsDir>/<turn>`.
  - `Process.Send`. Status `working` / `"starting"`, `StartedAt=now`, then `Changed()`.
- Event loop per tab:
  - `reply` appends a `reply` entry.
  - `turn-end` with `IsError && IsUsageLimit(Subtype+" "+Text)` calls `Creds.ReportExhausted(cred.ID, text)` and sets `crashed` / `"usage limit: <text, first 200>"`.
  - Any other `IsError` gives `crashed` / `"turn failed: <subtype>"`.
  - Otherwise `awaiting_decision` / `"replied"` (`src/daemon/turn-outcome.ts`). `StartedAt=nil`.
  - `exit` gives `crashed` with the last non-empty stderr line, or `process exited (<code>)`.
  - Each of these calls `Changed()`.
- `(*Tabs) Thread(id string) ([]domain.Entry, error)`.
- `(*Tabs) ReportsDir(id string) string`: `<project>/.bench/reports/<id>`.

- [ ] Step 1: Tests (fakes record calls; a fake runner lets the test push events):
  - Open gives `provisioning`, then `awaiting_decision` "ready". The roster changed at least twice.
  - A failing Create gives `provisioning_failed` with the error in detail (Review Focus 1).
  - A bad label gives `ErrBadLabel`, and Worktrees is never called (Review Focus 5).
  - Send on a ready tab: thread gets `user`, Runner started once, spec Env contains the lent credential, and the process received a framed text starting `[bench] Turn 1. This turn's artifact directory is <reportsDir>/1`.
  - Push `reply "hi"` + `turn-end` gives the thread `[user, reply "hi"]` and the status `awaiting_decision` "replied".
  - A second Send reuses the process and frames Turn 2.
  - A usage-limit turn-end calls ReportExhausted with the credential id and gives `crashed`.
  - `exit` mid-turn gives `crashed` with the stderr line (Review Focus 2).
- [ ] Step 2: Implement, run `go test -race ./internal/app/`, expect PASS, and commit `feat(go): tabs service`.

### Task 7: HTTP routes, wire rows, wiring, real turn

**Files:** Modify `backend/internal/adapters/wire/wire.go` (full `RosterRow`), `httpapi/server.go`, `cmd/bench-go/main.go`, and the tests next to each.

**Interfaces:**
- `wire.Rows` now fills every `RosterRow` field from `src/shared/types.ts:41-124`. The ones Go doesn't have yet are `latestReportSeq:null`, `answeredReportSeq:null`, `tokens:0`, `context:null`, `activity:[]`, `spend:null`, `answeredBy:null`, `pendingPrompt:null`. `createdBy` is null when empty. `startedAt` is RFC3339 with ms or null. `reasoningEffort` defaults to `"medium"`.
- Routes (token-guarded like the rest), with shapes from `src/daemon/server.ts`:
  - `GET /api/projects` → `{"projects":[{name,path}]}` (795-798).
  - `POST /api/sessions` → body `{project,label,model?,role?,isolated?,createdBy?}`.
    - Missing project or label → 400 `project and label are required`.
    - Bad label → 400 `that label is empty or too long to name anything`.
    - Other errors → 400 `{error: msg}`.
    - Success → 200 `{"id":..., "model":...}` (800-847).
  - `POST /api/sessions/{id}/message` → body `{text, from?, messageId?}`.
    - Unknown id → 404 `no such session`.
    - Empty → 400 `text is required`.
    - Not running → 409 `session is not running`.
    - Success → 200 `{"ok":true}`. A repeated `messageId` within 60 s gives `{"ok":true,"duplicate":true}` without resending (1054-1117).
    - `from` = a session id. If it names a Go tab, sender = `{kind:"specialist", id, label}`; otherwise sender = developer.
  - `GET /api/sessions/{id}/thread` → `{"entries":[...]}`, or 404 `no such session` (1018-1023).
- `main.go` wires the real adapters. Tabs' `Changed` = `roster.Changed`. The base env is `BENCH_HOME=<cfg.Home>`, `BENCH_COCKPIT_PORT=<cfg.Port>`, `BENCH_URL=http://127.0.0.1:<port>` and `BENCH_TOKEN=<token>`. Each tab adds `BENCH_SESSION_ID=<id>`, `BENCH_REPORTS_DIR=<reportsDir>` and `BENCH_SELF_MODEL=<model>` (`claude-session.ts:363-380`). PluginDir = `<repo>/plugin`.

- [ ] Step 1: httpapi tests with a fake Tabs: each status code and body above. The `wire.Rows` JSON for a fresh tab has exactly the key set of `RosterRow`. Assert that against a key list copied from types.ts.
- [ ] Step 2: Implement, run `go vet ./... && go test -race ./...`, expect PASS, and commit `feat(go): sessions, message and thread routes`.
- [ ] Step 3: Real check:
  1. Make a throwaway repo: `mkdir -p /tmp/bench-go-proj/demo && git -C /tmp/bench-go-proj/demo init && git -C /tmp/bench-go-proj/demo commit --allow-empty -m init`.
  2. Start the daemon: `pnpm build && pnpm build:go && BENCH_HOME=$(mktemp -d) BENCH_PROJECTS_ROOT=/tmp/bench-go-proj ./dist/bench-go`.
  3. With curl: POST `/api/sessions` `{project:"/tmp/bench-go-proj/demo", label:"hello", model:"haiku"}`, wait for `awaiting_decision`, then POST a message: `Reply with exactly: pong`.
  4. Poll `/thread` until it holds a `reply` whose body contains `pong`.
  5. Open the cockpit in headless Chrome on the tab's URL `/s/<id>?token=…` and screenshot the thread.
  6. Confirm Node on 7420 still answers.
  7. Clean up with `git worktree remove` in the demo repo.
- [ ] Step 4: Push, then open a PR into `go` with `Closes #199`, and report.
