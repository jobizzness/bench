// Package events serves the /events WebSocket the cockpit gets its roster from.
package events

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/jobizzness/bench/backend/internal/adapters/httpapi"
	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/domain"
)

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

type rosterMessage struct {
	Type            string              `json:"type"`
	Rows            []httpapi.RosterRow `json:"rows"`
	PinnedKeyNotice *struct{}           `json:"pinnedKeyNotice"`
	SelfUpdate      *struct{}           `json:"selfUpdate"`
}

func encode(tabs []domain.Tab) []byte {
	b, _ := json.Marshal(rosterMessage{Type: "roster", Rows: httpapi.Rows(tabs)})
	return b
}

// ServeHTTP upgrades the request. A wrong or missing token gets 1008.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// The token is the guard, as with Node's ws, which checks no Origin: the
	// hosted cockpit connects from another origin.
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	if r.URL.Query().Get("token") != h.token {
		c.Close(websocket.StatusPolicyViolation, "unauthorized")
		return
	}
	h.mu.Lock()
	h.conns[c] = struct{}{}
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.conns, c)
		h.mu.Unlock()
	}()

	ctx := r.Context()
	var wmu sync.Mutex
	send := func(tabs []domain.Tab) {
		wctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		wmu.Lock()
		defer wmu.Unlock()
		if c.Write(wctx, websocket.MessageText, encode(tabs)) != nil {
			c.CloseNow()
		}
	}
	// Subscribe before the first send so no change falls between them.
	unsub := h.roster.Subscribe(send)
	defer unsub()
	send(h.roster.List())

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
