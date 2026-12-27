package core

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"
)

type heldLinkRepository struct {
	Repository
	started, release chan struct{}
}

func (r heldLinkRepository) Transaction(ctx context.Context, run func(Tx) error) error {
	select {
	case r.started <- struct{}{}:
	default:
	}
	select {
	case <-r.release:
		return r.Repository.Transaction(ctx, run)
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestOrderedWorkerShutdown(t *testing.T) {
	a, _ := breakerPair(t)
	repo := heldLinkRepository{a.db, make(chan struct{}, 2), make(chan struct{})}
	a.repo = repo
	a.wake = make(chan struct{}, 1)
	handler := a.startWorker(http.NotFoundHandler())
	router := ContractRouterWithPublic(a.db, Auth{}, nil, nil, nil, handler)
	a.wake <- struct{}{}
	select {
	case <-repo.started:
	case <-time.After(3 * time.Second):
		t.Fatal("worker did not start")
	}
	stop := LinkShutdown(router)
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if !errors.Is(stop(cancelled), context.Canceled) {
		t.Fatal("shutdown ignored an in-flight worker")
	}
	a.wake <- struct{}{}
	close(repo.release)
	ctx, finish := context.WithTimeout(t.Context(), time.Second)
	defer finish()
	if err := stop(ctx); err != nil {
		t.Fatal(err)
	}
	if err := stop(ctx); err != nil || len(repo.started) != 0 {
		t.Fatal("worker claimed more work after shutdown")
	}
	if err := LinkShutdown(http.NotFoundHandler())(ctx); err != nil {
		t.Fatal(err)
	}
}
