package store_test

import (
	"encoding/json"
	"fmt"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestAtomicNumbers(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { atomicNumbers(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, atomicNumbers) })
}
func atomicNumbers(t *testing.T, driver, dsn string) {
	var m app.Module
	if err := json.Unmarshal([]byte(`{"numbers":["serial"],"Key":"ticket","ID":"ticketId","fields":{"serial":{"type":"sequence","internal":true,"numbering":{"format":"T-{number}","width":3,"start":1}},"name":{"type":"string","unique":true}}}`), &m); err != nil {
		t.Fatal(err)
	}
	m.Authorize = func(app.Record, string, app.Record) bool { return true }
	m.Validate = func(app.Record) error { return nil }
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m}, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := app.New(db, []app.Module{m}, app.Auth{})
	create := func(name string) (string, error) {
		v, _, err := svc.Execute(t.Context(), app.Request{Module: m, Route: schema.Route{Action: "create", Event: "TICKET_CREATED"}, Actor: app.Record{"userId": "author"}, Items: []app.Record{{"name": name}}})
		if err != nil {
			return "", err
		}
		serial, _ := v.(app.Record)["serial"].(string)
		return serial, nil
	}
	if v, err := create("first"); v != "T-001" || err != nil {
		t.Fatal("first", v, err)
	}
	if _, err := create("first"); err == nil {
		t.Fatal("unique constraint missed")
	}
	got := make(chan string, 3)
	for i := range 3 {
		go func() {
			v, err := create(fmt.Sprint(i))
			if err != nil {
				v = err.Error()
			}
			got <- v
		}()
	}
	set := map[string]bool{}
	for range 3 {
		set[<-got] = true
	}
	if !set["T-002"] || !set["T-003"] || !set["T-004"] {
		t.Fatal(set)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM kp_number_register").Scan(&count); err != nil || count != 4 {
		t.Fatal(count, err)
	}
}
