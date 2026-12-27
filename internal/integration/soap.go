package integration

import (
	"bytes"
	"context"
	"encoding/xml"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const envelope = "http://schemas.xmlsoap.org/soap/envelope/"

// SOAP exchanges one bounded SOAP 1.1 document. T should specify the
// XMLName and namespace expected by the service. Fault details stay private.
func SOAP[T any](ctx context.Context, client *http.Client, endpoint, action string, input any) (T, error) {
	var zero T
	u, err := url.Parse(endpoint)
	if client == nil || err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || action == "" || strings.ContainsAny(action, "\r\n\"") {
		return zero, errState
	}
	if tr, ok := client.Transport.(*http.Transport); ok && tr.TLSClientConfig != nil && tr.TLSClientConfig.InsecureSkipVerify {
		return zero, errState
	}
	payload, err := xml.Marshal(input)
	if err != nil || len(payload) > 1<<20 {
		return zero, errState
	}
	raw := `<s:Envelope xmlns:s="` + envelope + `"><s:Body>` + string(payload) + `</s:Body></s:Envelope>`
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, strings.NewReader(raw))
	if err != nil {
		return zero, errState
	}
	req.Header.Set("SOAPAction", `"`+action+`"`)
	req.Header.Set("Content-Type", "text/xml; charset=utf-8")
	c := *client
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := c.Do(req)
	if err != nil {
		return zero, errUnavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return zero, errResponse
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20+1))
	if err != nil || len(data) > 1<<20 {
		return zero, errResponse
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	depth := 0
	started, found, body := false, false, false
	var result T
	for {
		token, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return zero, errResponse
		}
		switch t := token.(type) {
		case xml.StartElement:
			switch depth {
			case 0:
				if started || t.Name != (xml.Name{Space: envelope, Local: "Envelope"}) {
					return zero, errResponse
				}
				started = true
			case 1:
				if body || t.Name != (xml.Name{Space: envelope, Local: "Body"}) {
					return zero, errResponse
				}
				body = true
			case 2:
				if found || t.Name.Local == "Fault" || dec.DecodeElement(&result, &t) != nil {
					return zero, errResponse
				}
				found = true
				continue
			}
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			if len(bytes.TrimSpace(t)) != 0 {
				return zero, errResponse
			}
		case xml.ProcInst:
			if started || t.Target != "xml" {
				return zero, errResponse
			}
		default:
			return zero, errResponse
		}
	}
	if !found || depth != 0 {
		return zero, errResponse
	}
	return result, nil
}
