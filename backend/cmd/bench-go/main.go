// Command bench-go is the Go Bench daemon.
package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/jobizzness/bench/backend/internal/adapters/claude"
	"github.com/jobizzness/bench/backend/internal/adapters/events"
	"github.com/jobizzness/bench/backend/internal/adapters/git"
	"github.com/jobizzness/bench/backend/internal/adapters/httpapi"
	"github.com/jobizzness/bench/backend/internal/adapters/lock"
	"github.com/jobizzness/bench/backend/internal/adapters/nodekeys"
	"github.com/jobizzness/bench/backend/internal/adapters/projects"
	"github.com/jobizzness/bench/backend/internal/adapters/store"
	"github.com/jobizzness/bench/backend/internal/adapters/threadlog"
	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/config"
	"github.com/jobizzness/bench/backend/internal/domain"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "bench-go:", err)
		os.Exit(1)
	}
}

func run() error {
	userHome, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	repoRoot := os.Getenv("BENCH_REPO")
	if repoRoot == "" {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		repoRoot = filepath.Dir(filepath.Dir(exe))
	}
	cfg, err := config.Load(os.Getenv, userHome, repoRoot)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(cfg.Home, 0o700); err != nil {
		return err
	}
	release, err := lock.Acquire(filepath.Join(cfg.Home, "daemon.lock"))
	if err != nil {
		return err
	}
	defer release()

	index := store.New(cfg.Home)

	ln, err := net.Listen("tcp", net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port)))
	if err != nil {
		return err
	}

	nodeURL := os.Getenv("BENCH_NODE_URL")
	if nodeURL == "" {
		nodeURL = "http://127.0.0.1:7420"
	}
	var roster *app.Roster
	tabs := app.NewTabs(app.TabsDeps{
		Worktrees:  git.New(),
		Runner:     claude.New(),
		Threads:    threadlog.New(),
		Creds:      nodekeys.New(nodeURL, filepath.Join(userHome, ".bench", "token")),
		Projects:   projects.New(cfg.ProjectsRoot),
		IDs:        newID,
		Now:        time.Now,
		Changed:    func() { roster.Changed() },
		Warn:       func(m string) { fmt.Fprintln(os.Stderr, "bench-go:", m) },
		MkdirAll:   func(dir string) error { return os.MkdirAll(dir, 0o755) },
		Index:      index,
		Exists:     func(p string) bool { _, err := os.Stat(p); return err == nil },
		LatestTurn: store.LatestTurn,
		RunSpecBase: domain.RunSpec{
			PluginDir:   filepath.Join(repoRoot, "plugin"),
			HookCommand: "node " + filepath.Join(repoRoot, "dist", "daemon", "hooks", "bench-hook.js"),
			Env: map[string]string{
				"BENCH_HOME":         cfg.Home,
				"BENCH_COCKPIT_PORT": strconv.Itoa(cfg.Port),
				"BENCH_URL":          "http://127.0.0.1:" + strconv.Itoa(cfg.Port),
				"BENCH_TOKEN":        cfg.Token,
			},
		},
	})
	roster = app.NewRoster(tabs)
	if err := tabs.Restore(); err != nil {
		var corrupt *store.CorruptIndex
		if errors.As(err, &corrupt) {
			return fmt.Errorf("the tab index at %s could not be read: %s. Not starting, so nothing overwrites it.", corrupt.Path, corrupt.Detail)
		}
		return err
	}
	defer tabs.StopAll() // a daemon that dies for any reason takes its agents with it
	hub := events.New(cfg.Token, roster)
	srv := &http.Server{Handler: httpapi.New(cfg, roster, hub, tabs, projects.New(cfg.ProjectsRoot))}

	fmt.Printf("bench-go: cockpit at http://%s/?token=%s\n", ln.Addr(), cfg.Token)

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()

	select {
	case err := <-errc:
		return err
	case <-stop:
	}
	tabs.StopAll()
	hub.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
