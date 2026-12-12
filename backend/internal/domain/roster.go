// Package domain holds Bench's rules. It imports nothing but the standard
// library's value packages.
package domain

// Status is where a tab is in its life.
type Status string

const (
	StatusProvisioning Status = "provisioning"
	StatusWorking      Status = "working"
	StatusDone         Status = "done"
	StatusCrashed      Status = "crashed"
)

// Tab is one specialist on the bench.
type Tab struct {
	ID, Label, Project, Model, Role, Branch string
	Isolated                                bool
	Status                                  Status
}
