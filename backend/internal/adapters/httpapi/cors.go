package httpapi

import "net/http"

// setCORS mirrors src/daemon/cors.ts corsHeaders.
func setCORS(h http.Header, origin string) {
	if origin == "" || origin == "null" {
		return
	}
	h.Set("access-control-allow-origin", origin)
	h.Set("vary", "Origin")
	h.Set("access-control-allow-methods", "GET, POST, OPTIONS")
	h.Set("access-control-allow-headers", "content-type, x-bench-token")
	h.Set("access-control-allow-private-network", "true")
	h.Set("access-control-max-age", "600")
}
