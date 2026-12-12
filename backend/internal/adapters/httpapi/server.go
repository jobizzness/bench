package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/jobizzness/bench/backend/internal/adapters/wire"
	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/config"
)

// New builds the daemon's HTTP handler. events handles the /events socket.
//
// Only the CORS preflight, /events (which checks its own token), the shell
// and the static table answer without a token. Every other path, known or
// not, is behind it, as in Node.
func New(cfg config.Config, roster *app.Roster, events http.Handler, sessions Sessions, projects app.Projects) http.Handler {
	routes := &sessionRoutes{sessions: sessions, projects: projects, seen: map[string]time.Time{}}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		setCORS(w.Header(), origin)
		if r.Method == http.MethodOptions && origin != "" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.URL.Path == "/events" {
			events.ServeHTTP(w, r)
			return
		}
		if serveStatic(w, r, cfg.ClientDir) {
			return
		}
		tok := r.Header.Get("x-bench-token")
		if tok == "" {
			tok = r.URL.Query().Get("token")
		}
		if !config.TokenEqual(tok, cfg.Token) {
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		if routes.serve(w, r) {
			return
		}
		switch {
		case r.URL.Path == "/api/roster" && r.Method == http.MethodGet:
			writeJSON(w, http.StatusOK, map[string]any{"rows": wire.Rows(roster.List())})
		case r.URL.Path == "/manifest.webmanifest":
			// Not a JSON route: the cockpit's pwa.ts asks for it, and a plain
			// 501 is what the design says until its slice.
			http.Error(w, "not in the Go daemon yet", http.StatusNotImplemented)
		case strings.HasPrefix(r.URL.Path, "/api/"):
			writeError(w, http.StatusNotImplemented, "not in the Go daemon yet")
		default:
			writeError(w, http.StatusNotFound, "not found")
		}
	})
}
