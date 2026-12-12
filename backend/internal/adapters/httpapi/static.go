package httpapi

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
)

// static is the exact set of files served without a token, from
// src/daemon/server.ts. A file is served only by lookup in this map, so a
// request path never becomes a filename.
var static = map[string]string{
	"/app.js":                     "text/javascript; charset=utf-8",
	"/styles.css":                 "text/css; charset=utf-8",
	"/sw.js":                      "text/javascript; charset=utf-8",
	"/favicon.svg":                "image/svg+xml; charset=utf-8",
	"/icon.svg":                   "image/svg+xml; charset=utf-8",
	"/icons/icon-192.png":         "image/png",
	"/icons/icon-512.png":         "image/png",
	"/icons/apple-touch-icon.png": "image/png",
}

var shellPath = regexp.MustCompile(`^/s/[A-Za-z0-9-]+/?$`)

// serveStatic answers the shell and the static list; it reports whether it did.
func serveStatic(w http.ResponseWriter, r *http.Request, clientDir string) bool {
	p := r.URL.Path
	shell := p == "/" || shellPath.MatchString(p)
	ctype, listed := static[p]
	if !shell && !listed {
		return false
	}
	file := "index.html"
	ctype2 := "text/html; charset=utf-8"
	if !shell {
		file, ctype2 = p[1:], ctype
	}
	body, err := os.ReadFile(filepath.Join(clientDir, file))
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return true
	}
	w.Header().Set("content-type", ctype2)
	w.Header().Set("cache-control", "no-cache")
	w.Write(body)
	return true
}
