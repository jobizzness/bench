package internal

import (
	"os/exec"
	"strings"
	"testing"
)

const mod = "github.com/jobizzness/bench/backend/internal"

func goList(t *testing.T, args ...string) []string {
	t.Helper()
	out, err := exec.Command("go", append([]string{"list"}, args...)...).Output()
	if err != nil {
		t.Fatalf("go list %v: %v", args, err)
	}
	return strings.Fields(string(out))
}

func TestLayers(t *testing.T) {
	// domain's direct imports must be value packages only.
	allowedDomain := map[string]bool{"errors": true, "strings": true, "time": true, "regexp": true, "unicode": true, "unicode/utf16": true, "golang.org/x/text/unicode/norm": true}
	for _, imp := range goList(t, "-f", `{{join .Imports "\n"}}`, mod+"/domain") {
		if !allowedDomain[imp] {
			t.Errorf("domain imports %s", imp)
		}
	}
	// app depends on neither an adapter nor the outside world. Only this
	// module's own packages are checked for os and os/exec: x/text (which the
	// domain uses for slugs) pulls os in itself, and that is not the domain
	// reaching for the disk.
	for _, d := range goList(t, "-deps", mod+"/app") {
		if strings.Contains(d, "/internal/adapters") || d == "net/http" || d == "os/exec" {
			t.Errorf("app depends on %s", d)
		}
	}
	for _, row := range goList(t, "-deps", "-f", `{{.ImportPath}}|{{join .Imports ","}}`, mod+"/app") {
		pkg, imports, _ := strings.Cut(row, "|")
		if !strings.HasPrefix(pkg, mod) {
			continue
		}
		for _, imp := range strings.Split(imports, ",") {
			if imp == "os" || imp == "os/exec" {
				t.Errorf("%s imports %s", pkg, imp)
			}
		}
	}
}

// Adapters depend inward, never sideways. adapters/wire is the shared wire
// shapes package and the one adapter the others may import; it must itself
// import no adapter.
func TestAdaptersDoNotImportEachOther(t *testing.T) {
	const prefix = mod + "/adapters/"
	out, err := exec.Command("go", "list", "-f", `{{.ImportPath}}|{{join .Imports " "}}`, mod+"/adapters/...").Output()
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		pkg, imports, _ := strings.Cut(row, "|")
		for _, imp := range strings.Fields(imports) {
			if !strings.HasPrefix(imp, prefix) || imp == pkg {
				continue
			}
			if imp == prefix+"wire" && pkg != prefix+"wire" {
				continue
			}
			t.Errorf("%s imports adapter %s", pkg, imp)
		}
	}
}
