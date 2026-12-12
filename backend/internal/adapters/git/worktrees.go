// Package git makes worktrees for tabs, as src/daemon/worktree.ts and
// bootstrap.ts do.
package git

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// Worktrees implements app.Worktrees with the git binary.
type Worktrees struct{}

// New returns a Worktrees.
func New() *Worktrees { return &Worktrees{} }

// artifacts are what Bench puts in a repo, kept out of git via
// .git/info/exclude (excludeBenchDir in worktree.ts).
var artifacts = []string{".bench/", ".claude/worktrees/"}

// Create adds a worktree on a new branch bench-go/<slug>-<id8>.
func (Worktrees) Create(project, label, id string) (string, string, error) {
	if len(id) < 8 {
		return "", "", fmt.Errorf("invalid session id: %s", id)
	}
	name := domain.Slug(label) + "-" + id[:8]
	worktree := filepath.Join(project, ".claude", "worktrees", name)
	branch := "bench-go/" + name

	if err := exclude(project); err != nil {
		return "", "", err
	}
	if err := os.MkdirAll(filepath.Join(project, ".claude", "worktrees"), 0o755); err != nil {
		return "", "", err
	}
	cmd := exec.Command("git", "worktree", "add", "-b", branch, worktree)
	cmd.Dir = project
	if out, err := cmd.CombinedOutput(); err != nil {
		return "", "", fmt.Errorf("git worktree add: %s", strings.TrimSpace(string(out)))
	}
	return worktree, branch, nil
}

func exclude(project string) error {
	dir := filepath.Join(project, ".git", "info")
	// A project that is not a repo has no .git: let git say so, not us.
	if st, err := os.Stat(filepath.Join(project, ".git")); err != nil || !st.IsDir() {
		return nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	path := filepath.Join(dir, "exclude")
	b, _ := os.ReadFile(path)
	cur := string(b)
	present := map[string]bool{}
	for _, l := range strings.Split(cur, "\n") {
		present[strings.TrimSpace(l)] = true
	}
	var missing []string
	for _, a := range artifacts {
		if !present[a] {
			missing = append(missing, a)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	if cur != "" && !strings.HasSuffix(cur, "\n") {
		cur += "\n"
	}
	return os.WriteFile(path, []byte(cur+strings.Join(missing, "\n")+"\n"), 0o644)
}

// Bootstrap links node_modules and the env files into the worktree, so it can
// run without installing.
func (Worktrees) Bootstrap(project, worktree string) error {
	for _, f := range []string{"node_modules", ".env", ".env.local", ".env.production"} {
		src, dst := filepath.Join(project, f), filepath.Join(worktree, f)
		if _, err := os.Stat(src); err != nil {
			continue
		}
		if _, err := os.Lstat(dst); err == nil {
			continue
		}
		if err := os.Symlink(src, dst); err != nil {
			return fmt.Errorf("link %s: %w", f, err)
		}
	}
	return nil
}
