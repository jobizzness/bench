package app

import (
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/jobizzness/bench/backend/internal/domain"
)

type fakeIndex struct {
	mu      sync.Mutex
	recs    []domain.TabRecord
	puts    []domain.TabRecord
	marked  []string
	cleared []string
	putErr  error
	allErr  error
}

func (f *fakeIndex) All() ([]domain.TabRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]domain.TabRecord(nil), f.recs...), f.allErr
}
func (f *fakeIndex) Put(r domain.TabRecord) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.putErr != nil {
		return f.putErr
	}
	f.puts = append(f.puts, r)
	return nil
}
func (f *fakeIndex) MarkResumable(id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.marked = append(f.marked, id)
	return nil
}
func (f *fakeIndex) ClearResume(id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cleared = append(f.cleared, id)
	return nil
}
func (f *fakeIndex) Remove(string) error { return nil }
func (f *fakeIndex) markedIDs() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.marked...)
}

func (r *rig) withIndex() *fakeIndex {
	idx := &fakeIndex{}
	r.tabs.d.Index = idx
	return idx
}

// rec is a record whose index says resumable (or not) explicitly.
func rec(id, model string, resumable bool) domain.TabRecord {
	r := recAbsent(id, model)
	r.Resumable = &resumable
	return r
}

// recAbsent is a record the index says nothing about resumability for.
func recAbsent(id, model string) domain.TabRecord {
	return domain.TabRecord{ID: id, Label: id, Project: "/p", Worktree: "/p/wt/" + id, Branch: "b/" + id,
		ReportsDir: "/p/.bench/reports/" + id, Model: model, Isolated: true}
}

func TestOpenPutsTheRecord(t *testing.T) {
	r := newRig()
	idx := r.withIndex()
	id := r.ready(t)
	if len(idx.puts) != 1 {
		t.Fatalf("%d puts", len(idx.puts))
	}
	p := idx.puts[0]
	if p.ID != id || p.Branch != "bench-go/demo" || p.Worktree != "/p/.claude/worktrees/demo" ||
		p.ReportsDir != "/p/.bench/reports/tab1" || p.Project != "/p" || !p.Isolated || p.Resumable != nil || p.CreatedAt.IsZero() {
		t.Fatalf("%+v", p)
	}
}

func TestPutErrorFailsProvisioning(t *testing.T) {
	r := newRig()
	idx := r.withIndex()
	idx.putErr = errors.New("disk full")
	id, _, _ := r.tabs.Open(OpenInput{Project: "/p", Label: "demo", Isolated: true})
	r.waitStatus(t, id, domain.StatusProvisioningFailed, "saving the tab: disk full")
}

func TestFirstTurnEndMarksResumableOnce(t *testing.T) {
	r := newRig()
	idx := r.withIndex()
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	r.run.events <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	r.waitStatus(t, id, domain.StatusAwaitingDecision, "replied")
	r.tabs.Send(id, "two", nil)
	r.run.events <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	r.waitStatus(t, id, domain.StatusAwaitingDecision, "replied")
	if got := idx.markedIDs(); len(got) != 1 || got[0] != id {
		t.Fatalf("%v", got)
	}
}

func restoreRig(t *testing.T, recs ...domain.TabRecord) (*rig, *fakeIndex) {
	r := newRig()
	idx := r.withIndex()
	idx.recs = recs
	r.tabs.d.Exists = func(p string) bool { return !strings.Contains(p, "gone") }
	r.tabs.d.LatestTurn = func(string) int { return 4 }
	return r, idx
}

func TestRestoreStatuses(t *testing.T) {
	r, _ := restoreRig(t, rec("ok", "haiku", true), rec("gone", "haiku", true), rec("dev", "devin-x", true))
	if err := r.tabs.Restore(); err != nil {
		t.Fatal(err)
	}
	if len(r.changed) != 1 {
		t.Fatalf("Changed called %d times", len(r.changed))
	}
	want := []struct {
		id     string
		status domain.Status
		detail string
	}{
		{"ok", domain.StatusAwaitingDecision, "ready"},
		{"gone", domain.StatusCrashed, "worktree is gone"},
		{"dev", domain.StatusCrashed, "not in the Go daemon yet"},
	}
	list := r.tabs.List()
	if len(list) != 3 {
		t.Fatalf("%d tabs", len(list))
	}
	for i, w := range want {
		if list[i].ID != w.id || list[i].Status != w.status || list[i].Detail != w.detail || list[i].StartedAt != nil || list[i].Branch != "b/"+w.id {
			t.Errorf("%d: %+v", i, list[i])
		}
	}
}

func TestRestoredTabResumesAndCountsTurns(t *testing.T) {
	r, _ := restoreRig(t, rec("ok", "haiku", true))
	r.tabs.Restore()
	if err := r.tabs.Send("ok", "again", nil); err != nil {
		t.Fatal(err)
	}
	if len(r.run.specs) != 1 || !r.run.specs[0].Resume || r.run.specs[0].Worktree != "/p/wt/ok" {
		t.Fatalf("%+v", r.run.specs)
	}
	if got := r.run.proc.texts(); !strings.HasPrefix(got[0], "[bench] Turn 5. This turn's artifact directory is /p/.bench/reports/ok/5\n") {
		t.Fatalf("%q", got)
	}
}

func TestNeverPromptedTabStartsFresh(t *testing.T) {
	r, _ := restoreRig(t, rec("ok", "haiku", false))
	r.tabs.Restore()
	if err := r.tabs.Send("ok", "first", nil); err != nil {
		t.Fatal(err)
	}
	if r.run.specs[0].Resume {
		t.Fatal("--resume on a conversation that does not exist")
	}
}

func TestTabWithAThreadResumesWhenIndexIsSilent(t *testing.T) {
	r, _ := restoreRig(t, recAbsent("ok", "haiku"))
	r.log.es["/p/.bench/reports/ok/thread.jsonl"] = []domain.Entry{{Kind: "user", Body: "x"}}
	r.tabs.Restore()
	r.tabs.Send("ok", "more", nil)
	if !r.run.specs[0].Resume {
		t.Fatal("did not resume")
	}
}

func TestDeadTabsRefuseMessages(t *testing.T) {
	r, _ := restoreRig(t, rec("gone", "haiku", true), rec("dev", "devin-x", true))
	r.tabs.Restore()
	for _, id := range []string{"gone", "dev"} {
		if err := r.tabs.Send(id, "hi", nil); !errors.Is(err, ErrNotRunning) {
			t.Fatalf("%s: %v", id, err)
		}
	}
	if r.run.starts != 0 {
		t.Fatal("started claude")
	}
	if th, _ := r.tabs.Thread("gone"); len(th) != 0 {
		t.Fatal("wrote to the thread")
	}
}

func TestRestoreCorruptIndex(t *testing.T) {
	r, idx := restoreRig(t, rec("ok", "haiku", true))
	want := errors.New("corrupt")
	idx.allErr = want
	if err := r.tabs.Restore(); err != want {
		t.Fatalf("%v", err)
	}
	if len(r.tabs.List()) != 0 || len(r.changed) != 0 {
		t.Fatal("added tabs")
	}
}

func TestExplicitFalseBeatsTheThread(t *testing.T) {
	r, _ := restoreRig(t, rec("ok", "haiku", false))
	r.log.es["/p/.bench/reports/ok/thread.jsonl"] = []domain.Entry{{Kind: "user", Body: "x"}, {Kind: "reply", Body: "y"}}
	r.tabs.Restore()
	if err := r.tabs.Send("ok", "more", nil); err != nil {
		t.Fatal(err)
	}
	if r.run.specs[0].Resume {
		t.Fatal("resumed a conversation the index says is gone")
	}
}
