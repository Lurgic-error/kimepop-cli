// Package exchange maps bounded registry responses to a service-owned schema.
// A connector represents a single serialized scheduled lookup.
package exchange

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

var ErrNotDue = errors.New("registry lookup not due")
var errFailed = errors.New("registry lookup failed")

type Attempt struct {
	At           time.Time
	Jurisdiction string
	Success      bool
}
type Connector struct {
	Kind, Endpoint, Jurisdiction string
	Client                       *http.Client
	Token                        func(context.Context) (string, error)
	Fields                       map[string]string
	Interval                     time.Duration
	Attempts                     int
	History                      []Attempt
	Simulate                     func(context.Context, string) (map[string]string, error)
	pending                      string
	next                         time.Time
}

func Reconcile(a, b map[string]string) bool { return len(a) > 0 && maps.Equal(a, b) }
func (c *Connector) Recover(ctx context.Context, at time.Time) (map[string]string, error) {
	if c.pending == "" {
		return nil, errFailed
	}
	return c.Run(ctx, c.pending, at)
}
func (c *Connector) Run(ctx context.Context, key string, at time.Time) (map[string]string, error) {
	if at.Before(c.next) {
		return nil, ErrNotDue
	}
	if c.pending != "" && c.pending != key || key == "" || len(key) > 512 || c.Attempts < 1 || c.Attempts > 5 || c.Interval <= 0 || len(c.Fields) == 0 {
		return nil, errFailed
	}
	c.pending = key
	for i := 0; i < c.Attempts; i++ {
		if i > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Duration(1<<i) * 50 * time.Millisecond):
			}
		}
		input, err := c.lookup(ctx, key)
		out := map[string]string{}
		if err == nil {
			for from, to := range c.Fields {
				value := strings.TrimSpace(input[from])
				if value == "" || to == "" || out[to] != "" {
					err = errFailed
					break
				}
				out[to] = value
			}
		}
		c.History = append(c.History, Attempt{at, c.Jurisdiction, err == nil})
		if err == nil {
			c.pending = ""
			c.next = at.Add(c.Interval)
			return out, nil
		}
	}
	return nil, errFailed
}
func (c *Connector) lookup(ctx context.Context, key string) (map[string]string, error) {
	if c.Simulate != nil {
		return c.Simulate(ctx, key)
	}
	uri, err := url.Parse(c.Endpoint)
	if err != nil || uri.Scheme != "https" || uri.Hostname() == "" || uri.User != nil || uri.Fragment != "" || c.Token == nil || c.Client == nil {
		return nil, errFailed
	}
	client := *c.Client
	if tr, ok := client.Transport.(*http.Transport); ok && tr.TLSClientConfig != nil && tr.TLSClientConfig.InsecureSkipVerify {
		return nil, errFailed
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	op, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	token, err := c.Token(op)
	if err != nil || token == "" {
		return nil, errFailed
	}
	var body bytes.Buffer
	method := "GET"
	switch c.Kind {
	case "rest":
		q := uri.Query()
		q.Set("id", key)
		uri.RawQuery = q.Encode()
	case "soap":
		method = "POST"
		body.WriteString(`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Lookup><ID>`)
		if xml.EscapeText(&body, []byte(key)) != nil {
			return nil, errFailed
		}
		body.WriteString("</ID></Lookup></soap:Body></soap:Envelope>")
	default:
		return nil, errFailed
	}
	req, err := http.NewRequestWithContext(op, method, uri.String(), &body)
	if err != nil {
		return nil, errFailed
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if method == "POST" {
		req.Header.Set("Content-Type", "text/xml; charset=utf-8")
		req.Header.Set("SOAPAction", `"Lookup"`)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, errFailed
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errFailed
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1048577))
	if err != nil || len(data) > 1048576 {
		return nil, errFailed
	}
	values := map[string]string{}
	if c.Kind == "rest" {
		err = json.Unmarshal(data, &values)
		return values, err
	}
	var envelope struct {
		XMLName xml.Name `xml:"Envelope"`
		Result  struct {
			Values []struct {
				XMLName xml.Name
				Text    string `xml:",chardata"`
			} `xml:",any"`
		} `xml:"Body>Result"`
	}
	if xml.Unmarshal(data, &envelope) != nil {
		return nil, errFailed
	}
	for _, value := range envelope.Result.Values {
		if _, ok := values[value.XMLName.Local]; ok {
			return nil, errFailed
		}
		values[value.XMLName.Local] = value.Text
	}
	return values, nil
}

var component = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

func SFTPBatch(remote, local string) (string, error) {
	if !component.MatchString(local) {
		return "", errFailed
	}
	for _, part := range strings.Split(remote, "/") {
		if !component.MatchString(part) {
			return "", errFailed
		}
	}
	return "get " + remote + " " + local + "\n", nil
}

// Receive uses a pinned OpenSSH host profile and an empty, private staging directory.
func Receive(ctx context.Context, host, remote, local, dir string) error {
	batch, err := SFTPBatch(remote, local)
	if err != nil || !component.MatchString(host) {
		return errFailed
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		return errFailed
	}
	cmd := exec.CommandContext(ctx, "sftp", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-b", "-", host)
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(batch)
	if cmd.Run() != nil {
		return errFailed
	}
	return nil
}
