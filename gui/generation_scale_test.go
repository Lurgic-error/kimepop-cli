package gui

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDesignerGenerationStatus(t *testing.T) {
	const host = "127.0.0.1:4367"
	const generationRequestID = "4522dceb-73c8-4f42-ad24-9bf894cb0eb1"
	const draft = `{"name":"inventory","runtime":"go","database":"sqlite","modules":[{"name":"supplier","fields":"label:string"},{"name":"item","fields":"owner:ref(supplier)"},{"name":"branch","fields":"code:string","service":"dispatch"}]}`
	handler := handler(host)
	post := func(ctx context.Context, route, body, id, origin string) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequestWithContext(ctx, "POST", "http://"+host+route, bytes.NewBufferString(body))
		request.Header.Set("Origin", origin)
		request.Header.Set("Content-Type", "application/json")
		if id != "" {
			request.Header.Set("X-Kimepop-Generation", id)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}
	valid := "http://" + host
	ctx := context.Background()
	read := func(id string) *httptest.ResponseRecorder {
		return post(ctx, "/generation/status", `{"id":"`+id+`"}`, "", valid)
	}
	if read(generationRequestID).Code != http.StatusNotFound || read("bad").Code != http.StatusBadRequest ||
		post(ctx, "/generation/status", "{}", "", "https://example.invalid").Code != http.StatusForbidden {
		t.Fatal("generation status must validate origin and request identity")
	}
	check := func(id, stage string, completed int) {
		t.Helper()
		r := read(id)
		var value struct {
			Stage            string
			Total, Completed int
		}
		if r.Code != http.StatusOK || json.Unmarshal(r.Body.Bytes(), &value) != nil || value.Stage != stage || value.Completed != completed || value.Total != 2 {
			t.Fatalf("unexpected stage %d %+v", r.Code, value)
		}
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if r := post(cancelled, "/generate", draft, generationRequestID, valid); r.Code != http.StatusUnprocessableEntity {
		t.Fatalf("cancelled returned %d", r.Code)
	}
	check(generationRequestID, "cancelled", 0)
	if post(ctx, "/generate", draft, generationRequestID, valid).Code != http.StatusConflict {
		t.Fatal("same id must not start a new request")
	}
	const next = "9bbbced7-725a-468a-8c3c-9153fea5dd8c"
	r := post(ctx, "/generate", draft, next, valid)
	if r.Code != http.StatusOK {
		t.Fatalf("expected ZIP, got %d", r.Code)
	}
	check(next, "ready", 2)
	z, err := zip.NewReader(bytes.NewReader(r.Body.Bytes()), int64(r.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	f, err := z.Open("inventory/services/inventory/internal/modules/item/item.spec.json")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	item, err := io.ReadAll(f)
	if err != nil || !bytes.Contains(item, []byte(`"to": "supplier"`)) {
		t.Fatal("missing related module")
	}
}
