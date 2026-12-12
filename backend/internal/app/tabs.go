package app

import (
	"errors"
	"fmt"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// Errors the use cases return. Their text is what the cockpit shows.
var (
	ErrBadLabel   = errors.New("that label is empty or too long to name anything")
	ErrNotYet     = errors.New("working in the project checkout is not in the Go daemon yet")
	ErrNoTab      = errors.New("no such session")
	ErrEmpty      = errors.New("text is required")
	ErrNotRunning = errors.New("session is not running")
)

// OpenInput is what opening a tab needs.
type OpenInput struct {
	Project, Label, Model, Role, CreatedBy string
	Isolated                               bool
}

// TabsDeps are the ports and clocks Tabs runs on.
type TabsDeps struct {
	Worktrees
	Runner
	Threads  ThreadLog
	Creds    Credentials
	Projects Projects
	// IDs makes a new tab id.
	IDs func() string
	Now func() time.Time
	// Changed is called after every change to a tab's row.
	Changed func()
	// MkdirAll makes a directory and its parents.
	MkdirAll func(dir string) error
	// RunSpecBase carries PluginDir, HookCommand and the base Env every tab gets.
	RunSpecBase domain.RunSpec
}

// Tabs holds the tabs in memory and runs their turns.
type Tabs struct {
	d    TabsDeps
	mu   sync.Mutex
	tabs map[string]*tab
	ord  []string
}

type tab struct {
	domain.Tab
	reportsDir string
	sendMu     sync.Mutex // serialises Send, so turns number and write in order
	worktree   string
	proc       Process
	cred       domain.Credential
	turn       int // turns sent so far
	pending    int // turns sent and not yet ended
}

// NewTabs builds the service.
func NewTabs(d TabsDeps) *Tabs {
	if d.Changed == nil {
		d.Changed = func() {}
	}
	return &Tabs{d: d, tabs: map[string]*tab{}}
}

// List returns a snapshot of every tab, oldest first. It implements TabStore.
func (s *Tabs) List() []domain.Tab {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]domain.Tab, 0, len(s.ord))
	for _, id := range s.ord {
		out = append(out, s.tabs[id].Tab)
	}
	return out
}

// Get returns one tab's row.
func (s *Tabs) Get(id string) (domain.Tab, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tabs[id]
	if !ok {
		return domain.Tab{}, false
	}
	return t.Tab, true
}

// ReportsDir is where a tab's reports and thread live: with the project.
func (s *Tabs) ReportsDir(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if t, ok := s.tabs[id]; ok {
		return t.reportsDir
	}
	return ""
}

func (s *Tabs) threadPath(t *tab) string { return path.Join(t.reportsDir, "thread.jsonl") }

// Open creates a tab and provisions it in the background.
func (s *Tabs) Open(in OpenInput) (string, string, error) {
	if !domain.LabelUsable(in.Label) {
		return "", "", ErrBadLabel
	}
	if !in.Isolated {
		return "", "", ErrNotYet
	}
	role := domain.AsRole(in.Role)
	model := domain.ModelFor(role, in.Model)
	id := s.d.IDs()
	now := s.d.Now()
	t := &tab{
		Tab: domain.Tab{
			ID: id, Label: in.Label, Project: in.Project, Model: model, Role: role,
			Isolated: true, Status: domain.StatusProvisioning, Detail: "creating worktree",
			StartedAt: &now, CreatedBy: in.CreatedBy,
		},
		reportsDir: path.Join(in.Project, ".bench", "reports", id),
	}
	s.mu.Lock()
	s.tabs[id] = t
	s.ord = append(s.ord, id)
	s.mu.Unlock()
	s.d.Changed()
	go s.provision(t, in)
	return id, model, nil
}

func (s *Tabs) provision(t *tab, in OpenInput) {
	fail := func(step string, err error) {
		s.update(t, func() {
			t.Status, t.Detail, t.StartedAt = domain.StatusProvisioningFailed, step+": "+first(err.Error(), 200), nil
		})
	}
	wt, branch, err := s.d.Worktrees.Create(in.Project, in.Label, t.ID)
	if err != nil {
		fail("create worktree", err)
		return
	}
	s.update(t, func() { t.Branch, t.worktree, t.Detail = branch, wt, "linking dependencies" })
	if err := s.d.Worktrees.Bootstrap(in.Project, wt); err != nil {
		fail("bootstrap", err)
		return
	}
	if err := s.d.MkdirAll(t.reportsDir); err != nil {
		fail("reports dir", err)
		return
	}
	s.update(t, func() { t.Status, t.Detail, t.StartedAt = domain.StatusAwaitingDecision, "ready", nil })
}

// update changes a tab under the lock, then announces it.
func (s *Tabs) update(t *tab, fn func()) {
	s.mu.Lock()
	fn()
	s.mu.Unlock()
	s.d.Changed()
}

// Send writes a message to the tab's thread and hands it to the agent,
// starting the process if there is none. A message sent mid-turn is written
// to the agent's stdin in order, and the CLI runs the turns in sequence.
func (s *Tabs) Send(id, text string, from *domain.Sender) error {
	s.mu.Lock()
	t, ok := s.tabs[id]
	s.mu.Unlock()
	if !ok {
		return ErrNoTab
	}
	if strings.TrimSpace(text) == "" {
		return ErrEmpty
	}
	t.sendMu.Lock()
	defer t.sendMu.Unlock()

	s.mu.Lock()
	st := t.Status
	s.mu.Unlock()
	if st != domain.StatusAwaitingDecision && st != domain.StatusWorking && st != domain.StatusDone {
		return ErrNotRunning
	}
	if from == nil {
		from = &domain.Sender{Kind: "developer"}
	}
	if err := s.d.Threads.Append(s.threadPath(t), domain.Entry{At: s.d.Now(), Kind: "user", Body: text, From: from}); err != nil {
		return err
	}

	s.mu.Lock()
	proc := t.proc
	s.mu.Unlock()
	if proc == nil {
		var err error
		if proc, err = s.startProcess(t); err != nil {
			s.update(t, func() {
				t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, "could not start: "+first(err.Error(), 200), nil
			})
			return err
		}
	}

	s.mu.Lock()
	t.turn++
	t.pending++
	turn := t.turn
	s.mu.Unlock()
	// Working before the write: a fast reply must not find the tab still
	// "ready" and then be overwritten by this.
	now := s.d.Now()
	s.update(t, func() {
		t.Status, t.Detail = domain.StatusWorking, "starting"
		if t.StartedAt == nil {
			t.StartedAt = &now
		}
	})
	if err := proc.Send(s.frame(t, text, turn)); err != nil {
		s.update(t, func() {
			t.pending--
			t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, "could not send: "+first(err.Error(), 200), nil
		})
		return err
	}
	return nil
}

func (s *Tabs) startProcess(t *tab) (Process, error) {
	cred := s.d.Creds.Borrow()
	spec := s.d.RunSpecBase
	spec.ID, spec.Label, spec.Model, spec.Role = t.ID, t.Label, t.Model, t.Role
	s.mu.Lock()
	spec.Worktree = t.worktree
	s.mu.Unlock()
	spec.ReportsDir = t.reportsDir
	spec.Env = map[string]string{}
	for k, v := range s.d.RunSpecBase.Env {
		spec.Env[k] = v
	}
	spec.Env["BENCH_SESSION_ID"] = t.ID
	spec.Env["BENCH_REPORTS_DIR"] = t.reportsDir
	spec.Env["BENCH_SELF_MODEL"] = t.Model
	if cred.ID != "" {
		spec.ClearEnv = []string{"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"}
		for k, v := range cred.Env {
			spec.Env[k] = v
		}
	}
	events := make(chan domain.RunEvent, 16)
	proc, err := s.d.Runner.Start(spec, events)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	t.proc, t.cred = proc, cred
	s.mu.Unlock()
	go s.consume(t, proc, cred, events)
	return proc, nil
}

// frame wraps a prompt as claude-session.ts framed() does, without house
// rules, the nudge or images, which are later slices.
func (s *Tabs) frame(t *tab, text string, turn int) string {
	dir := path.Join(t.reportsDir, fmt.Sprint(turn))
	return fmt.Sprintf("[bench] Turn %d. This turn's artifact directory is %s\n", turn, dir) +
		"If you change files, commit, open a PR or deploy this turn, write a report there - " +
		"bench-report skill, report.html then decision.json - written for a developer who " +
		"did not watch you work: what happened in one sentence, what it means for them, " +
		"details folded away. Bench checks it before your turn ends. Write one too when a " +
		"decision needs them, a spec needs approving, or you are stuck. Otherwise just reply: " +
		"the bench-reply skill where the answer has structure, plain prose where it does not.\n" +
		"If this turn takes more than a couple of steps, keep a checklist at " +
		path.Join(dir, "plan.json") + ` - {"steps":[{"text":"...","state":"todo|doing|done"}]} - ` +
		"and update it as you go. It is the only way the developer can see where " +
		"you have got to while you work.\n\n" + text
}

func (s *Tabs) consume(t *tab, proc Process, cred domain.Credential, events <-chan domain.RunEvent) {
	for ev := range events {
		switch ev.Kind {
		case "reply":
			s.d.Threads.Append(s.threadPath(t), domain.Entry{At: s.d.Now(), Kind: "reply", Body: ev.Text})
		case "turn-end":
			s.turnEnd(t, proc, cred, ev)
		case "exit":
			s.mu.Lock()
			current := t.proc == proc
			if current {
				t.proc, t.pending = nil, 0
			}
			s.mu.Unlock()
			if current {
				detail := lastLine(ev.Stderr)
				if detail == "" {
					detail = fmt.Sprintf("process exited (%d)", ev.ExitCode)
				}
				s.update(t, func() { t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, detail, nil })
			}
			return
		}
	}
}

func (s *Tabs) turnEnd(t *tab, proc Process, cred domain.Credential, ev domain.RunEvent) {
	if ev.IsError && domain.IsUsageLimit(ev.Subtype+" "+ev.Text) {
		if cred.ID != "" {
			s.d.Creds.ReportExhausted(cred.ID, ev.Text)
		}
		s.mu.Lock()
		if t.proc == proc {
			t.proc, t.pending = nil, 0
		}
		s.mu.Unlock()
		proc.Stop()
		s.update(t, func() {
			t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, "usage limit: "+first(ev.Text, 200), nil
		})
		return
	}
	s.update(t, func() {
		if t.pending > 0 {
			t.pending--
		}
		switch {
		case ev.IsError:
			t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, "turn failed: "+ev.Subtype, nil
		case t.pending > 0:
			// Another turn is already queued behind this one.
		default:
			t.Status, t.Detail, t.StartedAt = domain.StatusAwaitingDecision, "replied", nil
		}
	})
}

// Thread returns a tab's conversation.
func (s *Tabs) Thread(id string) ([]domain.Entry, error) {
	s.mu.Lock()
	t, ok := s.tabs[id]
	s.mu.Unlock()
	if !ok {
		return nil, ErrNoTab
	}
	return s.d.Threads.Read(s.threadPath(t))
}

func first(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

func lastLine(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if l := strings.TrimSpace(lines[i]); l != "" {
			return l
		}
	}
	return ""
}
