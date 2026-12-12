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

	"github.com/jobizzness/bench/backend/internal/adapters/events"
	"github.com/jobizzness/bench/backend/internal/adapters/httpapi"
	"github.com/jobizzness/bench/backend/internal/adapters/lock"
	"github.com/jobizzness/bench/backend/internal/app"
	"github.com/jobizzness/bench/backend/internal/config"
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

	ln, err := net.Listen("tcp", net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port)))
	if err != nil {
		return err
	}

	roster := app.NewRoster(app.EmptyStore{})
	hub := events.New(cfg.Token, roster)
	srv := &http.Server{Handler: httpapi.New(cfg, roster, hub)}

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
	hub.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
