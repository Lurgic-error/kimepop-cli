package application

import (
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type copyProbe struct {
	Tx
	visits int
}

func (p *copyProbe) Visit(module string, query Query, yield func(Record) bool) error {
	p.visits++
	return nil
}

func TestCopyDestinations(t *testing.T) {
	for _, dest := range []string{"version", "customerId", "isArchived", "status", "createdBy", "createdAt", "lastModifiedBy", "metadata", "name", "missing", "clientName"} {
		t.Run(dest, func(t *testing.T) {
			var m Module
			m.Key, m.ID = "customer", "customerId"
			m.Fields = map[string]schema.Field{
				"client": {Type: "ref", To: "client", Mode: "sync", Copy: map[string]string{dest: "name"}},
				"name":   {Type: "string"}, "clientName": {Type: "string", Internal: true},
			}
			// Even a misconfigured internal flag must not permit a system field.
			if dest != "name" && dest != "missing" {
				m.Fields[dest] = schema.Field{Type: "string", Internal: true}
			}
			probe := new(copyProbe)
			err := New(nil, []Module{m}, Auth{}).syncCopies(probe, "client", "one", Record{"name": "Example"}, nil)
			if dest == "clientName" {
				if err != nil || probe.visits != 1 {
					t.Errorf("valid copy: visits=%d err=%v", probe.visits, err)
				}
			} else if err == nil || !strings.Contains(err.Error(), "syncCopies") || probe.visits != 0 {
				t.Errorf("protected destination reached repository: visits=%d err=%v", probe.visits, err)
			}
		})
	}
}
