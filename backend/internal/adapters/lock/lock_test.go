package lock

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestLockExclusive(t *testing.T) {
	p := filepath.Join(t.TempDir(), "daemon.lock")
	rel, err := Acquire(p)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Acquire(p); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("want already running, got %v", err)
	}
	rel()
	rel2, err := Acquire(p)
	if err != nil {
		t.Fatal(err)
	}
	rel2()
}
