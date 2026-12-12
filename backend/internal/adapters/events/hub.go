// Package events serves the /events WebSocket the cockpit gets its roster from.
package events

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/jobizzness/bench/backend/internal/adapters/wire"
	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/config"
	"github.com/jobizzness/bench/backend/internal/domain"
)

const writeTimeout = 5 * time.Second

// Hub is the /events handler.
type Hub struct {
	token  string
	roster *app.Roster

	mu    sync.Mutex
	conns map[*websocket.Conn]struct{}
}

// New builds the hub. The token guards every connection.
func New(token string, roster *app.Roster) *Hub {
	return &Hub{token: token, roster: roster, conns: map[*websocket.Conn]struct{}{}}
}

// ServeHTTP upgrades the request. A wrong or missing token gets 1008.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// The token is the guard, as with Node's ws, which checks no Origin: the
	// hosted cockpit connects from another origin.
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	if !config.TokenEqual(r.URL.Query().Get("token"), h.token) {
		c.Close(websocket.StatusPolicyViolation, "unauthorized")
		return
	}
	h.mu.Lock()
	h.conns[c] = struct{}{}
	h.mu.Unlock()

	ctx, cancel := context.WithCancel(r.Context())
	// dirty holds at most one pending "the roster changed" mark. The writer
	// reads the roster when it writes, so what goes out is always the latest,
	// never an older snapshot overtaking a newer one, and a slow client can
	// only ever have one write outstanding; Changed never waits on it.
	dirty := make(chan struct{}, 1)
	mark := func() {
		select {
		case dirty <- struct{}{}:
		default:
		}
	}
	unsub := h.roster.Subscribe(func([]domain.Tab) { mark() })

	var writer sync.WaitGroup
	writer.Add(1)
	go func() {
		defer writer.Done()
		for {
			select {
			case <-ctx.Done():
				return
			case <-dirty:
			}
			wctx, wcancel := context.WithTimeout(ctx, writeTimeout)
			err := c.Write(wctx, websocket.MessageText, wire.RosterMessage(h.roster.List()))
			wcancel()
			if err != nil {
				c.CloseNow()
				return
			}
		}
	}()

	defer func() {
		unsub()
		cancel()
		writer.Wait()
		h.mu.Lock()
		delete(h.conns, c)
		h.mu.Unlock()
	}()

	mark() // the first snapshot goes through the same path as every later one

	// Reading is what notices the client going away and answers pings.
	for {
		if _, _, err := c.Read(ctx); err != nil {
			return
		}
	}
}

// Close tells every client the daemon is stopping.
func (h *Hub) Close() {
	h.mu.Lock()
	conns := make([]*websocket.Conn, 0, len(h.conns))
	for c := range h.conns {
		conns = append(conns, c)
	}
	h.mu.Unlock()
	var wg sync.WaitGroup
	for _, c := range conns {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c.Close(websocket.StatusGoingAway, "bench is stopping")
		}()
	}
	wg.Wait()
}
