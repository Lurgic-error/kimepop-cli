package scaffold

import (
	"bytes"
	"crypto/rand"
	"encoding/csv"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

const assetRoot = "/api/v1/assets"

func documentModule(t *testing.T) core.Module {
	t.Helper()
	startProject(t)
	run(t, true, "m", "asset", "-f", "name:string!,note:string", "--files", "--export", "name", "--publication", "--unarchive")
	run(t, true, "g")
	run(t, true, "doctor")
	var s schema.Spec
	if err := loadJSON("internal/modules/asset/asset.spec.json", &s); err != nil {
		t.Fatal(err)
	}
	m, err := compile("asset", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	return core.Module{Module: m, Apply: func(string, core.Record, core.Record, core.Record) error { return nil }, Validate: func(core.Record) error { return nil }, Authorize: func(_ core.Record, action string, row core.Record) bool {
		return row["name"] != "private" || action == "create"
	}}
}

func TestDocumentRoutes(t *testing.T) {
	documentModule(t)
	paths := property(t, document(t), "paths")
	base := assetRoot + "/{assetId}"
	upload := property(t, paths, base+"/files", "post")
	property(t, upload, "requestBody", "content", "multipart/form-data", "schema", "properties", "file")
	property(t, upload, "responses", "201")
	property(t, paths, base+"/files", "get")
	for _, name := range []string{"publish", "unpublish", "archive", "unarchive"} {
		property(t, paths, base+"/"+name, "patch")
	}
	property(t, paths, base+"/files/{attachmentKey}", "delete")
	for route, media := range map[string]string{base + "/files/{attachmentKey}": "application/octet-stream", assetRoot + "/export": "text/csv"} {
		op := property(t, paths, route, "get")
		if op["x-permission"] == "asset:read" {
			t.Fatal("expected dedicated permission")
		}
		property(t, op, "responses", "200", "content", media)
	}
	run(t, false, "m", "unsafe", "-f", "name:string", "--export", "missing")
	run(t, false, "m", "invalid", "--statuses", "pending,approved", "--publication")
}

type assetAPI struct {
	t *testing.T
	h http.Handler
}

func (a assetAPI) call(verb, path, kind string, body io.Reader, code int) *httptest.ResponseRecorder {
	a.t.Helper()
	r := httptest.NewRequest(verb, path, body)
	r.Header.Set("Content-Type", kind)
	w := httptest.NewRecorder()
	a.h.ServeHTTP(w, r)
	if w.Code != code {
		a.t.Fatalf("%s %s got %d want %d", verb, path, w.Code, code)
	}
	return w
}
func (a assetAPI) json(verb, path, body string, code int) core.Record {
	a.t.Helper()
	w := a.call(verb, path, "application/json", strings.NewReader(body), code)
	var response struct{ Data core.Record }
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		a.t.Fatal(err)
	}
	return response.Data
}
func (a assetAPI) upload(path, name, content string, code int) core.Record {
	a.t.Helper()
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	part, err := mw.CreateFormFile("file", name)
	if err != nil {
		a.t.Fatal(err)
	}
	if _, err = io.WriteString(part, content); err != nil {
		a.t.Fatal(err)
	}
	if err = mw.Close(); err != nil {
		a.t.Fatal(err)
	}
	w := a.call("POST", path, mw.FormDataContentType(), &b, code)
	var response struct{ Data core.Record }
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		a.t.Fatal(err)
	}
	return response.Data
}

func TestUploadParentVersion(t *testing.T) {
	m := documentModule(t)
	modules := []core.Module{m}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", modules, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, modules, core.Auth{Dev: true}, nil)}
	visible := assetRoot + "/" + api.json("POST", assetRoot, `{"name":"report"}`, 201)["assetId"].(string)
	private := assetRoot + "/" + api.json("POST", assetRoot, `{"name":"private"}`, 201)["assetId"].(string)
	upload := func(path string, status int, versions ...string) {
		t.Helper()
		withHeader := assetAPI{t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			for _, v := range versions {
				r.Header.Add("X-Kimepop-Parent-Version", v)
			}
			api.h.ServeHTTP(w, r)
		})}
		withHeader.upload(path+"/files", "proof.txt", "sample", status)
	}
	state := func() [3]int {
		t.Helper()
		var got [3]int
		if err := db.QueryRow("SELECT (SELECT COUNT(*) FROM kp_files), (SELECT COUNT(*) FROM kp_audit), (SELECT COUNT(*) FROM kp_outbox)").Scan(&got[0], &got[1], &got[2]); err != nil {
			t.Fatal(err)
		}
		return got
	}
	upload(visible, 201, "1")
	before := state()
	upload(visible, 409, "1")
	upload(visible, 409, "9007199254740991")
	upload(private, 403, "2")
	for _, v := range []string{"", "0", "02", "+2", "-1", "2.0", "2e0", "2 ", "2,2", "9007199254740992"} {
		upload(visible, 400, v)
	}
	upload(visible, 400, "2", "2")
	if got := state(); got != before || got[0] != 1 {
		t.Fatalf("failed uploads changed files, audits or outbox: %v -> %v", before, got)
	}
	if row := api.json("GET", visible, "", 200); row["version"] != 2.0 {
		t.Fatal("failed uploads changed the parent")
	}
	upload(visible, 201, "2")
	upload(visible, 201)
	if row := api.json("GET", visible, "", 200); row["version"] != 4.0 || state()[0] != 3 {
		t.Fatal("expected one revision per upload, including the legacy client")
	}
}

func TestRecordDocuments(t *testing.T) {
	m := documentModule(t)
	modules := []core.Module{m}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", modules, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, modules, core.Auth{Dev: true}, nil)}
	create := func(name string) string {
		return assetRoot + "/" + api.json("POST", assetRoot, `{"name":"`+name+`","note":"sensitive"}`, 201)["assetId"].(string)
	}
	path, other, hidden := create("=SUM(1,2)"), create("two"), create("private")
	files := path + "/files"
	anon := assetAPI{t, core.Handler(db, modules, core.Auth{}, nil)}
	anon.call("GET", files, "", nil, 401)
	api.upload(hidden+"/files", "evidence.txt", "hello", 403)
	api.upload(files, "../escape.txt", "hello", 400)
	api.upload(files, "empty.txt", "", 400)
	api.upload(files, "fake.pdf", "hello", 400)
	api.upload(files, "huge.txt", strings.Repeat("x", 8<<20+1), 413)
	info := api.upload(files, "evidence.txt", "hello", 201)
	if info["size"] != 5.0 || info["sha256"] != "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824" {
		t.Fatal(info)
	}
	id := info["fileId"].(string)
	download := files + "/" + id
	list := api.call("GET", files, "", nil, 200)
	if !strings.Contains(list.Body.String(), id) || strings.Contains(list.Body.String(), "hello") {
		t.Fatal("expected metadata only")
	}
	api.call("GET", other+"/files/"+id, "", nil, 404)
	api.call("GET", hidden+"/files/"+id, "", nil, 403)
	w := api.call("GET", download, "", nil, 200)
	if w.Body.String() != "hello" || w.Header().Get("Cache-Control") != "no-store" || !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatal("unsafe download")
	}
	api.json("PATCH", path+"/unpublish", "{}", 422)
	for _, step := range []struct{ name, status string }{{"publish", "published"}, {"unpublish", "draft"}} {
		if r := api.json("PATCH", path+"/"+step.name, "{}", 200); r["status"] != step.status {
			t.Fatal("incorrect transition", r)
		}
	}
	api.json("PATCH", path+"/archive", `{"reason":"closed"}`, 200)
	api.call("GET", download, "", nil, 404)
	api.upload(files, "evidence.txt", "hello", 404)
	if r := api.json("PATCH", path+"/unarchive", "{}", 200); r["isArchived"] != false || r["status"] != "draft" {
		t.Fatal(r)
	}
	api.call("GET", download, "", nil, 200)
	api.json("DELETE", download, "{}", 400)
	api.json("DELETE", download, `{"reason":"obsolete"}`, 200)
	api.call("GET", download, "", nil, 404)
	var n int
	if err := db.QueryRow("SELECT count(*) FROM kp_audit WHERE CAST(event AS TEXT) LIKE '%" + id + "%' AND CAST(event AS TEXT) NOT LIKE '%hello%'").Scan(&n); err != nil || n < 4 {
		t.Fatal("missing file audit", n, err)
	}
}

func TestScopedExport(t *testing.T) {
	m := documentModule(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	for _, name := range []string{"=SUM(1,2)", "two", "private"} {
		api.json("POST", assetRoot, `{"name":"`+name+`","note":"secret"}`, 201)
	}
	w := api.call("GET", assetRoot+"/export?sort=name", "", nil, 200)
	rows, err := csv.NewReader(w.Body).ReadAll()
	if err != nil || len(rows) != 3 || len(rows[0]) != 2 || rows[0][0] != "assetId" || rows[0][1] != "name" || rows[1][1] != "'=SUM(1,2)" || rows[2][1] != "two" {
		t.Fatal("incorrect export", rows, err)
	}
	w = api.call("GET", assetRoot+"/export?name=two", "", nil, 200)
	if strings.Contains(w.Body.String(), "SUM") || !strings.Contains(w.Body.String(), "two") {
		t.Fatal("filter ignored")
	}
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM kp_audit WHERE event->>'eventName' LIKE '%_EXPORTED' AND event NOT LIKE '%secret%' AND event NOT LIKE '%SUM%'`).Scan(&count); err != nil || count != 2 {
		t.Fatal("export audit", count, err)
	}
}

func TestFileChangesRequireFreshReviews(t *testing.T) {
	m := documentModule(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m}, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	path := assetRoot + "/" + api.json("POST", assetRoot, `{"name":"report"}`, 201)["assetId"].(string)
	files := path + "/files"
	t.Setenv("DEV_USER_ID", "editor")
	id := api.upload(files, "evidence.txt", "hello", 201)["fileId"].(string)
	row := api.json("GET", path, "", 200)
	if row["version"] != 2.0 || row["lastModifiedBy"].(map[string]any)["userId"] != "editor" {
		t.Error("uploader must be the last editor")
	}
	api.json("DELETE", path, `{"reason":"purge"}`, 422)
	api.json("PATCH", path+"/publish", `{"version":1}`, 409)
	api.json("PATCH", path+"/publish", `{"version":2}`, 200)
	api.upload(files, "late.txt", "late", 422)
	api.json("DELETE", files+"/"+id, `{"reason":"late"}`, 422)
	api.json("PATCH", path+"/unpublish", `{"version":3}`, 200)
	if _, err := db.Exec("CREATE TRIGGER fail_delivery BEFORE INSERT ON kp_outbox BEGIN SELECT RAISE(ABORT,'outbox failure'); END"); err != nil {
		t.Fatal(err)
	}
	api.json("DELETE", files+"/"+id, `{"reason":"rejected"}`, 500)
	if _, err := db.Exec("DROP TRIGGER fail_delivery"); err != nil {
		t.Fatal(err)
	}
	api.call("GET", files+"/"+id, "", nil, 200)
	api.json("DELETE", files+"/"+id, `{"reason":"expired"}`, 200)
	if r := api.json("GET", path, "", 200); r["version"] != 5.0 {
		t.Fatal("rollback or revision error")
	}
	api.json("DELETE", path, `{"reason":"purge"}`, 200)
}

func TestExactDecimal(t *testing.T) {
	startProject(t)
	run(t, true, "m", "charge", "-f", "name:string!,amount:decimal(21,2)!")
	run(t, false, "m", "invalid", "-f", "amount:decimal(2,3)")
	var s schema.Spec
	if err := loadJSON("internal/modules/charge/charge.spec.json", &s); err != nil {
		t.Fatal(err)
	}
	f := s.Fields["amount"]
	for _, v := range []string{"-10.50", "1000000000000000000.01", "0.00"} {
		if err := f.Validate(v); err != nil {
			t.Error(v, err)
		}
	}
	for _, v := range []any{1.1, "1.2", "1.111", "1e2", "-0.00", "00.23", "10000000000000000000.01"} {
		if f.Validate(v) == nil {
			t.Error("accepted", v)
		}
	}
	amount := property(t, document(t), "components", "schemas", "charge", "properties", "amount")
	if amount["type"] != "string" || amount["format"] != "decimal" || amount["pattern"] == nil {
		t.Fatal("imprecise API contract", amount)
	}
}

func TestDocumentPermissions(t *testing.T) {
	m := documentModule(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	path := assetRoot + "/" + api.json("POST", assetRoot, `{"name":"visible"}`, 201)["assetId"].(string)
	auth := core.Auth{Secret: []byte(rand.Text() + rand.Text())}
	h := core.Handler(db, []core.Module{m}, auth, nil)
	for _, tc := range []struct {
		method, path, grants string
		want                 int
	}{
		{"GET", path + "/files", "asset:read", 403},
		{"GET", path + "/files", "asset:listFiles", 403},
		{"GET", path + "/files", "asset:read asset:listFiles", 200},
		{"POST", path + "/files", "asset:uploadFile", 403},
		{"GET", assetRoot + "/export", "asset:export", 403},
		{"GET", assetRoot + "/export", "asset:read", 403},
		{"GET", assetRoot + "/export", "asset:read asset:export", 200},
	} {
		token, err := auth.Tokens().Sign(core.Record{"userId": "member"}, strings.Fields(tc.grants))
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(tc.method, tc.path, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("%s %s grants %s got %d want %d", tc.method, tc.path, tc.grants, w.Code, tc.want)
		}
	}
}

func TestFileQuotaAndIntegrity(t *testing.T) {
	m := documentModule(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	path := assetRoot + "/" + api.json("POST", assetRoot, `{"name":"visible"}`, 201)["assetId"].(string) + "/files"
	key := api.upload(path, "large.txt", strings.Repeat("x", 2<<20), 201)["fileId"].(string)
	if _, err := db.Exec("UPDATE kp_files SET body=$1 WHERE id=$2", []byte("changed"), key); err != nil {
		t.Fatal(err)
	}
	api.call("GET", path+"/"+key, "", nil, 500)
	for i := 1; i < 19; i++ {
		api.upload(path, "small.csv", "a,b", 201)
	}
	results := make(chan int, 2)
	for range 2 {
		go func() {
			var b bytes.Buffer
			form := multipart.NewWriter(&b)
			part, _ := form.CreateFormFile("file", "final.txt")
			_, _ = part.Write([]byte("last"))
			_ = form.Close()
			r := httptest.NewRequest("POST", path, &b)
			r.Header.Set("Content-Type", form.FormDataContentType())
			w := httptest.NewRecorder()
			api.h.ServeHTTP(w, r)
			results <- w.Code
		}()
	}
	codes := map[int]int{}
	for range 2 {
		codes[<-results]++
	}
	if codes[201] != 1 || codes[422] != 1 {
		t.Fatal("quota race", codes)
	}
}

func TestExportRecordPolicyBeforePagination(t *testing.T) {
	m := documentModule(t)
	m.Authorize = func(_ core.Record, action string, r core.Record) bool { return action != "export" || r["name"] != "a" }
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	for _, name := range []string{"a", "b", "c"} {
		api.json("POST", assetRoot, `{"name":"`+name+`"}`, 201)
	}
	for i, tc := range []struct{ name, next string }{{"b", "true"}, {"c", "false"}} {
		w := api.call("GET", assetRoot+"/export?limit=1&sort=name&page="+strconv.Itoa(i+1), "", nil, 200)
		rows, err := csv.NewReader(w.Body).ReadAll()
		if err != nil || len(rows) != 2 || rows[1][1] != tc.name || w.Header().Get("X-Has-Next") != tc.next {
			t.Fatal("export scope or page error", rows)
		}
	}
}

func TestTransferCapacity(t *testing.T) {
	m := documentModule(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	hold := make(chan struct{})
	defer close(hold)
	entered := make(chan struct{}, 5)
	gate := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-Test-Hold") != "" {
				entered <- struct{}{}
				<-hold
				return
			}
			next.ServeHTTP(w, r)
		})
	}
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil, core.ActionMiddleware{"asset": {"uploadFile": {gate}}})}
	path := assetRoot + "/id/files"
	for range 4 {
		go func() {
			req := httptest.NewRequest("POST", path, nil)
			req.Header.Set("X-Test-Hold", "1")
			api.h.ServeHTTP(httptest.NewRecorder(), req)
		}()
		select {
		case <-entered:
		case <-time.After(time.Second):
			t.Fatal("transfer blocked prematurely")
		}
	}
	api.call("POST", path, "", nil, 429)
	api.call("GET", "/health", "", nil, 200)
}

func TestPublicationGuards(t *testing.T) {
	m := documentModule(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	deny := func(http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(403) })
	}
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil, core.ActionMiddleware{"asset": {"restore": {deny}}})}
	path := assetRoot + "/" + api.json("POST", assetRoot, `{"name":"report"}`, 201)["assetId"].(string)
	api.json("PATCH", path+"/publish", "{}", 200)
	t.Run("published record immutable", func(t *testing.T) { a := assetAPI{t, api.h}; a.json("PATCH", path, `{"name":"unreviewed"}`, 422) })
	api.json("PATCH", path+"/unpublish", "{}", 200)
	api.json("PATCH", path, `{"name":"draft"}`, 200)
	api.json("PATCH", path+"/archive", `{"reason":"close"}`, 200)
	api.call("PATCH", path+"/restore", "", nil, 403)
	api.call("PATCH", path+"/unarchive", "", nil, 403)
}
