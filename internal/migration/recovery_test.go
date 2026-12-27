package migration

import (
	"database/sql"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestAttachmentRecovery(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	m := app.Module{}
	m.Key = "asset"
	m.Files = true
	p := Project{Modules: []app.Module{m}}
	if err = store.InitializeIn(t.Context(), tx, p.Modules, false, "", ""); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`INSERT INTO kp_records (module,id,version,data) VALUES ('asset','a',1,'{}');
 INSERT INTO kp_files VALUES ('asset','a','f','{"fileId":"f","size":3,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}','abc');`); err != nil {
		t.Fatal(err)
	}
	if err = p.checkRecords(t.Context(), tx); err != nil {
		t.Fatal(err)
	}
	for _, change := range []string{"UPDATE kp_files SET body='xyz'", "UPDATE kp_files SET body='abc',parent='missing'"} {
		if _, err = tx.Exec(change); err != nil {
			t.Fatal(err)
		}
		if p.checkRecords(t.Context(), tx) == nil {
			t.Error("accepted invalid restored attachment")
		}
	}
}
