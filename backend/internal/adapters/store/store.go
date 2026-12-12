// Package store keeps the tab index at <home>/sessions.json, in the format
// the Node daemon writes (src/daemon/store.ts).
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// CorruptIndex means the index exists but cannot be read. Writes refuse
// rather than overwrite what could not be read.
type CorruptIndex struct{ Path, Detail string }

func (e *CorruptIndex) Error() string {
	return fmt.Sprintf("the tab index at %s could not be read: %s", e.Path, e.Detail)
}

// Store is the index. It is safe for concurrent use.
type Store struct {
	path string
	mu   sync.Mutex // one change at a time
	n    atomic.Int64
}

// New returns the index in home.
func New(home string) *Store { return &Store{path: filepath.Join(home, "sessions.json")} }

// Path is the index file.
func (s *Store) Path() string { return s.path }

type rawRec = map[string]json.RawMessage

var required = []string{"id", "label", "project", "worktree", "reportsDir", "model"}

func valid(r rawRec) bool {
	for _, k := range required {
		var v string
		if json.Unmarshal(r[k], &v) != nil {
			return false
		}
	}
	return true
}

// load reads every record, including those that don't pass the check.
func (s *Store) load() ([]rawRec, error) {
	b, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil // no index yet: an empty bench is the truth on a first run
	}
	if err != nil {
		// Unreadable is not empty: the next write would replace the real file.
		return nil, &CorruptIndex{Path: s.path, Detail: err.Error()}
	}
	var recs []rawRec
	if err := json.Unmarshal(b, &recs); err != nil {
		return nil, &CorruptIndex{Path: s.path, Detail: err.Error()}
	}
	for i, r := range recs {
		if r == nil {
			return nil, &CorruptIndex{Path: s.path, Detail: fmt.Sprintf("entry %d is not an object", i)}
		}
	}
	return recs, nil
}

func (s *Store) write(recs []rawRec) error {
	if recs == nil {
		recs = []rawRec{}
	}
	b, err := json.MarshalIndent(recs, "", "  ")
	if err != nil {
		return err
	}
	b = append(b, '\n')
	tmp := fmt.Sprintf("%s.%d.%d.tmp", s.path, os.Getpid(), s.n.Add(1))
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

func (s *Store) change(fn func([]rawRec) ([]rawRec, bool)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.load()
	if err != nil {
		return err
	}
	out, dirty := fn(recs)
	if !dirty {
		return nil
	}
	return s.write(out)
}

func idOf(r rawRec) string {
	var id string
	json.Unmarshal(r["id"], &id)
	return id
}

// All returns the restorable records, in file order.
func (s *Store) All() ([]domain.TabRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	recs, err := s.load()
	if err != nil {
		return nil, err
	}
	out := []domain.TabRecord{}
	for _, r := range recs {
		if valid(r) {
			out = append(out, decode(r))
		}
	}
	return out, nil
}

// Put adds a record, or replaces the one with its id in place.
func (s *Store) Put(rec domain.TabRecord) error {
	return s.change(func(recs []rawRec) ([]rawRec, bool) {
		for _, r := range recs {
			if idOf(r) == rec.ID && valid(r) {
				encode(r, rec)
				return recs, true
			}
		}
		r := rawRec{}
		encode(r, rec)
		return append(recs, r), true
	})
}

// MarkResumable sets resumable on a record.
func (s *Store) MarkResumable(id string) error {
	return s.change(func(recs []rawRec) ([]rawRec, bool) {
		for _, r := range recs {
			if idOf(r) == id && valid(r) {
				if string(r["resumable"]) == "true" {
					return recs, false
				}
				r["resumable"] = json.RawMessage("true")
				return recs, true
			}
		}
		return recs, false
	})
}

// ClearResume records that the CLI holds no conversation for the tab: an
// explicit resumable:false, and no runtimeSessionId, as Node's clearStaleResume does.
func (s *Store) ClearResume(id string) error {
	return s.change(func(recs []rawRec) ([]rawRec, bool) {
		for _, r := range recs {
			if idOf(r) == id && valid(r) {
				_, hasRuntime := r["runtimeSessionId"]
				if string(r["resumable"]) == "false" && !hasRuntime {
					return recs, false
				}
				r["resumable"] = json.RawMessage("false")
				delete(r, "runtimeSessionId")
				return recs, true
			}
		}
		return recs, false
	})
}

// Remove drops a record.
func (s *Store) Remove(id string) error {
	return s.change(func(recs []rawRec) ([]rawRec, bool) {
		out := make([]rawRec, 0, len(recs))
		for _, r := range recs {
			if idOf(r) == id && valid(r) {
				continue
			}
			out = append(out, r)
		}
		return out, len(out) != len(recs)
	})
}

const timeLayout = "2006-01-02T15:04:05.000Z07:00"

func str(r rawRec, k string) string {
	var v string
	json.Unmarshal(r[k], &v)
	return v
}

func decode(r rawRec) domain.TabRecord {
	rec := domain.TabRecord{
		ID: str(r, "id"), Label: str(r, "label"), Role: str(r, "role"),
		Project: str(r, "project"), Worktree: str(r, "worktree"), Branch: str(r, "branch"),
		ReportsDir: str(r, "reportsDir"), Model: str(r, "model"), CreatedBy: str(r, "createdBy"),
		ReasoningEffort: str(r, "reasoningEffort"),
		Isolated:        true,
	}
	json.Unmarshal(r["port"], &rec.Port)
	if raw, ok := r["resumable"]; ok {
		var b bool
		if json.Unmarshal(raw, &b) == nil {
			rec.Resumable = &b
		}
	}
	json.Unmarshal(r["broadcast"], &rec.Broadcast)
	if raw, ok := r["isolated"]; ok {
		var b bool
		if json.Unmarshal(raw, &b) == nil {
			rec.Isolated = b
		}
	}
	if t, err := time.Parse(time.RFC3339Nano, str(r, "createdAt")); err == nil {
		rec.CreatedAt = t
	}
	return rec
}

func set(r rawRec, k string, v any) {
	b, _ := json.Marshal(v)
	r[k] = b
}

// encode writes rec's known fields into r and leaves every other key alone.
func encode(r rawRec, rec domain.TabRecord) {
	set(r, "id", rec.ID)
	set(r, "label", rec.Label)
	if rec.Role != "" {
		set(r, "role", rec.Role)
	} else {
		delete(r, "role")
	}
	set(r, "project", rec.Project)
	set(r, "worktree", rec.Worktree)
	set(r, "branch", rec.Branch)
	set(r, "reportsDir", rec.ReportsDir)
	set(r, "model", rec.Model)
	set(r, "port", rec.Port)
	set(r, "createdAt", rec.CreatedAt.UTC().Format(timeLayout))
	set(r, "isolated", rec.Isolated)
	if rec.CreatedBy != "" {
		set(r, "createdBy", rec.CreatedBy)
	} else {
		r["createdBy"] = json.RawMessage("null")
	}
	if rec.ReasoningEffort != "" {
		set(r, "reasoningEffort", rec.ReasoningEffort)
	} else {
		delete(r, "reasoningEffort")
	}
	// nil says nothing, so what the file already says stays.
	if rec.Resumable != nil {
		set(r, "resumable", *rec.Resumable)
	}
	if rec.Broadcast {
		r["broadcast"] = json.RawMessage("true")
	} else {
		delete(r, "broadcast")
	}
}

// LatestTurn is the highest all-digit directory name under reportsDir, or 0.
// Like Node's, it counts positive integers only.
func LatestTurn(reportsDir string) int {
	ents, err := os.ReadDir(reportsDir)
	if err != nil {
		return 0
	}
	max := 0
	for _, e := range ents {
		n, err := strconv.Atoi(e.Name())
		if err == nil && n > max && e.Name()[0] != '+' && e.Name()[0] != '-' {
			max = n
		}
	}
	return max
}
