package app

import (
	"sync"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// Roster lists tabs and tells subscribers when they change.
type Roster struct {
	store TabStore

	mu   sync.Mutex
	next int
	subs map[int]func([]domain.Tab)
}

// NewRoster builds a roster over a store.
func NewRoster(store TabStore) *Roster {
	return &Roster{store: store, subs: map[int]func([]domain.Tab){}}
}

// List returns the current tabs, never nil.
func (r *Roster) List() []domain.Tab {
	tabs := r.store.List()
	if tabs == nil {
		return []domain.Tab{}
	}
	return tabs
}

// Subscribe registers fn for change notifications and returns its unsubscribe.
// Changed calls fn synchronously, so fn must return promptly: hand off, never
// wait on a slow consumer.
func (r *Roster) Subscribe(fn func([]domain.Tab)) (unsubscribe func()) {
	r.mu.Lock()
	id := r.next
	r.next++
	r.subs[id] = fn
	r.mu.Unlock()
	return func() {
		r.mu.Lock()
		delete(r.subs, id)
		r.mu.Unlock()
	}
}

// Changed notifies every subscriber with the current list.
func (r *Roster) Changed() {
	r.mu.Lock()
	fns := make([]func([]domain.Tab), 0, len(r.subs))
	for _, fn := range r.subs {
		fns = append(fns, fn)
	}
	r.mu.Unlock()
	tabs := r.List()
	for _, fn := range fns {
		fn(tabs)
	}
}
