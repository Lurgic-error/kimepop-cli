package integration

import (
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSOAPExchange(t *testing.T) {
	type status struct {
		XMLName xml.Name `xml:"urn:test Status"`
		Value   string   `xml:"Value"`
	}
	type answer struct {
		XMLName xml.Name `xml:"urn:test Result"`
		State   string   `xml:"State"`
	}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Method != "POST" || r.Header.Get("SOAPAction") != `"urn:status"` || !strings.Contains(string(body), "a&amp;b") {
			t.Error("invalid envelope")
		}
		content := `<Result xmlns="urn:test"><State>ready</State></Result>`
		if r.URL.Path == "/fault" {
			content = `<s:Fault><faultstring>private</faultstring></s:Fault>`
		}
		if r.URL.Path == "/spoof" {
			content += content
		}
		io.WriteString(w, `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>`+content+`</s:Body></s:Envelope>`)
	}))
	defer srv.Close()
	run := func(path string) (answer, error) {
		return SOAP[answer](t.Context(), srv.Client(), srv.URL+path, "urn:status", status{Value: "a&b"})
	}
	if result, err := run("/ok"); err != nil || result.State != "ready" {
		t.Fatal(result, err)
	}
	for _, path := range []string{"/fault", "/spoof"} {
		if _, err := run(path); err == nil || strings.Contains(err.Error(), "private") {
			t.Fatal("unsafe reply")
		}
	}
}
