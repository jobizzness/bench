package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jobizzness/bench/backend/internal/adapters/wire"
	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/domain"
)

// Sessions is what the session routes need from the tabs service.
type Sessions interface {
	Open(in app.OpenInput) (id, model string, err error)
	Send(id, text string, from *domain.Sender) error
	Thread(id string) ([]domain.Entry, error)
	Get(id string) (domain.Tab, bool)
}

const maxBody = 32 << 20

// readBody is the request's JSON object, or an empty one when it isn't JSON
// (src/daemon/server.ts readBody).
func readBody(r *http.Request) map[string]any {
	b, err := io.ReadAll(io.LimitReader(r.Body, maxBody))
	body := map[string]any{}
	if err == nil {
		json.Unmarshal(b, &body)
	}
	if body == nil {
		body = map[string]any{}
	}
	return body
}

// str is JS's String(v) for the values a JSON body can hold, with null and
// absent both empty.
func str(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case bool, float64:
		return fmt.Sprint(x)
	}
	b, _ := json.Marshal(v)
	return string(b)
}

var (
	messageRoute = regexp.MustCompile(`^/api/sessions/([^/]+)/message$`)
	threadRoute  = regexp.MustCompile(`^/api/sessions/([^/]+)/thread$`)
)

const duplicateWindow = 60 * time.Second

// sessionRoutes answers the project and session routes. It reports whether
// the request was one of them.
type sessionRoutes struct {
	sessions Sessions
	projects app.Projects

	mu   sync.Mutex
	seen map[string]time.Time // messageId -> when it was delivered
}

// reserve claims a messageId for delivery. It returns false when the id was
// already claimed within the window, so two concurrent retries cannot both
// deliver.
func (s *sessionRoutes) reserve(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for k, at := range s.seen {
		if now.Sub(at) > duplicateWindow {
			delete(s.seen, k)
		}
	}
	if _, dup := s.seen[id]; dup {
		return false
	}
	s.seen[id] = now
	return true
}

// release gives a claim back, when delivery failed and a retry should go through.
func (s *sessionRoutes) release(id string) {
	s.mu.Lock()
	delete(s.seen, id)
	s.mu.Unlock()
}

func (s *sessionRoutes) serve(w http.ResponseWriter, r *http.Request) bool {
	p := r.URL.Path
	switch {
	case p == "/api/projects" && r.Method == http.MethodGet:
		list, _ := s.projects.List()
		type row struct {
			Name string `json:"name"`
			Path string `json:"path"`
		}
		rows := make([]row, 0, len(list))
		for _, pr := range list {
			rows = append(rows, row{pr.Name, pr.Path})
		}
		writeJSON(w, http.StatusOK, map[string]any{"projects": rows})
	case p == "/api/sessions" && r.Method == http.MethodPost:
		s.open(w, r)
	case messageRoute.MatchString(p) && r.Method == http.MethodPost:
		s.message(w, r, messageRoute.FindStringSubmatch(p)[1])
	case threadRoute.MatchString(p) && r.Method == http.MethodGet:
		id := threadRoute.FindStringSubmatch(p)[1]
		entries, err := s.sessions.Thread(id)
		if errors.Is(err, app.ErrNoTab) {
			writeError(w, http.StatusNotFound, "no such session")
			return true
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"entries": wire.Entries(entries)})
	default:
		return false
	}
	return true
}

// listed reports whether path is one of the projects Bench knows. Unlike
// Node, which opens any path, Go only opens tabs in the projects root.
func (s *sessionRoutes) listed(project string) bool {
	list, _ := s.projects.List()
	for _, p := range list {
		if filepath.Clean(p.Path) == filepath.Clean(project) {
			return true
		}
	}
	return false
}

func (s *sessionRoutes) open(w http.ResponseWriter, r *http.Request) {
	body := readBody(r)
	project, label := str(body["project"]), str(body["label"])
	if project == "" || label == "" {
		writeError(w, http.StatusBadRequest, "project and label are required")
		return
	}
	if !domain.LabelUsable(label) {
		writeError(w, http.StatusBadRequest, app.ErrBadLabel.Error())
		return
	}
	if !s.listed(project) {
		writeError(w, http.StatusBadRequest, "that project is not under the projects root")
		return
	}
	in := app.OpenInput{
		Project: project, Label: label, Model: str(body["model"]), Role: str(body["role"]),
		Isolated: body["isolated"] != false,
	}
	if c, ok := body["createdBy"].(string); ok {
		in.CreatedBy = c
	}
	id, model, err := s.sessions.Open(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"id": id, "model": model})
}

func (s *sessionRoutes) message(w http.ResponseWriter, r *http.Request, id string) {
	if _, ok := s.sessions.Get(id); !ok {
		writeError(w, http.StatusNotFound, "no such session")
		return
	}
	body := readBody(r)
	text := strings.TrimSpace(str(body["text"]))
	if text == "" {
		writeError(w, http.StatusBadRequest, "text is required")
		return
	}
	messageID, _ := body["messageId"].(string)
	key := id + "\x00" + messageID
	if messageID != "" && !s.reserve(key) {
		writeJSON(w, http.StatusOK, struct {
			OK        bool `json:"ok"`
			Duplicate bool `json:"duplicate"`
		}{true, true})
		return
	}
	var from *domain.Sender
	if f, _ := body["from"].(string); f != "" {
		if t, ok := s.sessions.Get(f); ok {
			from = &domain.Sender{Kind: "specialist", ID: t.ID, Label: t.Label}
		}
	}
	err := s.sessions.Send(id, text, from)
	if err != nil && messageID != "" {
		s.release(key)
	}
	switch {
	case errors.Is(err, app.ErrNoTab):
		writeError(w, http.StatusNotFound, "no such session")
	case errors.Is(err, app.ErrEmpty):
		writeError(w, http.StatusBadRequest, "text is required")
	case errors.Is(err, app.ErrNotRunning):
		writeError(w, http.StatusConflict, "session is not running")
	case err != nil:
		writeError(w, http.StatusInternalServerError, err.Error())
	default:
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}
