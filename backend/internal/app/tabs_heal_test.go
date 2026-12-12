package app

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// seqCreds lends keys in order, repeating the last.
type seqCreds struct {
	mu        sync.Mutex
	keys      []string
	n         int
	exhausted []string
}

func (c *seqCreds) Borrow() domain.Credential {
	c.mu.Lock()
	defer c.mu.Unlock()
	k := c.keys[min(c.n, len(c.keys)-1)]
	c.n++
	return domain.Credential{ID: k, Env: map[string]string{"CLAUDE_CODE_OAUTH_TOKEN": "tok-" + k}}
}
func (c *seqCreds) ReportExhausted(id, said string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.exhausted = append(c.exhausted, id)
}
func (c *seqCreds) reported() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.exhausted...)
}

func (r *fakeRunner) snapshot() ([]domain.RunSpec, chan<- domain.RunEvent, *fakeProc) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]domain.RunSpec(nil), r.specs...), r.events, r.proc
}

func (r *fakeRunner) waitStarts(t *testing.T, n int) {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if specs, _, _ := r.snapshot(); len(specs) >= n {
			return
		}
	}
	specs, _, _ := r.snapshot()
	t.Fatalf("want %d starts, have %d", n, len(specs))
}

func healRig(keys ...string) (*rig, *fakeIndex, *seqCreds) {
	r := newRig()
	idx := r.withIndex()
	c := &seqCreds{keys: keys}
	r.tabs.d.Creds = c
	return r, idx, c
}

var limit = domain.RunEvent{Kind: "turn-end", IsError: true, Subtype: "success", Text: "You've hit your session limit"}

func TestUsageLimitRotatesOnce(t *testing.T) {
	r, idx, c := healRig("k1", "k2")
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	_, ev, p1 := r.run.snapshot()
	first := p1.texts()[0]
	ev <- limit
	r.run.waitStarts(t, 2)
	specs, ev2, p2 := r.run.snapshot()
	if got := c.reported(); len(got) != 1 || got[0] != "k1" {
		t.Fatalf("%v", got)
	}
	if specs[1].Env["CLAUDE_CODE_OAUTH_TOKEN"] != "tok-k2" || !specs[1].Resume || specs[0].Resume {
		t.Fatalf("%+v", specs)
	}
	r.waitStatus(t, id, domain.StatusWorking, "retrying with another credential")
	for end := time.Now().Add(3 * time.Second); len(p2.texts()) == 0 && time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
	}
	if got := p2.texts(); len(got) != 1 || got[0] != first {
		t.Fatalf("resent %q, want %q", got, first)
	}
	if !p1.isStopped() {
		t.Fatal("old process left running")
	}
	ev2 <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	r.waitStatus(t, id, domain.StatusAwaitingDecision, "replied")
	if got := idx.markedIDs(); len(got) != 1 {
		t.Fatalf("marked %v", got)
	}
}

func TestUsageLimitSameKeyCrashes(t *testing.T) {
	r, _, _ := healRig("k1")
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	_, ev, _ := r.run.snapshot()
	ev <- limit
	r.waitStatus(t, id, domain.StatusCrashed, "usage limit:")
	if specs, _, _ := r.run.snapshot(); len(specs) != 1 {
		t.Fatalf("%d starts", len(specs))
	}
}

func TestTwoUsageLimitsRetryOnce(t *testing.T) {
	r, _, c := healRig("k1", "k2", "k3")
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	_, ev, _ := r.run.snapshot()
	ev <- limit
	r.run.waitStarts(t, 2)
	_, ev2, _ := r.run.snapshot()
	ev2 <- limit
	r.waitStatus(t, id, domain.StatusCrashed, "usage limit:")
	time.Sleep(50 * time.Millisecond)
	if specs, _, _ := r.run.snapshot(); len(specs) != 2 {
		t.Fatalf("%d starts", len(specs))
	}
	if got := c.reported(); len(got) != 2 || got[1] != "k2" {
		t.Fatalf("%v", got)
	}
}

func TestSessionIDCollisionResumes(t *testing.T) {
	r, idx, _ := healRig("")
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	_, ev, p1 := r.run.snapshot()
	first := p1.texts()[0]
	ev <- domain.RunEvent{Kind: "exit", ExitCode: 1, Stderr: "Error: Session ID abc is already in use."}
	r.run.waitStarts(t, 2)
	specs, _, p2 := r.run.snapshot()
	if !specs[1].Resume {
		t.Fatal("did not resume")
	}
	if got := idx.markedIDs(); len(got) != 1 {
		t.Fatalf("%v", got)
	}
	r.waitStatus(t, id, domain.StatusWorking, "resuming after a session id collision")
	for end := time.Now().Add(3 * time.Second); len(p2.texts()) == 0 && time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
	}
	if got := p2.texts(); len(got) != 1 || got[0] != first {
		t.Fatalf("%q", got)
	}
}

func TestStaleResumeStartsFresh(t *testing.T) {
	r, idx, _ := healRig("")
	idx.recs = []domain.TabRecord{rec("ok", "haiku", true)}
	r.tabs.Restore()
	r.tabs.Send("ok", "hi", nil)
	_, ev, _ := r.run.snapshot()
	ev <- domain.RunEvent{Kind: "exit", ExitCode: 1, Stderr: "No conversation found with session ID x"}
	r.run.waitStarts(t, 2)
	specs, ev2, _ := r.run.snapshot()
	if !specs[0].Resume || specs[1].Resume {
		t.Fatalf("%+v", specs)
	}
	if len(idx.cleared) != 1 || idx.cleared[0] != "ok" {
		t.Fatalf("%v", idx.cleared)
	}
	r.waitStatus(t, "ok", domain.StatusWorking, "starting a new conversation")
	// A second identical failure is not retried again.
	ev2 <- domain.RunEvent{Kind: "exit", ExitCode: 1, Stderr: "No conversation found with session ID x"}
	r.waitStatus(t, "ok", domain.StatusCrashed, "No conversation found")
	time.Sleep(50 * time.Millisecond)
	if specs, _, _ := r.run.snapshot(); len(specs) != 2 {
		t.Fatalf("%d starts", len(specs))
	}
}

func waitTexts(t *testing.T, p *fakeProc, n int) []string {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if got := p.texts(); len(got) >= n {
			return got
		}
	}
	t.Fatalf("want %d texts, have %q", n, p.texts())
	return nil
}

func TestHealResendsEveryUnansweredPromptInOrder(t *testing.T) {
	r, _, _ := healRig("k1", "k2")
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	r.tabs.Send(id, "two", nil)
	_, ev, p1 := r.run.snapshot()
	sent := waitTexts(t, p1, 2)
	// The first turn is answered, the second hits the limit.
	ev <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	time.Sleep(50 * time.Millisecond)
	ev <- limit
	r.run.waitStarts(t, 2)
	_, _, p2 := r.run.snapshot()
	got := waitTexts(t, p2, 1)
	time.Sleep(30 * time.Millisecond)
	got = p2.texts()
	if len(got) != 1 || got[0] != sent[1] {
		t.Fatalf("resent %q, want only %q", got, sent[1])
	}
}

func TestHealResendsAllWhenNothingWasAnswered(t *testing.T) {
	r, _, _ := healRig("k1", "k2")
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	r.tabs.Send(id, "two", nil)
	_, ev, p1 := r.run.snapshot()
	sent := waitTexts(t, p1, 2)
	ev <- limit
	r.run.waitStarts(t, 2)
	_, _, p2 := r.run.snapshot()
	got := waitTexts(t, p2, 2)
	if got[0] != sent[0] || got[1] != sent[1] {
		t.Fatalf("%q != %q", got, sent)
	}
}

func TestCrashSaysHowManyMessagesWereNotAnswered(t *testing.T) {
	r, _, _ := healRig("k1")
	id := r.ready(t)
	r.tabs.Send(id, "one", nil)
	r.tabs.Send(id, "two", nil)
	_, ev, _ := r.run.snapshot()
	ev <- domain.RunEvent{Kind: "exit", ExitCode: 1, Stderr: "boom"}
	r.waitStatus(t, id, domain.StatusCrashed, "boom - 2 message(s) not answered, send again")
	// An idle tab that dies says nothing of the kind.
	r2, _, _ := healRig("k1")
	id2 := r2.ready(t)
	r2.tabs.Send(id2, "one", nil)
	_, ev2, _ := r2.run.snapshot()
	ev2 <- domain.RunEvent{Kind: "turn-end", Subtype: "success"}
	r2.waitStatus(t, id2, domain.StatusAwaitingDecision, "replied")
	ev2 <- domain.RunEvent{Kind: "exit", ExitCode: 1, Stderr: "boom"}
	r2.waitStatus(t, id2, domain.StatusCrashed, "boom")
	if tab, _ := r2.tabs.Get(id2); tab.Detail != "boom" {
		t.Fatal(tab.Detail)
	}
	// And the dropped prompts are not resent by a later heal.
	r2.tabs.Send(id2, "again", nil)
	_, _, p := r2.run.snapshot()
	if got := waitTexts(t, p, 1); len(got) != 1 {
		t.Fatalf("%q", got)
	}
}

func TestFailedSendLeavesTheTabCrashed(t *testing.T) {
	r, _, _ := healRig("k1")
	r.run.sendErrs = map[int]error{0: errors.New("broken pipe")}
	id := r.ready(t)
	if err := r.tabs.Send(id, "hi", nil); err == nil {
		t.Fatal("no error")
	}
	tab, _ := r.tabs.Get(id)
	if tab.Status != domain.StatusCrashed || !strings.HasPrefix(tab.Detail, "could not send: broken pipe") {
		t.Fatalf("%s %q", tab.Status, tab.Detail)
	}
	// The dead process is not reused: the next message starts another.
	r.run.sendErrs = nil
	if err := r.tabs.Send(id, "again", nil); err != nil {
		t.Fatal(err)
	}
	if specs, _, _ := r.run.snapshot(); len(specs) != 2 {
		t.Fatalf("%d starts", len(specs))
	}
}

func TestFailedResendAfterHealCrashesNotWorking(t *testing.T) {
	r, _, _ := healRig("k1", "k2")
	r.run.sendErrs = map[int]error{1: errors.New("broken pipe")}
	id := r.ready(t)
	r.tabs.Send(id, "hi", nil)
	_, ev, _ := r.run.snapshot()
	ev <- limit
	r.waitStatus(t, id, domain.StatusCrashed, "could not send: broken pipe")
	time.Sleep(50 * time.Millisecond)
	if tab, _ := r.tabs.Get(id); tab.Status != domain.StatusCrashed {
		t.Fatalf("%s %q", tab.Status, tab.Detail)
	}
}

func TestEachKindOfHealGetsItsOwnRetry(t *testing.T) {
	r, idx, _ := healRig("k1", "k2")
	idx.recs = []domain.TabRecord{rec("ok", "haiku", true)}
	r.tabs.Restore()
	r.tabs.Send("ok", "hi", nil)
	_, ev, _ := r.run.snapshot()
	ev <- limit // usage limit: retried on k2, resuming
	r.run.waitStarts(t, 2)
	_, ev2, _ := r.run.snapshot()
	// The resumed process finds no conversation: a stale-resume heal is still available.
	ev2 <- domain.RunEvent{Kind: "exit", ExitCode: 1, Stderr: "No conversation found with session ID x"}
	r.run.waitStarts(t, 3)
	specs, _, _ := r.run.snapshot()
	if !specs[1].Resume || specs[2].Resume {
		t.Fatalf("%+v", specs)
	}
	r.waitStatus(t, "ok", domain.StatusWorking, "starting a new conversation")
}
