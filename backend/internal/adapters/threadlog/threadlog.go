// Package threadlog stores a tab's thread as JSON lines, in the format of
// src/daemon/thread.ts.
package threadlog

import (
	"bufio"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jobizzness/bench/backend/internal/adapters/wire"
	"github.com/jobizzness/bench/backend/internal/domain"
)

// Log appends and reads thread files.
type Log struct{ mu sync.Mutex }

// New returns a Log.
func New() *Log { return &Log{} }

// Append writes one entry as one line, creating parent directories.
func (l *Log) Append(path string, e domain.Entry) error {
	te := wire.Entries([]domain.Entry{e})[0]
	te.Seq = 0
	b, err := json.Marshal(te)
	if err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	_, werr := f.Write(append(b, '\n'))
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	return werr
}

// Read returns the entries, numbered from 1 in line order. A corrupt line is
// skipped and later entries renumber. A missing file is an empty thread.
func (l *Log) Read(path string) ([]domain.Entry, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	entries := []domain.Entry{}
	f, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return entries, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 64*1024)
	for {
		line, rerr := r.ReadString('\n')
		if t := strings.TrimSpace(line); t != "" {
			var te wire.ThreadEntry
			if json.Unmarshal([]byte(t), &te) == nil {
				at, _ := time.Parse(time.RFC3339Nano, te.At)
				e := domain.Entry{Seq: len(entries) + 1, At: at, Kind: te.Kind, Body: te.Body}
				if te.From != nil {
					e.From = &domain.Sender{Kind: te.From.Kind, ID: te.From.ID, Label: te.From.Label}
				}
				entries = append(entries, e)
			}
		}
		if rerr != nil {
			break
		}
	}
	return entries, nil
}
