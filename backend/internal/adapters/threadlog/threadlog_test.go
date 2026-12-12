package threadlog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jobizzness/bench/backend/internal/domain"
)

func TestAppendFormat(t *testing.T) {
	p := filepath.Join(t.TempDir(), "a", "b", "thread.jsonl")
	at := time.Date(2026, 12, 12, 10, 0, 0, 123_000_000, time.FixedZone("x", 3600))
	if err := New().Append(p, domain.Entry{At: at, Kind: "user", Body: "hi"}); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	want := `{"at":"2026-12-12T09:00:00.123Z","kind":"user","body":"hi"}` + "\n"
	if string(b) != want {
		t.Fatalf("got %q want %q", b, want)
	}
}

func TestReadNumbersAndSkipsCorrupt(t *testing.T) {
	p := filepath.Join(t.TempDir(), "t.jsonl")
	os.WriteFile(p, []byte(`{"at":"2026-12-12T10:00:00.000Z","kind":"user","body":"a"}`+"\nnot json\n\n"+
		`{"at":"2026-12-12T10:00:01.000Z","kind":"reply","body":"b"}`+"\n"), 0o644)
	es, err := New().Read(p)
	if err != nil || len(es) != 2 || es[0].Seq != 1 || es[1].Seq != 2 || es[1].Body != "b" {
		t.Fatalf("%v %#v", err, es)
	}
}

func TestReadMissing(t *testing.T) {
	es, err := New().Read(filepath.Join(t.TempDir(), "none"))
	if err != nil || es == nil || len(es) != 0 {
		t.Fatalf("%v %#v", err, es)
	}
}

func TestNodeFileRoundTrips(t *testing.T) {
	line := `{"at":"2026-12-12T10:00:00.000Z","kind":"user","body":"hi","from":{"kind":"developer"}}`
	p := filepath.Join(t.TempDir(), "t.jsonl")
	os.WriteFile(p, []byte(line+"\n"), 0o644)
	l := New()
	es, _ := l.Read(p)
	if len(es) != 1 || es[0].From == nil || es[0].From.Kind != "developer" {
		t.Fatalf("%#v", es)
	}
	q := filepath.Join(t.TempDir(), "u.jsonl")
	l.Append(q, es[0])
	b, _ := os.ReadFile(q)
	if strings.TrimSpace(string(b)) != line {
		t.Fatalf("got %s", b)
	}
}
