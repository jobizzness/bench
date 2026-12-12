# Go backend slice 1: skeleton (#198) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The local cockpit opens on a Go daemon at `:7421` and shows an empty bench.

**Architecture:** `backend/` Go module, layered domain ← app ← adapters ← cmd. The app layer owns a roster service behind ports. `httpapi` serves the built cockpit, token auth and the routes. `events` serves the `/events` socket. `cmd/bench-go` wires them together.

**Tech Stack:** Go 1.27 (installed at `~/.local/go`), the standard library `net/http` with pattern routing, and `github.com/coder/websocket`.

**Spec:** `docs/superpowers/specs/2026-12-12-go-backend-design.md`

## Global Constraints

- Port `7421` (`BENCH_PORT` overrides it), home `~/.bench-go` (`BENCH_HOME` overrides it), host `127.0.0.1` (`BENCH_HOST` overrides it).
- Never write `~/.bench`. Never touch `src/`. All code goes under `backend/`.
- The cockpit served is `dist/client` from this checkout (`BENCH_CLIENT_DIR` overrides it).
- Wire shapes match `src/daemon/server.ts`: errors are `{"error": "..."}`, the token goes in the `x-bench-token` header or the `?token=` query.
- Unsupported `/api/…` routes answer `501 {"error":"not in the Go daemon yet"}`.
- Dependencies: the standard library plus `github.com/coder/websocket` only.

## Review Focus

1. A wrong or missing token on `/events` closes the socket with 1008 `unauthorized`, not 200. Test it in Task 4.
2. A second `bench-go` on the same home refuses to start (lock held) and doesn't steal the port. Test it in Task 5.
3. Path traversal on static files (`/../x`) never reads outside the client dir: only the fixed STATIC list is served. Test it in Task 3.
4. A token file with a trailing newline (as Node writes it) is read trimmed. Test it in Task 2.
5. A CORS preflight from `https://bench-cockpit.web.app` gets 204 with the same headers as Node's `cors.ts`. Test it in Task 3.

---

### Task 1: Module, layers, dependency rule

**Files:**
- Create: `backend/go.mod` (`module github.com/jobizzness/bench/backend`, `go 1.27`)
- Create: `backend/internal/domain/roster.go`, `backend/internal/app/roster.go`, `backend/internal/app/ports.go`
- Test: `backend/internal/layers_test.go`, `backend/internal/app/roster_test.go`

**Interfaces (produces):**
- `domain.Tab struct{ ID, Label, Project, Model, Role, Branch string; Isolated bool; Status domain.Status }`, `domain.Status string`, with consts `StatusProvisioning="provisioning"`, `StatusWorking="working"`, `StatusDone="done"`, `StatusCrashed="crashed"`.
- `app.TabStore interface{ List() []domain.Tab }`
- `app.Roster` — `NewRoster(store TabStore) *Roster`, `(*Roster) List() []domain.Tab`, `(*Roster) Subscribe(fn func([]domain.Tab)) (unsubscribe func())`, `(*Roster) Changed()` (notifies every subscriber with `List()`).
- `app.EmptyStore struct{}` implementing TabStore (it returns `[]domain.Tab{}`, never nil).

- [ ] Step 1: `TestLayers` uses `go/build`/`go list -deps` to fail if `internal/domain` imports anything outside std value packages, or if `internal/app` imports `internal/adapters/...`, `net/http`, `os/exec` or `os`.
- [ ] Step 2: `TestRosterSubscribe`: subscribe, `Changed()` delivers `[]` (len 0, non-nil). After unsubscribe, `Changed()` delivers nothing.
- [ ] Step 3: Implement, then run `cd backend && go test ./...` and expect PASS.
- [ ] Step 4: Commit `feat(go): backend module, layers and roster service`.

### Task 2: Config and token

**Files:** Create `backend/internal/config/config.go`. Test: `config_test.go`.

**Interfaces (produces):** `config.Config{ Home, Host string; Port int; ClientDir, ProjectsRoot, Token string }`, `config.Load(env func(string) string, userHome string, repoRoot string) (Config, error)`.

- [ ] Step 1: Tests:
  - Defaults are `Port==7421`, `Host=="127.0.0.1"`, `Home==userHome+"/.bench-go"`, `ClientDir==repoRoot+"/dist/client"`, `ProjectsRoot=="/var/www"`.
  - The env vars override them.
  - With no token file, a token of 48 hex chars is minted and written to `Home/token` with mode 0600 plus a newline.
  - An existing `"abc\n"` loads as `"abc"`.
  - A non-numeric `BENCH_PORT` is an error.
- [ ] Step 2: Implement, run `go test ./internal/config/`, expect PASS, and commit `feat(go): config and token`.

### Task 3: HTTP API: static cockpit, CORS, auth, roster, 501

**Files:** Create `backend/internal/adapters/httpapi/{server.go,static.go,cors.go,wire.go}`. Test: `server_test.go` (httptest, temp client dir).

**Interfaces:**
- Consumes `*app.Roster` and `config.Config`.
- Produces `httpapi.New(cfg config.Config, roster *app.Roster, events http.Handler) http.Handler` and `httpapi.RosterRow` (JSON wire DTO for `domain.Tab`, with fields named as in `src/shared/types.ts` `RosterRow`) plus `httpapi.Rows([]domain.Tab) []RosterRow`.

- [ ] Step 1: Tests:
  - `/` and `/s/abc-123` serve `index.html` (text/html, `cache-control: no-cache`) without a token. `/app.js` serves with `text/javascript; charset=utf-8`.
  - `/../go.mod` and `/etc/passwd` → 404, and `/nope.js` → 404.
  - `GET /api/roster` with no token → 401 `{"error":"unauthorized"}`. With the header → 200 `{"rows":[]}`. With `?token=` → 200.
  - `GET /api/usage` with a token → 501 `{"error":"not in the Go daemon yet"}`.
  - `OPTIONS /api/roster` with `Origin: https://bench-cockpit.web.app` → 204 with `access-control-allow-origin` echoed, `vary: Origin`, `access-control-allow-methods: GET, POST, OPTIONS`, `access-control-allow-headers: content-type, x-bench-token`, and the private-network header Node sends (copy from `src/daemon/cors.ts`).
  - `/events` is delegated to the passed handler.
- [ ] Step 2: Implement. STATIC is the exact map from `server.ts:138-147`. Serve a file only by exact map lookup. Then run, expect PASS, and commit `feat(go): http api skeleton`.

### Task 4: `/events` socket

**Files:** Create `backend/internal/adapters/events/hub.go`. Test: `hub_test.go`.

**Interfaces:** Consumes `*app.Roster`, `httpapi.Rows`. Produces `events.New(token string, roster *app.Roster) http.Handler`.

- [ ] Step 1: Tests (`coder/websocket` client against httptest):
  - Right `?token=` → the first message is exactly `{"type":"roster","rows":[],"pinnedKeyNotice":null,"selfUpdate":null}`.
  - `roster.Changed()` → a second roster message.
  - Wrong token → close status 1008, reason `unauthorized`.
  - After the client closes, the subscription is released (`Changed()` doesn't panic or block).
- [ ] Step 2: Implement (to avoid an import cycle, `events` imports `httpapi` for `Rows`, and `cmd` passes the hub into `httpapi.New`). Run, expect PASS, and commit `feat(go): events socket`.

### Task 5: Daemon entry point, lock, scripts, real check

**Files:**
- Create `backend/cmd/bench-go/main.go` and `backend/internal/adapters/lock/lock.go` (`lock.Acquire(path string) (release func(), err error)` using `syscall.Flock` LOCK_EX|LOCK_NB).
- Modify `package.json`: add `"build:go": "cd backend && go build -o ../dist/bench-go ./cmd/bench-go"` and `"start:go": "pnpm build:go && ./dist/bench-go"`.
- Test: `lock_test.go`

- [ ] Step 1: `TestLockExclusive`: the second Acquire on the same path fails with an error mentioning "already running". After release, it succeeds.
- [ ] Step 2: main flow: Load config (repoRoot = the binary's dir/.. or `BENCH_REPO`), mkdir Home 0700, lock `Home/daemon.lock`, listen, and print `bench-go: cockpit at http://127.0.0.1:7421/?token=<token>`. On SIGINT/SIGTERM, close sockets with 1001 `bench is stopping` and exit.
- [ ] Step 3: Run `go vet ./... && go test ./...` and expect PASS.
- [ ] Step 4: Real check: `pnpm build && pnpm build:go && BENCH_HOME=$(mktemp -d) ./dist/bench-go`. Open the printed URL in headless Chrome and screenshot an empty bench with no error banner. Run `curl` on `/api/roster` with the token and expect `{"rows":[]}`. The Node daemon on 7420 should be still answering.
- [ ] Step 5: Commit `feat(go): bench-go daemon entry point`, push, and open a PR into `go` that closes #198.
