package httpapi

import (
	"net/http"
	"strings"

	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/config"
)

// New builds the daemon's HTTP handler. events handles the /events socket.
func New(cfg config.Config, roster *app.Roster, events http.Handler) http.Handler {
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
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		tok := r.Header.Get("x-bench-token")
		if tok == "" {
			tok = r.URL.Query().Get("token")
		}
		if tok != cfg.Token {
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		if r.URL.Path == "/api/roster" && r.Method == http.MethodGet {
			writeJSON(w, http.StatusOK, map[string]any{"rows": Rows(roster.List())})
			return
		}
		writeError(w, http.StatusNotImplemented, "not in the Go daemon yet")
	})
}
