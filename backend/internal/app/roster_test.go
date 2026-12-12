package app

import (
	"testing"

	"github.com/jobizzness/bench/backend/internal/domain"
)

func TestRosterSubscribe(t *testing.T) {
	r := NewRoster(EmptyStore{})
	var got [][]domain.Tab
	unsub := r.Subscribe(func(tabs []domain.Tab) { got = append(got, tabs) })
	r.Changed()
	if len(got) != 1 || got[0] == nil || len(got[0]) != 0 {
		t.Fatalf("want one empty non-nil list, got %#v", got)
	}
	unsub()
	r.Changed()
	if len(got) != 1 {
		t.Fatalf("delivered after unsubscribe: %d", len(got))
	}
}
