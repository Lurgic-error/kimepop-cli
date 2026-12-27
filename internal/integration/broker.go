package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"net/url"
	"time"
)

// Broker uses a trusted, fully resolved endpoint. Supply authorization
// after the body and headers are finalized, e.g. a service-owned SigV4
// signer. Request bridges a NATS connection's request/reply protocol.
type Broker struct {
	Kind, Endpoint, Destination, Tenant string
	Contract                            Contract
	Client                              *http.Client
	Authorize                           func(*http.Request) error
	Request                             func(context.Context, string, []byte) ([]byte, error)
}

func (p Broker) Send(ctx context.Context, topic, group, key string, data []byte) error {
	event, err := p.Contract.Decode(p.Tenant, data)
	if err != nil || p.Contract.Topic != topic || !name.MatchString(group) || event.Key != key || p.Destination == "" {
		return errState
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if p.Kind == "jetstream" {
		if p.Request == nil || !name.MatchString(p.Destination) {
			return errState
		}
		ack, err := p.Request(ctx, p.Destination, data)
		if err != nil {
			return errUnavailable
		}
		var a struct {
			Stream string
			Seq    uint64
			Error  any
		}
		if json.Unmarshal(ack, &a) != nil || a.Error != nil || a.Stream == "" || a.Seq == 0 {
			return errResponse
		}
		return nil
	}
	u, err := url.Parse(p.Endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || p.Client == nil || p.Authorize == nil {
		return errState
	}
	method, kind := "POST", "application/json"
	type object = map[string]any
	var body []byte
	var input any
	switch p.Kind {
	case "kafka":
		kind = "application/vnd.kafka.json.v2+json"
		input = object{"records": []object{{"key": key, "value": json.RawMessage(data)}}}
	case "rabbitmq":
		method = "PUT"
		input = object{"routing_key": key, "properties": object{"message_id": event.ID, "content_type": "application/cloudevents+json", "delivery_mode": 2}, "payload_encoding": "string", "payload": string(data)}
	case "sqs":
		kind = "application/x-amz-json-1.0"
		input = object{"QueueUrl": p.Destination, "MessageBody": string(data)}
	case "sns":
		kind = "application/x-www-form-urlencoded"
		body = []byte(url.Values{"Version": {"2010-03-31"}, "Action": {"Publish"}, "TopicArn": {p.Destination}, "Message": {string(data)}}.Encode())
	case "pubsub":
		input = object{"messages": []object{{"data": data, "orderingKey": key}}}
	case "servicebus":
		kind = "application/cloudevents+json"
		body = data
	default:
		return errState
	}
	if input != nil {
		body, err = json.Marshal(input)
		if err != nil {
			return errState
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, p.Endpoint, bytes.NewReader(body))
	if err != nil {
		return errState
	}
	req.Header.Set("Content-Type", kind)
	if p.Kind == "sqs" {
		req.Header.Set("X-Amz-Target", "AmazonSQS.SendMessage")
	}
	if p.Kind == "servicebus" {
		props, _ := json.Marshal(object{"MessageId": event.ID, "PartitionKey": key})
		req.Header.Set("BrokerProperties", string(props))
	}
	c := *p.Client
	if tr, ok := c.Transport.(*http.Transport); ok && tr.TLSClientConfig != nil && tr.TLSClientConfig.InsecureSkipVerify {
		return errState
	}
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	if p.Authorize(req) != nil {
		return errState
	}
	resp, err := c.Do(req)
	if err != nil {
		return errUnavailable
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 65537))
	if err != nil || len(b) > 65536 {
		return errResponse
	}
	if p.Kind == "servicebus" && resp.StatusCode == 201 {
		return nil
	}
	if resp.StatusCode != 200 {
		return errResponse
	}
	if p.Kind == "sns" {
		var ack struct {
			XMLName xml.Name `xml:"PublishResponse"`
			ID      string   `xml:"PublishResult>MessageId"`
		}
		if xml.Unmarshal(b, &ack) == nil && ack.ID != "" {
			return nil
		}
		return errResponse
	}
	var result struct {
		Offsets []struct {
			Offset    *int64
			Partition *int
			Code      *int `json:"error_code"`
		}
		Routed     bool
		MessageID  string
		MessageIDs []string
	}
	if json.Unmarshal(b, &result) != nil {
		return errResponse
	}
	switch p.Kind {
	case "rabbitmq":
		if result.Routed {
			return nil
		}
	case "sqs":
		if result.MessageID != "" {
			return nil
		}
	case "pubsub":
		if len(result.MessageIDs) == 1 && result.MessageIDs[0] != "" {
			return nil
		}
	case "kafka":
		if len(result.Offsets) == 1 {
			off := result.Offsets[0]
			if off.Offset != nil && *off.Offset >= 0 && off.Partition != nil && *off.Partition >= 0 && off.Code == nil {
				return nil
			}
		}
	}
	return errResponse
}
