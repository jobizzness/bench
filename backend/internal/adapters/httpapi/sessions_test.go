package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jobizzness/bench/backend/internal/adapters/wire"
	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/config"
	"github.com/jobizzness/bench/backend/internal/domain"
)

type fakeSessions struct {
	mu      sync.Mutex
	gate    chan struct{} // when set, Send waits on it
	opened  []app.OpenInput
	openErr error
	sendErr error
	sent    []string
	froms   []*domain.Sender
	tabs    map[string]domain.Tab
	thread  []domain.Entry
}

func (f *fakeSessions) Open(in app.OpenInput) (string, string, error) {
	if f.openErr != nil {
		return "", "", f.openErr
	}
	f.opened = append(f.opened, in)
	return "id1", "haiku", nil
}
func (f *fakeSessions) Send(id, text string, from *domain.Sender) error {
	if f.gate != nil {
		<-f.gate
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.sendErr != nil {
		return f.sendErr
	}
	f.sent = append(f.sent, text)
	f.froms = append(f.froms, from)
	return nil
}
func (f *fakeSessions) Thread(id string) ([]domain.Entry, error) {
	if _, ok := f.tabs[id]; !ok {
		return nil, app.ErrNoTab
	}
	return f.thread, nil
}
func (f *fakeSessions) Get(id string) (domain.Tab, bool) { t, ok := f.tabs[id]; return t, ok }

type fakeProjects struct{}

func (fakeProjects) List() ([]domain.Project, error) {
	return []domain.Project{{Name: "a", Path: "/r/a"}}, nil
}

func post(h http.Handler, url, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", url, strings.NewReader(body))
	req.Header.Set("x-bench-token", "tok")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func build(t *testing.T, f *fakeSessions) http.Handler {
	t.Helper()
	dir := t.TempDir()
	ev := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
	return New(config.Config{ClientDir: dir, Token: "tok"}, app.NewRoster(app.EmptyStore{}), ev, f, fakeProjects{})
}

func TestProjects(t *testing.T) {
	r := do(build(t, &fakeSessions{}), "GET", "/api/projects", map[string]string{"x-bench-token": "tok"})
	if r.Code != 200 || strings.TrimSpace(r.Body.String()) != `{"projects":[{"name":"a","path":"/r/a"}]}` {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
}

func TestOpenSession(t *testing.T) {
	f := &fakeSessions{}
	h := build(t, f)
	r := post(h, "/api/sessions", `{"project":"/r/a","label":"hello","model":"haiku","createdBy":"x"}`)
	if r.Code != 200 || strings.TrimSpace(r.Body.String()) != `{"id":"id1","model":"haiku"}` {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
	if in := f.opened[0]; !in.Isolated || in.CreatedBy != "x" || in.Model != "haiku" {
		t.Fatalf("%+v", in)
	}
	post(h, "/api/sessions", `{"project":"/r/a","label":"hello","isolated":false}`)
	if len(f.opened) != 2 || f.opened[1].Isolated {
		t.Fatalf("%+v", f.opened)
	}
}

func TestOpenSessionRefusals(t *testing.T) {
	f := &fakeSessions{}
	h := build(t, f)
	cases := []struct{ body, want string }{
		{`{"label":"x"}`, `project and label are required`},
		{`{"project":"/r/a"}`, `project and label are required`},
		{`not json`, `project and label are required`},
		{`{"project":"/r/a","label":"   "}`, `that label is empty or too long to name anything`},
		{`{"project":"/r/a","label":"` + strings.Repeat("a", 81) + `"}`, `that label is empty or too long to name anything`},
	}
	for _, c := range cases {
		r := post(h, "/api/sessions", c.body)
		if r.Code != 400 || strings.TrimSpace(r.Body.String()) != `{"error":"`+c.want+`"}` {
			t.Errorf("%s: %d %s", c.body, r.Code, r.Body)
		}
	}
	if len(f.opened) != 0 {
		t.Fatal("opened something")
	}
	f.openErr = errors.New("boom")
	if r := post(h, "/api/sessions", `{"project":"/r/a","label":"x"}`); r.Code != 400 || strings.TrimSpace(r.Body.String()) != `{"error":"boom"}` {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
}

func TestMessage(t *testing.T) {
	f := &fakeSessions{tabs: map[string]domain.Tab{"t1": {ID: "t1", Label: "one"}, "t2": {ID: "t2", Label: "two"}}}
	h := build(t, f)
	if r := post(h, "/api/sessions/nope/message", `{"text":"x"}`); r.Code != 404 || !strings.Contains(r.Body.String(), `"no such session"`) {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
	if r := post(h, "/api/sessions/t1/message", `{"text":"  "}`); r.Code != 400 || !strings.Contains(r.Body.String(), `"text is required"`) {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
	if r := post(h, "/api/sessions/t1/message", ` {"text":" hi "} `); r.Code != 200 || strings.TrimSpace(r.Body.String()) != `{"ok":true}` {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
	if f.sent[0] != "hi" || f.froms[0] != nil {
		t.Fatalf("%q %v", f.sent, f.froms)
	}
	post(h, "/api/sessions/t1/message", `{"text":"psst","from":"t2"}`)
	if got := f.froms[1]; got == nil || got.Kind != "specialist" || got.ID != "t2" || got.Label != "two" {
		t.Fatalf("%+v", got)
	}
	post(h, "/api/sessions/t1/message", `{"text":"x","from":"unknown-id"}`)
	if f.froms[2] != nil {
		t.Fatal("unknown from should be developer")
	}
	f.sendErr = app.ErrNotRunning
	if r := post(h, "/api/sessions/t1/message", `{"text":"x"}`); r.Code != 409 || !strings.Contains(r.Body.String(), `"session is not running"`) {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
}

func TestMessageDuplicate(t *testing.T) {
	f := &fakeSessions{tabs: map[string]domain.Tab{"t1": {ID: "t1"}}}
	h := build(t, f)
	post(h, "/api/sessions/t1/message", `{"text":"x","messageId":"m1"}`)
	r := post(h, "/api/sessions/t1/message", `{"text":"x","messageId":"m1"}`)
	if r.Code != 200 || strings.TrimSpace(r.Body.String()) != `{"ok":true,"duplicate":true}` || len(f.sent) != 1 {
		t.Fatalf("%d %s sent=%d", r.Code, r.Body, len(f.sent))
	}
	post(h, "/api/sessions/t1/message", `{"text":"x","messageId":"m2"}`)
	if len(f.sent) != 2 {
		t.Fatal("a different id was dropped")
	}
	// A failed send is not remembered, so a retry goes through.
	f.sendErr = errors.New("x")
	post(h, "/api/sessions/t1/message", `{"text":"x","messageId":"m3"}`)
	f.sendErr = nil
	if r := post(h, "/api/sessions/t1/message", `{"text":"x","messageId":"m3"}`); strings.Contains(r.Body.String(), "duplicate") {
		t.Fatal("failed send remembered")
	}
}

func TestThread(t *testing.T) {
	at := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	f := &fakeSessions{tabs: map[string]domain.Tab{"t1": {ID: "t1"}}, thread: []domain.Entry{{Seq: 1, At: at, Kind: "user", Body: "hi", From: &domain.Sender{Kind: "developer"}}}}
	h := build(t, f)
	r := do(h, "GET", "/api/sessions/t1/thread", map[string]string{"x-bench-token": "tok"})
	want := `{"entries":[{"seq":1,"at":"2026-12-12T10:00:00.000Z","kind":"user","body":"hi","from":{"kind":"developer"}}]}`
	if r.Code != 200 || strings.TrimSpace(r.Body.String()) != want {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
	if r := do(h, "GET", "/api/sessions/zz/thread", map[string]string{"x-bench-token": "tok"}); r.Code != 404 || !strings.Contains(r.Body.String(), `"no such session"`) {
		t.Fatalf("%d %s", r.Code, r.Body)
	}
	f.tabs["t1"] = domain.Tab{ID: "t1"}
	f.thread = nil
}

func TestSessionRoutesNeedToken(t *testing.T) {
	h := build(t, &fakeSessions{})
	for _, c := range [][2]string{{"POST", "/api/sessions"}, {"GET", "/api/projects"}, {"POST", "/api/sessions/x/message"}, {"GET", "/api/sessions/x/thread"}} {
		if r := do(h, c[0], c[1], nil); r.Code != 401 {
			t.Errorf("%v: %d", c, r.Code)
		}
	}
}

// The keys of RosterRow in src/shared/types.ts, copied by hand.
var rosterKeys = []string{
	"id", "label", "role", "branch", "isolated", "project", "model", "status", "detail",
	"latestReportSeq", "answeredReportSeq", "startedAt", "tokens", "context", "activity",
	"spend", "answeredBy", "createdBy", "pendingPrompt", "reasoningEffort", "broadcast",
}

func TestRosterRowKeys(t *testing.T) {
	b, _ := json.Marshal(wire.Rows([]domain.Tab{{ID: "a", Label: "l", Status: domain.StatusProvisioning}})[0])
	var got map[string]any
	json.Unmarshal(b, &got)
	if len(got) != len(rosterKeys) {
		t.Errorf("%d keys, want %d: %s", len(got), len(rosterKeys), b)
	}
	for _, k := range rosterKeys {
		if _, ok := got[k]; !ok {
			t.Errorf("missing %s", k)
		}
	}
	if got["reasoningEffort"] != "medium" || got["createdBy"] != nil || got["startedAt"] != nil || got["role"] != "specialist" {
		t.Errorf("defaults: %s", b)
	}
}

func TestOpenRefusesUnlistedProject(t *testing.T) {
	f := &fakeSessions{}
	h := build(t, f)
	for _, p := range []string{"/etc", "/r/a/../b", "/r", "relative"} {
		r := post(h, "/api/sessions", `{"project":"`+p+`","label":"x"}`)
		if r.Code != 400 || strings.TrimSpace(r.Body.String()) != `{"error":"that project is not under the projects root"}` {
			t.Errorf("%s: %d %s", p, r.Code, r.Body)
		}
	}
	if len(f.opened) != 0 {
		t.Fatal("opened a tab outside the root")
	}
	if r := post(h, "/api/sessions", `{"project":"/r/a/","label":"x"}`); r.Code != 200 {
		t.Fatalf("a listed project with a trailing slash: %d %s", r.Code, r.Body)
	}
}

// Two retries of one message arrive together: exactly one is delivered.
func TestConcurrentDuplicateDeliversOnce(t *testing.T) {
	f := &fakeSessions{tabs: map[string]domain.Tab{"t1": {ID: "t1"}}, gate: make(chan struct{})}
	h := build(t, f)
	results := make(chan string, 2)
	for i := 0; i < 2; i++ {
		go func() { results <- post(h, "/api/sessions/t1/message", `{"text":"x","messageId":"m1"}`).Body.String() }()
	}
	// The loser answers at once; the winner is parked in Send.
	var first string
	select {
	case first = <-results:
	case <-time.After(3 * time.Second):
		t.Fatal("no duplicate answer while the first send was in flight")
	}
	if !strings.Contains(first, "duplicate") {
		t.Fatalf("first answer was not the duplicate: %s", first)
	}
	close(f.gate)
	<-results
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.sent) != 1 {
		t.Fatalf("delivered %d times", len(f.sent))
	}
}
