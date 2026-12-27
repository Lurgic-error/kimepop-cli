package scaffold

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Exercise the generated routes and verify the committed register, including
// the state changes stored alongside each business revision in kp_audit.
func TestNumberingReservationRollback(t *testing.T) {
	spec, err := parseSpec([]byte(`{
        "name":"ticket","statuses":["draft","approved","cancelled","archived"],
        "fields":{
            "name":{"type":"string","required":true,"unique":true},
            "serial":{"type":"sequence","numbering":{"format":"T-{number}","width":4,"gapless":true,"reserveUntil":"approved","voidOn":"cancelled"}},
            "total":{"type":"money","precision":30,"scale":2}
        }
    }`), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("ticket", spec, nil)
	if err != nil {
		t.Fatal(err)
	}
	mods := []core.Module{{Module: def, Validate: func(core.Record) error { return nil }, Authorize: func(core.Record, string, core.Record) bool { return true }}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	handler := core.Handler(db, mods, core.Auth{Dev: true}, nil)
	api := assetAPI{t, handler}
	const base = "/api/v1/tickets"
	state := func(r core.Record) string {
		meta, _ := r["metadata"].(core.Record)
		states, _ := meta["numberStates"].(core.Record)
		v, _ := states["serial"].(string)
		return v
	}
	first := api.json("POST", base, `{"name":"first","total":{"amount":"9007199254740993.17","currency":"TZS"}}`, 201)
	if first["serial"] != "T-0001" || state(first) != "reserved" || first["total"].(core.Record)["amount"] != "9007199254740993.17" {
		t.Fatal("initial ticket", first)
	}
	firstID := first["ticketId"].(string)
	firstPath := base + "/" + firstID
	api.json("PATCH", firstPath, `{"serial":"forged"}`, 400)
	api.json("DELETE", firstPath, `{"reason":"remove"}`, 422)
	transition := func(target, body string, code int) string {
		t.Helper()
		return state(api.json("PATCH", target+"/status", body, code))
	}
	if transition(firstPath, `{"status":"approved","reason":"checked"}`, 200) != "issued" {
		t.Fatal("reservation was not issued")
	}
	transition(firstPath, `{"status":"cancelled","reason":"  "}`, 422)
	if transition(firstPath, `{"status":"cancelled","reason":"withdrawn"}`, 200) != "void" {
		t.Fatal("issued number was not voided")
	}
	transition(firstPath, `{"status":"approved"}`, 422)
	if state(api.json("PATCH", firstPath+"/archive", `{"reason":"close"}`, 200)) != "void" {
		t.Fatal("archive lost void state")
	}
	api.json("PATCH", firstPath+"/restore", `{}`, 422)
	api.json("DELETE", firstPath, `{"reason":"remove"}`, 422)

	second := api.json("POST", base, `{"name":"second"}`, 201)
	if second["serial"] != "T-0002" || transition(base+"/"+second["ticketId"].(string), `{"status":"cancelled","reason":"withdrawn"}`, 200) != "void" {
		t.Fatal("direct void failed")
	}
	api.json("POST", base, `{"name":"second"}`, 409)
	api.json("POST", base+"/bulk", `{"items":[{"name":"rolled back"},{"name":"second"}]}`, 409)
	_, _, err = app.New(db, mods, app.Auth{}).Execute(t.Context(), app.Request{
		Module: mods[0],
		Route:  schema.Route{Action: "create", Event: "TICKET_CREATED"},
		Items:  []app.Record{{"name": "anonymous"}},
	})
	var problem app.Problem
	if !errors.As(err, &problem) || problem.Code != "AUTHENTICATION_ERROR" {
		t.Fatal("anonymous creation did not require an actor", err)
	}

	parallel := func(method, path string, bodies ...string) []*httptest.ResponseRecorder {
		start := make(chan struct{})
		out := make([]*httptest.ResponseRecorder, len(bodies))
		var wg sync.WaitGroup
		for i, body := range bodies {
			wg.Go(func() {
				req := httptest.NewRequest(method, path, strings.NewReader(body))
				req.Header.Set("Content-Type", "application/json")
				out[i] = httptest.NewRecorder()
				<-start
				handler.ServeHTTP(out[i], req)
			})
		}
		close(start)
		wg.Wait()
		return out
	}
	creates := make([]string, 6)
	for i := range creates {
		creates[i] = fmt.Sprintf(`{"name":"parallel%d"}`, i)
	}
	refs := map[string]string{firstID: "T-0001", second["ticketId"].(string): "T-0002"}
	var contested string
	for _, res := range parallel("POST", base, creates...) {
		var response struct{ Data core.Record }
		if res.Code != 201 || json.Unmarshal(res.Body.Bytes(), &response) != nil || state(response.Data) != "reserved" {
			t.Fatal("concurrent creation", res.Code, res.Body)
		}
		contested = response.Data["ticketId"].(string)
		refs[contested] = response.Data["serial"].(string)
	}
	const issue = `{"version":1,"status":"approved","reason":"review"}`
	contestedPath := base + "/" + contested
	outcomes := parallel("PATCH", contestedPath+"/status", issue, issue)
	codes := []int{outcomes[0].Code, outcomes[1].Code}
	slices.Sort(codes)
	if !slices.Equal(codes, []int{200, 409}) {
		t.Fatalf("competing reservations %v", codes)
	}
	transition(contestedPath, `{"version":1,"status":"cancelled","reason":"stale"}`, 409)
	if state(api.json("GET", contestedPath, "", 200)) != "issued" {
		t.Fatal("stale transition replaced winner")
	}

	rows, err := db.Query(`SELECT r.record_id,r.reference
        FROM kp_number_register r JOIN kp_records t ON r.module=t.module AND r.record_id=t.id
        WHERE r.module='ticket' AND r.field='serial' ORDER BY r.reference`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var id, ref string
		count++
		if err := rows.Scan(&id, &ref); err != nil || ref != fmt.Sprintf("T-%04d", count) || refs[id] != ref {
			t.Fatal("allocation", count, ref, err)
		}
	}
	if rows.Err() != nil || count != 8 || len(refs) != 8 {
		t.Fatal("register", count, rows.Err())
	}
	var registered, records, audits int
	err = db.QueryRow(`SELECT (SELECT count(*) FROM kp_number_register),(SELECT count(*) FROM kp_records),(SELECT count(*) FROM kp_audit)`).Scan(&registered, &records, &audits)
	if err != nil || registered != 8 || records != 8 || audits != 13 {
		t.Fatal("unexpected committed effects", registered, records, audits, err)
	}
	history := func(id string, want ...string) {
		t.Helper()
		events, err := db.Query(`SELECT event FROM kp_audit WHERE module='ticket' AND id=? ORDER BY json_extract(event,'$.version')`, id)
		if err != nil {
			t.Fatal(err)
		}
		defer events.Close()
		var got []string
		for events.Next() {
			var raw []byte
			var e app.Event
			if err := events.Scan(&raw); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(raw, &e); err != nil || e.Version != len(got)+1 || e.Entity["serial"] != refs[id] || e.Actor["userId"] == nil || e.Actor["userId"] == "" {
				t.Fatal("missing revision, serial or actor", err)
			}
			got = append(got, state(e.Entity)+":"+e.Reason)
		}
		if events.Err() != nil || !slices.Equal(got, want) {
			t.Fatalf("number history %v want %v: %v", got, want, events.Err())
		}
	}
	history(firstID, "reserved:", "issued:checked", "void:withdrawn", "void:close")
	history(second["ticketId"].(string), "reserved:", "void:withdrawn")
	history(contested, "reserved:", "issued:review")
}
