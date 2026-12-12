package config

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

func envOf(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestDefaults(t *testing.T) {
	u := t.TempDir()
	c, err := Load(envOf(nil), u, "/repo")
	if err != nil {
		t.Fatal(err)
	}
	if c.Port != 7421 || c.Host != "127.0.0.1" || c.Home != u+"/.bench-go" || c.ClientDir != "/repo/dist/client" || c.ProjectsRoot != "/var/www" {
		t.Fatalf("%+v", c)
	}
}

func TestOverrides(t *testing.T) {
	h := t.TempDir()
	c, err := Load(envOf(map[string]string{"BENCH_PORT": "9000", "BENCH_HOST": "0.0.0.0", "BENCH_HOME": h, "BENCH_CLIENT_DIR": "/c", "BENCH_PROJECTS_ROOT": "/p"}), "/u", "/repo")
	if err != nil {
		t.Fatal(err)
	}
	if c.Port != 9000 || c.Host != "0.0.0.0" || c.Home != h || c.ClientDir != "/c" || c.ProjectsRoot != "/p" {
		t.Fatalf("%+v", c)
	}
}

func TestMintsToken(t *testing.T) {
	h := t.TempDir()
	c, err := Load(envOf(map[string]string{"BENCH_HOME": h}), "/u", "/r")
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^[0-9a-f]{48}$`).MatchString(c.Token) {
		t.Fatalf("token %q", c.Token)
	}
	p := filepath.Join(h, "token")
	b, _ := os.ReadFile(p)
	if string(b) != c.Token+"\n" {
		t.Fatalf("file %q", b)
	}
	st, _ := os.Stat(p)
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode())
	}
}

func TestTrimsExistingToken(t *testing.T) {
	h := t.TempDir()
	os.WriteFile(filepath.Join(h, "token"), []byte("abc\n"), 0o600)
	c, err := Load(envOf(map[string]string{"BENCH_HOME": h}), "/u", "/r")
	if err != nil || c.Token != "abc" {
		t.Fatalf("%v %q", err, c.Token)
	}
}

func TestBadPort(t *testing.T) {
	for _, p := range []string{"x", "0", "-1", "65536"} {
		if _, err := Load(envOf(map[string]string{"BENCH_PORT": p, "BENCH_HOME": t.TempDir()}), "/u", "/r"); err == nil {
			t.Fatalf("BENCH_PORT=%s: want error", p)
		}
	}
}

func TestTokenEqual(t *testing.T) {
	if !TokenEqual("abc", "abc") || TokenEqual("abd", "abc") || TokenEqual("", "abc") || TokenEqual("abcd", "abc") {
		t.Fatal("TokenEqual wrong")
	}
}
