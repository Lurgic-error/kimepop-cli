package integration

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestBrokerPublishers(t *testing.T) {
	event, err := eventContract().Event("east", "msg1", time.Now(), []byte(`{"account":"A","amount":1}`))
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(event)
	for _, tt := range []struct {
		kind, verb, field, ack string
		code                   int
	}{
		{"kafka", "POST", "records", `{"offsets":[{"offset":0,"partition":1}]}`, 200},
		{"rabbitmq", "PUT", "routing_key", `{"routed":true}`, 200},
		{"sqs", "POST", "MessageBody", `{"MessageId":"one"}`, 200},
		{"sns", "POST", "Action=Publish", `<PublishResponse><PublishResult><MessageId>one</MessageId></PublishResult></PublishResponse>`, 200},
		{"servicebus", "POST", "partitionkey", ``, 201},
		{"pubsub", "POST", "orderingKey", `{"messageIds":["one"]}`, 200},
	} {
		t.Run(tt.kind, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				if r.Method != tt.verb || !strings.Contains(string(body), tt.field) || r.Header.Get("Authorization") != "synthetic" {
					t.Error("request", tt.kind)
				}
				if r.URL.Path == "/negative" {
					io.WriteString(w, `{"routed":false}`)
					return
				}
				w.WriteHeader(tt.code)
				io.WriteString(w, tt.ack)
			}))
			defer server.Close()
			p := Broker{Kind: tt.kind, Endpoint: server.URL, Destination: "entries", Contract: eventContract(), Tenant: "east", Client: server.Client(), Authorize: func(req *http.Request) error { req.Header.Set("Authorization", "synthetic"); return nil }}
			if err := p.Send(t.Context(), "entries", "ledger", "A", data); err != nil {
				t.Fatal(err)
			}
			p.Endpoint += "/negative"
			if err := p.Send(t.Context(), "entries", "ledger", "A", data); err == nil {
				t.Fatal("unconfirmed delivery")
			}
			p.Authorize = nil
			if err := p.Send(t.Context(), "entries", "ledger", "A", data); err == nil {
				t.Fatal("unsigned")
			}
		})
	}
}
func TestJetStreamPublish(t *testing.T) {
	event, _ := eventContract().Event("east", "msg1", time.Now(), []byte(`{"account":"A","amount":1}`))
	data, _ := json.Marshal(event)
	p := Broker{Kind: "jetstream", Destination: "entries", Tenant: "east", Contract: eventContract(), Request: func(_ context.Context, subject string, raw []byte) ([]byte, error) {
		if subject != "entries" || string(raw) != string(data) {
			return nil, fmt.Errorf("payload")
		}
		return []byte(`{"stream":"HISTORY","seq":3}`), nil
	}}
	if err := p.Send(t.Context(), "entries", "consumer", "A", data); err != nil {
		t.Fatal(err)
	}
	p.Request = func(context.Context, string, []byte) ([]byte, error) { return []byte(`{"error":{"code":400}}`), nil }
	if err := p.Send(t.Context(), "entries", "consumer", "A", data); err == nil {
		t.Fatal("no ack")
	}
}
