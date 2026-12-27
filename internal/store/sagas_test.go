package store_test

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestSagaRecovery(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { sagaContract(t, "sqlite", filepath.Join(t.TempDir(), "saga.db")) })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, sagaContract) })
}
func sagaContract(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	db, err := store.Open(ctx, driver, dsn, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = store.InstallProcesses(ctx, db.DB); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	repo := store.ProcessRepository{DB: db}
	p, err := integration.Begin("east", "order_1", "request_1", []integration.Step{
		{Do: "reserve", Undo: "cancel", Timeout: time.Minute, Attempts: 1},
		{Do: "confirm", Undo: "refund", Timeout: time.Minute, Attempts: 2},
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	save := func() {
		t.Helper()
		if err := repo.Save(ctx, &p); err != nil {
			t.Fatal(err)
		}
	}
	save()
	if _, err = repo.Load(ctx, "west", p.ID); err == nil {
		t.Fatal("other tenant")
	}
	first := p.Pending()
	if first.Name != "reserve" || first.Cause != "request_1" || first.Correlation != p.ID {
		t.Fatal(first)
	}
	wrong := first
	wrong.Tenant = "west"
	if p.Receive(wrong, "held", true, now) == nil {
		t.Fatal("foreign event")
	}
	if err := p.Receive(first, "held", true, now); err != nil {
		t.Fatal(err)
	}
	stale, err := repo.Load(ctx, "east", p.ID)
	if err != nil {
		t.Fatal(err)
	}
	save()
	if err = repo.Save(ctx, &stale); !errors.Is(err, integration.ErrConflict) {
		t.Fatal("stale writer", err)
	}
	p, err = repo.Load(ctx, "east", p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if p.Receive(first, "held", true, now) != nil || len(p.History) != 2 || p.Pending().Name != "confirm" || p.Pending().Cause != "held" {
		t.Fatal("replay", p.History)
	}
	if p.Receive(first, "held", false, now) == nil {
		t.Fatal("conflicting replay")
	}
	confirm := p.Pending()
	now = now.Add(2 * time.Minute)
	if err = p.Tick(now); err != nil || p.Pending().Attempt != 2 || p.Pending().Key != confirm.Key {
		t.Fatal("retry", err)
	}
	if err = p.Receive(p.Pending(), "denied", false, now); err != nil || p.Status != "intervention" {
		t.Fatal(err, p.Status)
	}
	save()
	list, err := repo.Interventions(ctx, "east")
	if err != nil || len(list) != 1 || list[0] != p.ID {
		t.Fatal(list, err)
	}
	if p.Resolve(integration.Operator{Tenant: "east", User: "staff"}, "cancel", "duplicate", now) == nil {
		t.Fatal("no grant")
	}
	operator := integration.Operator{Tenant: "east", User: "staff", Recover: true}
	if err = p.Resolve(operator, "cancel", "duplicate", now); err != nil || p.Pending().Name != "cancel" {
		t.Fatal(err, p.Pending())
	}
	if err = p.Receive(p.Pending(), "cancelled", true, now); err != nil || p.Status != "cancelled" {
		t.Fatal(err, p.Status)
	}
	save()
	list, err = repo.Interventions(ctx, "east")
	if err != nil || len(list) != 0 {
		t.Fatal(err, list)
	}
	if err = stale.Reconcile(operator, first, "held", true, now); err != nil {
		t.Fatal(err)
	}
	if err = stale.Receive(stale.Pending(), "done", true, now); err != nil || stale.Status != "completed" {
		t.Fatal(err, stale.Status)
	}
}
