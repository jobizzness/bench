// Package config turns the environment into the daemon's settings.
package config

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Config is everything the daemon needs to start.
type Config struct {
	Home, Host   string
	Port         int
	ClientDir    string
	ProjectsRoot string
	Token        string
}

// Load reads settings from env, falling back to defaults, and loads or mints the token.
func Load(env func(string) string, userHome string, repoRoot string) (Config, error) {
	get := func(k, def string) string {
		if v := env(k); v != "" {
			return v
		}
		return def
	}
	c := Config{
		Home:         get("BENCH_HOME", userHome+"/.bench-go"),
		Host:         get("BENCH_HOST", "127.0.0.1"),
		Port:         7421,
		ClientDir:    get("BENCH_CLIENT_DIR", repoRoot+"/dist/client"),
		ProjectsRoot: get("BENCH_PROJECTS_ROOT", "/var/www"),
	}
	if p := env("BENCH_PORT"); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 65535 {
			return Config{}, fmt.Errorf("BENCH_PORT %q is not a port number", p)
		}
		c.Port = n
	}
	tok, err := loadToken(filepath.Join(c.Home, "token"))
	if err != nil {
		return Config{}, err
	}
	c.Token = tok
	return c, nil
}

func loadToken(path string) (string, error) {
	if b, err := os.ReadFile(path); err == nil {
		if t := strings.TrimSpace(string(b)); t != "" {
			return t, nil
		}
	} else if !os.IsNotExist(err) {
		return "", err
	}
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	tok := hex.EncodeToString(raw)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	if err := os.WriteFile(path, []byte(tok+"\n"), 0o600); err != nil {
		return "", err
	}
	return tok, nil
}

// TokenEqual compares a presented token with the real one in constant time.
func TokenEqual(got, want string) bool {
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}
