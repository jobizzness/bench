package internal

import (
	"os/exec"
	"strings"
	"testing"
)

func deps(t *testing.T, pkg string) []string {
	t.Helper()
	out, err := exec.Command("go", "list", "-deps", pkg).Output()
	if err != nil {
		t.Fatalf("go list %s: %v", pkg, err)
	}
	return strings.Fields(string(out))
}

func TestLayers(t *testing.T) {
	allowedDomain := map[string]bool{"errors": true, "strings": true, "time": true}
	for _, d := range deps(t, "github.com/jobizzness/bench/backend/internal/domain") {
		if strings.Contains(d, ".") || strings.Contains(d, "/internal/") {
			if strings.HasSuffix(d, "/internal/domain") {
				continue
			}
			t.Errorf("domain imports %s", d)
		}
	}
	_ = allowedDomain
	// domain's direct imports must be value packages only.
	out, err := exec.Command("go", "list", "-f", "{{join .Imports \"\\n\"}}", "github.com/jobizzness/bench/backend/internal/domain").Output()
	if err != nil {
		t.Fatal(err)
	}
	for _, imp := range strings.Fields(string(out)) {
		if !allowedDomain[imp] {
			t.Errorf("domain imports %s", imp)
		}
	}
	for _, d := range deps(t, "github.com/jobizzness/bench/backend/internal/app") {
		if strings.Contains(d, "/internal/adapters") || d == "net/http" || d == "os/exec" || d == "os" {
			t.Errorf("app depends on %s", d)
		}
	}
}
