package claude

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jobizzness/bench/backend/internal/domain"
)

func start(t *testing.T, mode string, spec domain.RunSpec) (*process, <-chan domain.RunEvent, string) {
	t.Helper()
	bin, _ := filepath.Abs("testdata/fake-claude.sh")
	out := filepath.Join(t.TempDir(), "rec")
	t.Setenv("BENCH_CLAUDE_BIN", bin)
	t.Setenv("FAKE_CLAUDE_OUT", out)
	t.Setenv("FAKE_CLAUDE_MODE", mode)
	t.Setenv("ANTHROPIC_API_KEY", "machine-key")
	if spec.Worktree == "" {
		spec.Worktree = t.TempDir()
	}
	ev := make(chan domain.RunEvent, 16)
	p, err := Runner{}.Start(spec, ev)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { p.Stop() })
	return p.(*process), ev, out
}

func next(t *testing.T, ev <-chan domain.RunEvent) domain.RunEvent {
	t.Helper()
	select {
	case e := <-ev:
		return e
	case <-time.After(5 * time.Second):
		t.Fatal("no event")
		return domain.RunEvent{}
	}
}

func waitFile(t *testing.T, path string) string {
	t.Helper()
	for i := 0; i < 100; i++ {
		if b, err := os.ReadFile(path); err == nil && len(b) > 0 {
			return string(b)
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("%s never written", path)
	return ""
}

var spec = domain.RunSpec{
	ID: "sid", Label: "My tab", Model: "haiku", ReportsDir: "/p/.bench/reports/sid",
	PluginDir: "/repo/plugin", HookCommand: "node /repo/hook.js", Role: domain.RoleImplementer,
	Env:      map[string]string{"BENCH_SESSION_ID": "sid", "CLAUDE_CODE_OAUTH_TOKEN": "lent"},
	ClearEnv: []string{"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"},
}

func TestArgsAndEnv(t *testing.T) {
	_, _, out := start(t, "", spec)
	settings, _ := settingsJSON(spec.HookCommand)
	want := []string{
		"-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json",
		"--session-id", "sid", "--name", "My tab", "--model", "haiku", "--permission-mode", "acceptEdits",
		"--append-system-prompt", domain.RoleBrief(domain.RoleImplementer) + "\n\n" + domain.CostAwarenessBrief,
		"--add-dir", "/p/.bench/reports/sid", "--settings", settings, "--plugin-dir", "/repo/plugin",
	}
	got := strings.Split(strings.TrimSuffix(waitFile(t, out+".args"), "\n"), "\n")
	// The brief and settings span lines in the dump; compare as one string.
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("args:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	env := waitFile(t, out+".env")
	if !strings.Contains(env, "BENCH_SESSION_ID=sid\n") || !strings.Contains(env, "CLAUDE_CODE_OAUTH_TOKEN=lent\n") {
		t.Fatalf("env lacks spec env")
	}
	if strings.Contains(env, "ANTHROPIC_API_KEY") {
		t.Fatal("cleared key still present")
	}
}

func TestSettingsMatchNode(t *testing.T) {
	s, _ := settingsJSON("H")
	want := `{"permissions":{"allow":["Bash(*)"],"deny":[]},"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"H commit-attribution"}]}],"Stop":[{"hooks":[{"type":"command","command":"H report-check","timeout":15}]}]}}`
	if s != want {
		t.Fatalf("%s", s)
	}
}

func TestZeroCredentialClearsNothing(t *testing.T) {
	s := spec
	s.Env, s.ClearEnv = nil, nil
	_, _, out := start(t, "", s)
	if !strings.Contains(waitFile(t, out+".env"), "ANTHROPIC_API_KEY=machine-key") {
		t.Fatal("machine key lost")
	}
}

func TestSendReplies(t *testing.T) {
	p, ev, _ := start(t, "", spec)
	if err := p.Send("hi"); err != nil {
		t.Fatal(err)
	}
	if e := next(t, ev); e.Kind != "reply" || e.Text != "echo: hi" {
		t.Fatalf("%+v", e)
	}
	if e := next(t, ev); e.Kind != "turn-end" || e.IsError || e.Subtype != "success" {
		t.Fatalf("%+v", e)
	}
}

func TestQueuedSendsKeepOrder(t *testing.T) {
	p, ev, _ := start(t, "", spec)
	p.Send("one")
	p.Send("two")
	var replies []string
	for len(replies) < 2 {
		if e := next(t, ev); e.Kind == "reply" {
			replies = append(replies, e.Text)
		}
	}
	if !reflect.DeepEqual(replies, []string{"echo: one", "echo: two"}) {
		t.Fatal(replies)
	}
}

func TestCrashReportsStderr(t *testing.T) {
	_, ev, _ := start(t, "crash", spec)
	if e := next(t, ev); e.Kind != "exit" || e.ExitCode != 3 || e.Stderr != "boom" {
		t.Fatalf("%+v", e)
	}
}

func TestResumeUsesResumeFlag(t *testing.T) {
	s := spec
	s.Resume = true
	_, _, out := start(t, "", s)
	got := strings.Split(waitFile(t, out+".args"), "\n")
	joined := strings.Join(got, "\n")
	if !strings.Contains(joined, "--resume\nsid\n") || strings.Contains(joined, "--session-id") {
		t.Fatalf("args: %s", joined)
	}
}

func TestStopWaitsForTheProcessToExit(t *testing.T) {
	p, _, _ := start(t, "", spec)
	if err := p.Stop(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-p.done:
	default:
		t.Fatal("Stop returned while the process was still running")
	}
}
