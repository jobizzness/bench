# Bench in Go — design

Status: approved 2026-12-12 · credentials decided by the developer

## Intent

Bench's backend becomes Go. The Node daemon (`src/daemon`, `src/cli`, about
17,400 lines with `src/shared`) is replaced over weeks, one slice at a time,
not in one rewrite. The React cockpit (`src/client`), the VS Code extension
and the plugin stay as they are and talk to whichever daemon they are
pointed at.

The developer's words: "Go is the backend", "start small and grow over
time", "only claude and nothing else for start", "new branch should not
affect the current", "built over time from an epic".

## Goals

- A Go daemon that runs Claude tabs end to end, usable from the existing
  local cockpit, then grown until it covers daily use and becomes the default.
- Clean layering: the core holds Bench's rules and touches no disk, network
  or processes. Everything else depends inward.
- Each slice is small, shippable on its own, and tracked as one issue under
  one epic.

## Non-goals (for now)

- Devin, Gemini, Antigravity, OpenRouter, Headroom: Claude only until
  Claude parity. They are later epics, or later slices of this one.
- Rewriting the cockpit, the VS Code extension, the Firebase functions or
  the Firestore rules.
- The web cockpit (Firestore relay) and push notifications: late slices.

## Anti-goals: it failed even if it works when…

- …the running Node Bench changes behaviour, loses tabs or shares state with
  the Go daemon before cutover.
- …`main` carries half-built Go that a build, test or self-update trips over.
- …the Go code is a line-by-line port of `registry.ts` (2,352 lines) into
  one Go file. The point is a cleaner backend, not a translated one.

## Constraints

- **Isolation from the running Bench.**
  - Branch: all Go work lives on the long-lived `go` branch. Slice PRs target
    `go`, never `main`. `main` is merged into `go` regularly, so the cockpit
    and shared shapes stay current. Go code lives under `backend/`, a folder
    nothing on `main` touches, so those merges don't conflict.
  - Runtime: port `7421` (`BENCH_PORT` overrides it) and home `~/.bench-go`
    (`BENCH_HOME` overrides it). It never writes `~/.bench`, never takes
    `~/.bench/daemon.lock`, and keeps its own token. The one thing it reads
    there is Node's token, to borrow a credential (below).
  - Tabs: worktrees use their own branch prefix (`bench-go/<label>-<id>`), so
    they can't collide with Node's `bench/…` branches.
  - What runs inside a Go tab: every Claude process Go spawns gets
    `BENCH_HOME=~/.bench-go`, `BENCH_COCKPIT_PORT=7421`,
    `BENCH_URL=http://127.0.0.1:7421`, `BENCH_SESSION_ID` and `BENCH_TOKEN`. So
    the existing Node `bench` CLI and `bench-hook` (both already read these)
    talk to the Go daemon, never to the running Node Bench. The plugin's
    `bench new/tell/close` therefore staff Go tabs from day one, and slice 7
    rewrites the CLI in Go rather than enabling it.
  - Until slice 5, Go answers the hook's `/turn-check` with "nothing to
    check" (200), so the report gate never blocks a Go tab on a missing
    route. Commit attribution keeps working because the hook enforces it
    locally.
- **Wire compatibility.** The cockpit is the contract. Go answers the same
  routes with the same JSON shapes as `src/daemon/server.ts`, and pushes the
  same `/events` socket messages (`{type:"roster", rows, pinnedKeyNotice,
  selfUpdate}`, where the last two are `null` until their slices, and
  `{type:"edit", …}`). The cockpit gets its roster only from that socket,
  not from `GET /api/roster`. The shapes are the TypeScript types in
  `src/shared/types.ts`. Unsupported `/api/…` routes answer
  `501 {"error":"not in the Go daemon yet"}`, so the cockpit shows an error
  instead of hanging. Non-JSON routes (report HTML, images, blobs, gated by
  `?token=`) return a plain 501 until their slice.
- **The cockpit Go serves** is `dist/client` built from the same `go` branch
  checkout as the daemon (`pnpm build` there), never the running Node
  install's. That way the cockpit and the shapes Go implements always come
  from the same commit.
- **Claude only, concretely.** A create request for any model that isn't a
  direct Claude model (a `/` OpenRouter id, or a Devin, Gemini or Antigravity
  id) falls back to that role's direct Claude model. If the role has none,
  the request is refused with 400. Roles (`src/shared/roles.ts`: model
  defaults and system-prompt text) are ported as data in slice 2.
- **Projects.** `GET /api/projects` behaves like Node's: the folders under
  `BENCH_PROJECTS_ROOT`, default `/var/www`. It's part of slice 2, because
  the new-tab dialog needs it.
- **Credentials work the way Node's do (the developer's decision).** Node
  spawns each Claude tab with the active managed key from the developer's
  Bench profile (`CLAUDE_CODE_OAUTH_TOKEN` for a setup-token,
  `ANTHROPIC_API_KEY` for a console key, never both, with the other one
  cleared). It moves on to the next key when one is exhausted, honours the
  pin set in the Profile dialog, and uses the machine's own `claude` login
  only when there's no managed key.
  - **Until slice 10:** Go borrows exactly that key from the running Node
    daemon through the route Node already has for other programs on this
    machine (`GET /api/anthropic-keys/active`, loopback only, #174). When a
    Go tab hits a usage limit, Go reports it through
    `POST /api/anthropic-keys/exhausted` so that Node rotates, then retries
    on the next lent key. Pinning, checks and rotation therefore stay
    identical, because Node is still doing them. If Node isn't running, or
    lends nothing, the tab uses the machine's `claude` login, which is the
    same fallback Node uses.
  - **Slice 10** ports the whole thing into Go (profile key sync from
    Firestore, checks, usage windows, rotation, pin, lending), so that Go
    no longer needs Node.
- **Claude is a CLI process.** As today, each tab runs `claude -p` with
  `--input-format stream-json --output-format stream-json --verbose`,
  `--session-id`/`--resume`, `--model`, `--permission-mode acceptEdits`,
  `--append-system-prompt`, `--settings` (hooks) and `--plugin-dir plugin/`.
  Go parses the same stream as `src/daemon/stream-codec.ts`.
- **Go isn't installed on this machine.** Pin a version in `backend/go.mod`
  (Go 1.23+). Use only the standard library, plus a WebSocket package
  (`github.com/coder/websocket`) and a UUID package if needed. No web
  framework: `net/http`'s 1.22 pattern routing is enough.

## Approaches considered

1. **Separate Go daemon, Claude only, grows to the default (chosen by the
   developer).** Its own port, home and branch. It becomes the default when it
   covers daily use.
2. **Go in front, Node behind.** Go owns port 7420 and forwards unknown
   routes to Node. Rejected: one tab list, one cockpit socket and one web
   relay would be split across two processes for weeks. Each feature would
   have to merge state from both.
3. **Go as a helper Node calls.** Rejected: it never makes Go the backend.

## Layout

```
backend/
  go.mod                     module github.com/jobizzness/bench/backend
  cmd/bench-go/main.go       config → wire adapters into app → serve
  internal/
    domain/                  pure: Tab, Status, ThreadEntry, Turn, the rules
                             (status transitions, label validity, sender);
                             no imports outside the standard library's
                             value packages (time, errors, strings)
    app/                     use cases: OpenTab, SendMessage, ListRoster,
                             ReadThread, CloseTab, Restore. Depends on domain
                             and on ports (interfaces) it declares itself:
                               TabStore, ThreadStore, AgentRunner,
                               Worktrees, Events, Clock, IDs
    adapters/
      httpapi/               routes, auth (token), CORS, static cockpit,
                             JSON shapes identical to the Node wire format
      events/                /events WebSocket hub (implements app.Events)
      store/                 tab index + threads on disk (JSON, atomic
                             rename, refuse to overwrite a corrupt index)
      claude/                AgentRunner: spawns claude, stream-json codec
      git/                   Worktrees: provision and remove via git CLI
    config/                  env → Config
  contract/                  black-box tests: HTTP + socket against a
                             running daemon; runnable against Node or Go
```

Dependency rule: `domain` ← `app` ← `adapters` ← `cmd`. `app` declares its
ports, and adapters implement them. Checked by a test that fails if
`domain` or `app` imports an adapter or `os/exec`/`net/http`.

## The epic and its slices

One GitHub epic, "Bench backend in Go", with one issue per slice. Each slice
is a PR into `go` that ends usable.

1. **Skeleton.** `backend/` module, layers and the dependency test. Config
   (port 7421, `~/.bench-go`), token, and serving the built cockpit from
   `dist/client`. `/events` sends an empty roster, and `GET /api/roster`
   returns `{rows:[]}` for `bench` CLI parity. A `make`/`pnpm` script builds it.
   Done when: the local cockpit opens at `:7421` and shows an empty bench.
2. **A Claude tab, one turn.** `GET /api/projects`, `POST /api/sessions`
   (Claude only as above, roles as data, isolated worktree), the Claude
   runner and codec with the tab env described under Constraints, and
   `POST /api/sessions/{id}/message`. Status moves provisioning → working →
   done, and roster pushes go out on each change. Replies are written to the
   thread file, and `GET /api/sessions/{id}/thread` serves them. Done when: the
   developer opens a Claude tab from the cockpit, talks to it, and watches
   the reply arrive.
3. **Survives a restart.** The tab index on disk, restore on boot, and
   `--resume` on the next message. Done when: you kill the Go daemon, restart
   it, and the tab and thread are still there and answer.
4. **Stop, close, clear.** Interrupting a turn, closing (removing the worktree
   and branch), clearing context.
5. **Reports and decisions.** The report directory per turn, report and
   decision routes, `answer`, and the report-required gate hook.
6. **Hooks and gates.** `bench-hook` in Go (commit attribution, report check,
   shell-edit detection) and the `edit` events for VS Code.
7. **The CLI in Go.** A Go `bench` binary replacing `src/cli`. It reads the
   same `BENCH_HOME`, `BENCH_COCKPIT_PORT`, `BENCH_URL` and `BENCH_TOKEN`. Until
   then, the Node CLI already works against Go (see Constraints).
8. **Spend and usage.** The rest of the routes the cockpit calls on load.
9. **Web cockpit relay** (Firestore mirror, commands, listen) and push,
   including the signed-in Firebase identity that slice 10 reuses.
10. **Credentials in Go.** Profile key sync, checks, usage windows, rotation,
    pin, and the lending route itself, plus the Profile dialog's key routes.
    After this, Go stops borrowing from Node.
11. **Cutover.** Stop Node, then start Go on port 7420 with `~/.bench`. Go
    reads Node's `sessions.json`. Claude rows restore. Rows for runners Go
    doesn't have yet stay in the index untouched and show as cold, with
    "not in the Go daemon yet", so nothing is lost and switching back to Node
    still works. Self-update builds Go. Merge `go` into `main`. Node stays one
    release as a fallback, then goes.

Other runners (Devin, Gemini, Antigravity, OpenRouter) are separate epics
once slice 4 lands.

## Testing

- `go test ./...`: domain and app tests with fake ports (no disk, no process).
  Adapter tests with temp dirs, and a fake `claude` binary that replays
  recorded stream-json transcripts.
- `backend/contract`: the same HTTP and socket scenarios run against Node and
  Go, with JSON compared after volatile fields (ids, timestamps) are masked.
  That's the evidence a route is "done". Both daemons get the fake `claude`
  by putting it first on `PATH` and giving each its own temp
  `BENCH_HOME` and port. Node needs no change on `main`. Non-JSON routes
  get status and content-type checks only.
- A real Claude turn is checked by hand at the end of slice 2, with a cheap
  model.

## Decided by the developer

- Separate Go daemon (approach 1), not a proxy.
- Claude only to start.
- Built over weeks from an epic, starting small.
- Its own branch; the current Bench must not be affected.
- Credentials are obtained the same way Node gets them. Borrowing from Node
  until slice 10 is my call for how to do that without sharing state.

## My calls (correct any)

- The `backend/` folder, the long-lived `go` branch, port 7421 and `~/.bench-go`.
- Standard library `net/http` with no framework, `coder/websocket`, Go 1.23+.
- Clean-architecture layering as above. I didn't find a written "clean way"
  in the developer's projects; this is my reading.
- The slice order above. Restart survival comes before stop/close because
  losing tabs is the worst failure.
- Go tabs reuse the Node `bench` CLI and `bench-hook`, pointed at Go through
  their env, until slices 6 and 7 replace them.
- Non-Claude model requests fall back to the role's Claude model.
- The epic and issues are created on GitHub (`jobizzness/bench`) once this
  design is approved.

## Left to the builder

Package-internal naming, the exact codec structs, how the fake `claude`
transcripts are recorded, and the build script's shape.
