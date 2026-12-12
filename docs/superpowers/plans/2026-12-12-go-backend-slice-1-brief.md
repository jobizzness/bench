# Brief: Go backend slice 1 (#198)

The developer approved the design and this plan. Build slice 1 exactly as the plan describes.

- Plan: `docs/superpowers/plans/2026-12-12-go-backend-slice-1.md` on the `go` branch
- Design: `docs/superpowers/specs/2026-12-12-go-backend-design.md` on the `go` branch
- Epic: #209. This slice: #198.

## Branch

Start your work from `origin/go`, not `main` (`git fetch origin && git reset --hard origin/go` in your fresh worktree, or branch from it). Open the PR **into `go`**, never `main`. Put `Closes #198` in the body.

## Environment

- Go 1.27.5 is at `~/.local/go/bin/go`. It isn't on PATH, so use `export PATH=$HOME/.local/go/bin:$PATH`.
- `go get github.com/coder/websocket` is fine (that's a Go module cache, not node_modules).
- **Do not run `pnpm install`.** Your `node_modules` is a symlink to the developer's checkout. `pnpm build` is fine.
- Don't touch anything under `src/`. All new code goes in `backend/`, plus the two `package.json` scripts the plan names.
- Never write to `~/.bench`, and don't stop or restart the Node daemon on 7420. Use a temp `BENCH_HOME` for the real check.

## Done looks like

- `go vet ./... && go test ./...` pass in `backend/`.
- The real check in plan Task 5, step 4: the cockpit served by `dist/bench-go` opens on :7421 and shows an empty bench (headless Chrome screenshot in your report), `/api/roster` with the token returns `{"rows":[]}`, and Node on 7420 still answers.
- The PR is open into `go`. Your report says what passed and what you couldn't check.

## Not yours to decide

Anything that changes the design (ports, folder, layering, wire shapes, adding dependencies beyond `coder/websocket`): stop and report instead of guessing.
