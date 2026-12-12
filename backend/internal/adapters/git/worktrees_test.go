package git

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func repo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, args := range [][]string{{"init", "-q"}, {"-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"}} {
		c := exec.Command("git", args...)
		c.Dir = dir
		if out, err := c.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %s", args, out)
		}
	}
	return dir
}

const id = "12345678-aaaa-bbbb-cccc-dddddddddddd"

func TestCreate(t *testing.T) {
	p := repo(t)
	wt, branch, err := Worktrees{}.Create(p, "My Tab", id)
	if err != nil {
		t.Fatal(err)
	}
	if branch != "bench-go/my-tab-12345678" {
		t.Fatal(branch)
	}
	if st, err := os.Stat(wt); err != nil || !st.IsDir() || wt != filepath.Join(p, ".claude", "worktrees", "my-tab-12345678") {
		t.Fatalf("%s %v", wt, err)
	}
}

func TestCreateTwiceFailsWithGitsMessage(t *testing.T) {
	p := repo(t)
	Worktrees{}.Create(p, "x", id)
	_, _, err := Worktrees{}.Create(p, "x", id)
	if err == nil || !strings.Contains(err.Error(), "already") {
		t.Fatalf("%v", err)
	}
}

func TestCreateOutsideRepo(t *testing.T) {
	if _, _, err := (Worktrees{}).Create(t.TempDir(), "x", id); err == nil {
		t.Fatal("want error")
	}
}

func TestExcludeOnce(t *testing.T) {
	p := repo(t)
	Worktrees{}.Create(p, "a", id)
	Worktrees{}.Create(p, "b", "87654321-aaaa-bbbb-cccc-dddddddddddd")
	b, _ := os.ReadFile(filepath.Join(p, ".git", "info", "exclude"))
	if strings.Count(string(b), ".bench/\n") != 1 {
		t.Fatalf("%q", b)
	}
}

func TestBootstrap(t *testing.T) {
	p, wt := t.TempDir(), t.TempDir()
	if err := (Worktrees{}).Bootstrap(p, wt); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(wt, "node_modules")); err == nil {
		t.Fatal("linked nothing")
	}
	os.Mkdir(filepath.Join(p, "node_modules"), 0o755)
	os.WriteFile(filepath.Join(p, ".env"), []byte("A=1"), 0o644)
	if err := (Worktrees{}).Bootstrap(p, wt); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"node_modules", ".env"} {
		if l, err := os.Readlink(filepath.Join(wt, f)); err != nil || l != filepath.Join(p, f) {
			t.Fatalf("%s: %q %v", f, l, err)
		}
	}
	if _, err := os.Lstat(filepath.Join(wt, ".env.local")); err == nil {
		t.Fatal("linked absent file")
	}
}
