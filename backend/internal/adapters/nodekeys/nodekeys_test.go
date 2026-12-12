package nodekeys

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/jobizzness/bench/backend/internal/domain"
)

func tokenFile(t *testing.T) string {
	p := filepath.Join(t.TempDir(), "token")
	os.WriteFile(p, []byte("secret\n"), 0o600)
	return p
}

func fake(t *testing.T, status int, body string) *httptest.Server {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-bench-token") != "secret" {
			w.WriteHeader(403)
			return
		}
		w.WriteHeader(status)
		io.WriteString(w, body)
	}))
	t.Cleanup(s.Close)
	return s
}

func TestBorrow(t *testing.T) {
	s := fake(t, 200, `{"id":"k1","label":"a","env":{"CLAUDE_CODE_OAUTH_TOKEN":"t"}}`)
	got := New(s.URL, tokenFile(t)).Borrow()
	if got.ID != "k1" || !reflect.DeepEqual(got.Env, map[string]string{"CLAUDE_CODE_OAUTH_TOKEN": "t"}) {
		t.Fatalf("%+v", got)
	}
}

func TestBorrowFailuresAreZero(t *testing.T) {
	closed := httptest.NewServer(nil)
	closedURL := closed.URL
	closed.Close()
	cases := map[string]*Client{
		"null":      New(fake(t, 200, `{"id":null,"label":null,"env":null}`).URL, tokenFile(t)),
		"403":       New(fake(t, 403, `{"error":"x"}`).URL, tokenFile(t)),
		"closed":    New(closedURL, tokenFile(t)),
		"no token":  New(fake(t, 200, `{"id":"k"}`).URL, filepath.Join(t.TempDir(), "none")),
		"bad token": New(fake(t, 200, `{"id":"k"}`).URL, func() string { p := tokenFile(t); os.WriteFile(p, []byte("wrong"), 0o600); return p }()),
		"not json":  New(fake(t, 200, `nope`).URL, tokenFile(t)),
	}
	for name, c := range cases {
		if got := c.Borrow(); !reflect.DeepEqual(got, domain.Credential{}) {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

func TestReportExhausted(t *testing.T) {
	var path, body, tok, method string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		path, body, tok, method = r.URL.Path, string(b), r.Header.Get("x-bench-token"), r.Method
	}))
	defer s.Close()
	New(s.URL, tokenFile(t)).ReportExhausted("k1", "You've hit your limit")
	if method != "POST" || path != "/api/anthropic-keys/exhausted" || tok != "secret" || body != `{"id":"k1","said":"You've hit your limit"}` {
		t.Fatalf("%s %s %s %s", method, path, tok, body)
	}
}
