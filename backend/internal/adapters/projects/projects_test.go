package projects

import (
	"os"
	"path/filepath"
	"testing"
)

func TestList(t *testing.T) {
	root := t.TempDir()
	for _, d := range []string{"zed/.git", "alpha/.git", "plain", ".hidden/.git"} {
		os.MkdirAll(filepath.Join(root, d), 0o755)
	}
	os.WriteFile(filepath.Join(root, "file"), nil, 0o644)
	got, err := New(root).List()
	if err != nil || len(got) != 2 || got[0].Name != "alpha" || got[1].Name != "zed" || got[0].Path != filepath.Join(root, "alpha") {
		t.Fatalf("%v %+v", err, got)
	}
}

func TestMissingRoot(t *testing.T) {
	got, err := New("/nonexistent/x").List()
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("%v %#v", err, got)
	}
}
