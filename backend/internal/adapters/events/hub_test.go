package events

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/jobizzness/bench/backend/internal/app"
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
