package adapters

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
)

func TestDocumentFileCapabilities(t *testing.T) {
	m := schema.Module{Spec: schema.Spec{Files: true}}
	for _, engine := range []string{"mysql", "mongodb", "oracle", "sqlserver", "unknown", "postgres"} {
		if (ValidateDocument(m, engine) == nil) != (engine == "mysql" || engine == "mongodb") {
			t.Errorf("wrong file capability for %q", engine)
		}
	}
	if ValidateDocument(m) == nil {
		t.Fatal("files enabled without trusted engine")
	}
	m.Enterprise = true
	if ValidateDocument(m, "mysql") == nil {
		t.Fatal("files allowed outside managed storage")
	}
}

func TestDocumentFiles(t *testing.T) {
	repo := numberFixture(t)
	ctx := t.Context()
	run := func(db SQL, fn func(app.Tx, app.FileRepository) error) error {
		return db.Transaction(ctx, func(tx app.Tx) error {
			files, ok := tx.(app.FileRepository)
			if !ok {
				t.Fatal("missing document file repository")
			}
			return fn(tx, files)
		})
	}
	fixture := []byte("verified file")
	info := app.FileInfo{ID: "file1", Name: "one.txt", Type: "text/plain", Size: len(fixture), SHA256: fmt.Sprintf("%x", sha256.Sum256(fixture)), CreatedAt: "2026-12-02T10:00:00Z"}
	put := func(tx app.Tx, f app.FileRepository) error { return f.PutFile("item", "a", info, fixture) }
	if err := run(repo, put); !errors.Is(err, app.ErrNotFound) {
		t.Fatal("missing parent", err)
	}
	if err := run(repo, func(tx app.Tx, f app.FileRepository) error {
		return tx.Save("item", "a", 1, app.Record{"itemId": "a", "version": 1})
	}); err != nil {
		t.Fatal(err)
	}
	stop := errors.New("abort")
	if err := run(repo, func(tx app.Tx, f app.FileRepository) error {
		if err := put(tx, f); err != nil {
			return err
		}
		return stop
	}); !errors.Is(err, stop) {
		t.Fatal(err)
	}
	if err := run(repo, put); err != nil {
		t.Fatal(err)
	}
	if err := run(repo, put); !errors.Is(err, app.ErrConflict) {
		t.Fatal("duplicate file", err)
	}
	other := repo
	other.Scope = "tenant2"
	checkMissing := func(db SQL, module, parent string) {
		t.Helper()
		if err := run(db, func(tx app.Tx, f app.FileRepository) error {
			rows, err := f.ListFiles(module, parent)
			if err != nil || len(rows) != 0 {
				t.Fatal("unexpected visible metadata", err)
			}
			_, _, err = f.GetFile(module, parent, info.ID)
			if !errors.Is(err, app.ErrNotFound) {
				t.Fatal("unexpected visible bytes", err)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	checkMissing(other, "item", "a")
	checkMissing(repo, "item2", "a")
	checkMissing(repo, "item", "b")
	if err := run(repo, func(tx app.Tx, f app.FileRepository) error {
		if err := f.DeleteFile("item", "a", info.ID); err != nil {
			return err
		}
		return stop
	}); !errors.Is(err, stop) {
		t.Fatal(err)
	}
	if err := run(repo, func(tx app.Tx, f app.FileRepository) error {
		hit, body, err := f.GetFile("item", "a", info.ID)
		if err != nil || hit != info || !bytes.Equal(body, fixture) {
			t.Fatal("file bytes", err)
		}
		if err = tx.Delete("item", "a", 2); !errors.Is(err, app.ErrConflict) {
			t.Fatal("stale parent", err)
		}
		return tx.Delete("item", "a", 1)
	}); err != nil {
		t.Fatal(err)
	}
	checkMissing(repo, "item", "a")
	var left int
	if err := repo.DB.QueryRow("SELECT count(*) FROM kp_documents").Scan(&left); err != nil || left != 0 {
		t.Fatal("orphan bytes", left, err)
	}
	if err := run(repo, func(tx app.Tx, f app.FileRepository) error {
		if err := tx.Save("item", "a", 1, app.Record{"itemId": "a", "version": 1}); err != nil {
			return err
		}
		if err := f.PutFile("item", "a", info, []byte("other")); err == nil {
			t.Fatal("digest mismatch")
		}
		if err := f.PutFile("item", "a", info, make([]byte, app.MaxFileBytes+1)); err == nil {
			t.Fatal("oversize")
		}
		return put(tx, f)
	}); err != nil {
		t.Fatal(err)
	}
	if err := run(repo, func(tx app.Tx, f app.FileRepository) error {
		return f.DeleteFile("item", "a", info.ID)
	}); err != nil {
		t.Fatal(err)
	}
	checkMissing(repo, "item", "a")
}
