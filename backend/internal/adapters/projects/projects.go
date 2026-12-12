// Package projects finds the repositories under the projects root
// (src/daemon/projects.ts).
package projects

import (
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// Lister implements app.Projects over a directory.
type Lister struct{ Root string }

// New returns a Lister for root.
func New(root string) *Lister { return &Lister{Root: root} }

// List returns directories under the root that contain .git, sorted by name.
// A missing root is an empty list.
func (l *Lister) List() ([]domain.Project, error) {
	out := []domain.Project{}
	entries, err := os.ReadDir(l.Root)
	if err != nil {
		return out, nil
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".") {
			continue
		}
		path := filepath.Join(l.Root, e.Name())
		if st, err := os.Stat(path); err != nil || !st.IsDir() {
			continue
		}
		if _, err := os.Stat(filepath.Join(path, ".git")); err != nil {
			continue
		}
		out = append(out, domain.Project{Name: e.Name(), Path: path})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}
