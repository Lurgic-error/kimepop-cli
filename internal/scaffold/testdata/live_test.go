package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"kimepop.local/inventory/internal/application"
	"kimepop.local/inventory/internal/core"
	"kimepop.local/inventory/internal/modules"
)

func exerciseHTTP(t *testing.T, driver string, db application.Repository) {
	type obj = core.Record
	type response struct {
		Status int
		Body   obj
	}
	var steps [][]any
	load := func(name string, target any) {
		raw, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		if err = json.Unmarshal(raw, target); err != nil {
			t.Fatal(err)
		}
	}
	load("steps.json", &steps)
	var want []response
	load("expected.json", &want)
	if len(want) != len(steps)+8 || len(steps) == 0 {
		t.Fatal("missing Node responses")
	}
	auth := core.Auth{Secret: []byte(rand.Text() + rand.Text()), ActorFields: modules.ActorFields, ActorDateFields: modules.ActorDateFields}
	if !reflect.DeepEqual(modules.ActorDateFields, []string{"joined"}) {
		t.Fatal("actor dates missing")
	}
	token, err := auth.Tokens().Sign(obj{"userId": "dev-user", "fullName": "Local Developer", "email": "dev@localhost", "joined": "2024-01-02T00:00:00.000Z"}, []string{"*"})
	if err != nil {
		t.Fatal(err)
	}
	h := core.Handler(db, modules.All, auth, nil)
	var id string
	nodeIDs, goIDs := map[string]int{}, map[string]int{}
	compat := os.Getenv("KIMEPOP_NODE_COMPAT_MODULES") == "widget"
	differences, legacy := 0, 0
	for i, step := range steps {
		method, suffix := step[0].(string), step[1].(string)
		var body []byte
		if len(step) > 2 && step[2] != nil {
			encoded, err := json.Marshal(step[2])
			if err != nil {
				t.Fatal(err)
			}
			body = bytes.ReplaceAll(encoded, []byte("@"), []byte(id))
		}
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/api/v1/widgets"+strings.ReplaceAll(suffix, "@", id), bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		if len(step) == 4 && step[3] == "no-total" {
			req.Header.Set("Prefer", "count=none")
		}
		h.ServeHTTP(w, req)
		got := response{Status: w.Code}
		if err := json.Unmarshal(w.Body.Bytes(), &got.Body); err != nil {
			t.Fatal(err)
		}
		if method == "POST" && suffix == "" && w.Code == 201 {
			id = got.Body["data"].(obj)["widgetId"].(string)
		}
		if len(step) == 4 && step[3] == "legacy" {
			if legacy == 2 {
				data, _ := want[i].Body["data"].(obj)
				if v, ok := data["quantity"]; !ok || v != nil || want[i].Status != 201 {
					t.Fatal("current Node must preserve explicit numeric null")
				}
			} else if detail, _ := want[i].Body["error"].(obj); want[i].Status != 400 || detail["code"] != "VALIDATION_ERROR" {
				t.Fatalf("current Node must reject invalid shape at %d", i)
			}
			if compat {
				want[i] = want[len(steps)+legacy]
				if want[i].Status != map[string]int{"GET": 200, "POST": 201}[method] {
					t.Fatalf("invalid historical control at %d", i)
				}
			}
			legacy++
		}
		normalizeResponse(t, want[i].Body, nodeIDs)
		normalizeResponse(t, got.Body, goIDs)
		if len(step) == 4 && !compat && step[3] != "legacy" {
			differences++
			switch step[3] {
			case "no-total":
				if got.Status != 200 || w.Header().Get("Preference-Applied") != "count=none" || !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Prefer") {
					t.Errorf("%d: missing fast paging response headers", i)
				}
				meta := want[i].Body["meta"].(obj)
				if meta["total"] == nil || meta["pages"] == nil {
					t.Fatal("missing reference count")
				}
				delete(meta, "total")
				delete(meta, "pages")
			case "reject":
				status := 200
				if method == "POST" {
					status = 201
				}
				detail, _ := got.Body["error"].(obj)
				if want[i].Status != status || want[i].Body["success"] != true || got.Status != 400 || got.Body["success"] != false || detail["code"] != "VALIDATION_ERROR" || got.Body["data"] != nil {
					t.Errorf("%d %s %s: expected Node %d and Go validation refusal, got %d and %d", i, method, suffix, status, want[i].Status, got.Status)
				}
				continue
			default:
				t.Fatal("unknown comparison rule")
			}
		}
		if !reflect.DeepEqual(got, want[i]) {
			n, _ := json.Marshal(want[i])
			g, _ := json.Marshal(got)
			t.Errorf("%d %s %s\nNode %s\nGo   %s", i, method, suffix, n, g)
		}
	}
	if compat {
		// The default createdAt order must keep a single legacy batch in input order,
		// even when the database falls back to the identifier for timestamp ties.
		batch := []obj{}
		for _, name := range []string{"six", "three", "zero", "nine", "four", "eight"} {
			batch = append(batch, obj{"name": name})
		}
		body, err := json.Marshal(obj{"items": batch})
		if err != nil {
			t.Fatal(err)
		}
		for _, step := range []struct {
			method, path string
			body         []byte
			code         int
		}{
			{"POST", "/bulk", body, 201}, {"GET", "?sort=name&sort=-name&limit=6", nil, 200},
		} {
			w := httptest.NewRecorder()
			r := httptest.NewRequest(step.method, "/api/v1/widgets"+step.path, bytes.NewReader(step.body))
			r.Header.Set("Authorization", "Bearer "+token)
			h.ServeHTTP(w, r)
			var response struct{ Data []obj }
			if w.Code != step.code || json.Unmarshal(w.Body.Bytes(), &response) != nil || len(response.Data) != len(batch) {
				t.Fatal("legacy bulk request", step.method, w.Code)
			}
			for i, row := range response.Data {
				if row["name"] != batch[i]["name"] {
					t.Fatalf("batch order changed on %s at position %d", step.method, i)
				}
			}
		}
	}
	if len(steps) != 114 || compat && differences != 0 || !compat && differences != 10 || legacy != 8 {
		t.Fatalf("unexpected coverage %d/%d", differences, len(steps))
	}
	if t.Failed() {
		return
	}
	controls := 0
	if compat {
		controls = legacy
	}
	t.Logf("compared %d live HTTP responses against %s (%d exact, %d explicit differences, %d historical controls) compatibility=%t", len(steps), driver, len(steps)-differences-controls, differences, controls, compat)
}
func normalizeResponse(t *testing.T, v any, ids map[string]int) {
	switch x := v.(type) {
	case []any:
		for _, item := range x {
			normalizeResponse(t, item, ids)
		}
	case core.Record:
		delete(x, "_id")
		delete(x, "__v")
		for k, value := range x {
			switch k {
			case "id", "widgetId":
				if value == "" || value == nil {
					t.Fatal("missing id")
				}
				key := value.(string)
				if _, ok := ids[key]; !ok {
					ids[key] = len(ids) + 1
				}
				x[k] = ids[key]
			case "joined":
				instant, err := time.Parse(time.RFC3339Nano, value.(string))
				if err != nil {
					t.Fatal(err)
				}
				x[k] = instant.UTC()
			case "createdAt", "lastModifiedAt", "archivedAt":
				if value != nil {
					if _, err := time.Parse(time.RFC3339Nano, value.(string)); err != nil {
						t.Fatal(err)
					}
					x[k] = "time"
				}
			default:
				normalizeResponse(t, value, ids)
			}
		}
	}
}
