package app

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jobizzness/bench/backend/internal/domain"
)

type fakeWT struct {
	mu       sync.Mutex
	creates  int
	createFn func() error
}

func (f *fakeWT) Create(project, label, id string) (string, string, error) {
	f.mu.Lock()
	f.creates++
	f.mu.Unlock()
	if f.createFn != nil {
		if err := f.createFn(); err != nil {
			return "", "", err
		}
	}
	return project + "/.claude/worktrees/" + label, "bench-go/" + label, nil
}
func (f *fakeWT) Bootstrap(project, wt string) error { return nil }

type fakeProc struct {
	mu      sync.Mutex
	sent    []string
	stopped bool
	sendErr error
}

func (p *fakeProc) Send(text string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sendErr != nil {
		return p.sendErr
	}
	p.sent = append(p.sent, text)
	return nil
}
func (p *fakeProc) Stop() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.stopped = true
	return nil
}
func (p *fakeProc) isStopped() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.stopped
}
func (p *fakeProc) texts() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.sent...)
}

type fakeRunner struct {
	mu     sync.Mutex
	starts int
	spec   domain.RunSpec
	events chan<- domain.RunEvent
	proc   *fakeProc
	specs  []domain.RunSpec
	// sendErrs fails Send on the nth process started, counting from 0.
	sendErrs map[int]error
}

func (r *fakeRunner) Start(spec domain.RunSpec, ev chan<- domain.RunEvent) (Process, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.starts++
	r.spec, r.events, r.proc = spec, ev, &fakeProc{sendErr: r.sendErrs[r.starts-1]}
	r.specs = append(r.specs, spec)
	return r.proc, nil
}

type memLog struct {
	mu      sync.Mutex
	es      map[string][]domain.Entry
	failing bool
}

func (m *memLog) Append(p string, e domain.Entry) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failing && e.Kind == "reply" {
		return errors.New("disk full")
	}
	m.es[p] = append(m.es[p], e)
	return nil
}
func (m *memLog) Read(p string) ([]domain.Entry, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]domain.Entry(nil), m.es[p]...), nil
}

type fakeCreds struct {
	cred      domain.Credential
	exhausted []string
}

func (c *fakeCreds) Borrow() domain.Credential { return c.cred }
func (c *fakeCreds) ReportExhausted(id, said string) {
	c.exhausted = append(c.exhausted, id+"|"+said)
}

type rig struct {
	tabs    *Tabs
	wt      *fakeWT
	run     *fakeRunner
	log     *memLog
	creds   *fakeCreds
	changed chan struct{}
}

func newRig() *rig {
	r := &rig{wt: &fakeWT{}, run: &fakeRunner{}, log: &memLog{es: map[string][]domain.Entry{}}, creds: &fakeCreds{}, changed: make(chan struct{}, 100)}
	r.tabs = NewTabs(TabsDeps{
		Worktrees: r.wt, Runner: r.run, Threads: r.log, Creds: r.creds,
		IDs:         func() string { return "tab1" },
		Now:         func() time.Time { return time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC) },
		Changed:     func() { r.changed <- struct{}{} },
		MkdirAll:    func(string) error { return nil },
		RunSpecBase: domain.RunSpec{PluginDir: "/repo/plugin", HookCommand: "hook", Env: map[string]string{"BENCH_URL": "u"}},
	})
	return r
}

func (r *rig) waitStatus(t *testing.T, id string, want domain.Status, detail string) domain.Tab {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if tab, ok := r.tabs.Get(id); ok && tab.Status == want && (detail == "" || strings.HasPrefix(tab.Detail, detail)) {
			return tab
		}
		time.Sleep(5 * time.Millisecond)
	}
	tab, _ := r.tabs.Get(id)
	t.Fatalf("want %s %q, have %s %q", want, detail, tab.Status, tab.Detail)
	return tab
}

func (r *rig) ready(t *testing.T) string {
	t.Helper()
	id, _, err := r.tabs.Open(OpenInput{Project: "/p", Label: "demo", Isolated: true})
	if err != nil {
		t.Fatal(err)
	}
	r.waitStatus(t, id, domain.StatusAwaitingDecision, "ready")
	return id
}

func TestOpenProvisions(t *testing.T) {
	r := newRig()
	id, model, err := r.tabs.Open(OpenInput{Project: "/p", Label: "demo", Role: "reviewer", Model: "google/x", Isolated: true})
	if err != nil || id != "tab1" || model != "haiku" {
		t.Fatalf("%v %q %q", err, id, model)
	}
	tab := r.waitStatus(t, id, domain.StatusAwaitingDecision, "ready")
	if tab.Branch != "bench-go/demo" || tab.StartedAt != nil {
		t.Fatalf("%+v", tab)
	}
	if len(r.changed) < 2 {
		t.Fatalf("roster changed %d times", len(r.changed))
	}
	if got := r.tabs.ReportsDir(id); got != "/p/.bench/reports/tab1" {
		t.Fatal(got)
	}
}

func TestProvisioningFailure(t *testing.T) {
	r := newRig()
	r.wt.createFn = func() error { return errors.New("fatal: a branch named 'x' already exists") }
	id, _, _ := r.tabs.Open(OpenInput{Project: "/p", Label: "demo", Isolated: true})
	tab := r.waitStatus(t, id, domain.StatusProvisioningFailed, "create worktree: fatal: a branch")
	if tab.StartedAt != nil {
		t.Fatal("still timing")
	}
}

func TestBadLabelTouchesNothing(t *testing.T) {
	r := newRig()
	for _, l := range []string{"   ", strings.Repeat("a", 81)} {
		if _, _, err := r.tabs.Open(OpenInput{Project: "/p", Label: l, Isolated: true}); !errors.Is(err, ErrBadLabel) {
			t.Fatalf("%q: %v", l, err)
		}
	}
	if r.wt.creates != 0 || len(r.tabs.List()) != 0 {
		t.Fatal("something was created")
	}
}

func TestNotIsolatedIsNotYet(t *testing.T) {
	r := newRig()
	if _, _, err := r.tabs.Open(OpenInput{Project: "/p", Label: "x"}); !errors.Is(err, ErrNotYet) {
		t.Fatal(err)
	}
}

func TestSendErrors(t *testing.T) {
	r := newRig()
	if err := r.tabs.Send("nope", "hi", nil); !errors.Is(err, ErrNoTab) {
		t.Fatal(err)
	}
	id := r.ready(t)
	if err := r.tabs.Send(id, "  ", nil); !errors.Is(err, ErrEmpty) {
		t.Fatal(err)
	}
	r.wt.createFn = func() error { return errors.New("x") }
	r.tabs.d.IDs = func() string { return "tab2" }
	id2, _, _ := r.tabs.Open(OpenInput{Project: "/p", Label: "b", Isolated: true})
	r.waitStatus(t, id2, domain.StatusProvisioningFailed, "")
	if err := r.tabs.Send(id2, "hi", nil); !errors.Is(err, ErrNotRunning) {
		t.Fatal(err)
	}
}

func TestSendStartsProcessAndFrames(t *testing.T) {
	r := newRig()
	r.creds.cred = domain.Credential{ID: "k1", Env: map[string]string{"CLAUDE_CODE_OAUTH_TOKEN": "lent"}}
	id := r.ready(t)
	if err := r.tabs.Send(id, "hello", nil); err != nil {
		t.Fatal(err)
	}
	th, _ := r.tabs.Thread(id)
	if len(th) != 1 || th[0].Kind != "user" || th[0].Body != "hello" || th[0].From.Kind != "developer" {
		t.Fatalf("%+v", th)
	}
	if r.run.starts != 1 || r.run.spec.Env["CLAUDE_CODE_OAUTH_TOKEN"] != "lent" || r.run.spec.Env["BENCH_SESSION_ID"] != id ||
		r.run.spec.Env["BENCH_URL"] != "u" || r.run.spec.Worktree != "/p/.claude/worktrees/demo" || len(r.run.spec.ClearEnv) != 2 {
		t.Fatalf("%+v", r.run.spec)
	}
	got := r.run.proc.texts()
	prefix := "[bench] Turn 1. This turn's artifact directory is /p/.bench/reports/tab1/1\n"
	if len(got) != 1 || !strings.HasPrefix(got[0], prefix) || !strings.HasSuffix(got[0], "\n\nhello") {
		t.Fatalf("%q", got)
	}
	r.waitStatus(t, id, domain.StatusWorking, "starting")
}

func TestZeroCredentialClearsNothing(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	if len(r.run.spec.ClearEnv) != 0 {
		t.Fatal("cleared env without a credential")
	}
}

func TestReplyAndSecondTurn(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	r.run.events <- domain.RunEvent{Kind: "reply", Text: "hi"}
	r.run.events <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	tab := r.waitStatus(t, id, domain.StatusAwaitingDecision, "replied")
	if tab.StartedAt != nil {
		t.Fatal("still timing")
	}
	th, _ := r.tabs.Thread(id)
	if len(th) != 2 || th[1].Kind != "reply" || th[1].Body != "hi" {
		t.Fatalf("%+v", th)
	}
	r.tabs.Send(id, "two", nil)
	if r.run.starts != 1 {
		t.Fatal("restarted the process")
	}
	got := r.run.proc.texts()
	if len(got) != 2 || !strings.HasPrefix(got[1], "[bench] Turn 2. This turn's artifact directory is /p/.bench/reports/tab1/2\n") {
		t.Fatalf("%q", got)
	}
}

func TestQueuedSendStaysWorkingUntilLastTurnEnds(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	r.tabs.Send(id, "two", nil)
	r.run.events <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	time.Sleep(50 * time.Millisecond)
	if tab, _ := r.tabs.Get(id); tab.Status != domain.StatusWorking {
		t.Fatalf("%s after first of two turns", tab.Status)
	}
	r.run.events <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	r.waitStatus(t, id, domain.StatusAwaitingDecision, "replied")
}

func TestUsageLimit(t *testing.T) {
	r := newRig()
	r.creds.cred = domain.Credential{ID: "k1"}
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	r.run.events <- domain.RunEvent{Kind: "turn-end", IsError: true, Subtype: "success", Text: "You've hit your session limit"}
	r.waitStatus(t, id, domain.StatusCrashed, "usage limit: You've hit")
	if len(r.creds.exhausted) != 1 || r.creds.exhausted[0] != "k1|You've hit your session limit" {
		t.Fatalf("%v", r.creds.exhausted)
	}
	// The process's own exit afterwards doesn't overwrite why.
	r.run.events <- domain.RunEvent{Kind: "exit", ExitCode: 1}
	time.Sleep(30 * time.Millisecond)
	if tab, _ := r.tabs.Get(id); !strings.HasPrefix(tab.Detail, "usage limit") {
		t.Fatal(tab.Detail)
	}
}

func TestOtherTurnErrorCrashes(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	r.run.events <- domain.RunEvent{Kind: "turn-end", IsError: true, Subtype: "error_max_turns"}
	r.waitStatus(t, id, domain.StatusCrashed, "turn failed: error_max_turns")
}

func TestExitMidTurnCrashes(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	r.run.events <- domain.RunEvent{Kind: "exit", ExitCode: 3, Stderr: "warming up\nboom\n"}
	r.waitStatus(t, id, domain.StatusCrashed, "boom")
	th, _ := r.tabs.Thread(id)
	if len(th) != 1 {
		t.Fatalf("a reply was written: %+v", th)
	}
}

// A crashed tab takes a new message and starts a fresh process. No turn ever
// ended, so the CLI never saw the session: it starts rather than resumes.
func TestCrashedTabRevivesWithoutResumeIfNoTurnEnded(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	r.run.events <- domain.RunEvent{Kind: "exit", ExitCode: 3}
	r.waitStatus(t, id, domain.StatusCrashed, "")
	if err := r.tabs.Send(id, "again", nil); err != nil {
		t.Fatal(err)
	}
	if r.run.starts != 2 || r.run.specs[1].Resume {
		t.Fatalf("starts=%d resume=%v", r.run.starts, r.run.specs[1].Resume)
	}
	r.waitStatus(t, id, domain.StatusWorking, "starting")
}

func TestCrashedTabResumesAfterACompletedTurn(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	r.run.events <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	r.waitStatus(t, id, domain.StatusAwaitingDecision, "replied")
	r.run.events <- domain.RunEvent{Kind: "exit", ExitCode: 1, Stderr: "died"}
	r.waitStatus(t, id, domain.StatusCrashed, "died")
	if err := r.tabs.Send(id, "two", nil); err != nil {
		t.Fatal(err)
	}
	if r.run.starts != 2 || !r.run.specs[1].Resume || r.run.specs[0].Resume {
		t.Fatalf("starts=%d specs=%+v", r.run.starts, r.run.specs)
	}
	if got := r.run.proc.texts(); len(got) != 1 || !strings.HasPrefix(got[0], "[bench] Turn 2.") {
		t.Fatalf("%q", got)
	}
}

func TestProvisioningFailedTabStillRefusesMessages(t *testing.T) {
	r := newRig()
	r.wt.createFn = func() error { return errors.New("x") }
	id, _, _ := r.tabs.Open(OpenInput{Project: "/p", Label: "b", Isolated: true})
	r.waitStatus(t, id, domain.StatusProvisioningFailed, "")
	if err := r.tabs.Send(id, "hi", nil); !errors.Is(err, ErrNotRunning) {
		t.Fatal(err)
	}
}

// An error turn ends the process, so nothing queued behind it can flip the
// tab back, and the next message starts a fresh one.
func TestErrorTurnStopsProcess(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	r.tabs.Send(id, "two", nil)
	old, oldEvents := r.run.proc, r.run.events
	oldEvents <- domain.RunEvent{Kind: "turn-end", IsError: true, Subtype: "error_max_turns"}
	r.waitStatus(t, id, domain.StatusCrashed, "turn failed: error_max_turns")
	if !old.isStopped() {
		t.Fatal("process kept alive after an error turn")
	}
	// The dying process's queued turn must not resurrect the tab.
	oldEvents <- domain.RunEvent{Kind: "reply", Text: "late"}
	oldEvents <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	oldEvents <- domain.RunEvent{Kind: "exit", ExitCode: -1}
	time.Sleep(50 * time.Millisecond)
	if tab, _ := r.tabs.Get(id); tab.Status != domain.StatusCrashed || !strings.HasPrefix(tab.Detail, "turn failed") {
		t.Fatalf("%s %q", tab.Status, tab.Detail)
	}
	if th, _ := r.tabs.Thread(id); len(th) != 2 {
		t.Fatalf("late reply written: %+v", th)
	}
	if err := r.tabs.Send(id, "three", nil); err != nil {
		t.Fatalf("a crashed tab must take a message: %v", err)
	}
	if r.run.starts != 2 || !r.run.specs[1].Resume {
		t.Fatalf("starts=%d", r.run.starts)
	}
}

func TestStaleProcessEventsAreIgnored(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	oldEvents := r.run.events
	oldEvents <- domain.RunEvent{Kind: "exit", ExitCode: 1}
	r.waitStatus(t, id, domain.StatusCrashed, "")
	r.tabs.Send(id, "two", nil)
	oldEvents <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	time.Sleep(50 * time.Millisecond)
	if tab, _ := r.tabs.Get(id); tab.Status != domain.StatusWorking {
		t.Fatalf("a dead process's turn-end changed the tab: %s", tab.Status)
	}
}

func TestReplySaveFailureIsSurfaced(t *testing.T) {
	r := newRig()
	var warned []string
	r.tabs.d.Warn = func(m string) { warned = append(warned, m) }
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	r.log.mu.Lock()
	r.log.failing = true
	r.log.mu.Unlock()
	r.run.events <- domain.RunEvent{Kind: "reply", Text: "hello"}
	r.waitStatus(t, id, domain.StatusWorking, "the reply was not saved: disk full")
	r.run.events <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	r.waitStatus(t, id, domain.StatusAwaitingDecision, "replied, but the reply was not saved: disk full")
	if len(warned) != 1 || !strings.Contains(warned[0], "disk full") {
		t.Fatalf("%v", warned)
	}
}

func TestStopAll(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	r.tabs.StopAll()
	if !r.run.proc.isStopped() {
		t.Fatal("child still running")
	}
}

func TestExitWithoutStderr(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	r.run.events <- domain.RunEvent{Kind: "exit", ExitCode: 9}
	r.waitStatus(t, id, domain.StatusCrashed, fmt.Sprint("process exited (9)"))
}

func TestSenderFromSpecialist(t *testing.T) {
	r := newRig()
	id := r.ready(t)
	r.tabs.Send(id, "psst", &domain.Sender{Kind: "specialist", ID: "x", Label: "other"})
	th, _ := r.tabs.Thread(id)
	if th[0].From.Kind != "specialist" || th[0].From.Label != "other" {
		t.Fatalf("%+v", th[0].From)
	}
}
