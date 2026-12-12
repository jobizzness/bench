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

// ThreadLog stores a tab's conversation.
type ThreadLog interface {
	Append(path string, e domain.Entry) error
	Read(path string) ([]domain.Entry, error)
}

// Worktrees makes a tab somewhere to work.
type Worktrees interface {
	Create(project, label, id string) (worktree, branch string, err error)
	Bootstrap(project, worktree string) error
}

// Projects lists the repositories Bench knows about.
type Projects interface {
	List() ([]domain.Project, error)
}

// Process is one running agent.
type Process interface {
	Send(text string) error
	Stop() error
}

// Runner starts an agent process and reports what it does on events.
type Runner interface {
	Start(spec domain.RunSpec, events chan<- domain.RunEvent) (Process, error)
}

// Credentials lends API keys.
type Credentials interface {
	Borrow() domain.Credential
	ReportExhausted(id, said string)
}

// TabIndex is the roster on disk, so tabs outlive the daemon.
type TabIndex interface {
	All() ([]domain.TabRecord, error)
	// Put adds a record, or replaces the one with the same id in place.
	Put(domain.TabRecord) error
	// MarkResumable records that the CLI now holds a conversation for the tab.
	MarkResumable(id string) error
	// ClearResume records that it does not.
	ClearResume(id string) error
	Remove(id string) error
}
