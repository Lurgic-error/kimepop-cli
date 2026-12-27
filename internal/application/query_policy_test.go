package application

import (
	"context"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
	"time"
)

type policyRepo struct {
	Tx
	seen     Query
	duration time.Duration
	row      Record
}

func (r *policyRepo) Transaction(ctx context.Context, fn func(Tx) error) error {
	if deadline, ok := ctx.Deadline(); ok {
		r.duration = time.Until(deadline)
	}
	return fn(r)
}
func (r *policyRepo) Visit(_ string, q Query, yield func(Record) bool) error {
	r.seen = q
	yield(r.row)
	return nil
}
func (r *policyRepo) Get(_ string, _ string) (Record, error) { return r.row, nil }
func TestQueryScope(t *testing.T) {
	m := Module{Module: schema.Module{Key: "shop", ID: "shopId", Spec: schema.Spec{Display: []string{"name"}, QueryPolicy: &schema.QueryPolicy{Fields: []string{"name"}, TimeoutMs: 120, Scope: map[string]string{"owner": "userId"}}}}, Authorize: func(Record, string, Record) bool { return true }}
	repo := &policyRepo{row: Record{"shopId": "a", "name": "shop", "owner": "another"}}
	service := New(repo, []Module{m}, Auth{})
	req := Request{Module: m, Actor: Record{"userId": "self"}, Route: schema.Route{Action: "list"}}
	for _, op := range []string{"list", "lookup", "find"} {
		req.Route.Action = op
		switch op {
		case "lookup":
			req.Query = Parameters{"q": {"shop"}}
		case "find":
			req.Query = nil
			req.ID = "a"
		}
		repo.duration = 0
		repo.seen = Query{}
		data, _, err := service.Execute(t.Context(), req)
		if op == "find" {
			if err == nil {
				t.Fatal("scope bypassed through find")
			}
			continue
		}
		if err != nil || len(data.([]Record)) != 0 || repo.seen.Equal["owner"] != "self" || repo.duration <= 0 || repo.duration > 120*time.Millisecond {
			t.Errorf("scope or timeout %s %v %v %v %v", op, err, repo.seen, data, repo.duration)
		}
	}
}
