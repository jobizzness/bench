// Package claude runs the claude CLI as a long-lived stream-json process, as
// src/daemon/claude-session.ts does.
package claude

import (
	"errors"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/domain"
)

const stderrKept = 4096

// Runner implements app.Runner.
type Runner struct{}

// New returns a Runner.
func New() *Runner { return &Runner{} }

type process struct {
	cmd   *exec.Cmd
	done  chan struct{} // closed once the process has exited
	mu    sync.Mutex
	stdin interface {
		Write([]byte) (int, error)
		Close() error
	}
}

// Start spawns the CLI. Events arrive on events; the last is always "exit".
func (Runner) Start(spec domain.RunSpec, events chan<- domain.RunEvent) (app.Process, error) {
	bin := os.Getenv("BENCH_CLAUDE_BIN")
	if bin == "" {
		bin = "claude"
	}
	settings, err := settingsJSON(spec.HookCommand)
	if err != nil {
		return nil, err
	}
	sessionFlag := "--session-id"
	if spec.Resume {
		sessionFlag = "--resume"
	}
	args := []string{
		"-p", "--verbose",
		"--input-format", "stream-json",
		"--output-format", "stream-json",
		sessionFlag, spec.ID,
		"--name", spec.Label,
		"--model", spec.Model,
		"--permission-mode", "acceptEdits",
		"--append-system-prompt", domain.RoleBrief(spec.Role) + "\n\n" + domain.CostAwarenessBrief,
		"--add-dir", spec.ReportsDir,
		"--settings", settings,
		"--plugin-dir", spec.PluginDir,
	}
	cmd := exec.Command(bin, args...)
	cmd.Dir = spec.Worktree
	cmd.Env = buildEnv(os.Environ(), spec.ClearEnv, spec.Env)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	var errBuf tail
	cmd.Stderr = &errBuf
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	done := make(chan struct{})
	go func() {
		decode(stdout, func(e domain.RunEvent) { events <- e })
		code := 0
		err := cmd.Wait()
		close(done)
		if err != nil {
			var ee *exec.ExitError
			if errors.As(err, &ee) {
				code = ee.ExitCode()
			} else {
				code = -1
			}
		}
		events <- domain.RunEvent{Kind: "exit", ExitCode: code, Stderr: strings.TrimSpace(errBuf.String())}
	}()
	return &process{cmd: cmd, stdin: stdin, done: done}, nil
}

// Send writes one prompt to the CLI's stdin. Writes are serialised, so
// prompts reach the CLI in order and it runs the turns in sequence.
func (p *process) Send(text string) error {
	line, err := userLine(text)
	if err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	_, err = p.stdin.Write(line)
	return err
}

// stopGrace is how long Stop lets the CLI exit by itself before killing it.
const stopGrace = 5 * time.Second

// Stop ends the process and returns once it has exited, so a replacement can
// take over its session. It closes stdin and gives the CLI stopGrace to
// leave, then kills it.
func (p *process) Stop() error {
	p.stdin.Close()
	select {
	case <-p.done:
		return nil
	case <-time.After(stopGrace):
	}
	err := p.cmd.Process.Kill()
	select {
	case <-p.done:
	case <-time.After(stopGrace):
	}
	return err
}

func buildEnv(base, clear []string, add map[string]string) []string {
	drop := map[string]bool{}
	for _, k := range clear {
		drop[k] = true
	}
	for k := range add {
		drop[k] = true
	}
	var out []string
	for _, kv := range base {
		k, _, _ := strings.Cut(kv, "=")
		if !drop[k] {
			out = append(out, kv)
		}
	}
	for k, v := range add {
		out = append(out, k+"="+v)
	}
	return out
}

// tail keeps the last stderrKept bytes written to it.
type tail struct {
	mu sync.Mutex
	b  []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.b = append(t.b, p...)
	if len(t.b) > stderrKept {
		t.b = t.b[len(t.b)-stderrKept:]
	}
	return len(p), nil
}

func (t *tail) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return string(t.b)
}
