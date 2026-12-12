# Brief: Go backend slice 3 (#200)

The developer approved the design, and asked for each slice to go to an implementer. Build slice 3 exactly as the plan describes.

- Plan: `docs/superpowers/plans/2026-12-12-go-backend-slice-3.md` (on `origin/go`)
- Design: `docs/superpowers/specs/2026-12-12-go-backend-design.md`
- Slices 1 and 2 (merged into `go`) are the code you build on, under `backend/`.

## Branch and pushing

Start from `origin/go` (`git fetch origin && git reset --hard origin/go`). **Commit, but don't push.** github.com doesn't resolve inside implementer tabs. Your opener pushes your branch and opens the PR into `go` (`Closes #200`).

## Environment

- `export PATH=$HOME/.local/go/bin:$PATH` (Go 1.27.5). No new Go dependencies.
- **Do not run `pnpm install`.** `pnpm build` is fine.
- Don't touch `src/`. Never write `~/.bench`. Reading `~/.bench/token` is allowed. Don't stop or restart the Node daemon on 7420.
- The real check (Task 4) spends two real Claude turns on `haiku`. That's expected. Keep it to those.

## Done looks like

- `go vet ./... && go test -race ./...` pass in `backend/`.
- The real check passes: the tab survives a daemon restart and answers `kiwi` using `--resume`, and a corrupt index stops the daemon from starting without touching the file. Node on 7420 still answers, and the demo worktree is removed.
- Your report says what passed and what you couldn't check.

## Not yours to decide

Anything that changes the design, the plan's on-disk format or wire shapes, or that adds a dependency: stop and report.
