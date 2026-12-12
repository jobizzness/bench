# Brief: Go backend slice 2 (#199)

The developer approved the design and asked for slices to go to implementers. Build slice 2 exactly as the plan describes.

- Plan: `docs/superpowers/plans/2026-12-12-go-backend-slice-2.md` (on `origin/go`)
- Design: `docs/superpowers/specs/2026-12-12-go-backend-design.md`
- Slice 1 (already merged into `go`) is the code you build on, under `backend/`.

## Branch

Start from `origin/go` (`git fetch origin && git reset --hard origin/go` in your fresh worktree). Open the PR **into `go`**, never `main`. Put `Closes #199` in the body.

## Environment

- `export PATH=$HOME/.local/go/bin:$PATH` (Go 1.27.5).
- `go get golang.org/x/text` is allowed. No other new Go dependency.
- **Do not run `pnpm install`.** `pnpm build` is fine.
- Don't touch `src/`. Never write `~/.bench`. Reading `~/.bench/token` is allowed, for borrowing a key from Node. Don't stop or restart the Node daemon on 7420.
- The real check (Task 7, Step 3) spends one real Claude turn on `haiku`. That's expected. Keep it to that one turn.

## Done looks like

- `go vet ./... && go test -race ./...` pass in `backend/`.
- The real check: a Go tab answers `pong` in a throwaway repo, with a headless Chrome screenshot of its thread in your report. Node on 7420 still answers, and the demo worktree is removed afterwards.
- The PR is open into `go`. The report says what passed and what you couldn't check.

## Not yours to decide

Anything that changes the design or the plan's wire shapes, or that needs another dependency: stop and report.
