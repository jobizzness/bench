// Package nodekeys borrows API keys from the Node daemon, which owns them
// until a later slice moves them over. Every failure means "use the machine's
// own login", never an error.
package nodekeys

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// Client implements app.Credentials against a Node daemon.
type Client struct {
	url, tokenPath string
	http           *http.Client
}

// New returns a Client for the Node daemon at nodeURL, reading its token from
// tokenPath (~/.bench/token, read-only).
func New(nodeURL, tokenPath string) *Client {
	return &Client{url: strings.TrimRight(nodeURL, "/"), tokenPath: tokenPath, http: &http.Client{Timeout: 3 * time.Second}}
}

func (c *Client) token() (string, bool) {
	b, err := os.ReadFile(c.tokenPath)
	t := strings.TrimSpace(string(b))
	return t, err == nil && t != ""
}

// Borrow asks Node for the active key. Any failure gives a zero Credential.
func (c *Client) Borrow() domain.Credential {
	tok, ok := c.token()
	if !ok {
		return domain.Credential{}
	}
	req, err := http.NewRequest(http.MethodGet, c.url+"/api/anthropic-keys/active", nil)
	if err != nil {
		return domain.Credential{}
	}
	req.Header.Set("x-bench-token", tok)
	res, err := c.http.Do(req)
	if err != nil {
		return domain.Credential{}
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return domain.Credential{}
	}
	var lent struct {
		ID  *string           `json:"id"`
		Env map[string]string `json:"env"`
	}
	if json.NewDecoder(res.Body).Decode(&lent) != nil || lent.ID == nil || *lent.ID == "" {
		return domain.Credential{}
	}
	return domain.Credential{ID: *lent.ID, Env: lent.Env}
}

// ReportExhausted tells Node a key is spent. Best effort.
func (c *Client) ReportExhausted(id, said string) {
	tok, ok := c.token()
	if !ok {
		return
	}
	body, _ := json.Marshal(map[string]string{"id": id, "said": said})
	req, err := http.NewRequest(http.MethodPost, c.url+"/api/anthropic-keys/exhausted", bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("x-bench-token", tok)
	req.Header.Set("content-type", "application/json")
	if res, err := c.http.Do(req); err == nil {
		res.Body.Close()
	}
}
