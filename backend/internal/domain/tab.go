// Package domain holds Bench's rules. It imports nothing but the standard
// library's value packages (and x/text, for slugs).
package domain

import "time"

// Status is where a tab is in its life.
type Status string

const (
	StatusProvisioning       Status = "provisioning"
	StatusProvisioningFailed Status = "provisioning_failed"
	StatusWorking            Status = "working"
	StatusAwaitingDecision   Status = "awaiting_decision"
	StatusAwaitingDispatch   Status = "awaiting_dispatch"
	StatusDone               Status = "done"
	StatusCrashed            Status = "crashed"
)

// Tab is one specialist on the bench.
type Tab struct {
	ID, Label, Project, Model, Branch string
	Role                              Role
	Isolated                          bool
	Status                            Status
	Detail                            string
	StartedAt                         *time.Time
	CreatedBy                         string
	Broadcast                         bool
	ReasoningEffort                   string
}

// Project is a git repository under the projects root.
type Project struct{ Name, Path string }

// Sender is who said a thread entry.
type Sender struct{ Kind, ID, Label string }

// Entry is one line of a tab's thread.
type Entry struct {
	Seq  int
	At   time.Time
	Kind string
	Body string
	From *Sender
}

// TabRecord is what the index keeps of a tab, so it survives a restart.
type TabRecord struct {
	ID, Label, Role, Project, Worktree, Branch, ReportsDir, Model, CreatedBy, ReasoningEffort string
	Port                                                                                      int
	CreatedAt                                                                                 time.Time
	Isolated, Broadcast                                                                       bool
	// Resumable is nil when the index says nothing. False is an answer: the
	// CLI holds no conversation for this tab.
	Resumable *bool
}
