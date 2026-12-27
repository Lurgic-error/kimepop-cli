// Package core is the HTTP adapter and the stable public API for generated
// hooks. The inner application and SQL packages do not import it.
package core

import "github.com/Lurgic-error/kimepop-cli/internal/application"

type (
	Record        = application.Record
	Auth          = application.Auth
	Module        = application.Module
	Query         = application.Query
	Order         = application.Order
	Repository    = application.Repository
	Tx            = application.Tx
	Event         = application.Event
	ActionHook    = application.ActionHook
	HookEvent     = application.HookEvent
	ActionContext = application.ActionContext
)

var (
	ErrNotFound = application.ErrNotFound
	ErrConflict = application.ErrConflict
	SeedIAM     = application.SeedIAM
	Reject      = application.Reject
)

func TypedValidator[T any](validate func(T) error) func(Record) error {
	return application.TypedValidator(validate)
}
