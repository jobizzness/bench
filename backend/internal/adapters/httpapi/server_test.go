package httpapi

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/config"
)

func setup(t *testing.T) http.Handler {
	dir := t.TempDir()
	client := filepath.Join(dir, "client")
	os.MkdirAll(client, 0o755)
	os.WriteFile(filepath.Join(client, "index.html"), []byte("<html>shell</html>"), 0o644)
	os.WriteFile(filepath.Join(client, "app.js"), []byte("1"), 0o644)
	os.WriteFile(filepath.Join(dir, "go.mod"), []byte("secret"), 0o644)
	ev := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("events!")) })
	return New(config.Config{ClientDir: client, Token: "tok"}, app.NewRoster(app.EmptyStore{}), ev, &fakeSessions{}, fakeProjects{})
}

func do(h http.Handler, method, url string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, url, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestShellAndStatic(t *testing.T) {
	h := setup(t)
	for _, p := range []string{"/", "/s/abc-123"} {
		r := do(h, "GET", p, nil)
		if r.Code != 200 || r.Header().Get("content-type") != "text/html; charset=utf-8" || r.Header().Get("cache-control") != "no-cache" || !strings.Contains(r.Body.String(), "shell") {
			t.Fatalf("%s: %d %v", p, r.Code, r.Header())
		}
	}
	r := do(h, "GET", "/app.js", nil)
	if r.Code != 200 || r.Header().Get("content-type") != "text/javascript; charset=utf-8" {
		t.Fatalf("%d %v", r.Code, r.Header())
	}
}

func TestNoTraversal(t *testing.T) {
	h := setup(t)
	for _, p := range []string{"/../go.mod", "/etc/passwd", "/nope.js", "/%2e%2e/go.mod", "/icons/../go.mod"} {
		if r := do(h, "GET", p, map[string]string{"x-bench-token": "tok"}); r.Code != 404 || strings.Contains(r.Body.String(), "secret") {
			t.Fatalf("%s: %d %q", p, r.Code, r.Body.String())
		}
		if r := do(h, "GET", p, nil); r.Code != 401 || strings.Contains(r.Body.String(), "secret") {
			t.Fatalf("%s without token: %d %q", p, r.Code, r.Body.String())
		}
	}
}

func TestEveryOtherPathNeedsToken(t *testing.T) {
	h := setup(t)
	for _, p := range []string{"/nope", "/report/1", "/api/usage", "/manifest.webmanifest", "/anything/at/all"} {
		r := do(h, "GET", p, nil)
		if r.Code != 401 || strings.TrimSpace(r.Body.String()) != `{"error":"unauthorized"}` {
			t.Fatalf("%s: %d %q", p, r.Code, r.Body.String())
		}
		if r := do(h, "GET", p, map[string]string{"x-bench-token": "wrong"}); r.Code != 401 {
			t.Fatalf("%s wrong token: %d", p, r.Code)
		}
	}
	r := do(h, "GET", "/nope", map[string]string{"x-bench-token": "tok"})
	if r.Code != 404 || r.Header().Get("content-type") != "application/json" || strings.TrimSpace(r.Body.String()) != `{"error":"not found"}` {
		t.Fatalf("%d %q", r.Code, r.Body.String())
	}
}

func TestManifestPlain501(t *testing.T) {
	r := do(setup(t), "GET", "/manifest.webmanifest?token=tok", nil)
	if r.Code != 501 || strings.HasPrefix(r.Header().Get("content-type"), "application/json") {
		t.Fatalf("%d %v", r.Code, r.Header())
	}
}

func TestRosterAuth(t *testing.T) {
	h := setup(t)
	r := do(h, "GET", "/api/roster", nil)
	if r.Code != 401 || strings.TrimSpace(r.Body.String()) != `{"error":"unauthorized"}` {
		t.Fatalf("%d %q", r.Code, r.Body.String())
	}
	for _, r := range []*httptest.ResponseRecorder{
		do(h, "GET", "/api/roster", map[string]string{"x-bench-token": "tok"}),
		do(h, "GET", "/api/roster?token=tok", nil),
	} {
		if r.Code != 200 || strings.TrimSpace(r.Body.String()) != `{"rows":[]}` {
			t.Fatalf("%d %q", r.Code, r.Body.String())
		}
	}
}

func TestUnsupported501(t *testing.T) {
	r := do(setup(t), "GET", "/api/usage", map[string]string{"x-bench-token": "tok"})
	if r.Code != 501 || strings.TrimSpace(r.Body.String()) != `{"error":"not in the Go daemon yet"}` {
		t.Fatalf("%d %q", r.Code, r.Body.String())
	}
}

func TestPreflight(t *testing.T) {
	r := do(setup(t), "OPTIONS", "/api/roster", map[string]string{"Origin": "https://bench-cockpit.web.app"})
	want := map[string]string{
		"access-control-allow-origin":          "https://bench-cockpit.web.app",
		"vary":                                 "Origin",
		"access-control-allow-methods":         "GET, POST, OPTIONS",
		"access-control-allow-headers":         "content-type, x-bench-token",
		"access-control-allow-private-network": "true",
		"access-control-max-age":               "600",
	}
	if r.Code != 204 {
		t.Fatal(r.Code)
	}
	for k, v := range want {
		if r.Header().Get(k) != v {
			t.Errorf("%s = %q", k, r.Header().Get(k))
		}
	}
}

func TestEventsDelegated(t *testing.T) {
	if r := do(setup(t), "GET", "/events", nil); r.Body.String() != "events!" {
		t.Fatal(r.Body.String())
	}
}
