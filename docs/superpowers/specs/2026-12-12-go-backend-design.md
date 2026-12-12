# Bench in Go — design

Status: draft for approval · 2026-12-12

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
    (`BENCH_HOME` overrides it). It never reads or writes `~/.bench`, never
    takes `~/.bench/daemon.lock`, and keeps its own token.
  - Tabs: worktrees use their own branch prefix (`bench-go/<label>-<id>`), so
    they can't collide with Node's `bench/…` branches.
- **Wire compatibility.** The cockpit is the contract. Go answers the same
  routes with the same JSON shapes as `src/daemon/server.ts`, and pushes the
  same `/events` socket messages (`{type:"roster", rows, …}`, `{type:"edit", …}`).
  The shapes are the TypeScript types in `src/shared/types.ts`. Routes Go
  doesn't support yet answer `501 {"error":"not in the Go daemon yet"}`, so
  the cockpit shows an error instead of hanging.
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
   routes to Node. Rejected: Claude tabs in Go and other tabs in Node would
   share the roster, the lock and the relay for weeks.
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
   `dist/client`. `GET /api/roster` returns `{rows:[]}`, and `/events` sends an
   empty roster. A `make`/`pnpm` script builds it. Done when: the local cockpit
   opens at `:7421` and shows an empty bench.
2. **A Claude tab, one turn.** `POST /api/sessions` (Claude models only,
   isolated worktree), the Claude runner and codec, and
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
7. **The CLI.** `bench new / tell / close / publish` talking to whichever
   daemon `BENCH_PORT` points at, so specialists inside Go tabs can staff
   sub-agents.
8. **Spend and usage.** The rest of the routes the cockpit calls on load.
9. **Web cockpit relay** (Firestore mirror, commands, listen) and push.
10. **Cutover.** Go takes port 7420 and `~/.bench`, after a one-time migration
    of `sessions.json` that Node can't run while Go holds the lock. Self-update
    builds Go. Merge `go` into `main`. Node stays one release as a fallback,
    then goes.

Other runners (Devin, Gemini, Antigravity, OpenRouter) are separate epics
once slice 4 lands.

## Testing

- `go test ./...`: domain and app tests with fake ports (no disk, no process).
  Adapter tests with temp dirs, and a fake `claude` binary that replays
  recorded stream-json transcripts.
- `backend/contract`: the same HTTP and socket scenarios run against Node and
  Go, with JSON compared after volatile fields (ids, timestamps) are masked.
  That's the evidence a route is "done".
- A real Claude turn is checked by hand at the end of slice 2, with a cheap
  model.

## Decided by the developer

- Separate Go daemon (approach 1), not a proxy.
- Claude only to start.
- Built over weeks from an epic, starting small.
- Its own branch; the current Bench must not be affected.

## My calls (correct any)

- The `backend/` folder, the long-lived `go` branch, port 7421 and `~/.bench-go`.
- Standard library `net/http` with no framework, `coder/websocket`, Go 1.23+.
- Clean-architecture layering as above. I didn't find a written "clean way"
  in the developer's projects; this is my reading.
- The slice order above. Restart survival comes before stop/close because
  losing tabs is the worst failure.
- The epic and issues are created on GitHub (`jobizzness/bench`) once this
  design is approved.

## Left to the builder

Package-internal naming, the exact codec structs, how the fake `claude`
transcripts are recorded, and the build script's shape.
