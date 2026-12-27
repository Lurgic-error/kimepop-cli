package migration

import (
	"bytes"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

func TestDocumentReceiptsMaintenance(t *testing.T) {
	ctx := t.Context()
	db, err := sql.Open("sqlite", t.TempDir()+"/requests.sqlite")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if err = adapters.Install(ctx, db, "mysql"); err != nil {
		t.Fatal(err)
	}
	p := Project{Name: "orders", Driver: "mysql"}
	repo := adapters.SQL{DB: db, Scope: p.Name, Engine: p.Driver}
	other := repo
	other.Scope = "invoices"
	for _, store := range []adapters.SQL{repo, other} {
		if err := store.Transaction(ctx, func(tx app.Tx) error {
			port, ok := tx.(app.Receipts)
			if !ok {
				return errors.New("no receipt transaction")
			}
			for _, pair := range []struct {
				key string
				now int64
			}{{"old", 1}, {"new", time.Now().Unix()}} {
				token := app.Tag(pair.key)
				rec := app.Receipt{Fingerprint: app.Tag("body"), ID: "synthetic", Tag: app.Tag("outcome")}
				if _, created, err := port.Claim(token, rec.Fingerprint, pair.now, pair.now+300); err != nil || !created {
					return errors.New("claim failed")
				}
				if err := port.Complete(token, rec); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	check := func(s adapters.SQL, want string) {
		t.Helper()
		var out bytes.Buffer
		if err := s.Preview(ctx, func(r app.Reader) error { return p.reviseDocuments(r, nil, "receipts", &out) }); err != nil || strings.TrimSpace(out.String()) != want {
			t.Fatalf("report %q: %v", out.String(), err)
		}
	}
	prune := func(rollback bool) error {
		return repo.Transaction(ctx, func(tx app.Tx) error {
			var out bytes.Buffer
			if err := p.reviseDocuments(tx, nil, "prune-receipts", &out); err != nil {
				return err
			}
			if strings.TrimSpace(out.String()) != "pruned 1" {
				t.Fatal("invalid count")
			}
			if rollback {
				return errors.New("abort")
			}
			return nil
		})
	}
	check(repo, "active 1 expired 1")
	if err := repo.Preview(ctx, func(r app.Reader) error { return p.reviseDocuments(r, nil, "prune-receipts", new(bytes.Buffer)) }); err == nil {
		t.Fatal("pruned in preview")
	}
	if err := repo.Transaction(ctx, func(tx app.Tx) error {
		return p.reviseDocuments(tx, []revision{{}}, "prune-receipts", new(bytes.Buffer))
	}); err == nil {
		t.Fatal("pruned over pending migration")
	}
	if err := prune(true); err == nil {
		t.Fatal("expected rollback")
	}
	check(repo, "active 1 expired 1")
	if err := prune(false); err != nil {
		t.Fatal(err)
	}
	check(repo, "active 1 expired 0")
	check(other, "active 1 expired 1")
}
