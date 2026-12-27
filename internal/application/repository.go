package application

import (
	"context"
	"errors"
	"math"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type Record = map[string]any

// JSON, SQL and in-memory adapters may represent the same revision differently.
// Zero is invalid. Reserve room for the next revision before incrementing.
func revision(value any) int {
	var n int
	switch v := value.(type) {
	case int:
		n = v
	case int64:
		n = int(v)
		if int64(n) != v {
			return 0
		}
	case float64:
		n = int(v)
		if float64(n) != v {
			return 0
		}
	}
	if n <= 0 || n == math.MaxInt {
		return 0
	}
	return n
}

var ErrConflict = errors.New("version or unique field conflict")
var ErrNotFound = errors.New("record not found")

// Repository runs a request, including audit writes, as one transaction.
// An explicitly aborted transaction may repeat the callback. Keep external
// side effects out of callbacks. Implementations must roll back on error and isolate reference checks from deletes.
type Repository interface {
	Transaction(context.Context, func(Tx) error) error
}

// SourceLink restricts an expansion to references on an authorized source page.
// IDs on the target query still constrain adapters without join support.
type SourceLink struct {
	Module, Field string
	IDs           []string
}

type Query struct {
	From                *SourceLink
	EncryptedEqual      map[string]string
	AfterID             string
	Equal               map[string]string
	IDs                 []string
	ReferenceField      string // Restrict IDs to values of a checked reference instead of the primary key.
	PrefixField, Prefix string
	Sort                []Order
	Boolean             map[string]bool
}
type Order struct {
	Field                        string
	Numeric, Descending, Decimal bool
}

type Reader interface {
	Get(module, id string) (Record, error)
	// Visit streams matching records in order until yield returns false.
	Visit(module string, q Query, yield func(Record) bool) error
}

type Writer interface {
	// Save inserts at version one, otherwise compares against version-1.
	Save(module, id string, version int, data Record) error
	Delete(module, id string, version int) error
	// SaveCopies preserves the edit version while refreshing derived fields.
	SaveCopies(module, id string, expectedVersion int, data Record) error
}

type Tx interface {
	Reader
	Writer
	Audit(event Event) error
}

type Event struct {
	// Operation is the originating write, available only to the transactional
	// journal. Secondary hook events cannot impersonate a command by name.
	Operation     string `json:"-"`
	Entity        Record `json:"entity"`
	Previous      Record `json:"previous"`
	Changes       Record `json:"changes"`
	Metadata      Record `json:"metadata"`
	EventID       string `json:"eventId"`
	CorrelationID string `json:"correlationId,omitempty"`
	EventName     string `json:"eventName"`
	Module        string `json:"module"`
	ID            string `json:"id"`
	Version       int    `json:"version"`
	Actor         Record `json:"actor"`
	OccurredAt    string `json:"occurredAt"`
	Reason        string `json:"reason,omitempty"`
}

type Module struct {
	ResolveReference func(context.Context, Record, string, string) bool
	schema.Module
	// ExtraSortable is supplied only by trusted wiring. Never include sensitive fields.
	ExtraSortable []string
	subscribers   map[string][]func(Event)
	foreign       map[eventSource][]func(Event)
	OnEvent       func(Event)
	Hooks         map[string]ActionHook
	Authorize     func(actor Record, action string, record Record) bool
	Validate      func(record Record) error
	// Apply runs before validation on custom actions. Only modify domain fields.
	Apply func(action string, record, input, actor Record) error
}

// Message is a versioned notification, deliberately separate from the audit
// record. A subscriber needs its own authorization to read business data.
type Message struct {
	CorrelationID string `json:"correlationId,omitempty"`
	SchemaVersion int    `json:"schemaVersion"`
	EventID       string `json:"eventId"`
	Name          string `json:"name"`
	Module        string `json:"module"`
	ID            string `json:"id,omitempty"`
	Version       int    `json:"version,omitempty"`
	TenantID      string `json:"tenantId,omitempty"`
	OccurredAt    string `json:"occurredAt"`
}

type Outbox interface{ Enqueue(Message) error }
