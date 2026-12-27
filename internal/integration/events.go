package integration

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type Contract struct {
	Source, Type, Topic, Partition string
	Version                        int
	Fields                         map[string]string
	Required                       []string
}
type Event struct {
	Spec    string          `json:"specversion"`
	Source  string          `json:"source"`
	Type    string          `json:"type"`
	ID      string          `json:"id"`
	Time    time.Time       `json:"time"`
	Content string          `json:"datacontenttype"`
	Tenant  string          `json:"tenant"`
	Key     string          `json:"partitionkey"`
	Data    json.RawMessage `json:"data"`
}

func (c Contract) valid() bool {
	uri, err := url.Parse(c.Source)
	if err != nil || !uri.IsAbs() || uri.User != nil || !name.MatchString(c.Topic) || !name.MatchString(c.Type) || c.Version < 1 || c.Fields[c.Partition] != "string" || !slices.Contains(c.Required, c.Partition) {
		return false
	}
	for i, k := range c.Required {
		if c.Fields[k] == "" || slices.Contains(c.Required[:i], k) {
			return false
		}
	}
	for k, t := range c.Fields {
		if !name.MatchString(k) || !slices.Contains([]string{"string", "boolean", "integer"}, t) {
			return false
		}
	}
	return true
}
func (c Contract) kind() string { return fmt.Sprintf("%s.v%d", c.Type, c.Version) }
func (c Contract) Event(tenant, id string, at time.Time, data []byte) (Event, error) {
	if !c.valid() || !name.MatchString(tenant) || !name.MatchString(id) || at.IsZero() || len(data) > 128<<10 || schema.CheckJSON(data) != nil {
		return Event{}, errState
	}
	var fields map[string]any
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	if d.Decode(&fields) != nil {
		return Event{}, errState
	}
	for _, k := range c.Required {
		if fields[k] == nil {
			return Event{}, errState
		}
	}
	for k, v := range fields {
		var good bool
		switch c.Fields[k] {
		case "integer":
			n, ok := v.(json.Number)
			if ok {
				_, err := n.Int64()
				good = err == nil
			}
		case "string":
			_, good = v.(string)
		case "boolean":
			_, good = v.(bool)
		}
		if !good {
			return Event{}, errState
		}
	}
	key, _ := fields[c.Partition].(string)
	if !name.MatchString(key) {
		return Event{}, errState
	}
	return Event{Spec: "1.0", Source: c.Source, Type: c.kind(), ID: id, Time: at.UTC(), Content: "application/json", Tenant: tenant, Key: key, Data: bytes.Clone(data)}, nil
}
func (c Contract) Decode(tenant string, raw []byte) (Event, error) {
	var e Event
	if len(raw) > 256<<10 || schema.CheckJSON(raw) != nil {
		return e, errState
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(&e) != nil {
		return Event{}, errState
	}
	check, err := c.Event(tenant, e.ID, e.Time, e.Data)
	if err != nil || e.Tenant != tenant || e.Type != check.Type || e.Source != check.Source || e.Spec != check.Spec || e.Content != check.Content || e.Key != check.Key {
		return Event{}, errState
	}
	return check, nil
}

// Compatible checks that historical payloads can be consumed by next.
func (c Contract) Compatible(next Contract) bool {
	if !c.valid() || !next.valid() || next.Source != c.Source || next.Topic != c.Topic || next.Type != c.Type || next.Partition != c.Partition || next.Version <= c.Version {
		return false
	}
	for k, v := range c.Fields {
		if next.Fields[k] != v {
			return false
		}
	}
	for _, k := range next.Required {
		if !slices.Contains(c.Required, k) {
			return false
		}
	}
	return true
}
func (c Contract) AsyncAPI() ([]byte, error) {
	if !c.valid() {
		return nil, errState
	}
	type object = map[string]any
	props := object{}
	for k, v := range c.Fields {
		props[k] = object{"type": v}
	}
	required := []string{"specversion", "source", "id", "type", "time", "datacontenttype", "tenant", "partitionkey", "data"}
	attrs := object{}
	for _, k := range required {
		attrs[k] = object{"type": "string"}
	}
	attrs["type"] = object{"const": c.kind()}
	attrs["source"] = object{"const": c.Source}
	attrs["specversion"] = object{"const": "1.0"}
	attrs["time"] = object{"type": "string", "format": "date-time"}
	attrs["data"] = object{"type": "object", "properties": props, "required": c.Required, "additionalProperties": false}
	payload := object{"type": "object", "properties": attrs, "required": required, "additionalProperties": false}
	msg := object{"name": c.kind(), "contentType": "application/cloudevents+json", "payload": payload}
	return json.MarshalIndent(object{"asyncapi": "2.6.0", "info": object{"title": c.Type, "version": fmt.Sprint(c.Version)}, "channels": object{c.Topic: object{"publish": object{"message": msg}}}}, "", "  ")
}

type Delivery struct {
	Message   Event
	Attempts  int
	Delivered bool
}

// Route is an aggregate for a single group. Persist alongside outbox
// acknowledgements under a version check and deduplicate at the consumer.
type Route struct {
	Contract      Contract
	Tenant, Group string
	Attempts      int
	Records       map[string]Delivery
}
type Send func(context.Context, string, string, string, []byte) error

func (q *Route) Enqueue(e Event) error {
	if q.Attempts < 1 || q.Attempts > 64 || !name.MatchString(q.Group) {
		return errState
	}
	raw, err := json.Marshal(e)
	if err != nil {
		return err
	}
	verified, err := q.Contract.Decode(q.Tenant, raw)
	if err != nil {
		return err
	}
	if old, ok := q.Records[e.ID]; ok {
		a, _ := json.Marshal(old.Message)
		b, _ := json.Marshal(verified)
		if !bytes.Equal(a, b) {
			return ErrConflict
		}
		return nil
	}
	if len(q.Records) >= 4096 {
		return errState
	}
	if q.Records == nil {
		q.Records = map[string]Delivery{}
	}
	q.Records[e.ID] = Delivery{Message: verified}
	return nil
}
func (q *Route) Deliver(ctx context.Context, id string, send Send) error {
	r, ok := q.Records[id]
	if !ok || send == nil || r.Message.ID != id {
		return errState
	}
	if r.Delivered {
		return nil
	}
	if r.Attempts >= q.Attempts {
		return errState
	}
	data, err := json.Marshal(r.Message)
	if err != nil {
		return err
	}
	if _, err = q.Contract.Decode(q.Tenant, data); err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	err = send(ctx, q.Contract.Topic, q.Group, r.Message.Key, data)
	r.Attempts++
	r.Delivered = err == nil
	q.Records[id] = r
	return err
}
func (q Route) Lag() int {
	n := 0
	for _, r := range q.Records {
		if !r.Delivered && r.Attempts < q.Attempts {
			n++
		}
	}
	return n
}
func (q Route) DeadLetters() []string {
	var ids []string
	for id, r := range q.Records {
		if !r.Delivered && r.Attempts >= q.Attempts {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}
func (q *Route) Replay(op Operator, id string) error {
	r, ok := q.Records[id]
	if !ok || !op.Recover || op.User == "" || op.Tenant != q.Tenant || r.Delivered || r.Attempts < q.Attempts {
		return errState
	}
	r.Attempts = 0
	q.Records[id] = r
	return nil
}
func (q Route) Missing(receipts []string) []string {
	seen := map[string]bool{}
	for _, id := range receipts {
		seen[id] = true
	}
	var ids []string
	for id, r := range q.Records {
		if r.Delivered && !seen[id] {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}

// Reaction is a service-local participant. Persist receipts and outgoing
// events with the handler's state changes in one transaction.
type Reaction struct {
	Tenant             string
	Incoming, Outgoing Contract
	Receipts           map[string]Event
	Digests            map[string][32]byte
}

func (r *Reaction) React(in Event, id string, now time.Time, handle func(Event) (map[string]any, error)) (Event, error) {
	raw, err := json.Marshal(in)
	if err != nil || handle == nil {
		return Event{}, errState
	}
	e, err := r.Incoming.Decode(r.Tenant, raw)
	if err != nil {
		return Event{}, err
	}
	hash := sha256.Sum256(raw)
	if prev, ok := r.Receipts[in.ID]; ok {
		if r.Digests[in.ID] != hash {
			return Event{}, ErrConflict
		}
		prev.Data = bytes.Clone(prev.Data)
		return prev, nil
	}
	if len(r.Receipts) >= 4096 || !name.MatchString(id) || id == in.ID {
		return Event{}, errState
	}
	var ids struct {
		Correlation string `json:"correlation"`
	}
	if json.Unmarshal(e.Data, &ids) != nil {
		return Event{}, errState
	}
	if ids.Correlation == "" {
		ids.Correlation = e.ID
	}
	fields, err := handle(e)
	if err != nil {
		return Event{}, err
	}
	if fields == nil {
		return Event{}, errState
	}
	fields = maps.Clone(fields)
	fields["cause"] = e.ID
	fields["correlation"] = ids.Correlation
	data, err := json.Marshal(fields)
	if err != nil {
		return Event{}, errState
	}
	out, err := r.Outgoing.Event(r.Tenant, id, now, data)
	if err != nil {
		return Event{}, err
	}
	if r.Receipts == nil {
		r.Receipts = map[string]Event{}
	}
	if r.Digests == nil {
		r.Digests = map[string][32]byte{}
	}
	r.Digests[in.ID] = hash
	r.Receipts[in.ID] = out
	out.Data = bytes.Clone(out.Data)
	return out, nil
}
