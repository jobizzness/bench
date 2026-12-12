package app

import "github.com/jobizzness/bench/backend/internal/domain"

// TabStore is where the roster reads tabs from.
type TabStore interface {
	List() []domain.Tab
}

// EmptyStore is a store with no tabs.
type EmptyStore struct{}

// List returns an empty, non-nil slice.
func (EmptyStore) List() []domain.Tab { return []domain.Tab{} }
