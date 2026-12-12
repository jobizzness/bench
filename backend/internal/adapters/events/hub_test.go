package events

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/domain"
)

func dial(t *testing.T, h *Hub, query string) (*websocket.Conn, context.Context) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/events"+query, nil)
	if err != nil {
		t.Fatal(err)
	}
	return c, ctx
}

const empty = `{"type":"roster","rows":[],"pinnedKeyNotice":null,"selfUpdate":null}`

func TestFirstAndChangedMessages(t *testing.T) {
	r := app.NewRoster(app.EmptyStore{})
	c, ctx := dial(t, New("tok", r), "?token=tok")
	defer c.CloseNow()
	for i := 0; i < 2; i++ {
		if i == 1 {
			r.Changed()
		}
		_, b, err := c.Read(ctx)
		if err != nil || string(b) != empty {
			t.Fatalf("msg %d: %v %q", i, err, b)
		}
	}
}

func TestWrongToken(t *testing.T) {
	for _, q := range []string{"?token=nope", ""} {
		c, ctx := dial(t, New("tok", app.NewRoster(app.EmptyStore{})), q)
		_, _, err := c.Read(ctx)
		if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
			t.Fatalf("%q: %v", q, err)
		}
		var ce websocket.CloseError
		if !errors.As(err, &ce) || ce.Reason != "unauthorized" {
			t.Fatalf("reason %v", err)
		}
	}
}

func TestReleasedAfterClose(t *testing.T) {
	r := app.NewRoster(app.EmptyStore{})
	h := New("tok", r)
	c, ctx := dial(t, h, "?token=tok")
	c.Read(ctx)
	c.Close(websocket.StatusNormalClosure, "")
	deadline := time.Now().Add(2 * time.Second)
	for {
		h.mu.Lock()
		n := len(h.conns)
		h.mu.Unlock()
		if n == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("connection not released")
		}
		time.Sleep(10 * time.Millisecond)
	}
	done := make(chan struct{})
	go func() { r.Changed(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Changed blocked")
	}
}

func TestCloseSaysStopping(t *testing.T) {
	h := New("tok", app.NewRoster(app.EmptyStore{}))
	c, ctx := dial(t, h, "?token=tok")
	c.Read(ctx)
	go h.Close()
	_, _, err := c.Read(ctx)
	if websocket.CloseStatus(err) != websocket.StatusGoingAway {
		t.Fatal(err)
	}
}

type store struct {
	mu   sync.Mutex
	tabs []domain.Tab
}

func (s *store) List() []domain.Tab {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]domain.Tab{}, s.tabs...)
}

func (s *store) set(n int, label string) {
	tabs := make([]domain.Tab, n)
	for i := range tabs {
		tabs[i] = domain.Tab{ID: fmt.Sprint(i), Label: label}
	}
	s.mu.Lock()
	s.tabs = tabs
	s.mu.Unlock()
}

// A burst of changes ends with the latest roster on the wire, and no message
// is ever older than the one before it.
func TestLatestWinsAndNeverStale(t *testing.T) {
	st := &store{}
	r := app.NewRoster(st)
	c, ctx := dial(t, New("tok", r), "?token=tok")
	defer c.CloseNow()
	for i := 1; i <= 50; i++ {
		st.set(i, "x")
		r.Changed()
	}
	last := 0
	for last != 50 {
		_, b, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("never saw the final roster, last=%d: %v", last, err)
		}
		var m struct{ Rows []json.RawMessage }
		json.Unmarshal(b, &m)
		if len(m.Rows) < last {
			t.Fatalf("stale snapshot: %d after %d", len(m.Rows), last)
		}
		last = len(m.Rows)
	}
}

// A client that never reads must not hold up whoever calls Changed.
func TestStalledClientDoesNotBlockChanged(t *testing.T) {
	st := &store{}
	st.set(30000, "a-long-label-to-make-the-message-big-enough-to-fill-socket-buffers")
	r := app.NewRoster(st)
	h := New("tok", r)
	c, _ := dial(t, h, "?token=tok") // connected, never read
	defer c.CloseNow()
	time.Sleep(300 * time.Millisecond) // let the writer wedge on the full socket
	start := time.Now()
	for i := 0; i < 20; i++ {
		r.Changed()
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("Changed blocked for %v", d)
	}
}
