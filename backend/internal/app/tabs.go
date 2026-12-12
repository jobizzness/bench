package app

import (
	"errors"
	"fmt"
	"path"
	"regexp"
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
	// Warn reports something worth a log line. Optional.
	Warn func(msg string)
	// MkdirAll makes a directory and its parents.
	MkdirAll func(dir string) error
	// Index keeps the roster on disk. Optional: without it tabs do not survive.
	Index TabIndex
	// Exists says whether a path is there. Optional: nil means it is.
	Exists func(path string) bool
	// LatestTurn is the highest turn number under a reports directory, or 0.
	LatestTurn func(reportsDir string) int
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
	turn       int    // turns sent so far
	ended      bool   // a turn has ended on this tab's CLI session, so it can be resumed
	saveErr    string // why the last reply was not saved, shown on the row
	pending    int    // turns sent and not yet ended
	lastFramed string // the prompt as last handed to the agent, so a retry can resend it
	healed     bool   // this message has already been retried once
}

type noIndex struct{}

func (noIndex) All() ([]domain.TabRecord, error) { return nil, nil }
func (noIndex) Put(domain.TabRecord) error       { return nil }
func (noIndex) MarkResumable(string) error       { return nil }
func (noIndex) ClearResume(string) error         { return nil }
func (noIndex) Remove(string) error              { return nil }

const (
	detailWorktreeGone = "worktree is gone"
	detailNotHere      = "not in the Go daemon yet"
)

var (
	idInUse     = regexp.MustCompile(`(?i)already in use`)
	noConvoFund = regexp.MustCompile(`(?i)no conversation found with session id`)
)

// NewTabs builds the service.
func NewTabs(d TabsDeps) *Tabs {
	if d.Warn == nil {
		d.Warn = func(string) {}
	}
	if d.Changed == nil {
		d.Changed = func() {}
	}
	if d.Index == nil {
		d.Index = noIndex{}
	}
	if d.Exists == nil {
		d.Exists = func(string) bool { return true }
	}
	if d.LatestTurn == nil {
		d.LatestTurn = func(string) int { return 0 }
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
	rec := domain.TabRecord{
		ID: t.ID, Label: t.Label, Role: string(t.Role), Project: in.Project, Worktree: wt, Branch: branch,
		ReportsDir: t.reportsDir, Model: t.Model, CreatedBy: t.CreatedBy, CreatedAt: s.d.Now(), Isolated: true,
	}
	if err := s.d.Index.Put(rec); err != nil {
		fail("saving the tab", err)
		return
	}
	s.update(t, func() { t.Status, t.Detail, t.StartedAt = domain.StatusAwaitingDecision, "ready", nil })
}

// Restore rebuilds the tabs from the index. It returns the index's error
// unchanged, and adds nothing when it does.
func (s *Tabs) Restore() error {
	recs, err := s.d.Index.All()
	if err != nil {
		return err
	}
	for _, rec := range recs {
		s.mu.Lock()
		_, dup := s.tabs[rec.ID]
		s.mu.Unlock()
		if dup {
			continue
		}
		t := &tab{
			Tab: domain.Tab{
				ID: rec.ID, Label: rec.Label, Project: rec.Project, Model: rec.Model, Branch: rec.Branch,
				Role: domain.AsRole(rec.Role), Isolated: rec.Isolated, CreatedBy: rec.CreatedBy,
				Broadcast: rec.Broadcast, ReasoningEffort: rec.ReasoningEffort,
			},
			reportsDir: rec.ReportsDir, worktree: rec.Worktree,
		}
		thread, _ := s.d.Threads.Read(s.threadPath(t))
		t.turn = s.d.LatestTurn(rec.ReportsDir)
		t.ended = rec.Resumable || len(thread) > 0
		switch {
		case !s.d.Exists(rec.Worktree):
			t.Status, t.Detail = domain.StatusCrashed, detailWorktreeGone
		case !domain.IsClaudeModel(rec.Model):
			t.Status, t.Detail = domain.StatusCrashed, detailNotHere
		default:
			t.Status, t.Detail = domain.StatusAwaitingDecision, "ready"
		}
		s.mu.Lock()
		s.tabs[rec.ID] = t
		s.ord = append(s.ord, rec.ID)
		s.mu.Unlock()
	}
	s.d.Changed()
	return nil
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
	st, detail := t.Status, t.Detail
	s.mu.Unlock()
	if st != domain.StatusAwaitingDecision && st != domain.StatusWorking && st != domain.StatusDone && st != domain.StatusCrashed {
		return ErrNotRunning
	}
	// A tab that cannot be revived must not spawn the CLI in a missing directory.
	if st == domain.StatusCrashed && (detail == detailWorktreeGone || detail == detailNotHere) {
		return ErrNotRunning
	}
	if from == nil {
		from = &domain.Sender{Kind: "developer"}
	}
	if err := s.d.Threads.Append(s.threadPath(t), domain.Entry{At: s.d.Now(), Kind: "user", Body: text, From: from}); err != nil {
		return err
	}

	// The turn is counted and the tab working before the process starts, so a
	// process that dies at once finds a turn pending and can be healed.
	s.mu.Lock()
	t.turn++
	t.pending++
	t.healed = false
	t.lastFramed = s.frame(t, text, t.turn)
	framed := t.lastFramed
	proc := t.proc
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
	if proc == nil {
		var err error
		if proc, err = s.startProcess(t, s.d.Creds.Borrow(), t.endedNow(s)); err != nil {
			s.update(t, func() {
				t.pending = 0
				t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, "could not start: "+first(err.Error(), 200), nil
			})
			return err
		}
	}
	if err := proc.Send(framed); err != nil {
		if !s.isCurrent(t, proc) {
			return nil // the process died and was replaced: the retry has the message
		}
		s.update(t, func() {
			t.pending--
			t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, "could not send: "+first(err.Error(), 200), nil
		})
		return err
	}
	return nil
}

func (t *tab) endedNow(s *Tabs) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return t.ended
}

func (s *Tabs) startProcess(t *tab, cred domain.Credential, resume bool) (Process, error) {
	spec := s.d.RunSpecBase
	spec.ID, spec.Label, spec.Model, spec.Role = t.ID, t.Label, t.Model, t.Role
	s.mu.Lock()
	spec.Worktree = t.worktree
	s.mu.Unlock()
	spec.Resume = resume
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
	go s.consume(t, proc, cred, resume, events)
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

func (s *Tabs) consume(t *tab, proc Process, cred domain.Credential, resume bool, events <-chan domain.RunEvent) {
	for ev := range events {
		switch ev.Kind {
		case "reply":
			// A process that has been replaced or stopped no longer speaks for the tab.
			if !s.isCurrent(t, proc) {
				continue
			}
			if err := s.d.Threads.Append(s.threadPath(t), domain.Entry{At: s.d.Now(), Kind: "reply", Body: ev.Text}); err != nil {
				s.d.Warn(fmt.Sprintf("tab %s: could not save a reply: %v", t.ID, err))
				s.update(t, func() {
					t.saveErr = first(err.Error(), 200)
					t.Detail = "the reply was not saved: " + t.saveErr
				})
			}
		case "turn-end":
			s.turnEnd(t, proc, cred, ev)
		case "exit":
			s.exited(t, proc, cred, resume, ev)
			return
		}
	}
}

func (s *Tabs) isCurrent(t *tab, proc Process) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return t.proc == proc
}

// detach forgets proc if it is still the tab's process, and says whether it was.
func (s *Tabs) detach(t *tab, proc Process) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if t.proc != proc {
		return false
	}
	t.proc, t.pending = nil, 0
	return true
}

// markEnded notes that the CLI now holds a conversation for the tab, and
// records it the first time.
func (s *Tabs) markEnded(t *tab) {
	s.mu.Lock()
	flipped := !t.ended
	t.ended = true
	s.mu.Unlock()
	if flipped {
		if err := s.d.Index.MarkResumable(t.ID); err != nil {
			s.d.Warn(fmt.Sprintf("tab %s: could not record that it is resumable: %v", t.ID, err))
		}
	}
}

// retry replaces a failed process and resends the message, once per message.
// It says whether it did; false leaves everything as it found it.
func (s *Tabs) retry(t *tab, old Process, cred domain.Credential, resume bool, detail string) bool {
	t.sendMu.Lock()
	defer t.sendMu.Unlock()
	s.mu.Lock()
	if t.proc != old || t.healed || t.pending == 0 {
		s.mu.Unlock()
		return false
	}
	t.healed = true
	t.proc, t.pending = nil, 0
	framed := t.lastFramed
	s.mu.Unlock()
	old.Stop()
	crash := func(why string) {
		s.update(t, func() {
			t.pending = 0
			t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, why, nil
		})
	}
	proc, err := s.startProcess(t, cred, resume)
	if err != nil {
		crash("could not start: " + first(err.Error(), 200))
		return true
	}
	s.mu.Lock()
	t.pending = 1
	s.mu.Unlock()
	s.update(t, func() { t.Status, t.Detail = domain.StatusWorking, detail })
	if err := proc.Send(framed); err != nil && s.isCurrent(t, proc) {
		crash("could not send: " + first(err.Error(), 200))
	}
	return true
}

func (s *Tabs) exited(t *tab, proc Process, cred domain.Credential, resume bool, ev domain.RunEvent) {
	if !s.isCurrent(t, proc) {
		return
	}
	switch {
	case !resume && idInUse.MatchString(ev.Stderr):
		// The CLI already holds this session id, so there is a conversation to resume.
		s.markEnded(t)
		if s.retry(t, proc, cred, true, "resuming after a session id collision") {
			return
		}
		if s.detachIdle(t, proc) {
			s.update(t, func() {
				t.Status, t.Detail, t.StartedAt = domain.StatusAwaitingDecision, "resumed after a session id collision", nil
			})
			return
		}
	case resume && noConvoFund.MatchString(ev.Stderr):
		// The record claimed a conversation the CLI has no memory of.
		s.mu.Lock()
		t.ended = false
		s.mu.Unlock()
		if err := s.d.Index.ClearResume(t.ID); err != nil {
			s.d.Warn(fmt.Sprintf("tab %s: could not clear the stale resume: %v", t.ID, err))
		}
		if s.retry(t, proc, cred, false, "starting a new conversation") {
			return
		}
	}
	if s.detach(t, proc) {
		detail := lastLine(ev.Stderr)
		if detail == "" {
			detail = fmt.Sprintf("process exited (%d)", ev.ExitCode)
		}
		s.update(t, func() { t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, detail, nil })
	}
}

// detachIdle is detach for a process with no turn pending.
func (s *Tabs) detachIdle(t *tab, proc Process) bool {
	s.mu.Lock()
	idle := t.pending == 0
	s.mu.Unlock()
	return idle && s.detach(t, proc)
}

func (s *Tabs) turnEnd(t *tab, proc Process, cred domain.Credential, ev domain.RunEvent) {
	if !s.isCurrent(t, proc) {
		return
	}
	s.markEnded(t)
	if ev.IsError {
		detail := "turn failed: " + ev.Subtype
		if domain.IsUsageLimit(ev.Subtype + " " + ev.Text) {
			if cred.ID != "" {
				s.d.Creds.ReportExhausted(cred.ID, ev.Text)
				s.mu.Lock()
				healed := t.healed
				s.mu.Unlock()
				if !healed {
					if next := s.d.Creds.Borrow(); next.ID != "" && next.ID != cred.ID &&
						s.retry(t, proc, next, true, "retrying with another credential") {
						return
					}
				}
			}
			detail = "usage limit: " + first(ev.Text, 200)
		}
		// A failed turn ends the process: later messages start a fresh one,
		// resuming this conversation, rather than queueing behind a dead turn.
		if !s.detach(t, proc) {
			return
		}
		proc.Stop()
		s.update(t, func() { t.Status, t.Detail, t.StartedAt = domain.StatusCrashed, detail, nil })
		return
	}
	s.update(t, func() {
		if t.pending > 0 {
			t.pending--
		}
		if t.pending > 0 {
			return // another turn is already queued behind this one
		}
		t.Status, t.StartedAt = domain.StatusAwaitingDecision, nil
		t.Detail = "replied"
		if t.saveErr != "" {
			t.Detail = "replied, but the reply was not saved: " + t.saveErr
			t.saveErr = ""
		}
	})
}

// StopAll stops every running agent process, for shutdown.
func (s *Tabs) StopAll() {
	s.mu.Lock()
	var procs []Process
	for _, t := range s.tabs {
		if t.proc != nil {
			procs = append(procs, t.proc)
			t.proc = nil
		}
	}
	s.mu.Unlock()
	for _, p := range procs {
		p.Stop()
	}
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
