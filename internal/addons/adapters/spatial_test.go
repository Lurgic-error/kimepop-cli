//go:build assurance

package adapters

import (
	"crypto/rand"
	"database/sql"
	_ "github.com/jackc/pgx/v5/stdlib"
	"os"
	"strings"
	"testing"
)

func TestSpatialIndex(t *testing.T) {
	if os.Getenv("KIMEPOP_TEST_POSTGIS") == "" {
		t.Fatal("disposable spatial database required")
	}
	db, err := sql.Open("pgx", os.Getenv("KIMEPOP_TEST_POSTGIS"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	name := "kp_trial_" + strings.ToLower(rand.Text())
	if _, err = db.Exec("CREATE SCHEMA " + name); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := db.Exec("DROP SCHEMA " + name + " CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	if _, err = db.Exec("SET search_path=" + name + ",public"); err != nil {
		t.Fatal(err)
	}

	s := Spatial{DB: db, Scope: "north"}
	if err = s.Install(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err = s.Put(t.Context(), "x", `{"type":"Point","coordinates":[1,1]}`); err != nil {
		t.Fatal(err)
	}
	if err = s.Put(t.Context(), "trail", `{"type":"LineString","coordinates":[[2,2],[3,3]]}`); err != nil {
		t.Fatal(err)
	}
	if err = s.Put(t.Context(), "boundary", `{"type":"Polygon","coordinates":[[[0,0],[2,0],[2,2],[0,2],[0,0]]]}`); err != nil {
		t.Fatal(err)
	}
	if err = s.Put(t.Context(), "invalid", `{"type":"Point","coordinates":[1,99]}`); err == nil {
		t.Error("bad latitude")
	}
	ids, err := s.Within(t.Context(), 1.001, 1, 150)
	if err != nil || len(ids) != 2 || ids[0] != "boundary" || ids[1] != "x" {
		t.Fatal(ids, err)
	}
	s.Scope = "south"
	if ids, err = s.Within(t.Context(), 1, 1, 150); err != nil || len(ids) > 0 {
		t.Fatal("other scope", err)
	}
}
